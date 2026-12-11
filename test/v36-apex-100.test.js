/**
 * Drift Ledger v3.6.0 apex tests — parenthesized headers, fieldAliases, strictAllowlist,
 * oldest-first autoScan, Rovo/MCP verifier, modular UI Kit & documentation hygiene.
 * Created 2026-12-06.
 */
'use strict';

require('../src/timing').setTimingSink(() => {});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { rowsToRequirements, canonicalFieldKey } = require('../src/adapters/text');
const { parseRequirementTable } = require('../src/adapters/confluence');
const { parseNotionRows } = require('../src/adapters/notion');
const { createService, normalizeConfig } = require('../src/service');
const { createMemoryKvs, createStore } = require('../src/storage');
const { buildHandlers } = require('../src/resolvers');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');
const { verifyRovoAndMcp } = require('../scripts/verify-rovo-actions');

const HELPERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function helpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

test('v3.6.0 parenthesized unit headers & custom fieldAliases (with prototype guards)', () => {
  assert.equal(canonicalFieldKey('公差 (mm)', 'mold-eco'), 'tolerance');
  assert.equal(canonicalFieldKey('促銷價（NT$）', 'campaign'), 'offerPrice');
  assert.equal(canonicalFieldKey('折扣 (%)', 'campaign'), 'discountPct');
  assert.equal(canonicalFieldKey('保額 (TWD)', 'insurance'), 'coverageLimit');
  assert.equal(canonicalFieldKey('材質規格', 'mold-eco'), '材質規格');

  const reqs = rowsToRequirements(
    ['Epic Ref', 'Title', 'Pack', '公差 (mm)', 'Unit Price (USD)'],
    [['ECO-77', 'Core pin', 'mold-eco', '±0.05mm', '450']],
    { source: 'confluence', version: 1 },
    { reqIdPrefixes: ['ECO'], fieldAliases: { 'Epic Ref': 'id', 'Unit Price': 'offerPrice', __proto__: 'bad' } },
  );
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].id, 'ECO-77');
  assert.equal(reqs[0].fields.tolerance, '±0.05mm');
  assert.equal(reqs[0].fields.offerPrice, 450);

  // Confluence & Notion adapters honor custom ID alias even in columns 1..2
  const html = '<table><tr><th>Team</th><th>Epic Ref</th><th>Title</th><th>公差 (mm)</th></tr><tr><td>CNC</td><td>ECO-88</td><td>Slider</td><td>±0.03mm</td></tr></table>';
  const cReqs = parseRequirementTable(html, { pageId: '501' }, { reqIdPrefixes: ['ECO'], fieldAliases: { 'Epic Ref': 'id' } });
  assert.equal(cReqs.length, 1);
  assert.equal(cReqs[0].id, 'ECO-88');
  assert.equal(cReqs[0].fields.tolerance, '±0.03mm');

  const nReqs = parseNotionRows(
    [
      {
        id: '11111111-1111-1111-1111-111111111111',
        properties: {
          'Story Code': { type: 'rich_text', rich_text: [{ plain_text: 'ECO-99' }] },
          Title: { type: 'title', title: [{ plain_text: 'Nozzle' }] },
          '公差 (mm)': { type: 'rich_text', rich_text: [{ plain_text: '±0.02mm' }] },
        },
      },
    ],
    { reqIdPrefixes: ['ECO'], fieldAliases: { 'Story Code': 'id' } },
  );
  assert.equal(nReqs.length, 1);
  assert.equal(nReqs[0].id, 'ECO-99');
  assert.equal(nReqs[0].fields.tolerance, '±0.02mm');

  const protoPoison = Object.defineProperty({}, '__proto__', { value: 'id', enumerable: true });
  assert.throws(() => normalizeConfig({ fieldAliases: protoPoison }), /Invalid custom field alias/);
  assert.throws(() => normalizeConfig({ fieldAliases: { constructor: 'id' } }), /Invalid custom field alias/);
  assert.deepEqual(normalizeConfig({ confluencePageIds: ['111'], packs: ['campaign'], fieldAliases: { 'Epic Ref': 'id' } }).fieldAliases, { 'Epic Ref': 'id' });
});

test('v3.6.0 helpers.jsx parseFieldAliases & custom numeric field rework exposure', async () => {
  const { parseFieldAliases, formatFieldAliases, estimateReworkExposure } = await helpers();
  const parsed = parseFieldAliases('Epic Ref=id\n折扣價=offerPrice, __proto__=bad');
  assert.deepEqual(parsed, { 'Epic Ref': 'id', 折扣價: 'offerPrice' });
  assert.equal(formatFieldAliases(parsed), 'Epic Ref=id, 折扣價=offerPrice');

  const exp = estimateReworkExposure({
    evidence: [{ field: 'moq', actual: 500, expected: 1000 }],
  });
  assert.ok(exp && /Moq shifted by \+500 \(\+100\.0%\) \(500 → 1000\)/.test(exp), exp);
});

