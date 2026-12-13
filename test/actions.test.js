/**
 * Drift Ledger tests — Rovo actions (context fallback), resolver contract, service orchestration. Created 2026-12-06.
 */
'use strict';

require('../src/timing').setTimingSink(() => {}); // keep test output free of timing lines

const test = require('node:test');
const assert = require('node:assert/strict');
const actions = require('../src/actions');
const { buildHandlers } = require('../src/resolvers');
const { createService, normalizeConfig } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');

const FID = 'F-0123456789ab';

function recordingService() {
  const calls = [];
  const rec = (name, result) => async (...args) => {
    calls.push([name, ...args]);
    if (result instanceof Error) throw result;
    return result;
  };
  return {
    calls,
    listDrift: rec('listDrift', { count: 0, findings: [] }),
    explainDrift: rec('explainDrift', { explanation: 'x' }),
    getIssueTrace: rec('getIssueTrace', { item: null }),
    linkRequirement: rec('linkRequirement', { ok: true }),
    createFixTask: rec('createFixTask', { issueKey: 'DL-99' }),
    getOverview: rec('getOverview', { findings: [] }),
    runScan: rec('runScan', { findings: [] }),
    acknowledgeFinding: rec('acknowledgeFinding', { ok: true }),
    saveConfig: rec('saveConfig', { ok: true }),
    loadDemo: rec('loadDemo', { created: [] }),
  };
}

test('actions fall back to payload.context for projectKey / issueKey', async (t) => {
  const svc = recordingService();
  actions.setServiceFactory(() => svc);
  t.after(() => actions.setServiceFactory(null));

  await actions.listDrift({ severity: 'high', context: { jira: { projectKey: 'DL' } } });
  assert.deepEqual(svc.calls.at(-1)[1], { projectKey: 'DL', severity: 'high' });

  await actions.listDrift({ projectKey: 'KM' });
  assert.equal(svc.calls.at(-1)[1].projectKey, 'KM', 'input used when there is no page context');

  await actions.listDrift({ context: { jira: { issueKey: 'PP-7' } } });
  assert.equal(svc.calls.at(-1)[1].projectKey, 'PP', 'derived from context issue');

  await actions.traceIssue({ context: { jira: { issueKey: 'DL-3' } } });
  assert.deepEqual(svc.calls.at(-1)[1], { issueKey: 'DL-3' });

  await actions.explainDrift({ findingId: FID, context: { jira: { issueKey: 'DL-3' } } });
  assert.deepEqual(svc.calls.at(-1)[1], { projectKey: 'DL', findingId: FID });

  await actions.createFixTask({ findingId: FID, confirmed: true, context: { jira: { projectKey: 'DL' }, accountId: 'acc-7' } });
  assert.deepEqual(svc.calls.at(-1).slice(1), [{ projectKey: 'DL', findingId: FID }, { by: 'acc-7' }]);

  await actions.linkRequirement({ requirementId: 'REQ-1', confirmed: true, context: { jira: { issueKey: 'DL-4' } } });
  assert.deepEqual(svc.calls.at(-1)[1], { issueKey: 'DL-4', requirementId: 'REQ-1' });
});

test('actions return {error} for missing inputs and thrown errors', async (t) => {
  const svc = recordingService();
  svc.listDrift = async () => {
    throw new Error('boom');
  };
  actions.setServiceFactory(() => svc);
  t.after(() => actions.setServiceFactory(null));
  assert.match((await actions.listDrift({})).error, /projectKey is required/);
  assert.match((await actions.listDrift({ projectKey: 'DL' })).error, /boom/);
  assert.match((await actions.explainDrift({ projectKey: 'DL' })).error, /findingId is required/);
  assert.match((await actions.traceIssue({ context: {} })).error, /issueKey is required/);
  assert.match((await actions.linkRequirement({ issueKey: 'DL-1' })).error, /requirementId are required/);
  assert.match((await actions.createFixTask({ projectKey: 'DL' })).error, /findingId is required/);
});

