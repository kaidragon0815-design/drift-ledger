/**
 * Drift Ledger tests — Confluence / Notion / Jira adapters (pure parts only; no network). Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRequirementTable } = require('../src/adapters/confluence');
const { parseNotionRows, isEnabled, fetchNotionRequirements } = require('../src/adapters/notion');
const jira = require('../src/adapters/jira');
const { toFieldKey } = require('../src/adapters/text');

const STORAGE = `
<p>Intro text</p>
<table><tbody>
<tr><th>Other</th><th>Table</th></tr>
<tr><td>x</td><td>y</td></tr>
</tbody></table>
<table data-layout="default"><colgroup><col/></colgroup><tbody>
<tr><th><p><strong>REQ-ID</strong></p></th><th><p>Title</p></th><th><p>Pack</p></th><th><p>Version</p></th><th><p>Status</p></th><th><p>Offer Price</p></th><th><p>Discount %</p></th><th><p>skuList</p></th><th><p>Claim Copy</p></th><th><p>Acceptance</p></th></tr>
<tr><td><p>REQ-C01</p></td><td><p>Serum launch &amp; bundle</p></td><td><p>Campaign</p></td><td><p>3</p></td><td><p>Active</p></td><td><p>1,200</p></td><td><p>25</p></td><td><p>LS-1, LS-2</p></td><td><p>Brighter&nbsp;skin</p></td><td><ul><li><p>Banner shows price</p></li><li><p>Copy approved</p></li></ul></td></tr>
<tr><td><p>REQ-C02</p></td><td><p>Old gift</p></td><td><p>campaign</p></td><td><p></p></td><td><p>Deprecated</p></td><td><p></p></td><td><p></p></td><td><p></p></td><td><p></p></td><td><p>One; Two</p></td></tr>
<tr><td><p>not a req</p></td><td>ignored</td></tr>
</tbody></table>`;

test('toFieldKey camel-cases headers', () => {
  assert.equal(toFieldKey('REQ-ID'), 'reqId');
  assert.equal(toFieldKey('Offer Price'), 'offerPrice');
  assert.equal(toFieldKey('Discount %'), 'discountPct');
  assert.equal(toFieldKey('approvedProofVersion'), 'approvedProofVersion');
  assert.equal(toFieldKey('Due Date'), 'dueDate');
});

test('confluence parseRequirementTable parses storage XHTML table', () => {
  const reqs = parseRequirementTable(STORAGE, { pageId: '98765', version: 7, lastUpdated: '2026-12-01T00:00:00Z', lastUpdatedBy: 'acc-1' });
  assert.equal(reqs.length, 2);
  const [a, b] = reqs;
  assert.equal(a.id, 'REQ-C01');
  assert.equal(a.title, 'Serum launch & bundle');
  assert.equal(a.pack, 'campaign');
  assert.equal(a.version, 3);
  assert.equal(a.status, 'active');
  assert.equal(a.source, 'confluence');
  assert.equal(a.sourceRef, 'confluence:98765#REQ-C01');
  assert.equal(a.updatedAt, '2026-12-01T00:00:00Z');
  assert.equal(a.updatedBy, 'acc-1');
  assert.deepEqual(a.fields, { offerPrice: 1200, discountPct: 25, skuList: ['LS-1', 'LS-2'], claimCopy: 'Brighter skin' });
  assert.deepEqual(a.acceptance, ['Banner shows price', 'Copy approved']);
  assert.equal(b.status, 'deprecated');
  assert.equal(b.version, 7, 'falls back to page version');
  assert.deepEqual(b.acceptance, ['One', 'Two']);
  assert.deepEqual(b.fields, {});
});

test('confluence parseRequirementTable parses ADF tables and handles no table', () => {
  const cell = (type, text) => ({ type, content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }] });
  const adf = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: ['REQ-ID', 'Title', 'Pack', 'Version', 'Status', 'drawingRev'].map((h) => cell('tableHeader', h)) },
          { type: 'tableRow', content: ['REQ-M01', 'Housing', 'mold-eco', '2', 'active', 'D'].map((v) => cell('tableCell', v)) },
        ],
      },
    ],
  };
  const reqs = parseRequirementTable(adf, { pageId: '1', version: 1 });
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].pack, 'mold-eco');
  assert.equal(reqs[0].fields.drawingRev, 'D');
  assert.equal(parseRequirementTable(JSON.stringify(adf), {}).length, 1);
  assert.deepEqual(parseRequirementTable('<p>no table</p>', {}), []);
  assert.deepEqual(parseRequirementTable('', {}), []);
});

test('notion parseNotionRows maps properties', () => {
  const rows = [
    {
      id: 'page-1',
      last_edited_time: '2026-12-02T00:00:00.000Z',
      last_edited_by: { id: 'user-9' },
      properties: {
        'REQ-ID': { type: 'title', title: [{ plain_text: 'REQ-P01' }] },
        Title: { type: 'rich_text', rich_text: [{ plain_text: 'Gift box' }] },
        Pack: { type: 'select', select: { name: 'print-proof' } },
        Version: { type: 'number', number: 4 },
        Status: { type: 'status', status: { name: 'Active' } },
        approvedProofVersion: { type: 'rich_text', rich_text: [{ plain_text: 'v4' }] },
        quantity: { type: 'number', number: 5000 },
        channels: { type: 'multi_select', multi_select: [{ name: 'web' }, { name: 'app' }] },
        Acceptance: { type: 'rich_text', rich_text: [{ plain_text: 'Colour OK\nDieline OK' }] },
      },
    },
    { id: 'page-2', properties: { Title: { type: 'title', title: [{ plain_text: 'no id' }] } } },
  ];
  const reqs = parseNotionRows(rows);
  assert.equal(reqs.length, 1);
  const r = reqs[0];
  assert.equal(r.id, 'REQ-P01');
  assert.equal(r.source, 'notion');
  assert.equal(r.sourceRef, 'notion:page-1');
  assert.equal(r.version, 4);
  assert.equal(r.pack, 'print-proof');
  assert.equal(r.updatedBy, 'user-9');
  assert.deepEqual(r.fields, { approvedProofVersion: 'v4', quantity: 5000, channels: ['web', 'app'] });
  assert.deepEqual(r.acceptance, ['Colour OK', 'Dieline OK']);
});

test('notion adapter is disabled without NOTION_TOKEN (no network call)', async () => {
  assert.equal(isEnabled({}), false);
  assert.equal(isEnabled({ NOTION_TOKEN: 'x' }), true);
  assert.deepEqual(await fetchNotionRequirements('0123456789abcdef0123456789abcdef', { env: {} }), []);
});

test('jira issueToWorkItem maps fields and link property', () => {
  const w = jira.issueToWorkItem({
    key: 'DL-12',
    fields: {
      summary: 'Banner',
      status: { name: 'Done', statusCategory: { key: 'done' } },
      statuscategorychangedate: '2026-11-25T08:00:00.000+0000',
      assignee: { displayName: 'Ava', accountId: 'a1' },
      duedate: '2026-12-10',
      labels: ['creative'],
    },
    properties: { 'drift-ledger.link': { requirementId: 'REQ-C01', snapshot: { requirementVersion: 1, fields: {} } } },
  });
  assert.equal(w.key, 'DL-12');
  assert.equal(w.statusCategory, 'done');
  assert.equal(w.assignee, 'Ava');
  assert.equal(w.requirementId, 'REQ-C01');
  assert.equal(w.snapshot.requirementVersion, 1);
  const bare = jira.issueToWorkItem({ key: 'DL-1', fields: {} });
  assert.equal(bare.requirementId, null);
  assert.equal(bare.statusCategory, 'new');
});

test('jira helpers: key validation, issue type picking, ADF text', () => {
  assert.equal(jira.assertProjectKey('DL'), 'DL');
  assert.throws(() => jira.assertProjectKey('dl" OR 1=1'), /Invalid project key/);
  assert.throws(() => jira.assertIssueKey('DL'), /Invalid issue key/);
  assert.equal(jira.projectKeyOf('KM2-15'), 'KM2');
  assert.equal(jira.projectKeyOf(undefined), null);
  assert.equal(jira.pickIssueType([{ id: '1', name: 'Epic' }, { id: '2', name: 'Sub-task', subtask: true }, { id: '3', name: 'Task' }]).id, '3');
  assert.equal(jira.pickIssueType([{ id: '1', name: 'Epic' }, { id: '4', name: 'Story' }]).id, '4');
  const adf = jira.textToAdf('a\n\nb');
  assert.equal(adf.type, 'doc');
  assert.equal(adf.content.length, 3);
});
