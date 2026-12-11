/**
 * Drift Ledger — Phase 2 tests: watchedFields, scheduled/event auto-scan, version timeline,
 * fix task issue linking, and Markdown/CSV audit export.
 * Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine');
const { createService, normalizeConfig } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');

const HELPERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function loadHelpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

test('watchedFields: custom high-risk field triggers HIGH KEY_FIELD_MISMATCH', () => {
  const req = {
    id: 'REQ-CUSTOM-1',
    title: 'Supplier launch',
    pack: 'campaign',
    version: 2,
    status: 'active',
    source: 'notion',
    updatedAt: '2026-12-07T10:00:00.000Z',
    fields: { budgetCap: 50000, discountPct: 20 },
  };
  const item = {
    key: 'DL-40',
    summary: 'Execute campaign',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    statusChangedAt: '2026-12-07T08:00:00.000Z',
    requirementId: 'REQ-CUSTOM-1',
    snapshot: { requirementVersion: 1, fields: { budgetCap: 30000, discountPct: 20 } },
  };
  const { findings } = engine.scan({ requirements: [req], workItems: [item], packs: ['campaign'], watchedFields: ['budgetCap'], now: '2026-12-07T12:00:00.000Z' });
  const mismatch = findings.find((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence.some((e) => e.field === 'budgetCap'));
  assert.ok(mismatch, 'budgetCap mismatch detected');
  assert.equal(mismatch.severity, 'high', 'custom watched field is elevated to HIGH');
});

test('normalizeConfig: validates watchedFields and autoScan without breaking defaults', () => {
  const cfg = normalizeConfig({ packs: ['campaign'], watchedFields: 'budgetCap, supplierCode budgetCap', autoScan: false });
  assert.deepEqual(cfg.watchedFields, ['budgetCap', 'supplierCode']);
  assert.equal(cfg.autoScan, false);
  assert.throws(() => normalizeConfig({ packs: ['campaign'], watchedFields: ['bad field!'] }), /Invalid custom watched field/);
});

test('getRequirementHistory: returns version timeline with field diffs', async () => {
  const kvs = createMemoryKvs();
  const jira = {
    canBrowseProject: async () => true,
    searchProjectIssues: async () => [],
  };
  const svc = createService({ kvs, jira, clock: () => '2026-12-07T15:00:00.000Z' });
  await svc.store.setReqHistIndex('DL', { v: 2, scan: 2, seen: { 'REQ-N01': 2 } });
  await svc.store.setReqCache('DL', {
    requirements: [{ id: 'REQ-N01', title: '12.12 Serum Launch', pack: 'campaign', url: 'https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614' }],
  });
  await svc.store.setReqHistory('DL', 'REQ-N01', {
    reqId: 'REQ-N01',
    versions: [
      { version: 1, hash: 'h1', fields: { discountPct: 20, offerPrice: 1280 }, acceptance: ['A'], status: 'active', observedAt: '2026-12-07T14:00:00.000Z', lastEditedBy: 'Notion editor' },
      { version: 2, hash: 'h2', fields: { discountPct: 25, offerPrice: 1200 }, acceptance: ['A', 'B'], status: 'active', observedAt: '2026-12-07T15:00:00.000Z', lastEditedBy: 'Notion editor' },
    ],
  });

  const hist = await svc.getRequirementHistory({ projectKey: 'DL' });
  assert.equal(hist.items.length, 1);
  assert.equal(hist.items[0].currentVersion, 2);
  assert.equal(hist.items[0].versions[0].version, 2, 'newest version first');
  const fieldsChanged = hist.items[0].versions[0].changes.map((c) => c.field);
  assert.deepEqual(fieldsChanged, ['discountPct', 'offerPrice', 'acceptance']);
});

test('scheduledScan & handleIssueUpdatedEvent: auto-scan respects autoScan toggle', async () => {
  const kvs = createMemoryKvs();
  let searches = 0;
  const jira = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    searchProjectIssues: async () => {
      searches += 1;
      return [];
    },
  };
  const notion = {
    fetchNotionRequirementsWithMeta: async () => ({ requirements: [], hasMore: false, warnings: [] }),
  };
  let now = 1_000_000;
  const svc = createService({ kvs, jira, notion, clock: () => '2026-12-07T15:00:00.000Z', nowMs: () => now });
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: '42ed941b6cd7815bbb80c8b92f4e3ef2', packs: ['campaign'], autoScan: true });
  await svc.store.setSecret('notion:token', 'ntn_test_token_12345678');

  const sched = await svc.runScheduledScans();
  assert.equal(sched.scanned, 1);
  assert.equal(sched.results[0].ok, true);
  assert.equal(searches, 1);

  now += 65_000;
  const evRes = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-14' } });
  assert.equal(evRes.ok, true);
  assert.equal(searches, 2);

  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: '42ed941b6cd7815bbb80c8b92f4e3ef2', packs: ['campaign'], autoScan: false });
  const skipped = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-14' } });
  assert.equal(skipped.skipped, true);
  assert.equal(searches, 2);
});

test('createFixTask: links fix task back to drifted Jira issue and embeds Notion URL', async () => {
  const kvs = createMemoryKvs();
  const created = [];
  const linked = [];
  const jira = {
    canBrowseProject: async () => true,
    canEditIssues: async () => true,
    canCreateIssues: async () => true,
    createIssue: async (args) => {
      created.push(args);
      return 'DL-99';
    },
    linkIssues: async (args) => {
      linked.push(args);
      return true;
    },
  };
  const svc = createService({ kvs, jira, clock: () => '2026-12-07T15:00:00.000Z' });
  const finding = {
    id: 'F-abcdef123456',
    ruleId: 'KEY_FIELD_MISMATCH',
    severity: 'high',
    pack: 'campaign',
    requirementId: 'REQ-N01',
    workItemKey: 'DL-14',
    title: 'DL-14 discountPct is 20 but REQ-N01 now says 25',
    evidence: [{ field: 'discountPct', actual: 20, expected: 25, source: 'notion', url: 'https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614' }],
  };
  await svc.store.appendLedger('DL', engine.applyScan([], [finding], { by: 'scan', now: '2026-12-07T15:00:00.000Z' }));

  const res = await svc.createFixTask({ projectKey: 'DL', findingId: finding.id }, { by: 'u1' });
  assert.equal(res.issueKey, 'DL-99');
  assert.equal(res.linkedTo, 'DL-14');
  assert.equal(linked.length, 1);
  assert.deepEqual(linked[0], { inwardKey: 'DL-99', outwardKey: 'DL-14', linkType: 'Relates' });
  assert.ok(created[0].descriptionText.includes('https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614'));
});

test('formatAuditMarkdown and formatAuditCsv: export clean audit reports', async () => {
  const { formatAuditMarkdown, formatAuditCsv } = await loadHelpers();
  const sample = [
    {
      id: 'F-1',
      severity: 'high',
      status: 'open',
      pack: 'campaign',
      ruleId: 'CAMPAIGN_CREATIVE_STALE',
      requirementId: 'REQ-N01',
      workItemKey: 'DL-14',
      title: 'Finished creative, "12.12" stale',
      evidence: [{ field: 'discountPct', actual: 20, expected: 25, url: 'https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614' }],
    },
  ];
  const md = formatAuditMarkdown({ projectKey: 'DL', score: { value: 19, label: 'At risk' }, lastScanAt: '2026-12-07T15:06:00Z', findings: sample });
  assert.ok(md.includes('# Drift Ledger Audit Report — DL'));
  assert.ok(md.includes('19/100 (At risk)'));
  assert.ok(md.includes('REQ-N01'));

  const csv = formatAuditCsv(sample);
  assert.ok(csv.startsWith('FindingID,Severity,Status,Pack,RuleID,RequirementID,WorkItemKey,Title,Evidence,SourceURL'));
  assert.ok(csv.includes('"Finished creative, ""12.12"" stale"'));
  assert.ok(csv.includes('https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614'));
});