test('resolver handlers use extension context and default loadDemo to dryRun', async () => {
  const svc = recordingService();
  const h = buildHandlers(() => svc);
  assert.deepEqual(
    Object.keys(h).sort(),
    [
      'acknowledgeFinding',
      'batchAutoLink',
      'bulkAcknowledgeFindings',
      'bulkMarkNoReq',
      'bulkRebaselineFindings',
      'clearProjectData',
      'createFixTask',
      'createNotionDemoItems',
      'getIssueTrace',
      'getOfflineAuditBundle',
      'getOverview',
      'getPortfolioSummary',
      'getRequirementHistory',
      'getSiteAuditLog',
      'linkRequirement',
      'loadDemo',
      'markNoReq',
      'refreshSingleRequirement',
      'runScan',
      'saveAdminPolicy',
      'saveConfig',
      'resetDemo',
      'getAdminSettings',
      'saveNotionToken',
      'clearNotionToken',
      'testNotionConnection',
      'unlinkRequirement',
    ].sort(),
  );
  await h.getOverview({ payload: {}, context: { extension: { project: { key: 'DL' } } } });
  assert.deepEqual(svc.calls.at(-1)[1], { projectKey: 'DL' });
  await h.getIssueTrace({ payload: {}, context: { extension: { issue: { key: 'DL-5' } } } });
  assert.deepEqual(svc.calls.at(-1)[1], { issueKey: 'DL-5' });
  await h.loadDemo({ payload: { projectKey: 'DL', scenario: 'campaign', phase: 2 }, context: { accountId: 'a' } });
  assert.deepEqual(svc.calls.at(-1)[1], { projectKey: 'DL', scenario: 'campaign', phase: 2, dryRun: true, confirm: undefined });
  await h.loadDemo({ payload: { projectKey: 'DL', dryRun: false, confirm: 'CONFIRM' }, context: {} });
  assert.equal(svc.calls.at(-1)[1].dryRun, false);
});

test('normalizeConfig validates input', () => {
  assert.deepEqual(normalizeConfig({ confluencePageIds: '123, 456 123', packs: ['campaign'] }), { confluencePageIds: ['123', '456'], notionDatabaseId: null, packs: ['campaign'] });
  assert.throws(() => normalizeConfig({ confluencePageIds: ['abc'] }), /Invalid Confluence page id/);
  assert.throws(() => normalizeConfig({ packs: ['nope'] }), /Unknown pack/);
  assert.throws(() => normalizeConfig({ notionDatabaseId: 'bad id' }), /Invalid Notion/);
});

const PAGE = `<table><tr><th>REQ-ID</th><th>Title</th><th>Pack</th><th>Version</th><th>Status</th><th>color</th><th>Acceptance</th></tr>
<tr><td>REQ-X1</td><td>Widget</td><td>core</td><td>VER</td><td>active</td><td>COLOR</td><td>ok</td></tr></table>`;

function fakeConfluence(state) {
  const { parseRequirementTable } = require('../src/adapters/confluence');
  return {
    async fetchRequirementsFromPage(id) {
      return parseRequirementTable(PAGE.replace('VER', String(state.version)).replace('COLOR', state.color), { pageId: id, version: state.version, lastUpdated: state.at, lastUpdatedBy: 'pm' });
    },
  };
}

