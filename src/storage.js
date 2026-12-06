/**
 * Drift Ledger — KVS storage layer (@forge/kvs), with an in-memory implementation for tests.
 * Created 2026-12-06.
 *
 * Keys: ledger:<projectKey>[:<n>] (append-only entries, chunked by 200), ledgermeta:<projectKey>
 *       ({chunks: n}, a read hint so chunks can be fetched in parallel), reqcache:<projectKey>,
 *       config:<projectKey>, demo:<projectKey>, reqhist:<projectKey>:<reqId> (observed Notion versions),
 *       reqhistindex:<projectKey> (list of reqIds with a reqhist key, so resetDemo can clear them),
 *       notionmeta (non-secret token metadata), admindefaults. The Notion token itself lives in the
 *       encrypted secret store (kvs.setSecret('notion:token')), never in a plain key.
 */
'use strict';

const { CHUNK_SIZE, chunkEntries } = require('./engine/ledger');

function defaultKvs() {
  return require('@forge/kvs').kvs;
}

/** Simple Map-backed KVS stand-in (get/set/delete) for unit tests and dry runs. */
function createMemoryKvs() {
  const map = new Map();
  const secrets = new Map();
  return {
    map,
    secrets,
    async getSecret(key) {
      return secrets.has(key) ? structuredClone(secrets.get(key)) : undefined;
    },
    async setSecret(key, value) {
      secrets.set(key, structuredClone(value));
    },
    async deleteSecret(key) {
      secrets.delete(key);
    },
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

function metaKey(projectKey) {
  return `ledgermeta:${projectKey}`;
}

const MAX_CHUNKS = 10000;

/** Rejection of a ledger read cancelled through its signal (e.g. after a failed permission check). */
class LedgerReadCancelled extends Error {
  constructor() {
    super('Ledger read cancelled');
    this.name = 'LedgerReadCancelled';
    this.code = 'CANCELLED';
  }
}

/**
 * Per-invocation memo over a KVS client: the same key is never read twice in one invocation (concurrent
 * readers share one in-flight promise). Writes go through and refresh the memo. Callers receive clones,
 * so a caller mutating a value cannot affect another reader. `track(promise)` (optional) times reads.
 */
function createMemoKvs(getBase, { track } = {}) {
  const memo = new Map();
  const base = typeof getBase === 'function' ? getBase : () => getBase;
  const clone = (v) => (v === undefined || v === null ? v : structuredClone(v));
  return {
    memo,
    get(key) {
      if (!memo.has(key)) {
        const p = Promise.resolve().then(() => base().get(key));
        memo.set(key, p);
        p.catch(() => memo.get(key) === p && memo.delete(key));
      }
      const shared = memo.get(key);
      return (track ? track(shared) : shared).then(clone);
    },
    async set(key, value) {
      memo.delete(key);
      await base().set(key, value);
      memo.set(key, Promise.resolve(clone(value)));
    },
    async delete(key) {
      memo.delete(key);
      await base().delete(key);
    },
    // Secrets bypass the memo entirely: a secret value is never cached in the memo map.
    getSecret(key) {
      return base().getSecret(key);
    },
    setSecret(key, value) {
      return base().setSecret(key, value);
    },
    deleteSecret(key) {
      return base().deleteSecret(key);
    },
  };
}

function createStore(kvsArg) {
  let kvsInstance = kvsArg || null;
  const kvs = () => kvsInstance || (kvsInstance = defaultKvs());

  /**
   * Read all chunks. Wave 1 fetches the chunk-count hint plus chunks 0 and 1 in parallel; if the hint says
   * there are more, the rest are fetched in one parallel wave. The sequential loop below then validates the
   * prefetched chunks with the original stop rules (empty or partial chunk ends the ledger), and keeps
   * reading sequentially if the hint is missing (legacy data) or stale, so a hint can never truncate data.
   *
   * `signal` (optional AbortSignal, or any object with `aborted` / `cancelled`): once set, no further chunk
   * reads are started and the read rejects with a LedgerReadCancelled error. Gets already in flight finish.
   */
  async function readLedger(projectKey, { signal } = {}) {
    const checkCancelled = () => {
      if (signal && (signal.aborted || signal.cancelled)) throw new LedgerReadCancelled();
    };
    checkCancelled();
    const [meta, c0, c1] = await Promise.all([kvs().get(metaKey(projectKey)), kvs().get(chunkKey(projectKey, 0)), kvs().get(chunkKey(projectKey, 1))]);
    const known = new Map([
      [0, c0],
      [1, c1],
    ]);
    const hint = meta && Number.isInteger(meta.chunks) ? Math.min(Math.max(meta.chunks, 0), MAX_CHUNKS) : 0;
    const fullStart = Array.isArray(c0) && c0.length === CHUNK_SIZE && Array.isArray(c1) && c1.length === CHUNK_SIZE;
    checkCancelled();
    if (hint > 2 && fullStart) {
      const rest = await Promise.all(Array.from({ length: hint - 2 }, (_, i) => kvs().get(chunkKey(projectKey, i + 2))));
      rest.forEach((c, i) => known.set(i + 2, c));
    }
    const entries = [];
    for (let n = 0; n < MAX_CHUNKS; n++) {
      if (!known.has(n)) checkCancelled();
      const chunk = known.has(n) ? known.get(n) : await kvs().get(chunkKey(projectKey, n));
      if (!Array.isArray(chunk) || chunk.length === 0) break;
      entries.push(...chunk);
      if (chunk.length < CHUNK_SIZE) break;
    }
    return entries;
  }

  /**
   * Append entries; only the last (partial) chunk and new chunks are rewritten. Prior entries are never
   * altered. Chunks are written before the chunk-count hint, so a failed hint write leaves a stale-low
   * hint, which readLedger tolerates.
   */
  async function appendLedger(projectKey, newEntries, existing) {
    if (!newEntries || newEntries.length === 0) return existing || (await readLedger(projectKey));
    const current = existing || (await readLedger(projectKey));
    const all = [...current, ...newEntries];
    const firstDirty = Math.floor(current.length / CHUNK_SIZE);
    const chunks = chunkEntries(all, CHUNK_SIZE);
    for (let n = firstDirty; n < chunks.length; n++) {
      await kvs().set(chunkKey(projectKey, n), chunks[n]);
    }
    await kvs().set(metaKey(projectKey), { chunks: chunks.length });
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
    async getReqHistory(projectKey, reqId) {
      return (await kvs().get(reqHistKey(projectKey, reqId))) || null;
    },
    async setReqHistory(projectKey, reqId, hist) {
      await kvs().set(reqHistKey(projectKey, reqId), hist);
    },
    async getReqHistIndex(projectKey) {
      const v = await kvs().get(`reqhistindex:${projectKey}`);
      return Array.isArray(v) ? v : [];
    },
    async setReqHistIndex(projectKey, ids) {
      await kvs().set(`reqhistindex:${projectKey}`, ids);
    },
    async getNotionMeta() {
      return (await kvs().get('notionmeta')) || null;
    },
    async setNotionMeta(meta) {
      await kvs().set('notionmeta', meta);
    },
    async deleteNotionMeta() {
      await kvs().delete('notionmeta');
    },
    async getAdminDefaults() {
      return (await kvs().get('admindefaults')) || null;
    },
    async setAdminDefaults(v) {
      await kvs().set('admindefaults', v);
    },
    /** Encrypted secret store (kvs.getSecret / setSecret / deleteSecret). */
    getSecret: (key) => kvs().getSecret(key),
    setSecret: (key, value) => kvs().setSecret(key, value),
    deleteSecret: (key) => kvs().deleteSecret(key),
    /**
     * Delete every per-project key written by scans and the demo: demo:, ledger chunks, ledgermeta:,
     * reqcache:, reqhist:* (via reqhistindex:). config: is kept. Returns the deleted key names.
     */
    async clearProjectData(projectKey) {
      const keys = [`demo:${projectKey}`];
      const meta = await kvs().get(metaKey(projectKey));
      const hinted = meta && Number.isInteger(meta.chunks) ? Math.min(Math.max(meta.chunks, 0), MAX_CHUNKS) : 0;
      // Walk chunks until the first missing one (covers a stale-low hint), at least up to the hint.
      for (let n = 0; n < MAX_CHUNKS; n++) {
        if (n >= hinted && (await kvs().get(chunkKey(projectKey, n))) === undefined) break;
        keys.push(chunkKey(projectKey, n));
      }
      keys.push(metaKey(projectKey), `reqcache:${projectKey}`);
      const idx = await kvs().get(`reqhistindex:${projectKey}`);
      const ids = Array.isArray(idx) ? idx : [];
      for (const id of ids) keys.push(reqHistKey(projectKey, id));
      keys.push(`reqhistindex:${projectKey}`);
      for (const k of keys) await kvs().delete(k);
      return keys;
    },
  };
}

function reqHistKey(projectKey, reqId) {
  return `reqhist:${projectKey}:${reqId}`;
}

module.exports = { createStore, createMemoryKvs, createMemoKvs, chunkKey, metaKey, reqHistKey, LedgerReadCancelled };
