/**
 * Drift Ledger tests — demo fixtures expectations (dryRun all phase 2 covers every rule). Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scan } = require('../src/engine');
const { buildDemoDataset, resolveScenarios } = require('../src/demo/loader');
const { fixtures, SCENARIOS } = require('../src/demo/fixtures');
const { createService } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');
const { NOW } = require('./helpers/build');

const CORE = ['REQ_CHANGED_AFTER_START', 'KEY_FIELD_MISMATCH', 'DONE_BUT_DEPRECATED', 'ORPHAN_WORK_ITEM', 'UNCOVERED_REQUIREMENT', 'ACCEPTANCE_CHANGED'];
const PACK_RULES = ['CAMPAIGN_CREATIVE_STALE', 'SUPERSEDED_REVISION', 'UNAPPROVED_PROOF_IN_PRODUCTION', 'TERMS_NOT_EFFECTIVE'];

test('dryRun all phase 2 yields >= 1 finding for each of R1..R6 and each pack extra rule', () => {
  const { summary } = scan({ ...buildDemoDataset({ scenario: 'all', phase: 2 }), now: NOW });
  for (const r of [...CORE, ...PACK_RULES]) assert.ok((summary.byRule[r] || 0) >= 1, `${r} expected >= 1`);
  for (const p of ['campaign', 'mold-eco', 'print-proof', 'insurance']) assert.ok(summary.byPack[p] >= 1, `pack ${p}`);
});

test('phase 1 is clean apart from orphan / uncovered findings', () => {
  const { summary } = scan({ ...buildDemoDataset({ scenario: 'all', phase: 1 }), now: NOW });
  assert.deepEqual(Object.keys(summary.byRule).sort(), ['ORPHAN_WORK_ITEM', 'UNCOVERED_REQUIREMENT']);
});

test('each scenario on its own produces its pack rule in phase 2', () => {
  const expected = { campaign: 'CAMPAIGN_CREATIVE_STALE', 'mold-eco': 'SUPERSEDED_REVISION', 'print-proof': 'UNAPPROVED_PROOF_IN_PRODUCTION', insurance: 'TERMS_NOT_EFFECTIVE' };
  for (const s of SCENARIOS) {
    const { summary } = scan({ ...buildDemoDataset({ scenario: s, phase: 2 }), now: NOW });
    assert.ok(summary.byRule[expected[s]] >= 1, s);
  }
  assert.throws(() => resolveScenarios('nope'), /Unknown demo scenario/);
});

test('demo dataset is deterministic and tagged', () => {
  const a = buildDemoDataset({ scenario: 'all', phase: 2 });
  const b = buildDemoDataset({ scenario: 'all', phase: 2 });
  assert.deepEqual(a, b);
  assert.ok(a.workItems.every((w) => w.labels.includes('drift-ledger-demo')));
  assert.equal(a.workItems[0].key, 'DEMO-1');
});

test('fixtures use only fictional brands (no third-party trademarks)', () => {
  const text = fs.readFileSync(path.join(__dirname, '../src/demo/fixtures.js'), 'utf8');
  assert.ok(!/Lumi[eè]re/i.test(text));
  for (const brand of ['Lumina Skin', 'Kestrel Molds', 'Inkwell Print', 'Harbor Mutual']) assert.ok(text.includes(brand), brand);
  assert.equal(Object.keys(fixtures).length, 4);
});

test('service.loadDemo dryRun writes nothing to Jira or KVS', async () => {
  const kvs = createMemoryKvs();
  const jira = new Proxy({}, { get: () => () => assert.fail('Jira must not be called in dryRun') });
  const svc = createService({ kvs, jira });
  const res = await svc.loadDemo({ projectKey: 'DL', scenario: 'all', phase: 2, dryRun: true });
  assert.deepEqual(res.created, []);
  assert.ok(res.findingsPreview.summary.total > 0);
  assert.equal(kvs.map.size, 0);
});
