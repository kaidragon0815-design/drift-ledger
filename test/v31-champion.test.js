/**
 * Drift Ledger v3.1.0 — comprehensive tests for Workflow Ship Gates,
 * attachment fingerprints, SHA-256 ledger hash chain, expiring acknowledgements,
 * multi-DB Notion sources, Unicode field keys, custom ID prefixes, and CJK pack rules.
 * Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine');
const { toFieldKey, rowsToRequirements, normalizeReqIdPrefixes } = require('../src/adapters/text');
const { parseRequirementTable } = require('../src/adapters/confluence');
const { normalizeFileRef, parseNotionRows } = require('../src/adapters/notion');
const { issueToWorkItem, STATUS_PROPERTY } = require('../src/adapters/jira');
const { createService, normalizeConfig } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');

const HELPERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function loadHelpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

test('v3.1 Unicode toFieldKey & custom multi-prefix parsing (text + Confluence)', () => {
  assert.equal(toFieldKey('Control ID'), 'controlId');
  assert.equal(toFieldKey('ECO ID'), 'ecoId');
  assert.equal(toFieldKey('ECO 編號'), 'eco編號');
  assert.equal(toFieldKey('Launch Date'), 'launchDate');
  assert.equal(toFieldKey('模穴數'), '模穴數');
  assert.equal(toFieldKey('材質規格'), '材質規格');

  assert.deepEqual(normalizeReqIdPrefixes(['eco', 'CTL', 'req', 'ECO']), ['ECO', 'CTL', 'REQ']);

  const reqs = rowsToRequirements(
    ['需求編號', 'Title', 'Pack', 'Status', '材質規格'],
    [
      ['ECO-102', '改用不鏽鋼 SUS316', 'mold-eco', 'active', 'SUS316'],
      ['CTL-09', '資安稽核日誌留存', 'core', 'active', '365d'],
      ['INVALID-1', '應被略過', 'core', 'active', 'x'],
    ],
    { source: 'confluence', version: 2 },
    { reqIdPrefixes: ['ECO', 'CTL'] },
  );
  assert.equal(reqs.length, 2);
  assert.equal(reqs[0].id, 'ECO-102');
  assert.equal(reqs[0].fields['材質規格'], 'SUS316');
  assert.equal(reqs[1].id, 'CTL-09');

  const xhtml = `
    <table>
      <tr><th>ECO ID</th><th>Title</th><th>Pack</th><th>Launch Date</th></tr>
      <tr><td>ECO-55</td><td>新版包材打樣</td><td>print-proof</td><td>2026-12-20</td></tr>
    </table>
  `;
  const parsed = parseRequirementTable(xhtml, {}, { reqIdPrefixes: ['ECO'] });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'ECO-55');
  assert.equal(parsed[0].fields.launchDate, '2026-12-20');
});

test('v3.1 Notion files/relation/rollup/date.end & normalizeFileRef strip query tokens', () => {
  assert.equal(
    normalizeFileRef({
      name: 'dieline-v4.pdf',
      type: 'file',
      file: { url: 'https://prod-files-secure.s3.us-west-2.amazonaws.com/abc/dieline-v4.pdf?X-Amz-Signature=deadbeef' },
    }),
    'dieline-v4.pdf',
  );
  assert.equal(
    normalizeFileRef({
      type: 'external',
      external: { url: 'https://cdn.example.com/assets/spec.pdf?token=secret123' },
    }),
    'spec.pdf',
  );

  const page = {
    id: '01234567-89ab-cdef-0123-456789abcdef',
    url: 'https://www.notion.so/0123456789abcdef0123456789abcdef',
    last_edited_time: '2026-12-10T10:00:00.000Z',
    properties: {
      'Control ID': { type: 'title', title: [{ plain_text: 'ECO-204' }] },
      Title: { type: 'rich_text', rich_text: [{ plain_text: '圖面變更規格' }] },
      Pack: { type: 'select', select: { name: 'print-proof' } },
      'Launch Date': { type: 'date', date: { start: '2026-12-15', end: '2026-12-31' } },
      'Proof File': {
        type: 'files',
        files: [{ name: 'box-proof-v4.pdf', type: 'file', file: { url: 'https://s3.example/box.pdf?sig=xyz' } }],
      },
      LinkedSpecs: { type: 'relation', relation: [{ id: 'rel-1' }, { id: 'rel-2' }] },
      TotalRollup: { type: 'rollup', rollup: { type: 'number', number: 42 } },
    },
  };

  const rows = parseNotionRows([page], { reqIdPrefixes: ['ECO'] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'ECO-204');
  assert.equal(rows[0].title, '圖面變更規格');
  assert.equal(rows[0].fields.launchDate, '2026-12-15');
  assert.equal(rows[0].fields.launchDateEnd, '2026-12-31');
  assert.equal(rows[0].fields.proofFile, 'box-proof-v4.pdf');
  assert.deepEqual(rows[0].fields.linkedSpecs, ['rel-1', 'rel-2']);
  assert.equal(rows[0].fields.totalRollup, 42);
});

test('v3.1 Jira attachment fingerprints & CJK print-proof / campaign launchDate rules', () => {
  assert.equal(STATUS_PROPERTY, 'drift-ledger.status');
  const rawItem = issueToWorkItem({
    key: 'DL-401',
    fields: {
      summary: '彩盒打樣確認 [REQ-PP1]',
      status: { name: 'Done', statusCategory: { key: 'done', name: 'Done' } },
      updated: '2026-12-10T08:00:00.000Z',
      labels: ['print'],
      attachment: [
        { filename: 'box-v1.pdf', mimeType: 'application/pdf', size: 102400, created: '2026-12-09T01:00:00Z' },
      ],
    },
  });
  assert.equal(rawItem.attachments.length, 1);
  assert.equal(rawItem.attachments[0].filename, 'box-v1.pdf');

  const workItem = {
    ...rawItem,
    requirementId: 'REQ-PP1',
    snapshot: { requirementVersion: 1, fields: {} },
  };

  const scanPrint = engine.scan({
    requirements: [{ id: 'REQ-PP1', title: '彩盒印刷', pack: 'print-proof', version: 1, status: 'active', fields: { approvedProofVersion: '打樣中' } }],
    workItems: [workItem],
    packs: ['print-proof'],
  });
  assert.ok(scanPrint.findings.some((f) => f.ruleId === 'UNAPPROVED_PROOF_IN_PRODUCTION' && f.severity === 'high'));

  const scanCamp = engine.scan({
    requirements: [{ id: 'REQ-CMP1', title: '雙12檔期', pack: 'campaign', version: 1, status: 'active', fields: { launchDate: '2026-12-12' } }],
    workItems: [
      {
        key: 'DL-402',
        summary: '活動頁視覺 Banner 製作',
        labels: ['creative'],
        requirementId: 'REQ-CMP1',
        status: 'Done',
        statusCategory: 'done',
        snapshot: { requirementVersion: 1, fields: { launchDate: '2026-12-10' } },
        textFields: {},
      },
    ],
    packs: ['campaign'],
  });
  assert.ok(scanCamp.findings.some((f) => f.ruleId === 'CAMPAIGN_CREATIVE_STALE'));
});

test('v3.1 SHA-256 tamper-evident ledger hash chain & expiring acknowledgements auto-reopen', () => {
  const f1 = {
    id: 'F-HASH-1',
    ruleId: 'KEY_FIELD_MISMATCH',
    pack: 'core',
    severity: 'high',
    requirementId: 'REQ-1',
    workItemKey: 'DL-10',
    title: 'Spec mismatch',
    evidence: [{ field: 'offerPrice', expected: 199, actual: 249 }],
  };
  const scan1 = engine.applyScan([], [f1], { now: '2026-12-01T00:00:00Z', by: 'alice' });
  const ackEntries = engine.acknowledge(scan1, 'F-HASH-1', {
    by: 'pm',
    note: 'Approved temporarily for sprint 1',
    expiresAt: '2026-12-05T00:00:00Z',
    reasonCode: 'TEMP_EXCEPTION',
    now: '2026-12-01T01:00:00Z',
  });
  assert.ok(Array.isArray(ackEntries) && ackEntries.length === 1);
  const all1 = [...scan1, ...ackEntries];
  const integrityOk = engine.verifyLedgerIntegrity(all1);
  assert.equal(integrityOk.verified, true);
  assert.equal(integrityOk.hashedEntries, all1.length);

  // Tamper with a ledger entry and verify detection
  const tampered = all1.map((e, i) => (i === 1 ? { ...e, note: 'tampered note!' } : { ...e }));
  const integrityBad = engine.verifyLedgerIntegrity(tampered);
  assert.equal(integrityBad.verified, false);
  assert.ok(integrityBad.brokenAtSeq > 0);

  // Expiry check: after 2026-12-05, next scan re-opens the acknowledged finding automatically
  const scan2 = engine.applyScan(all1, [f1], { now: '2026-12-06T00:00:00Z', by: 'scheduler' });
  const reopenEntry = scan2.find((e) => e.type === 'FINDING_OPENED' && e.findingId === 'F-HASH-1');
  assert.ok(reopenEntry, 'expired acknowledgement must auto-reopen on next scan');
  assert.equal(reopenEntry.note, 'acknowledgement expired');
  const finalState = engine.replay([...all1, ...scan2]).get('F-HASH-1');
  assert.equal(finalState.status, 'open');
  assert.equal(engine.verifyLedgerIntegrity([...all1, ...scan2]).verified, true);
});

test('v3.1 service integration: multi-DB Notion, Ship Gate sync, syncLabels loop guard & clearProjectData', async () => {
  const kvs = createMemoryKvs();
  const statusWrites = [];
  const statusDeletes = [];
  const labelOps = [];
  const queriedDbs = [];
  const db1 = '11111111111111111111111111111111';
  const db2 = '22222222222222222222222222222222';
  let workItemOfferPrice = 100;
  let mockNowMs = 1_700_000_000_000;

  const notion = {
    fetchNotionRequirements: async (dbId) => {
      queriedDbs.push(dbId);
      if (dbId === db1) {
        return [
          {
            id: 'ECO-1',
            title: '檔期主規格',
            pack: 'campaign',
            version: 1,
            status: 'active',
            source: 'notion',
            url: 'https://www.notion.so/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            fields: { offerPrice: 200 },
            acceptance: ['ok'],
          },
        ];
      }
      return [
        {
          id: 'CTL-2',
          title: '安全控制項',
          pack: 'core',
          version: 1,
          status: 'active',
          source: 'notion',
          url: 'https://www.notion.so/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          fields: { severityTier: 'critical' },
          acceptance: ['ok'],
        },
      ];
    },
  };

  const jira = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    canEditIssues: async () => true,
    canCreateIssues: async () => true,
    searchProjectIssues: async () => [
      {
        key: 'DL-90',
        summary: 'ECO-1 Jira Ticket',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        statusChangedAt: '2026-12-10T03:00:00Z',
        requirementId: 'ECO-1',
        labels: [],
        snapshot: { requirementVersion: 1, fields: { offerPrice: workItemOfferPrice }, acceptanceHash: 'abc', capturedAt: '2026-12-10T01:00:00Z' },
        attachments: [],
        updatedAt: '2026-12-10T03:00:00Z',
      },
    ],
    getWorkItem: async (k) => (await jira.searchProjectIssues()).find((i) => i.key === k),
    setDriftStatus: async (k, payload) => statusWrites.push({ key: k, payload }),
    deleteDriftStatus: async (k) => statusDeletes.push(k),
    deleteLinkProperty: async () => true,
    syncDriftLabels: async (k, op) => labelOps.push({ key: k, op }),
  };

  const svc = createService({
    kvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => [] },
    notion,
    notionAuth: { resolveToken: async () => 'ntn_test_token', status: async () => ({ configured: true }) },
    clock: () => '2026-12-11T00:00:00.000Z',
    nowMs: () => mockNowMs,
  });

  const saved = await svc.saveConfig({
    projectKey: 'DL',
    notionDatabaseIds: [db1, db2],
    reqIdPrefixes: ['ECO', 'CTL'],
    packs: ['campaign'],
    watchedFields: ['offerPrice'],
    syncLabels: true,
    autoScan: true,
  });
  assert.equal(saved.config.notionDatabaseIds.length, 2);
  assert.deepEqual(saved.config.reqIdPrefixes, ['ECO', 'CTL']);
  assert.equal(saved.config.syncLabels, true);

  // Foreground scan queries both Notion DBs, syncs drift-ledger.status and adds drift-high label
  await svc.runScan({ projectKey: 'DL' });
  assert.deepEqual(queriedDbs, [db1, db2]);
  assert.ok(statusWrites.length >= 1);
  assert.equal(statusWrites[0].key, 'DL-90');
  assert.equal(statusWrites[0].payload.blocked, true);
  assert.ok(statusWrites[0].payload.openHigh >= 1);
  assert.deepEqual(labelOps[0], { key: 'DL-90', op: { add: ['drift-high'] } });

  // Issue trace returns shipGate blocked and verified ledgerIntegrity
  const trace = await svc.getIssueTrace({ issueKey: 'DL-90' });
  assert.equal(trace.shipGate.blocked, true);
  assert.equal(trace.ledgerIntegrity.verified, true);

  // Managed drift-high label changelog event is ignored (loop guard)
  const loopSkip = await svc.handleIssueUpdatedEvent({
    issue: { key: 'DL-90', fields: { project: { key: 'DL' }, labels: ['drift-high'] } },
    changelog: { items: [{ field: 'labels', fromString: '', toString: 'drift-high' }] },
  });
  assert.equal(loopSkip.skipped, true);

  // Background event refreshes hidden drift-ledger.status for Ship Gate accuracy, while NEVER calling syncDriftLabels
  mockNowMs += 70_000;
  const writesBeforeBg = statusWrites.length;
  const labelsBeforeBg = labelOps.length;
  const bgRes = await svc.handleIssueUpdatedEvent({
    issue: { key: 'DL-90', fields: { project: { key: 'DL' }, labels: [] } },
    changelog: { items: [{ field: 'summary', fromString: 'a', toString: 'b' }] },
  });
  assert.equal(bgRes.ok, true);
  assert.ok(statusWrites.length > writesBeforeBg);
  assert.equal(labelOps.length, labelsBeforeBg);

  // Fixing work item and re-scanning unblocks ship gate
  workItemOfferPrice = 200;
  await svc.runScan({ projectKey: 'DL' });
  const latestStatus = statusWrites[statusWrites.length - 1];
  assert.equal(latestStatus.key, 'DL-90');
  assert.equal(latestStatus.payload.blocked, false);
  assert.equal(latestStatus.payload.openHigh, 0);

  // Clear project data removes drift-ledger.status property
  const clearRes = await svc.clearProjectData({ projectKey: 'DL', confirm: 'DELETE DL', clearLinks: true });
  assert.equal(clearRes.linksCleared.length, 1);
  assert.ok(statusDeletes.includes('DL-90'));
});

test('v3.1 frontend helpers: Unicode parseWatchedFields & Audit Markdown hash chain banner', async () => {
  const { parseWatchedFields, formatAuditMarkdown } = await loadHelpers();
  assert.deepEqual(parseWatchedFields('Steel Grade, 模穴數, budgetCap'), ['steelGrade', '模穴數', 'budgetCap']);
  const md = formatAuditMarkdown({
    projectKey: 'DL',
    score: 88,
    lastScanAt: '2026-12-11T00:00:00Z',
    findings: [],
    ledgerIntegrity: { verified: true, hashedEntries: 12 },
  });
  assert.match(md, /Ledger integrity:\*\* Verified \(12 hash-chained entries\)/);
});

test('v3.1 normalizeConfig remains backward compatible when v3.1 keys omitted', () => {
  const cfg = normalizeConfig({ confluencePageIds: ['123'], packs: ['campaign'] });
  assert.deepEqual(cfg, {
    confluencePageIds: ['123'],
    notionDatabaseId: null,
    packs: ['campaign'],
  });
});
