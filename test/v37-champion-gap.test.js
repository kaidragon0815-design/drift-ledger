/**
 * Drift Ledger v3.7.0 apex tests — fourth-round micro-hardening closure,
 * Executive Rework Risk Telemetry, deduplicated UI chrome, 4/4 Rovo string-confirm blocks,
 * and zero-dependency self-audit benchmark.
 * Created 2026-12-06.
 */
'use strict';

require('../src/timing').setTimingSink(() => {});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { verifyLedgerIntegrity } = require('../src/engine/ledger');
const { createService } = require('../src/service');
const { createMemoryKvs, createStore, normalizeReqHistIndex } = require('../src/storage');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');
const { verifyRovoAndMcp } = require('../scripts/verify-rovo-actions');
const { runBenchmark } = require('../scripts/run-benchmark');

const HELPERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function helpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

test('v3.7.0 pure ASCII hashed sourcecache keys, createNotionDemoItems reqIdPrefixes & null-proto seen', async () => {
  const clock = makeClock('2026-12-12T00:00:00.000Z');
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock);
  jira.admin = true;
  const savedKeys = [];
  const origSet = kvs.set.bind(kvs);
  kvs.set = async (k, v) => {
    savedKeys.push(k);
    return origSet(k, v);
  };

  let capturedHistoryArgs = null;
  const svc = createService({
    kvs,
    jira,
    confluence: { async fetchRequirementsFromPage() { return []; } },
    notion: {
      isEnabled: () => true,
      async fetchNotionRequirementsWithMeta(_dbId, opts) {
        capturedHistoryArgs = opts;
        return {
          requirements: [
            { id: 'ECO-1', source: 'notion', title: 'Mold Spec', version: 2, status: 'active', pack: 'mold-eco', fields: { tolerance: '±0.05 mm' }, acceptance: [] },
          ],
          warnings: [],
        };
      },
    },
    clock,
    env: { NOTION_TOKEN: 'ntn_testtoken123456' },
  });

  await svc.saveConfig({
    projectKey: 'DL',
    notionDatabaseId: '0123456789abcdef0123456789abcdef',
    reqIdPrefixes: ['REQ', 'ECO'],
    packs: ['mold-eco'],
    fieldAliases: { '圖面公差 (mm)': 'tolerance', 超長中文自訂表頭欄位名稱測試: 'offerPrice' },
  });

  // Trigger background sourcecache write
  await svc.runScan({ projectKey: 'DL' }, { background: true });
  const cacheKeys = savedKeys.filter((k) => k.startsWith('sourcecache:notion:'));
  assert.ok(cacheKeys.length >= 1, 'background sourcecache key written');
  for (const ck of cacheKeys) {
    assert.ok(!ck.includes(','), `multi-prefix key contains no commas: ${ck}`);
    assert.ok(/^sourcecache:[a-z0-9:._-]+$/i.test(ck), `sourcecache key is strictly ASCII-safe: ${ck}`);
    assert.ok(ck.length < 120, `sourcecache key stays compact: ${ck.length}`);
  }

  // Clear scan history, then verify createNotionDemoItems passes config.reqIdPrefixes to applyNotionHistory
  await svc.store.clearProjectData('DL');
  const demoDry = await svc.createNotionDemoItems({ projectKey: 'DL', dryRun: true });
  assert.equal(demoDry.ok, true);
  assert.deepEqual(capturedHistoryArgs.reqIdPrefixes, ['REQ', 'ECO']);
  assert.ok(!(await svc.store.getReqHistory('DL', 'ECO-1')), 'dryRun keeps KVS unmodified');
  await svc.createNotionDemoItems({ projectKey: 'DL', dryRun: false, confirm: 'CONFIRM' });
  const ecoHist = await svc.store.getReqHistory('DL', 'ECO-1');
  assert.ok(ecoHist && ecoHist.versions && ecoHist.versions.length === 1, 'live createNotionDemoItems records ECO-1 history using custom reqIdPrefixes');

  // normalizeReqHistIndex uses Object.create(null) for all paths including null fallback
  assert.equal(Object.getPrototypeOf(normalizeReqHistIndex(null).seen), null);
  const store = createStore(kvs);
  await store.setReqHistIndex('DLIDX', { v: 2, scan: 3, seen: { 'ECO-1': 3 } });
  const loadedIdx = await store.getReqHistIndex('DLIDX');
  assert.equal(Object.getPrototypeOf(loadedIdx.seen), null);
});

test('v3.7.0 ledger stableJson handles undefined fields across KVS JSON round-trips', () => {
  const { applyScan } = require('../src/engine');
  const hmacKey = '0123456789abcdef'.repeat(4);
  const findings = [
    {
      id: 'F-abcdef012345',
      ruleId: 'KEY_FIELD_MISMATCH',
      severity: 'high',
      requirementId: 'REQ-1',
      workItemKey: 'DL-1',
      title: 'Mismatch',
      evidence: [{ field: 'offerPrice', actual: 1280, expected: 1200, note: undefined }],
      detectedAt: '2026-12-12T00:00:00Z',
      status: 'open',
      pack: 'campaign',
    },
  ];
  const entries = applyScan([], findings, { now: '2026-12-12T00:00:00Z', by: 'u', hmacKey });
  const roundTripped = JSON.parse(JSON.stringify(entries));
  const integrity = verifyLedgerIntegrity(roundTripped, { hmacKey });
  assert.equal(integrity.verified, true, integrity.reason || 'verified');
});

