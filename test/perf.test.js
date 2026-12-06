/**
 * Drift Ledger tests — issue panel latency (fake-latency KVS / Jira), per-invocation KVS memo,
 * parallel ledger chunk reads and the one-line timing log. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('../src/service');
const { createStore, createMemoryKvs, createMemoKvs } = require('../src/storage');
const { createTimings, timingLine, withTiming, setTimingSink } = require('../src/timing');
const { buildHandlers } = require('../src/resolvers');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');
const { req, item } = require('./helpers/build');

const D = 40; // fake round-trip latency (ms)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Memory KVS whose every get/set costs one fake round trip; counts reads per key. */
function slowKvs(ms = D) {
  const kvs = createMemoryKvs();
  const reads = new Map();
  return {
    map: kvs.map,
    reads,
    seed: (k, v) => kvs.set(k, v),
    async get(k) {
      reads.set(k, (reads.get(k) || 0) + 1);
      await sleep(ms);
      return kvs.get(k);
    },
    async set(k, v) {
      await sleep(ms);
      return kvs.set(k, v);
    },
    async delete(k) {
      await sleep(ms);
      return kvs.delete(k);
    },
  };
}

/** Fake Jira where the permission check and the issue GET each cost one round trip. */
function slowJira(ms = D, opts) {
  const jira = createFakeJira(makeClock(), opts);
  const browse = jira.canBrowseProject.bind(jira);
  const get = jira.getWorkItem.bind(jira);
  jira.canBrowseProject = async (pk) => (await sleep(ms), browse(pk));
  jira.getWorkItem = async (k) => (await sleep(ms), get(k));
  return jira;
}

async function seededProject() {
  const kvs = slowKvs();
  const jira = slowJira();
  const r = req({ id: 'REQ-1', version: 2, fields: { color: 'blue' } });
  jira.issues.set('DL-1', item({ key: 'DL-1' }, req({ id: 'REQ-1', version: 1 })));
  await kvs.seed('config:DL', { confluencePageIds: [], notionDatabaseId: null, packs: ['campaign'] });
  await kvs.seed('reqcache:DL', { at: '2026-12-06T00:00:00.000Z', requirements: [r], warnings: [] });
  await kvs.seed('demo:DL', { requirements: [], items: {} });
  // two full chunks + a partial one, with the chunk-count hint
  const entries = Array.from({ length: 450 }, (_, i) => ({ seq: i + 1, at: '2026-12-06T00:00:00.000Z', type: 'SCAN', findingId: null }));
  await kvs.seed('ledger:DL', entries.slice(0, 200));
  await kvs.seed('ledger:DL:1', entries.slice(200, 400));
  await kvs.seed('ledger:DL:2', entries.slice(400));
  await kvs.seed('ledgermeta:DL', { chunks: 3 });
  const svc = createService({ kvs, jira, confluence: { fetchRequirementsFromPage: async () => [] }, notion: { isEnabled: () => false }, clock: makeClock() });
  return { kvs, jira, svc };
}

test('getIssueTrace: all reads run in parallel with authorize (≈2 round trips instead of ≥6)', async () => {
  const { svc } = await seededProject();
  const t0 = performance.now();
  const res = await svc.getIssueTrace({ issueKey: 'DL-1' });
  const elapsed = performance.now() - t0;
  assert.equal(res.item.key, 'DL-1');
  assert.equal(res.versionsBehind, 1);
  // Before: authorize → (workItem ‖ config ‖ ledger chunk 0 → 1 → 2) → reqcache → demo = 6 serial round trips (≈240 ms here).
  // After: wave 1 = authorize ‖ workItem ‖ config ‖ reqcache ‖ demo ‖ ledgermeta ‖ chunk 0 ‖ chunk 1; wave 2 = chunk 2.
  assert.ok(elapsed < 3.5 * D, `expected ≈2 round trips (${2 * D} ms), took ${Math.round(elapsed)} ms`);
  assert.deepEqual(Object.keys(res.timings).sort(), ['steps', 'totalMs']);
  for (const k of ['authorize', 'workItem', 'kvs', 'engine']) assert.ok(Number.isFinite(res.timings.steps[k]), k);
  assert.ok(res.timings.steps.authorize >= D - 5);
});

test('getIssueTrace issues every independent read before authorize settles, but returns only after it', async () => {
  const kvs = createMemoryKvs();
  const jira = createFakeJira(makeClock());
  jira.issues.set('DL-1', item({ key: 'DL-1' }));
  let release;
  const gate = new Promise((r) => (release = r));
  const started = [];
  jira.canBrowseProject = async () => (started.push('browse'), await gate, true);
  const getWorkItem = jira.getWorkItem.bind(jira);
  jira.getWorkItem = async (k) => (started.push('workItem'), getWorkItem(k));
  const origGet = kvs.get;
  kvs.get = async (k) => (started.push(k), origGet(k));
  const svc = createService({ kvs, jira, confluence: { fetchRequirementsFromPage: async () => [] }, notion: { isEnabled: () => false }, clock: makeClock() });
  let settled = false;
  const p = svc.getIssueTrace({ issueKey: 'DL-1' }).then((r) => ((settled = true), r));
  await sleep(10);
  assert.equal(settled, false, 'nothing returned while authorize is pending');
  for (const k of ['browse', 'workItem', 'config:DL', 'ledgermeta:DL', 'ledger:DL', 'ledger:DL:1', 'reqcache:DL', 'demo:DL']) assert.ok(started.includes(k), `${k} started before authorize resolved`);
  release();
  const res = await p;
  assert.equal(res.item.key, 'DL-1');
});