test('v3.6.0 admin strictAllowlist fail-closed & oldest-first autoScan priority', async () => {
  const clock = makeClock('2026-12-12T00:00:00.000Z');
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock);
  jira.admin = true;
  const notionCalls = [];
  const svc = createService({
    kvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => [{ id: 'REQ-1', source: 'confluence', title: 'T', version: 1, status: 'active', pack: 'core', fields: {}, acceptance: [] }] },
    notion: {
      isEnabled: () => true,
      async fetchNotionRequirementsWithMeta(dbId) {
        notionCalls.push(dbId);
        return { requirements: [{ id: 'REQ-N1', source: 'notion', title: 'N', version: 1, status: 'active', pack: 'core', fields: {}, acceptance: [] }], warnings: [] };
      },
    },
    clock,
    env: { NOTION_TOKEN: 'ntn_testtoken123456' },
  });

  // Strict allowlist with empty list blocks all Notion access
  await svc.saveAdminPolicy({ allowedProjects: [], strictAllowlist: true });
  assert.equal((await svc.getAdminSettings()).defaults.strictAllowlist, true);
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: '0123456789abcdef0123456789abcdef', packs: ['campaign'] });
  const blockedScan = await svc.runScan({ projectKey: 'DL' });
  assert.equal(notionCalls.length, 0);
  assert.ok(blockedScan.warnings.some((w) => /strict allowlist/i.test(w)));

  // Adding DL to allowlist unblocks Notion
  await svc.saveAdminPolicy({ allowedProjects: ['DL'], strictAllowlist: true });
  const allowedScan = await svc.runScan({ projectKey: 'DL' });
  assert.equal(notionCalls.length, 1);
  assert.equal(allowedScan.warnings.length, 0);

  // Oldest-first autoScan scheduling prioritizes never-scanned & oldest projects
  await svc.saveConfig({ projectKey: 'PA', confluencePageIds: ['1'], autoScan: true });
  await svc.saveConfig({ projectKey: 'PB', confluencePageIds: ['2'], autoScan: true });
  await svc.saveConfig({ projectKey: 'PC', confluencePageIds: ['3'], autoScan: true });
  await svc.store.setScanStatus('PA', { ok: true, at: '2026-12-12T05:00:00Z' });
  await svc.store.setScanStatus('PB', { ok: true, at: '2026-12-12T01:00:00Z' });
  // PC has no scan status yet -> PC must run first, then PB (01:00), then PA (05:00)
  const runOrder = [];
  const origSetStatus = svc.store.setScanStatus;
  svc.store.setScanStatus = async (pk, st) => {
    runOrder.push(pk);
    return origSetStatus(pk, st);
  };
  await svc.runScheduledScans();
  assert.equal(runOrder[0], 'PC', 'unscanned project runs first');
  assert.ok(runOrder.indexOf('PB') < runOrder.indexOf('PA'), 'older scan PB runs before newer scan PA');
});

test('v3.6.0 offline Rovo & MCP verifier passes end-to-end and modular UI Kit stays zero-inline-style', async () => {
  const rovoRes = await verifyRovoAndMcp();
  assert.equal(rovoRes.ok, true);
  assert.equal(rovoRes.manifestActionSchemasVerified, 8);
  assert.equal(rovoRes.stringConfirmForgeryBlocked, true);
  assert.equal(rovoRes.mcpToolsVerified.length, 4);
  assert.equal(rovoRes.rovoActionsVerified.length, 8);
  assert.equal(rovoRes.promptInjectionBlocked, true);
  assert.equal(rovoRes.confirmationGatesVerified, 4);

  const root = path.join(__dirname, '..');
  const feDir = path.join(root, 'src', 'frontend');
  for (const mod of [
    'LiveContrastStrip.jsx',
    'SettingsPanel.jsx',
    'ImpactRadarSection.jsx',
    'FindingsSection.jsx',
    'VersionTimelineSection.jsx',
    'ActionModals.jsx',
    'KpiSummaryGrid.jsx',
    'findingRows.jsx',
    'OnboardingHero.jsx',
    'ExportAuditModal.jsx',
  ]) {
    const p = path.join(feDir, mod);
    assert.ok(fs.existsSync(p), `${mod} exists`);
    const txt = fs.readFileSync(p, 'utf8');
    assert.ok(!/style=/.test(txt), `${mod} has 0 inline styles`);
  }
  const pageLines = fs.readFileSync(path.join(feDir, 'projectPage.jsx'), 'utf8').split('\n').length;
  assert.ok(pageLines < 2200, `projectPage.jsx modularized to ${pageLines} lines (< 2200)`);
});