test('v3.7.3 every @forge/react named import in the frontend is actually exported by the installed UI Kit (no React #130 crashes)', () => {
  const uiKitOut = path.join(__dirname, '..', 'node_modules', '@forge', 'react', 'out');
  let dts = '';
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.d.ts')) dts += `${fs.readFileSync(p, 'utf8')}\n`;
    }
  })(uiKitOut);
  const exported = new Set();
  for (const m of dts.matchAll(/export\s+(?:declare\s+)?(?:const|function|class)\s+([A-Za-z_]\w*)/g)) exported.add(m[1]);
  for (const m of dts.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop().trim();
      if (name) exported.add(name);
    }
  }
  const feDir = path.join(__dirname, '..', 'src', 'frontend');
  const missing = [];
  for (const f of fs.readdirSync(feDir).filter((x) => x.endsWith('.jsx'))) {
    const src = fs.readFileSync(path.join(feDir, f), 'utf8');
    const m = src.match(/import\s+(?:ForgeReconciler,\s*)?\{([^}]+)\}\s+from\s+'@forge\/react'/);
    if (!m) continue;
    for (const name of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!exported.has(name)) missing.push(`${f}: ${name}`);
    }
  }
  assert.ok(exported.has('Inline') && exported.has('Box'), 'UI Kit export scan is working');
  assert.deepEqual(missing, [], `UI Kit components not exported by @forge/react: ${missing.join(', ')}`);
});

test('v3.7.0 helpers.jsx computeProjectRiskTelemetry & Chinese Done status consistency', async () => {
  const { computeProjectRiskTelemetry, isWorkItemDone } = await helpers();
  assert.equal(isWorkItemDone({ workItemStatus: '已完成', workItemStatusCategory: 'indeterminate' }), true);
  assert.equal(isWorkItemDone({ workItemStatus: 'Done', workItemStatusCategory: 'done' }), true);

  const telemetry = computeProjectRiskTelemetry([
    {
      id: 'F-1',
      status: 'open',
      severity: 'high',
      workItemStatus: '已完成',
      versionsBehind: 2,
      evidence: [{ field: 'offerPrice', actual: 1280, expected: 1200 }],
    },
    {
      id: 'F-2',
      status: 'open',
      severity: 'high',
      workItemStatusCategory: 'indeterminate',
      versionsBehind: 1,
      evidence: [{ field: 'discountPct', actual: 20, expected: 25 }],
    },
    { id: 'F-3', status: 'acknowledged', severity: 'low' },
  ]);

  assert.equal(telemetry.openCount, 2);
  assert.equal(telemetry.ackCount, 1);
  assert.equal(telemetry.openHigh, 2);
  assert.equal(telemetry.shipGateBlockedCount, 2);
  assert.equal(telemetry.doneAtRisk, 1);
  assert.equal(telemetry.inProgressAtRisk, 1);
  assert.equal(telemetry.avgVersionsBehind, 1.5);
  assert.equal(telemetry.topExposures.length, 2);
  assert.match(telemetry.headline, /2 Ship Gate blocker\(s\)/);
  assert.match(telemetry.headline, /1 Done item\(s\) out of sync/);
});

test('v3.7.0 Rovo 4/4 string-confirm forgery block & end-to-end self-audit benchmark passes', async () => {
  const rovo = await verifyRovoAndMcp();
  assert.equal(rovo.ok, true);
  assert.equal(rovo.stringConfirmForgeryBlockedCount, 4);

  const bench = await runBenchmark();
  assert.equal(bench.ok, true);
  assert.equal(bench.scaleBenchmark.zeroFalsePositives, true);
  assert.equal(bench.scaleBenchmark.allFourPacksDetected, true);
  assert.equal(bench.ruleCoverage.rulesExpected, 11);
  assert.equal(bench.ruleCoverage.allElevenRulesCovered, true);
  assert.ok(bench.scaleBenchmark.engineMs < 500, `engine scan in ${bench.scaleBenchmark.engineMs} ms`);
  assert.equal(bench.ledgerSecurity.bundleVerified, true);
  assert.equal(bench.ledgerSecurity.tamperDetected, true);
  assert.equal(bench.invariants.inlineStyleCount, 0);
  assert.equal(bench.invariants.forgeImportsInEngine, 0);
  assert.equal(bench.invariants.zeroLlmCalls, true);
  assert.equal(bench.invariants.scopesCount, 4);
  assert.ok(bench.invariants.projectPageLines < 1700, `projectPageLines=${bench.invariants.projectPageLines}`);
});