test('per-invocation memo: a KVS key is never read twice within one service instance', async () => {
  const { kvs, svc } = await seededProject();
  await svc.getIssueTrace({ issueKey: 'DL-1' });
  await svc.getOverview({ projectKey: 'DL' });
  await svc.listDrift({ projectKey: 'DL' });
  for (const [k, n] of kvs.reads) assert.equal(n, 1, `${k} read ${n} times`);
  // a new invocation (new service instance) reads again
  const again = createService({ kvs, jira: slowJira(1), clock: makeClock() });
  await again.getOverview({ projectKey: 'DL' });
  assert.equal(kvs.reads.get('config:DL'), 2);
});

test('memo KVS: writes go through and refresh the memo; readers get independent copies', async () => {
  const base = createMemoryKvs();
  let baseReads = 0;
  const origGet = base.get;
  base.get = async (k) => (baseReads++, origGet(k));
  const m = createMemoKvs(base);
  const [a, b] = await Promise.all([m.get('x'), m.get('x')]);
  assert.equal(a, undefined);
  assert.equal(b, undefined);
  assert.equal(baseReads, 1, 'concurrent readers share one read');
  await m.set('x', { n: 1 });
  const v = await m.get('x');
  assert.deepEqual(v, { n: 1 });
  assert.equal(baseReads, 1, 'read-after-write served from memo');
  v.n = 99;
  assert.deepEqual(await m.get('x'), { n: 1 }, 'mutating a returned value does not leak');
  assert.deepEqual(await base.get('x'), { n: 1 });
  await m.delete('x');
  assert.equal(await m.get('x'), undefined);
});

test('memo KVS: a failed read is not cached', async () => {
  let fail = true;
  const m = createMemoKvs({ get: async () => (fail ? Promise.reject(new Error('boom')) : 'ok') });
  await assert.rejects(() => m.get('k'), /boom/);
  fail = false;
  assert.equal(await m.get('k'), 'ok');
});

function ledgerEntries(n) {
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, at: 'x', type: 'SCAN', findingId: null }));
}

test('readLedger: with the chunk-count hint, 5 chunks load in 2 parallel waves', async () => {
  const kvs = slowKvs();
  const store = createStore(kvs);
  const fast = createStore({ get: (k) => kvs.map.get(k), set: async (k, v) => kvs.map.set(k, structuredClone(v)) });
  await fast.appendLedger('DL', ledgerEntries(950));
  assert.deepEqual(kvs.map.get('ledgermeta:DL'), { chunks: 5 });
  const t0 = performance.now();
  const back = await store.readLedger('DL');
  const elapsed = performance.now() - t0;
  assert.equal(back.length, 950);
  assert.equal(back.at(-1).seq, 950);
  assert.ok(elapsed < 3.5 * D, `expected 2 waves (${2 * D} ms) not 5 sequential reads, took ${Math.round(elapsed)} ms`);
});

test('readLedger: legacy (no hint) and stale-low hint still return every entry', async () => {
  const kvs = createMemoryKvs();
  const store = createStore(kvs);
  await store.appendLedger('DL', ledgerEntries(650)); // 4 chunks
  await kvs.delete('ledgermeta:DL');
  assert.equal((await store.readLedger('DL')).length, 650, 'legacy data without hint');
  await kvs.set('ledgermeta:DL', { chunks: 1 });
  assert.equal((await store.readLedger('DL')).length, 650, 'stale-low hint never truncates');
  await kvs.set('ledgermeta:DL', { chunks: 99 });
  assert.equal((await store.readLedger('DL')).length, 650, 'stale-high hint stops at the partial chunk');
  assert.deepEqual(await createStore(createMemoryKvs()).readLedger('XX'), []);
});

test('timings: parallel spans of one category are not double counted', async () => {
  let t = 0;
  const tm = createTimings(() => t);
  const a = tm.track('kvs', new Promise((r) => setTimeout(r, 1)));
  const b = tm.track('kvs', new Promise((r) => setTimeout(r, 1)));
  t = 30;
  await Promise.all([a, b]);
  tm.sync('engine', () => (t += 5));
  const s = tm.snapshot();
  assert.deepEqual(s, { totalMs: 35, steps: { kvs: 30, engine: 5 } });
});

test('timing line is one JSON line with whitelisted fields only (no keys, no text)', () => {
  const line = timingLine('getIssueTrace', { ok: true, totalMs: 12.4, steps: { authorize: 3.2, 'DL-1': 5, 'summary text': 1 } });
  assert.ok(!line.includes('\n'));
  assert.deepEqual(JSON.parse(line), { tag: 'drift-ledger.timing', fn: 'getIssueTrace', ok: true, totalMs: 12, steps: { authorize: 3 } });
});

test('each resolver call logs exactly one timing line, also on failure', async () => {
  const lines = [];
  setTimingSink((l) => lines.push(l));
  try {
    const { svc } = await seededProject();
    const h = buildHandlers(() => svc);
    const res = await h.getIssueTrace({ payload: {}, context: { extension: { issue: { key: 'DL-1' } } } });
    assert.ok(res.timings);
    assert.equal(lines.length, 1);
    const logged = JSON.parse(lines[0]);
    assert.equal(logged.fn, 'getIssueTrace');
    assert.equal(logged.ok, true);
    for (const k of ['authorize', 'workItem', 'kvs', 'engine']) assert.ok(k in logged.steps, k);
    assert.ok(!lines[0].includes('DL-1') && !lines[0].includes('REQ-1'), 'no identifiers in the log line');
    await assert.rejects(() => h.getIssueTrace({ payload: {}, context: {} }));
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[1]).ok, false);
    await withTiming('x', () => ({}), async () => ({ error: 'nope' }));
    assert.equal(JSON.parse(lines[2]).ok, false, 'action-style {error} results count as not ok');
  } finally {
    setTimingSink(() => {});
  }
});
