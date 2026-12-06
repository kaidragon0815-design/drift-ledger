/**
 * Drift Ledger — KVS storage layer (@forge/kvs), with an in-memory implementation for tests.
 * Created 2026-12-06.
 *
 * Keys: ledger:<projectKey>[:<n>] (append-only entries, chunked by 200), reqcache:<projectKey>,
 *       config:<projectKey>, demo:<projectKey>
 */
'use strict';

const { CHUNK_SIZE, chunkEntries } = require('./engine/ledger');

function defaultKvs() {
  return require('@forge/kvs').kvs;
}

/** Simple Map-backed KVS stand-in (get/set/delete) for unit tests and dry runs. */
function createMemoryKvs() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : undefined;
    },
    async set(key, value) {
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

function chunkKey(projectKey, n) {
  return n === 0 ? `ledger:${projectKey}` : `ledger:${projectKey}:${n}`;
}

function createStore(kvsArg) {
  let kvsInstance = kvsArg || null;
  const kvs = () => kvsInstance || (kvsInstance = defaultKvs());

  async function readLedger(projectKey) {
    const entries = [];
    for (let n = 0; n < 10000; n++) {
      const chunk = await kvs().get(chunkKey(projectKey, n));
      if (!Array.isArray(chunk) || chunk.length === 0) break;
      entries.push(...chunk);
      if (chunk.length < CHUNK_SIZE) break;
    }
    return entries;
  }

  /** Append entries; only the last (partial) chunk and new chunks are rewritten. Prior entries are never altered. */
  async function appendLedger(projectKey, newEntries, existing) {
    if (!newEntries || newEntries.length === 0) return existing || (await readLedger(projectKey));
    const current = existing || (await readLedger(projectKey));
    const all = [...current, ...newEntries];
    const firstDirty = Math.floor(current.length / CHUNK_SIZE);
    const chunks = chunkEntries(all, CHUNK_SIZE);
    for (let n = firstDirty; n < chunks.length; n++) {
      await kvs().set(chunkKey(projectKey, n), chunks[n]);
    }
    return all;
  }

  return {
    readLedger,
    appendLedger,
    async getConfig(projectKey) {
      return (await kvs().get(`config:${projectKey}`)) || null;
    },
    async setConfig(projectKey, config) {
      await kvs().set(`config:${projectKey}`, config);
    },
    async getReqCache(projectKey) {
      return (await kvs().get(`reqcache:${projectKey}`)) || null;
    },
    async setReqCache(projectKey, cache) {
      await kvs().set(`reqcache:${projectKey}`, cache);
    },
    async getDemo(projectKey) {
      return (await kvs().get(`demo:${projectKey}`)) || null;
    },
    async setDemo(projectKey, demo) {
      await kvs().set(`demo:${projectKey}`, demo);
    },
  };
}

module.exports = { createStore, createMemoryKvs, chunkKey };
