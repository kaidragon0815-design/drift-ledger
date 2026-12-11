/**
 * Drift Ledger — comprehensive hardening tests covering P0/P1/P2 fixes across
 * background triggers, RBAC authorization, CSV/prototype security, engine edge cases,
 * ledger evolution, version timeline diff/sorting, and frontend filter/score parity.
 * Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine');
const { scoreFindings } = require('../src/engine/health');
const { normalizeValue, valuesEqual } = require('../src/engine/model');
const { decodeEntities, rowsToRequirements } = require('../src/adapters/text');
const { parseNotionRows } = require('../src/adapters/notion');
const { sanitizeMessage } = require('../src/errors');
const { createService, normalizeConfig } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');
const actions = require('../src/actions');

const HELPERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function loadHelpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

test('src/index.js: scheduledScan & onIssueUpdated invoke service methods properly without TypeError', async () => {
  // Verify index exports all expected Forge handlers without throwing on module load
  const idx = require('../src/index');
  for (const name of ['handler', 'listDrift', 'explainDrift', 'traceIssue', 'linkRequirement', 'createFixTask', 'scheduledScan', 'onIssueUpdated']) {
    assert.ok(name in idx, `missing export ${name}`);
  }
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  assert.match(src, /\(svc\)\s*=>\s*svc\(\)\.runScheduledScans\(\)/);
  assert.match(src, /\(svc\)\s*=>\s*svc\(\)\.handleIssueUpdatedEvent\(event\)/);
});

test('loadRequirements: source failure does not overwrite healthy reqcache and runScan skips resolve', async () => {
  const kvs = createMemoryKvs();
  let confluenceShouldFail = false;
  const confluence = {
    fetchRequirementsFromPage: async (id, opts) => {
      assert.equal(typeof opts?.asApp, 'boolean');
      if (confluenceShouldFail) throw new Error('Confluence 503');
      return [
        {
          id: 'REQ-C01',
          title: 'Valid Req',
          pack: 'core',
          version: 1,
          status: 'active',
          source: 'confluence',
          fields: { price: 100 },
          acceptance: ['ok'],
        },
      ];
    },
  };
  const jira = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    searchProjectIssues: async () => [
      {
        key: 'DL-1',
        summary: 'Work 1',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        statusChangedAt: '2026-12-01T00:00:00Z',
        requirementId: 'REQ-C01',
        snapshot: { requirementVersion: 1, fields: { price: 200 }, acceptanceHash: 'abc', capturedAt: '2026-12-01T00:00:00Z' },
        labels: [],
      },
    ],
  };
  const svc = createService({ kvs, jira, confluence, clock: () => '2026-12-07T10:00:00Z' });
  await svc.saveConfig({ projectKey: 'DL', confluencePageIds: ['12345'], packs: ['campaign'] });
  const first = await svc.runScan({ projectKey: 'DL' });
  assert.ok(first.findings.length >= 1);

  confluenceShouldFail = true;
  const second = await svc.runScan({ projectKey: 'DL' });
  assert.ok(second.warnings.some((w) => w.includes('Confluence page 12345')));
  // Healthy finding must NOT be resolved while source failed
  assert.equal(second.findings.length, first.findings.length);
  // Healthy reqcache must survive transient failure
  const cached = await svc.store.getReqCache('DL');
  assert.equal(cached.requirements.length, 1);
  assert.equal(cached.requirements[0].id, 'REQ-C01');
});

test('handleIssueUpdatedEvent: ignores internal demo/fix labels and enforces 60s project cooldown', async () => {
  const kvs = createMemoryKvs();
  let scans = 0;
  let now = 1000000;
  const jira = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    searchProjectIssues: async () => {
      scans += 1;
      return [];
    },
  };
  const svc = createService({ kvs, jira, confluence: { fetchRequirementsFromPage: async () => [] }, nowMs: () => now });
  await svc.saveConfig({ projectKey: 'DL', confluencePageIds: ['111'], packs: ['campaign'], autoScan: true });

  const ignoredFix = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-9', fields: { labels: ['drift-ledger-fix'] } } });
  assert.equal(ignoredFix.skipped, true);
  assert.equal(scans, 0);

  const ignoredDemo = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-1', fields: { labels: ['drift-ledger-demo'] } } });
  assert.equal(ignoredDemo.skipped, true);
  assert.equal(scans, 0);

  const first = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-2', fields: { labels: [] } } });
  assert.equal(first.ok, true);
  assert.equal(scans, 1);

  now += 10000; // within 60s cooldown
  const throttled = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-3', fields: { labels: [] } } });
  assert.equal(throttled.skipped, true);
  assert.match(throttled.reason, /cooldown/);
  assert.equal(scans, 1);

  now += 65000; // cooldown elapsed
  const after = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-3', fields: { labels: [] } } });
  assert.equal(after.ok, true);
  assert.equal(scans, 2);
});

test('RBAC & confirmation gates: read-only user cannot saveConfig/acknowledge/clearProjectData; loadDemo requires CONFIRM', async () => {
  const kvs = createMemoryKvs();
  const jira = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => false,
    canEditIssues: async () => false,
  };
  const svc = createService({ kvs, jira });
  await assert.rejects(() => svc.saveConfig({ projectKey: 'DL', packs: ['campaign'] }), /project administrators/);
  await assert.rejects(() => svc.acknowledgeFinding({ projectKey: 'DL', findingId: 'F-abcdef123456' }), /Edit issues permission/);
  await assert.rejects(() => svc.clearProjectData({ projectKey: 'DL', confirm: 'DELETE DL' }), /project administrators/);
  await assert.rejects(() => svc.loadDemo({ projectKey: 'DL', dryRun: false, confirm: 'CONFIRM' }), /project administrators/);

  // Admin can clear all project data including config, and hits CONFIRM gate
  const adminSvc = createService({
    kvs,
    jira: { canBrowseProject: async () => true, canAdministerProject: async () => true },
  });
  await assert.rejects(() => adminSvc.loadDemo({ projectKey: 'DL', dryRun: false, confirm: 'NOPE' }), /Type CONFIRM/);
  await adminSvc.saveConfig({ projectKey: 'DL', confluencePageIds: ['123'], packs: ['campaign'] });
  assert.ok(kvs.map.has('config:DL'));
  const cleared = await adminSvc.clearProjectData({ projectKey: 'DL', confirm: 'DELETE DL' });
  assert.equal(cleared.ok, true);
  assert.equal(kvs.map.has('config:DL'), false);
});

test('Security hardening: CSV formula injection, prototype keys, decodeEntities bounds, secret masking', async () => {
  const { formatAuditCsv, formatAuditMarkdown } = await loadHelpers();
  const csv = formatAuditCsv([
    {
      id: 'F-1',
      severity: 'high',
      status: 'open',
      pack: 'core',
      ruleId: '@BAD_RULE',
      requirementId: '+REQ-1',
      workItemKey: '-DL-1',
      title: '=HYPERLINK("https://evil.test","click")',
      evidence: [{ field: 'price', actual: '100', expected: '200' }],
    },
  ]);
  assert.ok(csv.includes("\"'=HYPERLINK"), csv);
  assert.ok(csv.includes("'@BAD_RULE") && csv.includes("'+REQ-1") && csv.includes("'-DL-1"), csv);

  const md = formatAuditMarkdown({
    projectKey: 'DL',
    score: { value: 79, label: 'Watch' },
    lastScanAt: '2026-12-07T00:00:00Z',
    findings: [{ id: 'F-1', severity: 'high', status: 'open', pack: 'core', title: 'Line1\nLine2 | [bad](x)', evidence: [] }],
  });
  assert.ok(md.includes('\\[bad\\]'), md);

  assert.throws(() => normalizeConfig({ packs: ['campaign'], watchedFields: ['constructor'] }), /Invalid custom watched field/);
  assert.equal(decodeEntities('&#9999999; &#xFFFFFF; &amp;'), '&#9999999; &#xFFFFFF; &');
  const reqs = rowsToRequirements(['REQ-ID', 'Constructor', 'Price'], [['REQ-1', 'evil', '100']], { source: 'confluence' });
  assert.equal(reqs[0].fields.constructor, Object); // prototype untouched
  assert.equal(reqs[0].fields.price, 100);

  assert.equal(sanitizeMessage('prefix_ntn_secret123456'), 'prefix_***');
  assert.equal(sanitizeMessage('Authorization: Basic dXNlcjpwYXNz'), 'Authorization: ***');
});

test('Engine accuracy: R1 detects post-update Done, watchedFields works across trace/listDrift/ownerField & IDs stay stable', async () => {
  // 1. R1 when item started at v1 (capturedAt Nov 1), req changed Nov 15, item marked Done Nov 20
  const reqV2 = {
    id: 'req-n01',
    title: 'Launch',
    pack: 'campaign',
    version: 2,
    status: 'active',
    source: 'notion',
    url: 'https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614',
    updatedAt: '2026-11-15T10:00:00.000Z',
    fields: { discountPct: 25, budgetCap: 50000, skuList: ['B', 'A'], owner: 'Alice' },
  };
  const doneItem = {
    key: 'DL-14',
    summary: 'Hero banner',
    status: 'Done',
    statusCategory: 'done',
    statusChangedAt: '2026-11-20T10:00:00.000Z',
    assignee: 'Bob',
    requirementId: 'REQ-N01',
    snapshot: { requirementVersion: 1, fields: { discountPct: 25, budgetCap: 30000, skuList: ['A', 'B'], owner: 'Alice' }, capturedAt: '2026-11-01T10:00:00.000Z' },
    labels: ['creative'],
  };
  const scan1 = engine.scan({ requirements: [reqV2], workItems: [doneItem], packs: ['campaign'], watchedFields: ['BudgetCap', 'owner'], now: '2026-12-01T00:00:00Z' });
  assert.ok(scan1.findings.some((f) => f.ruleId === 'REQ_CHANGED_AFTER_START' && f.severity === 'high'), 'R1 catches Done after update');
  const budgetFinding = scan1.findings.find((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence[0].field === 'budgetCap');
  assert.equal(budgetFinding.severity, 'high', 'case-insensitive watchedField raises HIGH');
  const ownerFinding = scan1.findings.find((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence[0].field === 'assignee');
  assert.equal(ownerFinding.severity, 'high', 'watched ownerField elevates assignee mismatch');
  // Uppercase reqId normalization preserves Notion URL
  assert.equal(budgetFinding.evidence[0].url, 'https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614');

  // 2. normalizeValue array/date/percentage edge cases & ID stability
  assert.equal(valuesEqual(['a|b', 'c'], ['a', 'b|c']), false);
  assert.equal(valuesEqual(['a', 'b'], 'a|b'), false);
  assert.equal(valuesEqual('2026-12-01', '2026-12-01T00:00:00.000Z'), true);
  assert.equal(valuesEqual('20.0%', 20), true);
  assert.notEqual(normalizeValue(['a', 'b']), normalizeValue('a|b'));

  // 3. watchedFields propagates to getIssueTrace & listDrift preview
  const kvs = createMemoryKvs();
  const jira = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    getWorkItem: async () => doneItem,
    searchProjectIssues: async () => [doneItem],
  };
  const svc = createService({
    kvs,
    jira,
    notion: { fetchNotionRequirementsWithMeta: async () => ({ requirements: [reqV2], hasMore: false, warnings: [] }) },
    confluence: { fetchRequirementsFromPage: async () => [] },
    clock: () => '2026-12-01T00:00:00Z',
  });
  await svc.store.setSecret('notion:token', 'ntn_test_token_12345678');
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: '42ed941b6cd7815bbb80c8b92f4e3ef2', packs: ['campaign'], watchedFields: ['budgetCap'] });
  const traced = await svc.getIssueTrace({ issueKey: 'DL-14' });
  assert.ok(traced.findings.some((f) => f.evidence[0]?.field === 'budgetCap' && f.severity === 'high'));
  const listed = await svc.listDrift({ projectKey: 'DL', severity: 'high' });
  assert.ok(listed.findings.some((f) => f.evidence[0]?.field === 'budgetCap' && f.severity === 'high'));

  // 4. Ledger severity evolution keeps acknowledged state
  const opened = engine.applyScan([], [{ id: 'F-111111111111', ruleId: 'R1', severity: 'medium', title: 'Old', evidence: [] }], { now: 't1' });
  const acked = [...opened, ...engine.acknowledge(opened, 'F-111111111111', { by: 'u1', note: 'noted', now: 't2' })];
  const escalated = [...acked, ...engine.applyScan(acked, [{ id: 'F-111111111111', ruleId: 'R1', severity: 'high', title: 'Now High', evidence: [] }], { now: 't3' })];
  const replayed = engine.replay(escalated).get('F-111111111111');
  assert.equal(replayed.status, 'acknowledged');
  assert.equal(replayed.finding.severity, 'high');
  assert.equal(replayed.finding.title, 'Now High');
});

test('getRequirementHistory: ignores array order / cosmetic diffs and sorts by lastObservedAt descending', async () => {
  const kvs = createMemoryKvs();
  const svc = createService({ kvs, jira: { canBrowseProject: async () => true } });
  await svc.store.setReqHistIndex('DL', { v: 2, scan: 2, seen: { 'REQ-OLD': 1, 'REQ-NEW': 2 } });
  await svc.store.setReqHistory('DL', 'REQ-OLD', {
    reqId: 'REQ-OLD',
    versions: [
      { version: 1, fields: { skuList: ['A', 'B'] }, acceptance: ['One'], status: 'active', observedAt: '2026-12-01T00:00:00Z' },
      { version: 2, fields: { skuList: ['B', 'A'] }, acceptance: ['One'], status: 'active', observedAt: '2026-12-02T00:00:00Z' },
      { version: 3, fields: { skuList: ['B', 'A'] }, acceptance: ['One'], status: 'active', observedAt: '2026-12-03T00:00:00Z' },
    ],
  });
  await svc.store.setReqHistory('DL', 'REQ-NEW', {
    reqId: 'REQ-NEW',
    versions: [
      { version: 1, fields: { discountPct: 20 }, acceptance: ['Old line'], status: 'active', observedAt: '2026-12-05T00:00:00Z' },
      { version: 2, fields: { discountPct: 25 }, acceptance: ['Updated line'], status: 'active', observedAt: '2026-12-07T00:00:00Z' },
    ],
  });
  const res = await svc.getRequirementHistory({ projectKey: 'DL' });
  assert.equal(res.items[0].reqId, 'REQ-NEW', 'most recently updated requirement comes first regardless of version number');
  assert.equal(res.items[0].versions[0].changes.find((c) => c.field === 'acceptance').to, 'Updated line');
  assert.equal(res.items[1].versions[0].changes.length, 0, 'reordered skuList produces no false diff');
});

test('Frontend filterFindings, formatFieldName, Notion formula date & Rovo runtime context', async () => {
  const { filterFindings, formatFieldName, computeFallbackScore } = await loadHelpers();
  assert.equal(formatFieldName('discountPct'), 'Discount (%)');
  assert.equal(formatFieldName('budget_cap'), 'Budget cap');
  const list = [
    { id: 'F-1', severity: 'high', status: 'open', pack: 'campaign', requirementId: 'REQ-N01', workItemKey: 'DL-14', title: 'Banner', evidence: [{ field: 'discountPct', actual: 20, expected: 25 }] },
    { id: 'F-2', severity: 'low', status: 'acknowledged', pack: 'core', requirementId: 'REQ-C01', workItemKey: 'DL-2', title: 'Copy', evidence: [] },
  ];
  assert.equal(filterFindings(list, { severity: 'high', query: 'dl-14' }).length, 1);
  assert.equal(filterFindings(list, { requirementId: 'req-c01' }).length, 1);

  // Backend vs frontend Drift Score parity including 1-low cap (99)
  for (const mix of [
    [],
    [{ severity: 'low', status: 'open' }],
    [{ severity: 'high', status: 'open' }],
    [{ severity: 'high', status: 'acknowledged' }, { severity: 'medium', status: 'open' }],
  ]) {
    assert.equal(computeFallbackScore(mix).value, scoreFindings(mix).value);
  }

  // Notion formula date extracts .start cleanly instead of [object Object]
  const parsed = parseNotionRows([
    {
      id: '11111111-1111-1111-1111-111111111111',
      properties: {
        'REQ-ID': { type: 'title', title: [{ plain_text: 'REQ-N99' }] },
        launchDate: { type: 'formula', formula: { type: 'date', date: { start: '2026-12-12' } } },
      },
    },
  ]);
  assert.equal(parsed[0].fields.launchDate, '2026-12-12');

  // Rovo action reads runtimeContext.accountId fallback
  let capturedBy = null;
  actions.setServiceFactory(() => ({
    acknowledgeFinding: async () => ({ ok: true }),
    createFixTask: async (_args, opts) => {
      capturedBy = opts.by;
      return { issueKey: 'DL-77' };
    },
  }));
  const r = await actions.createFixTask({ projectKey: 'DL', findingId: 'F-abcdef123456', confirmed: true }, { accountId: 'acc-runtime-1' });
  assert.equal(r.issueKey, 'DL-77');
  assert.equal(capturedBy, 'acc-runtime-1');
  actions.setServiceFactory(null);
});

test('Paired boundary regression: 0% cosmetic false positives & 100% real drift detection + proofChain + Executive Summary', async () => {
  const baselineReq = {
    id: 'REQ-C10',
    title: 'Winter Serum Launch',
    pack: 'campaign',
    version: 1,
    updatedAt: '2026-12-01T10:00:00Z',
    status: 'active',
    source: 'notion',
    fields: { discountPct: '20%', offerPrice: 1280, launchDate: '2026-12-12T00:00:00.000Z', skuList: ['SKU-A', 'SKU-B'] },
    acceptance: ['Hero shows 20% off', 'Claim approved'],
  };
  const baseSnap = {
    requirementVersion: 1,
    fields: { discountPct: '20%', offerPrice: 1280, launchDate: '2026-12-12', skuList: ['SKU-A', 'SKU-B'] },
    acceptanceHash: engine.model.hashAcceptance(['Hero shows 20% off', 'Claim approved']),
    capturedAt: '2026-12-02T09:00:00Z',
  };
  const workItem = {
    key: 'DL-20',
    summary: 'Hero Banner Creative',
    status: 'Done',
    statusCategory: 'done',
    statusChangedAt: '2026-12-03T12:00:00Z',
    requirementId: 'REQ-C10',
    snapshot: baseSnap,
    labels: [],
  };

  // Condition A: cosmetic formatting changes only (spacing, array order, ISO midnight, percentage trailing zeros)
  const cosmeticReq = {
    ...baselineReq,
    fields: { discountPct: ' 20.0 % ', offerPrice: 1280, launchDate: '2026-12-12', skuList: ['SKU-B', 'SKU-A'] },
    acceptance: ['  Claim   approved ', 'hero shows 20% off'],
  };
  const cleanScan = engine.scan({ requirements: [cosmeticReq], workItems: [workItem], packs: ['campaign'], now: '2026-12-11T00:00:00Z' });
  assert.equal(cleanScan.findings.length, 0, 'cosmetic differences must produce 0 false positives');

  // Condition B: real substantive change on discountPct (20% -> 25%)
  const driftedReq = {
    ...cosmeticReq,
    version: 2,
    updatedAt: '2026-12-05T18:00:00Z',
    fields: { ...cosmeticReq.fields, discountPct: '25%' },
  };
  const driftScan = engine.scan({ requirements: [driftedReq], workItems: [workItem], packs: ['campaign'], now: '2026-12-11T00:00:00Z' });
  assert.ok(driftScan.findings.some((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.severity === 'high'));
  assert.ok(driftScan.findings.some((f) => f.ruleId === 'CAMPAIGN_CREATIVE_STALE'));
  assert.ok(driftScan.findings.some((f) => f.ruleId === 'REQ_CHANGED_AFTER_START'));

  // proofChain deterministic structure check
  const sampleFinding = driftScan.findings.find((f) => f.ruleId === 'KEY_FIELD_MISMATCH');
  const chain = engine.proofChain(sampleFinding);
  assert.equal(chain.proofMode, 'deterministic');
  assert.equal(chain.ruleId, 'KEY_FIELD_MISMATCH');
  assert.equal(chain.facts[0].builtAgainst, '20%');
  assert.equal(chain.facts[0].nowRequired, '25%');

  // Executive Summary in formatAuditMarkdown
  const { formatAuditMarkdown } = await loadHelpers();
  const md = formatAuditMarkdown({
    projectKey: 'DL',
    score: { value: 64, label: 'Watch' },
    lastScanAt: '2026-12-11T04:00:00Z',
    findings: driftScan.findings,
  });
  assert.ok(md.includes('## Executive Summary'), md);
  assert.ok(md.includes('**Top priorities:**'), md);
  assert.ok(md.includes('DL-20 ↔ REQ-C10'), md);
});

test('Scale benchmark: 100 requirements x 200 work items across all 4 packs completes under 500ms', () => {
  const packList = ['campaign', 'mold-eco', 'print-proof', 'insurance'];
  const requirements = Array.from({ length: 100 }, (_, i) => {
    const pack = packList[i % packList.length];
    return {
      id: `REQ-S${i + 1}`,
      title: `Requirement ${i + 1}`,
      pack,
      version: 2,
      updatedAt: '2026-12-06T12:00:00Z',
      status: 'active',
      source: 'notion',
      fields: { discountPct: 25, drawingRev: 'Rev D', approvedProofVersion: 'v4', termsVersion: '2026.2', effectiveDate: '2026-12-01' },
      acceptance: [`Criterion ${i + 1}`],
    };
  });
  const workItems = Array.from({ length: 200 }, (_, j) => {
    const reqIdx = j % 100;
    return {
      key: `DL-${j + 1}`,
      summary: `Banner & Machining task ${j + 1}`,
      status: j % 2 === 0 ? 'Done' : 'In Progress',
      statusCategory: j % 2 === 0 ? 'done' : 'indeterminate',
      statusChangedAt: '2026-12-05T10:00:00Z',
      requirementId: `REQ-S${reqIdx + 1}`,
      snapshot: {
        requirementVersion: 1,
        fields: { discountPct: 20, drawingRev: 'Rev C', approvedProofVersion: 'v3', termsVersion: '2026.1' },
        acceptanceHash: engine.model.hashAcceptance([`Criterion ${reqIdx + 1}`]),
        capturedAt: '2026-12-04T10:00:00Z',
      },
      labels: [],
    };
  });

  const t0 = performance.now();
  const out = engine.scan({ requirements, workItems, packs: packList, now: '2026-12-11T00:00:00Z' });
  const elapsedMs = performance.now() - t0;
  console.log(`SCALE_BENCHMARK: 100_reqs_200_items_ms=${elapsedMs.toFixed(2)}, findings=${out.findings.length}`);
  assert.ok(out.findings.length > 0);
  assert.ok(elapsedMs < 500, `Expected scan under 500ms, got ${elapsedMs.toFixed(2)}ms`);
});

test('v3.0 engine rules & packs: watchedFields case-insensitivity, future mold ECO, print proof placeholders, zero values & insurance history', () => {
  // 1. watchedFields case-insensitivity (budgetcap matches budgetCap; Date normalization)
  const watchedScan = engine.scan({
    requirements: [
      { id: 'REQ-W1', pack: 'campaign', version: 2, status: 'active', updatedAt: '2026-12-06T00:00:00Z', fields: { budgetCap: 9000, launchDate: '2026-12-12T00:00:00+08:00' } },
    ],
    workItems: [
      { key: 'DL-W1', statusCategory: 'indeterminate', statusChangedAt: '2026-12-01T00:00:00Z', requirementId: 'REQ-W1', snapshot: { requirementVersion: 1, fields: { budgetCap: 10000, launchDate: '2026-12-12' }, capturedAt: '2026-12-01T00:00:00Z' } },
    ],
    packs: ['campaign'],
    watchedFields: ['BUDGETCAP'],
    now: '2026-12-11T00:00:00Z',
  });
  const watchedKfm = watchedScan.findings.find((f) => f.ruleId === 'KEY_FIELD_MISMATCH');
  assert.ok(watchedKfm && watchedKfm.severity === 'high' && watchedKfm.watched === true, 'case-insensitive watchedField raises high finding');
  assert.equal(
    watchedScan.findings.some((f) => f.evidence.some((e) => e.field === 'launchDate')),
    false,
    'same calendar day with +08:00 timezone matches without false positive',
  );

  // 2. mold-eco future revEffectiveDate suppresses drift; invalid date does not; deprecated done is high
  const futureMold = engine.scan({
    requirements: [{ id: 'REQ-M1', pack: 'mold-eco', version: 2, status: 'active', updatedAt: '2026-12-05T00:00:00Z', fields: { drawingRev: 'Rev E', revEffectiveDate: '2026-12-20' } }],
    workItems: [{ key: 'DL-M1', summary: 'CNC cavity', statusCategory: 'indeterminate', statusChangedAt: '2026-12-01T00:00:00Z', requirementId: 'REQ-M1', snapshot: { requirementVersion: 1, fields: { drawingRev: 'Rev D' }, capturedAt: '2026-12-01T00:00:00Z' } }],
    packs: ['mold-eco'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.equal(futureMold.findings.length, 0, 'future ECO revision should suppress drift until effective date');

  const deprecatedMold = engine.scan({
    requirements: [{ id: 'REQ-M2', pack: 'mold-eco', version: 1, status: 'deprecated', fields: { drawingRev: 'Rev D' } }],
    workItems: [{ key: 'DL-M2', summary: 'Cavity done', statusCategory: 'done', requirementId: 'REQ-M2', snapshot: { requirementVersion: 1, fields: { drawingRev: 'Rev D' } } }],
    packs: ['mold-eco'],
    now: '2026-12-10T00:00:00Z',
  });
  const deprFinding = deprecatedMold.findings.find((f) => f.ruleId === 'DONE_BUT_DEPRECATED');
  assert.ok(deprFinding && deprFinding.severity === 'high', 'mold-eco DONE_BUT_DEPRECATED escalates to high');

  // 3. print-proof flags missing or TBD proof in production while preserving 0 numeric values
  const tbdPrint = engine.scan({
    requirements: [{ id: 'REQ-P1', pack: 'print-proof', version: 1, status: 'active', fields: { approvedProofVersion: 'v4', quantity: 0 } }],
    workItems: [
      { key: 'DL-P1', summary: 'Plate production run', statusCategory: 'indeterminate', requirementId: 'REQ-P1', snapshot: { requirementVersion: 1, fields: { approvedProofVersion: 'TBD', quantity: 100 } } },
    ],
    packs: ['print-proof'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.ok(tbdPrint.findings.some((f) => f.ruleId === 'UNAPPROVED_PROOF_IN_PRODUCTION'), 'TBD proof in production flagged');
  const qtyMismatch = tbdPrint.findings.find(
    (f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence.some((e) => e.field === 'quantity'),
  );
  assert.ok(qtyMismatch && qtyMismatch.evidence[0].expected === 0, 'numeric 0 quantity not skipped as unset');

  // 4. insurance historical done issue before effectiveDate is suppressed; in-progress uses now; expired policy flagged
  const historicalIns = engine.scan({
    requirements: [{ id: 'REQ-I1', pack: 'insurance', version: 2, status: 'active', updatedAt: '2026-12-06T00:00:00Z', fields: { termsVersion: '2027.1', effectiveDate: '2027-01-01' } }],
    workItems: [{ key: 'DL-I1', summary: 'Policy quote Q4', statusCategory: 'done', dueDate: '2026-12-15', statusChangedAt: '2026-12-01T00:00:00Z', requirementId: 'REQ-I1', snapshot: { requirementVersion: 1, fields: { termsVersion: '2026.2' }, capturedAt: '2026-12-01T00:00:00Z' } }],
    packs: ['insurance'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.equal(historicalIns.findings.length, 0, 'completed historical policy before new effectiveDate stays clean');

  const expiredIns = engine.scan({
    requirements: [{ id: 'REQ-I2', pack: 'insurance', version: 1, status: 'active', fields: { termsVersion: '2026.1', effectiveDate: '2026-01-01', expiryDate: '2026-11-30' } }],
    workItems: [{ key: 'DL-I2', summary: 'Active broker policy', statusCategory: 'indeterminate', requirementId: 'REQ-I2', snapshot: { requirementVersion: 1, fields: { termsVersion: '2026.1' } } }],
    packs: ['insurance'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.ok(expiredIns.findings.some((f) => f.ruleId === 'TERMS_NOT_EFFECTIVE'), 'expired policy terms flagged for in-progress work');
});

test('v3.0 history, storage cap with Notion URL preservation, fresh read, RBAC fail-closed & MCP/asApp isolation', async () => {
  const { observeVersion, withObservedVersion } = require('../src/engine/history');
  const { createStore, createMemoKvs } = require('../src/storage');

  // History tracks title, fieldMeta, and stays within 180 KiB
  const bigStr = 'x'.repeat(20000);
  let hist = observeVersion(null, { id: 'REQ-H1', title: 'Initial Title', status: 'active', fields: { offerPrice: 100, notes: bigStr }, acceptance: ['a'], lastEditedTime: '2026-12-01T00:00:00Z', lastEditedBy: 'u1' }, '2026-12-01T00:01:00Z').history;
  for (let i = 2; i <= 15; i++) {
    hist = observeVersion(hist, { id: 'REQ-H1', title: `Title v${i}`, status: 'active', fields: { offerPrice: 100 + i, notes: `${i}-${bigStr}` }, acceptance: ['a'], lastEditedTime: `2026-12-0${Math.min(i, 9)}T00:00:00Z`, lastEditedBy: `u${i}` }, '2026-12-10T00:00:00Z').history;
  }
  assert.ok(Buffer.byteLength(JSON.stringify(hist), 'utf8') <= 180 * 1024, 'reqhist respects 180 KiB cap');
  const hydrated = withObservedVersion({ id: 'REQ-H1', fields: { offerPrice: 115 } }, hist);
  assert.ok(hydrated.fieldMeta && hydrated.fieldMeta.offerPrice && hydrated.fieldMeta.offerPrice.by === 'u15');

  // Storage appendLedger > 1150B preserves Notion url & readLedger fresh bypasses memo
  const rawBacking = createMemoryKvs();
  const memoBacking = createMemoKvs(rawBacking);
  const store = createStore(memoBacking);
  const notionUrl = 'https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614';
  const bigFinding = {
    id: 'F-bigurl123456',
    ruleId: 'CAMPAIGN_CREATIVE_STALE',
    severity: 'high',
    requirementId: 'REQ-N01',
    workItemKey: 'DL-14',
    title: 'T'.repeat(300),
    evidence: [
      { field: 'claimCopy', expected: 'A'.repeat(400), actual: 'B'.repeat(400), source: 'notion', url: notionUrl, changedAt: '2026-12-07T00:00:00Z', changedBy: 'Mei' },
      { field: 'offerPrice', expected: 1200, actual: 1280, source: 'notion', url: notionUrl },
    ],
  };
  await store.appendLedger('DL', [{ seq: 1, at: '2026-12-07T00:00:00Z', type: 'FINDING_OPENED', findingId: bigFinding.id, finding: bigFinding }]);
  await store.readLedger('DL'); // warm memo
  await rawBacking.set('ledger:DL', [{ seq: 1, at: '2026-12-07T00:00:00Z', type: 'FINDING_OPENED', findingId: bigFinding.id, finding: { ...bigFinding, note: 'external update' } }]);
  const freshEntries = await store.readLedger('DL', { fresh: true });
  assert.equal(freshEntries[0].finding.note, 'external update');
  assert.ok(freshEntries[0].finding.evidence.some((e) => e.url === notionUrl && e.source === 'notion'), 'compacted ledger entry preserves Notion url & source');

  // Service: autoScan default false, changelog filtering, createFixTask idempotency & linkWarning, and MCP trace trimming
  const kvs = createMemoryKvs();
  let scanQueries = 0;
  let createCalls = 0;
  const jira = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    canEditIssues: async () => true,
    canCreateIssues: async () => true,
    searchProjectIssues: async () => {
      scanQueries += 1;
      return [];
    },
    getWorkItem: async (key) => ({
      key,
      summary: 'Hero Banner',
      status: 'Done',
      statusCategory: 'done',
      requirementId: 'REQ-N01',
      snapshot: { requirementVersion: 1, fields: { offerPrice: 1280 }, capturedAt: '2026-12-01T00:00:00Z' },
      labels: [],
    }),
    createIssue: async () => {
      createCalls += 1;
      return `DL-${80 + createCalls}`;
    },
    linkIssues: async () => {
      throw new Error('Link type unavailable');
    },
  };
  const svc = createService({
    kvs,
    jira,
    confluence: {
      fetchRequirementsFromPage: async () => [
        { id: 'REQ-N01', title: '12.12 Campaign', pack: 'campaign', version: 2, status: 'active', source: 'notion', url: notionUrl, updatedAt: '2026-12-06T00:00:00Z', fields: { offerPrice: 1200 }, acceptance: ['ok'], history: [{ version: 1, at: 't1', fields: {} }, { version: 2, at: 't2', fields: {} }, { version: 3, at: 't3', fields: {} }, { version: 4, at: 't4', fields: {} }] },
      ],
    },
    clock: () => '2026-12-10T00:00:00Z',
  });
  await svc.saveConfig({ projectKey: 'DL', confluencePageIds: ['111'], packs: ['campaign'] });
  const ovDefault = await svc.getOverview({ projectKey: 'DL' });
  assert.equal(ovDefault.config.autoScan, false, 'autoScan defaults to false');
  const skippedWhenOff = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-14', fields: { labels: [] } } });
  assert.equal(skippedWhenOff.skipped, true, 'autoScan off prevents background event scan');

  // Enable autoScan and verify changelog filter ignores unrelated comment edit
  await svc.saveConfig({ projectKey: 'DL', confluencePageIds: ['111'], packs: ['campaign'], autoScan: true });
  const commentOnly = await svc.handleIssueUpdatedEvent({ issue: { key: 'DL-14', fields: { labels: [] } }, changelog: { items: [{ field: 'comment', fieldId: 'comment' }] } });
  assert.equal(commentOnly.skipped, true);
  assert.equal(scanQueries, 0);

  // traceIssue MCP trims timings & history to <= 3 while embedding proofChain/suggestedFix
  actions.setServiceFactory(() => svc);
  try {
    const mcpTrace = await actions.traceIssue({ context: { jira: { issueKey: 'dl-14' } } });
    assert.equal(mcpTrace.timings, undefined);
    assert.ok(Array.isArray(mcpTrace.requirement.history) && mcpTrace.requirement.history.length <= 3);
    assert.ok(mcpTrace.findings.length >= 1 && mcpTrace.findings[0].proofChain && mcpTrace.findings[0].suggestedFix);

    // createFixTask post-acknowledge idempotency + graceful linkWarning
    const fid = mcpTrace.findings[0].id;
    const fix1 = await svc.createFixTask({ projectKey: 'DL', findingId: fid, workItemKey: 'DL-14' }, { by: 'u1' });
    assert.equal(fix1.issueKey, 'DL-81');
    assert.match(fix1.linkWarning, /Relates link to DL-14 failed/i);
    const fix2 = await svc.createFixTask({ projectKey: 'DL', findingId: fid, workItemKey: 'DL-14' }, { by: 'u1' });
    assert.equal(fix2.issueKey, 'DL-81');
    assert.equal(fix2.alreadyExisted, true);
    assert.equal(createCalls, 1, 'second createFixTask must not create duplicate Jira issue');

    // listDrift pagination (limit / offset)
    const pageRes = await actions.listDrift({ context: { jira: { projectKey: 'DL' } }, limit: 1, offset: 0 });
    assert.equal(pageRes.findings.length, 1);
    assert.ok(pageRes.total >= 1 && pageRes.count === 1 && pageRes.limit === 1 && pageRes.offset === 0);
  } finally {
    actions.setServiceFactory(null);
  }
});

test('v3.0.1 hardening: pack edge cases, allowlist, multi-source reqhistindex, asApp security skip, token cache & frontend RBAC/TDZ', async () => {
  const notionReal = require('../src/adapters/notion');
  const { createStore, createMemoKvs } = require('../src/storage');

  // 1a. mold-eco invalid revEffectiveDate ('TBD') does NOT suppress drift
  const invalidMold = engine.scan({
    requirements: [{ id: 'REQ-M3', pack: 'mold-eco', version: 2, status: 'active', updatedAt: '2026-12-05T00:00:00Z', fields: { drawingRev: 'Rev E', revEffectiveDate: 'TBD' } }],
    workItems: [{ key: 'DL-M3', summary: 'Cavity', statusCategory: 'indeterminate', statusChangedAt: '2026-12-01T00:00:00Z', requirementId: 'REQ-M3', snapshot: { requirementVersion: 1, fields: { drawingRev: 'Rev D' }, capturedAt: '2026-12-01T00:00:00Z' } }],
    packs: ['mold-eco'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.ok(invalidMold.findings.some((f) => f.ruleId === 'SUPERSEDED_REVISION'), 'invalid revEffectiveDate should not suppress drift');

  // 1b. mold-eco future revEffectiveDate also suppresses custom watchedFields on that requirement
  const futureWatchedMold = engine.scan({
    requirements: [{ id: 'REQ-M4', pack: 'mold-eco', version: 2, status: 'active', updatedAt: '2026-12-05T00:00:00Z', fields: { drawingRev: 'Rev E', revEffectiveDate: '2026-12-20', steelGrade: 'H13' } }],
    workItems: [{ key: 'DL-M4', summary: 'Cavity', statusCategory: 'indeterminate', statusChangedAt: '2026-12-01T00:00:00Z', requirementId: 'REQ-M4', snapshot: { requirementVersion: 1, fields: { drawingRev: 'Rev D', steelGrade: 'P20' }, capturedAt: '2026-12-01T00:00:00Z' } }],
    packs: ['mold-eco'],
    watchedFields: ['steelGrade'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.equal(futureWatchedMold.findings.length, 0, 'future ECO suppresses watchedFields drift until effectiveDate');

  // 2a. insurance premature done work item already using future termsVersion is NOT exempted from R1/R6
  const prematureIns = engine.scan({
    requirements: [{ id: 'REQ-IP', pack: 'insurance', version: 2, status: 'active', updatedAt: '2026-12-05T00:00:00Z', fields: { termsVersion: '2027.1', effectiveDate: '2027-01-01' }, acceptance: ['New clause'] }],
    workItems: [{ key: 'DL-IP', summary: 'Premature policy bind', statusCategory: 'done', dueDate: '2026-12-15', statusChangedAt: '2026-12-01T00:00:00Z', requirementId: 'REQ-IP', snapshot: { requirementVersion: 1, fields: { termsVersion: '2027.1' }, acceptanceHash: engine.model.hashAcceptance(['Old clause']), capturedAt: '2026-12-01T00:00:00Z' } }],
    packs: ['insurance'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.ok(prematureIns.findings.some((f) => f.ruleId === 'TERMS_NOT_EFFECTIVE'), 'premature terms flagged');
  assert.ok(prematureIns.findings.some((f) => f.ruleId === 'REQ_CHANGED_AFTER_START'), 'premature done item not exempted from R1');
  assert.ok(prematureIns.findings.some((f) => f.ruleId === 'ACCEPTANCE_CHANGED'), 'premature done item not exempted from R6');

  // 2b. insurance indeterminate work item on old valid terms before future effectiveDate stays clean of R1
  const validOngoingIns = engine.scan({
    requirements: [{ id: 'REQ-IO', pack: 'insurance', version: 2, status: 'active', updatedAt: '2026-12-05T00:00:00Z', fields: { termsVersion: '2027.1', effectiveDate: '2027-01-01' } }],
    workItems: [{ key: 'DL-IO', summary: 'In progress policy', statusCategory: 'indeterminate', statusChangedAt: '2026-12-01T00:00:00Z', requirementId: 'REQ-IO', snapshot: { requirementVersion: 1, fields: { termsVersion: '2026.2' }, capturedAt: '2026-12-01T00:00:00Z' } }],
    packs: ['insurance'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.equal(validOngoingIns.findings.some((f) => f.ruleId === 'REQ_CHANGED_AFTER_START'), false, 'ongoing item on valid prior terms before effectiveDate stays clean of R1');

  // 2c. insurance expiryDate checked even when effectiveDate is absent
  const expiryOnlyIns = engine.scan({
    requirements: [{ id: 'REQ-IX', pack: 'insurance', version: 1, status: 'active', fields: { termsVersion: '2026.1', expiryDate: '2026-11-30' } }],
    workItems: [{ key: 'DL-IX', summary: 'Policy', statusCategory: 'indeterminate', requirementId: 'REQ-IX', snapshot: { requirementVersion: 1, fields: { termsVersion: '2026.1' } } }],
    packs: ['insurance'],
    now: '2026-12-10T00:00:00Z',
  });
  assert.ok(expiryOnlyIns.findings.some((f) => f.ruleId === 'TERMS_NOT_EFFECTIVE'), 'expiryDate enforced without effectiveDate');

  // 3. createNotionDemoItems obeys allowedProjects (including dryRun: true)
  const kvsAllow = createMemoryKvs();
  const allowReqs = [{ id: 'REQ-N1', title: 'N1', pack: 'campaign', version: 1, status: 'active', source: 'notion', fields: {}, acceptance: [] }];
  const svcAllow = createService({
    kvs: kvsAllow,
    jira: {
      isJiraAdmin: async () => true,
      canBrowseProject: async () => true,
      canAdministerProject: async () => true,
      canEditIssues: async () => true,
      canCreateIssues: async () => true,
      searchProjectIssues: async () => [],
    },
    confluence: { fetchRequirementsFromPage: async () => [] },
    env: { NOTION_TOKEN: 'ntn_allow_test_token_1234567890' },
    notion: {
      ...notionReal,
      fetchNotionRequirements: async () => allowReqs,
      fetchNotionRequirementsWithMeta: async () => ({ requirements: allowReqs, hasMore: false }),
    },
    clock: () => '2026-12-10T00:00:00Z',
  });
  await svcAllow.saveConfig({ projectKey: 'DL', packs: ['campaign'], notionDatabaseId: '12345678901234567890123456789012' });
  await svcAllow.saveAdminPolicy({ allowedProjects: ['OPS'] });
  await assert.rejects(
    () => svcAllow.createNotionDemoItems({ projectKey: 'DL', dryRun: true }),
    (err) => err && err.code === 'FORBIDDEN',
  );

  // 4. Multi-source loadRequirements preserves reqhistindex + asApp securitySkippedCount disables resolve
  const kvsMulti = createMemoryKvs();
  let skipSec = false;
  let returnActiveReq = true;
  const jiraMulti = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    canEditIssues: async () => true,
    canCreateIssues: async () => true,
    searchProjectIssues: async () => {
      const items = returnActiveReq
        ? [
            {
              key: 'DL-99',
              summary: 'Orphan or linked',
              status: 'Done',
              statusCategory: 'done',
              requirementId: 'REQ-C-101',
              snapshot: { requirementVersion: 1, fields: { color: 'blue' }, capturedAt: '2026-12-01T00:00:00Z' },
              labels: [],
            },
          ]
        : [];
      if (skipSec) Object.defineProperty(items, 'securitySkippedCount', { value: 2, enumerable: false });
      return items;
    },
  };
  const multiNotionReqs = [
    { id: 'REQ-N1', title: 'Notion 1', pack: 'campaign', version: 1, status: 'active', source: 'notion', fields: { discountPct: 20 }, acceptance: ['A'], lastEditedTime: '2026-12-05T00:00:00Z', lastEditedBy: 'Mei' },
  ];
  const svcMulti = createService({
    kvs: kvsMulti,
    jira: jiraMulti,
    confluence: {
      fetchRequirementsFromPage: async (pageId) =>
        returnActiveReq
          ? [{ id: `REQ-C-${pageId}`, title: `Conf ${pageId}`, pack: 'core', version: 1, status: 'active', source: 'confluence', fields: { color: 'red' }, acceptance: [] }]
          : [],
    },
    env: { NOTION_TOKEN: 'ntn_multi_token_1234567890' },
    notion: {
      ...notionReal,
      fetchNotionRequirements: async () => multiNotionReqs,
      fetchNotionRequirementsWithMeta: async () => ({ requirements: multiNotionReqs, hasMore: false }),
    },
    clock: () => '2026-12-10T00:00:00Z',
  });
  await svcMulti.saveConfig({ projectKey: 'DL', confluencePageIds: ['101', '102'], notionDatabaseId: '12345678901234567890123456789012', packs: ['campaign'] });
  const s1 = await svcMulti.runScan({ projectKey: 'DL' });
  assert.ok(s1.findings.length >= 1, 'initial scan opens finding');
  const histAfter = await svcMulti.getRequirementHistory({ projectKey: 'DL' });
  assert.ok(histAfter.items.some((h) => h.reqId === 'REQ-N1'), 'Notion history survives concurrent Confluence pages without clobbering reqhistindex');

  // Simulate background scan skipping restricted issues -> existing finding must NOT be resolved
  skipSec = true;
  returnActiveReq = false;
  const bgScan = await svcMulti.runScan({ projectKey: 'DL' }, { background: true });
  assert.ok(bgScan.warnings.some((w) => /security/i.test(w)), 'security skipped warning emitted');
  const ovAfterBg = await svcMulti.getOverview({ projectKey: 'DL' });
  assert.ok(ovAfterBg.findings.length >= 1, 'security-skipped background scan must keep existing open findings');

  // 5. getAutoScanCooldown({ fresh: true }) bypasses memo cache
  const rawBacking = createMemoryKvs();
  const memoBacking = createMemoKvs(rawBacking);
  const store = createStore(memoBacking);
  await store.setAutoScanCooldown('DL', '2026-12-10T00:00:00Z');
  assert.equal(await store.getAutoScanCooldown('DL'), '2026-12-10T00:00:00Z');
  await rawBacking.set('autoscan:cooldown:DL', '2026-12-10T01:00:00Z');
  assert.equal(await store.getAutoScanCooldown('DL'), '2026-12-10T00:00:00Z');
  assert.equal(await store.getAutoScanCooldown('DL', { fresh: true }), '2026-12-10T01:00:00Z');

  // 6. Notion USER_NAME_CACHE isolates users per token hash
  let userFetchCalls = 0;
  const dsHex = 'fedcba9876543210fedcba9876543210';
  const sharedUserUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const mockFetch = async (url) => {
    if (String(url).includes('/v1/databases/')) {
      return new Response(JSON.stringify({ data_sources: [{ id: dsHex }], parent: {} }), { status: 200 });
    }
    if (String(url).includes(`/v1/data_sources/${dsHex}/query`)) {
      return new Response(
        JSON.stringify({
          results: [
            {
              id: '11111111222233334444555566667777',
              last_edited_time: '2026-12-05T00:00:00.000Z',
              last_edited_by: { id: sharedUserUuid },
              properties: {
                'REQ-ID': { type: 'rich_text', rich_text: [{ plain_text: 'REQ-U1' }] },
                Name: { type: 'title', title: [{ plain_text: 'Token Cache Test' }] },
              },
            },
          ],
          has_more: false,
        }),
        { status: 200 },
      );
    }
    if (String(url).includes(`/v1/users/${sharedUserUuid}`)) {
      userFetchCalls += 1;
      return new Response(JSON.stringify({ name: `Editor-${userFetchCalls}` }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const rowsA = await notionReal.fetchNotionRequirements('12345678901234567890123456789012', { token: 'ntn_alpha_isolation_token_1111', fetchImpl: mockFetch });
  const rowsB = await notionReal.fetchNotionRequirements('12345678901234567890123456789012', { token: 'ntn_beta_isolation_token_2222', fetchImpl: mockFetch });
  assert.equal(userFetchCalls, 2, 'distinct Notion tokens must not share USER_NAME_CACHE entries');
  assert.equal(rowsA[0].lastEditedBy, 'Editor-1');
  assert.equal(rowsB[0].lastEditedBy, 'Editor-2');

  // 7. Static guard for frontend RBAC keys & onboarding TDZ ordering
  const projectPageSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'projectPage.jsx'), 'utf8');
  const issuePanelSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'issuePanel.jsx'), 'utf8');
  for (const [label, src] of [['projectPage.jsx', projectPageSrc], ['issuePanel.jsx', issuePanelSrc]]) {
    assert.ok(!/permissions\??\.can(Administer|EditIssues|CreateIssues)/.test(src), `${label} must not read stale permissions.can* keys`);
    assert.ok(/\.editIssues/.test(src) && /\.createIssues/.test(src), `${label} reads canonical editIssues/createIssues keys`);
  }
  assert.ok(/\.administerProject/.test(projectPageSrc), 'projectPage reads canonical administerProject key');
  assert.ok(
    projectPageSrc.indexOf('const onboarding =') !== -1 &&
      projectPageSrc.indexOf('const onboarding =') < projectPageSrc.indexOf('const hasProjectData ='),
    'onboarding must be declared before hasProjectData to prevent TDZ ReferenceError',
  );
});
