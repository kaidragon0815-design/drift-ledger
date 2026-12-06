/**
 * Drift Ledger tests — append-only ledger, replay, idempotency, chunked storage. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scan, applyScan, replay, acknowledge, lastScanAt, chunkEntries } = require('../src/engine');
const { createStore, createMemoryKvs } = require('../src/storage');
const { NOW, req, item } = require('./helpers/build');

function drifted() {
  const v1 = req();
  const v2 = req({ version: 2, updatedAt: '2026-11-20T00:00:00.000Z', fields: { color: 'blue' } });
  return { requirements: [v2], workItems: [item({}, v1)], now: NOW };
}

test('applyScan opens findings once; second identical scan opens nothing (idempotent)', () => {
  const { findings } = scan(drifted());
  assert.ok(findings.length >= 2);
  const e1 = applyScan([], findings, { by: 'u1', now: NOW });
  assert.equal(e1.filter((e) => e.type === 'FINDING_OPENED').length, findings.length);
  assert.equal(e1.at(-1).type, 'SCAN');
  const e2 = applyScan(e1, findings, { by: 'u1', now: '2026-12-06T02:00:00.000Z' });
  assert.equal(e2.filter((e) => e.type !== 'SCAN').length, 0);
  assert.equal(e2[0].seq, e1.at(-1).seq + 1);
  assert.equal(lastScanAt([...e1, ...e2]), '2026-12-06T02:00:00.000Z');
});

test('findings that vanish are resolved; re-appearing findings are re-opened', () => {
  const { findings } = scan(drifted());
  const e1 = applyScan([], findings, { now: NOW });
  const before = JSON.stringify(e1);
  const e2 = applyScan(e1, [], { now: '2026-12-07T00:00:00.000Z' });
  assert.equal(JSON.stringify(e1), before, 'prior entries never mutated');
  assert.equal(e2.filter((e) => e.type === 'FINDING_RESOLVED').length, findings.length);
  const state = replay([...e1, ...e2]);
  for (const s of state.values()) assert.equal(s.status, 'resolved');
  const e3 = applyScan([...e1, ...e2], findings, { now: '2026-12-08T00:00:00.000Z' });
  assert.equal(e3.filter((e) => e.type === 'FINDING_OPENED').length, findings.length);
  const st3 = replay([...e1, ...e2, ...e3]);
  for (const s of st3.values()) {
    assert.equal(s.status, 'open');
    assert.equal(s.timesOpened, 2);
  }
});

test('fixing the work item resolves its finding', () => {
  const d = drifted();
  const e1 = applyScan([], scan(d).findings, { now: NOW });
  const fixed = { ...d, workItems: [item({}, d.requirements[0])] }; // re-linked to v2 snapshot
  const after = scan(fixed);
  const e2 = applyScan(e1, after.findings, { now: '2026-12-07T00:00:00.000Z' });
  assert.ok(e2.some((e) => e.type === 'FINDING_RESOLVED'));
  const open = [...replay([...e1, ...e2]).values()].filter((s) => s.status !== 'resolved');
  assert.equal(open.length, after.findings.length);
});

test('replay orders by seq and acknowledge transitions state', () => {
  const { findings } = scan(drifted());
  const e1 = applyScan([], findings, { now: NOW });
  const id = findings[0].id;
  const ack = acknowledge(e1, id, { by: 'u2', note: 'known', now: NOW });
  assert.equal(ack.length, 1);
  const shuffled = [...ack, ...e1].reverse();
  const s = replay(shuffled).get(id);
  assert.equal(s.status, 'acknowledged');
  assert.equal(s.acknowledgedBy, 'u2');
  assert.equal(s.note, 'known');
  assert.deepEqual(s.finding.id, id);
  assert.deepEqual(acknowledge(e1, 'F-doesnotexist', {}), []);
});

test('chunkEntries and KVS store chunk at 200 entries without rewriting full chunks', async () => {
  const entries = Array.from({ length: 450 }, (_, i) => ({ seq: i + 1, at: NOW, type: 'SCAN', findingId: null }));
  assert.deepEqual(chunkEntries(entries).map((c) => c.length), [200, 200, 50]);
  const kvs = createMemoryKvs();
  const store = createStore(kvs);
  await store.appendLedger('DL', entries.slice(0, 250));
  assert.equal((await kvs.get('ledger:DL')).length, 200);
  assert.equal((await kvs.get('ledger:DL:1')).length, 50);
  let writes = 0;
  const origSet = kvs.set;
  kvs.set = async (k, v) => {
    if (k.startsWith('ledger:')) writes++;
    assert.notEqual(k, 'ledger:DL', 'full first chunk must not be rewritten');
    return origSet(k, v);
  };
  await store.appendLedger('DL', entries.slice(250));
  assert.equal(writes, 2);
  assert.deepEqual(await kvs.get('ledgermeta:DL'), { chunks: 3 }, 'chunk-count hint written after the chunks');
  const back = await store.readLedger('DL');
  assert.equal(back.length, 450);
  assert.equal(back.at(-1).seq, 450);
});