test('v3.6.1 resolver end-to-end wiring: fieldAliases, strictAllowlist, case-insensitive prototype guard & gen-sharded reqcache', async () => {
  const clock = makeClock('2026-12-12T00:00:00.000Z');
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock);
  jira.admin = true;
  let capturedAliases;
  const svc = createService({
    kvs,
    jira,
    confluence: {
      async fetchRequirementsFromPage(_pid, opts) {
        capturedAliases = (opts && opts.fieldAliases) || null;
        return [{ id: 'REQ-1', source: 'confluence', sourceRef: 'confluence:100', title: 'T', version: 2, status: 'active', pack: 'campaign', fields: { offerPrice: 1200 }, acceptance: [] }];
      },
    },
    notion: {
      isEnabled: () => true,
      async fetchNotionPageRequirement(_pid, opts) {
        capturedAliases = (opts && opts.fieldAliases) || null;
        return { id: 'REQ-1', source: 'notion', pageId: '11111111-1111-1111-1111-111111111111', title: 'T', version: 2, status: 'active', pack: 'campaign', fields: { offerPrice: 1200 }, acceptance: [] };
      },
    },
    clock,
  });
  const handlers = buildHandlers(() => svc);
  const ctx = { accountId: 'acc-admin', extension: { project: { key: 'DL' } } };

  // 1) saveConfig forwards fieldAliases through Resolver and allows clearing with {}
  const savedCfg = await handlers.saveConfig({
    payload: { projectKey: 'DL', confluencePageIds: ['100'], packs: ['campaign'], fieldAliases: { 'Epic Ref': 'id', 折扣價: 'offerPrice' } },
    context: ctx,
  });
  assert.equal(savedCfg.ok, true);
  assert.deepEqual(savedCfg.config.fieldAliases, { 'Epic Ref': 'id', 折扣價: 'offerPrice' });

  // refreshSingleRequirement must pass config.fieldAliases to adapters
  const issueKey = await jira.createIssue({ projectKey: 'DL', summary: 'Banner [REQ-1]' });
  await svc.linkRequirement({ issueKey, requirementId: 'REQ-1' });
  await svc.runScan({ projectKey: 'DL' });
  capturedAliases = null;
  await handlers.refreshSingleRequirement({ payload: { issueKey }, context: ctx });
  assert.deepEqual(capturedAliases, { 'Epic Ref': 'id', 折扣價: 'offerPrice' });

  // Clearing fieldAliases via {} removes stale mapping cleanly
  const clearedCfg = await handlers.saveConfig({
    payload: { projectKey: 'DL', confluencePageIds: ['100'], packs: ['campaign'], fieldAliases: {} },
    context: ctx,
  });
  assert.equal(clearedCfg.config.fieldAliases, undefined);

  // 2) saveAdminPolicy & saveNotionToken forward strictAllowlist through Resolver
  const pol = await handlers.saveAdminPolicy({ payload: { allowedProjects: ['DL'], strictAllowlist: true }, context: ctx });
  assert.equal(pol.ok, true);
  assert.equal(pol.defaults.strictAllowlist, true);
  const tokRes = await handlers.saveNotionToken({
    payload: { token: 'ntn_' + 'a'.repeat(30), allowedProjects: [], strictAllowlist: true },
    context: ctx,
  });
  assert.equal(tokRes.ok, true);
  assert.equal((await handlers.getAdminSettings({ payload: {}, context: ctx })).defaults.strictAllowlist, true);

  // 3) Case-insensitive prototype-key defense across helpers, adapters & normalizeConfig
  const { parseWatchedFields, parseFieldAliases } = await helpers();
  assert.deepEqual(parseWatchedFields('Constructor, toString, ValueOf, __proto__, offerPrice'), ['offerPrice']);
  assert.deepEqual(parseFieldAliases('A=Constructor, ToString=bad, Epic Ref=id'), { 'Epic Ref': 'id' });
  assert.equal(canonicalFieldKey('Constructor', 'core'), '');
  assert.equal(canonicalFieldKey('ToString', 'core', { Alias: 'Constructor' }), '');
  assert.throws(() => normalizeConfig({ watchedFields: ['Constructor'] }), /Invalid custom watched field/);

  // 4) Gen-sharded reqcache writes atomic generation shards and cleans up old generation
  const store = createStore(kvs);
  const bigReqs = Array.from({ length: 700 }, (_, i) => ({
    id: `REQ-${i}`,
    title: `Requirement ${i} ` + 'x'.repeat(300),
    version: 1,
    fields: { note: 'y'.repeat(100) },
  }));
  await store.setReqCache('DLGEN', { at: '2026-12-12T00:00:00Z', requirements: bigReqs });
  const h1 = await kvs.get('reqcache:DLGEN');
  assert.equal(h1.sharded, true);
  assert.equal(h1.gen, 1);
  assert.ok(h1.shards >= 2);
  await store.setReqCache('DLGEN', { at: '2026-12-12T01:00:00Z', requirements: bigReqs.slice(0, 680) });
  const h2 = await kvs.get('reqcache:DLGEN');
  assert.equal(h2.gen, 2);
  assert.equal(await kvs.get('reqcache:DLGEN:v1:shard:0'), undefined, 'gen 1 shard cleaned up');
  const loadedGen2 = await store.getReqCache('DLGEN');
  assert.equal(loadedGen2.requirements.length, 680);
});