test('service end-to-end with memory KVS + fake Jira + fake Confluence', async () => {
  const clock = makeClock();
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock);
  const page = { version: 1, color: 'red', at: '2026-12-01T00:00:00.000Z' };
  const svc = createService({ kvs, jira, confluence: fakeConfluence(page), notion: { isEnabled: () => false }, clock });

  const saved = await svc.saveConfig({ projectKey: 'DL', confluencePageIds: ['111'], packs: ['campaign'] });
  assert.equal(saved.ok, true);

  const empty = await svc.getOverview({ projectKey: 'DL' });
  assert.deepEqual(Object.keys(empty).sort(), ['config', 'configStale', 'demoLoaded', 'findings', 'lastScanAt', 'ledgerIntegrity', 'onboarding', 'permissions', 'reqTitles', 'score', 'summary', 'trend', 'warnings', 'workStatusSource']);
  assert.equal(empty.ledgerIntegrity.verified, false);
  assert.equal(empty.ledgerIntegrity.status, 'empty');
  assert.equal(empty.lastScanAt, null);
  assert.equal(empty.demoLoaded, false);

  const key = await jira.createIssue({ projectKey: 'DL', summary: 'Build widget' });
  await svc.linkRequirement({ issueKey: key, requirementId: 'req-x1' }, { by: 'acc' });
  await jira.transitionToCategory(key, 'indeterminate');

  let ov = await svc.runScan({ projectKey: 'DL' }, { by: 'acc' });
  assert.equal(ov.summary.total, 0, 'no drift right after linking');
  assert.equal(ov.ledgerIntegrity.verified, true);
  assert.ok(ov.lastScanAt);

  page.version = 2;
  page.color = 'blue';
  page.at = clock();
  ov = await svc.runScan({ projectKey: 'DL' });
  const rules = ov.findings.map((f) => f.ruleId).sort();
  assert.deepEqual(rules, ['KEY_FIELD_MISMATCH', 'REQ_CHANGED_AFTER_START']);
  assert.ok(ov.findings.every((f) => f.status === 'open' && f.openedAt));

  const again = await svc.runScan({ projectKey: 'DL' });
  assert.deepEqual(again.findings.map((f) => f.id), ov.findings.map((f) => f.id));
  const entries = await svc.store.readLedger('DL');
  assert.equal(entries.filter((e) => e.type === 'FINDING_OPENED').length, 2, 'no duplicate opens');

  const trace = await svc.getIssueTrace({ issueKey: key });
  assert.equal(trace.requirement.id, 'REQ-X1');
  assert.equal(trace.versionsBehind, 1);
  assert.equal(trace.findings.length, 2);

  const fid = ov.findings[0].id;
  assert.deepEqual(await svc.acknowledgeFinding({ projectKey: 'DL', findingId: fid, note: 'seen' }, { by: 'acc' }), { ok: true });
  assert.equal((await svc.acknowledgeFinding({ projectKey: 'DL', findingId: 'F-000000000000' })).ok, false);
  await assert.rejects(() => svc.acknowledgeFinding({ projectKey: 'DL', findingId: 'F-nope' }), /Invalid finding id/);

  const explained = await svc.explainDrift({ projectKey: 'DL', findingId: fid });
  assert.equal(explained.found, true);
  assert.match(explained.explanation, /Suggested fix/);

  const listed = await svc.listDrift({ projectKey: 'DL', severity: 'medium' });
  assert.ok(listed.findings.every((f) => f.severity === 'medium'));
  await assert.rejects(() => svc.listDrift({ projectKey: 'DL', severity: 'urgent' }), /severity must be/);

  const fix = await svc.createFixTask({ projectKey: 'DL', findingId: ov.findings[1].id }, { by: 'acc' });
  assert.match(fix.issueKey, /^DL-\d+$/);
  assert.ok(jira.issues.get(fix.issueKey).labels.includes('drift-ledger-fix'));
  await assert.rejects(() => svc.createFixTask({ projectKey: 'DL', findingId: 'F-000000000000' }), /not found/);

  // Re-link to v2 → drift resolves on next scan. Fix task is not reported as an orphan.
  await svc.linkRequirement({ issueKey: key, requirementId: 'REQ-X1' });
  ov = await svc.runScan({ projectKey: 'DL' });
  assert.equal(ov.summary.total, 0);
  await assert.rejects(() => svc.linkRequirement({ issueKey: key, requirementId: 'REQ-NOPE' }), /not found/);
});

test('service.loadDemo live mode is idempotent and phase 2 produces drift', async () => {
  const clock = makeClock();
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock);
  const svc = createService({ kvs, jira, confluence: { fetchRequirementsFromPage: async () => [] }, notion: { isEnabled: () => false }, clock });

  const first = await svc.loadDemo({ projectKey: 'DL', scenario: 'all', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  assert.equal(first.created.length, 12);
  assert.deepEqual(first.skipped, []);
  assert.ok([...jira.issues.values()].every((w) => w.labels.includes('drift-ledger-demo')));
  assert.deepEqual(Object.keys(first.findingsPreview.summary.byRule).sort(), ['ORPHAN_WORK_ITEM', 'UNCOVERED_REQUIREMENT']);

  const second = await svc.loadDemo({ projectKey: 'DL', scenario: 'all', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  assert.equal(second.created.length, 0);
  assert.equal(second.skipped.length, 12);
  assert.equal(jira.issues.size, 12);

  const phase2 = await svc.loadDemo({ projectKey: 'DL', scenario: 'all', phase: 2, dryRun: false, confirm: 'CONFIRM' });
  const byRule = phase2.findingsPreview.summary.byRule;
  for (const r of ['REQ_CHANGED_AFTER_START', 'KEY_FIELD_MISMATCH', 'DONE_BUT_DEPRECATED', 'ORPHAN_WORK_ITEM', 'UNCOVERED_REQUIREMENT', 'ACCEPTANCE_CHANGED', 'CAMPAIGN_CREATIVE_STALE', 'SUPERSEDED_REVISION', 'UNAPPROVED_PROOF_IN_PRODUCTION', 'TERMS_NOT_EFFECTIVE']) {
    assert.ok(byRule[r] >= 1, r);
  }
  assert.equal((await svc.getOverview({ projectKey: 'DL' })).demoLoaded, true);
});
