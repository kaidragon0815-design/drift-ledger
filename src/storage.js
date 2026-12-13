/**
 * Drift Ledger — KVS storage layer (@forge/kvs), with an in-memory implementation for tests.
 * Created 2026-12-06.
 *
 * Keys: ledger:<projectKey>[:<n>] (append-only entries, chunked by 200), ledgermeta:<projectKey>
 *       ({chunks: n}, a read hint so chunks can be fetched in parallel), reqcache:<projectKey>,
 *       config:<projectKey>, demo:<projectKey>, reqhist:<projectKey>:<reqId> (observed Notion versions),
 *       reqhistindex:<projectKey> ({v:2, scan, seen:{reqId: scan}}: every reqId with a reqhist key, written
 *       BEFORE the reqhist value so clearProjectData never misses one; old ids are pruned),
 *       notionmeta (non-secret token metadata), admindefaults. The Notion token itself lives in the
 *       encrypted secret store (kvs.setSecret('notion:token')), never in a plain key.
 */
'use strict';

const { CHUNK_SIZE, chunkEntries, boundEntryForStorage, attachHashChain, lastSeq } = require('./engine/ledger');
const { mapLimit } = require('./concurrency');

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
const DELETE_CONCURRENCY = 8;
const REQCACHE_SHARD_LIMIT = 180 * 1024;
const AUTOSCAN_BUCKET_SIZE = 200;
const REQHIST_BUCKETS = 20;

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

function shardKeyFor(baseKey, gen, idx) {
  return gen ? `${baseKey}:v${gen}:shard:${idx}` : `${baseKey}:shard:${idx}`;
}

function reqHistBucketIndex(reqId) {
  const s = String(reqId || '');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h % REQHIST_BUCKETS;
}

function reqHistBucketKey(projectKey, bucketIdx) {
  return `reqhistb:${projectKey}:${bucketIdx}`;
}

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
    invalidateKey(key) {
      memo.delete(key);
    },
    invalidatePrefix(prefix) {
      for (const k of [...memo.keys()]) {
        if (k === prefix || k.startsWith(`${prefix}:`)) memo.delete(k);
      }
    },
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
    async getSecret(key) {
      const b = base();
      return b && typeof b.getSecret === 'function' ? b.getSecret(key) : undefined;
    },
    async setSecret(key, value) {
      const b = base();
      if (b && typeof b.setSecret === 'function') return b.setSecret(key, value);
    },
    async deleteSecret(key) {
      const b = base();
      if (b && typeof b.deleteSecret === 'function') return b.deleteSecret(key);
    },
  };
}

function createStore(kvsArg) {
  let kvsInstance = kvsArg || null;
  const kvs = () => kvsInstance || (kvsInstance = defaultKvs());

  /** Generic transparent KVS sharding with generation-tagged atomic switch to eliminate read/write shard tearing. */
  async function readShardedValue(baseKey) {
    const raw = await kvs().get(baseKey);
    if (!raw || typeof raw !== 'object' || !raw.__sharded || !Number.isInteger(raw.shards) || raw.shards <= 0) {
      return raw;
    }
    const gen = Number.isInteger(raw.gen) && raw.gen > 0 ? raw.gen : 0;
    const parts = await mapLimit(Array.from({ length: raw.shards }, (_, i) => i), 6, (i) => kvs().get(shardKeyFor(baseKey, gen, i)));
    const jsonStr = parts.map((p) => (typeof p === 'string' ? p : '')).join('');
    try {
      return jsonStr ? JSON.parse(jsonStr) : null;
    } catch {
      return null;
    }
  }

  async function cleanupShards(baseKey, gen, count) {
    if (!count || count <= 0) return;
    await mapLimit(Array.from({ length: count }, (_, i) => i), DELETE_CONCURRENCY, (i) =>
      kvs().delete(shardKeyFor(baseKey, gen, i)).catch(() => {}),
    );
  }

  async function writeShardedValue(baseKey, value) {
    const jsonStr = JSON.stringify(value);
    const prev = await kvs().get(baseKey).catch(() => null);
    const prevShards = prev && prev.__sharded && Number.isInteger(prev.shards) ? prev.shards : 0;
    const prevGen = prev && prev.__sharded && Number.isInteger(prev.gen) && prev.gen > 0 ? prev.gen : 0;
    if (Buffer.byteLength(jsonStr, 'utf8') <= REQCACHE_SHARD_LIMIT) {
      await kvs().set(baseKey, value);
      if (prevShards > 0) await cleanupShards(baseKey, prevGen, prevShards);
      return;
    }
    // Slice conservatively by 50k UTF-16 code units (worst-case 3-byte CJK = 150 KiB < 240 KiB limit) on safe surrogate boundaries.
    const slices = [];
    let pos = 0;
    while (pos < jsonStr.length) {
      let end = Math.min(pos + 50000, jsonStr.length);
      if (end < jsonStr.length && jsonStr.charCodeAt(end - 1) >= 0xd800 && jsonStr.charCodeAt(end - 1) <= 0xdbff) {
        end -= 1;
      }
      slices.push(jsonStr.slice(pos, end));
      pos = end;
    }
    const nextGen = (prevGen % 1000000) + 1;
    await mapLimit(
      slices.map((s, i) => [i, s]),
      5,
      ([i, s]) => kvs().set(shardKeyFor(baseKey, nextGen, i), s),
    );
    await kvs().set(baseKey, { __sharded: true, gen: nextGen, shards: slices.length });
    if (prevShards > 0) {
      await cleanupShards(baseKey, prevGen, prevShards);
    }
  }

  async function deleteShardedValue(baseKey) {
    const cur = await kvs().get(baseKey).catch(() => null);
    if (cur && cur.__sharded && Number.isInteger(cur.shards)) {
      const curGen = Number.isInteger(cur.gen) && cur.gen > 0 ? cur.gen : 0;
      await cleanupShards(baseKey, curGen, cur.shards);
    }
    await kvs().delete(baseKey).catch(() => {});
  }

  async function readBucketedRegistry(baseKey) {
    const meta = await kvs().get(`${baseKey}:meta`);
    if (meta && Number.isInteger(meta.buckets) && meta.buckets > 0) {
      const lists = await mapLimit(Array.from({ length: meta.buckets }, (_, i) => i), 6, (i) => kvs().get(`${baseKey}:${i}`));
      const out = [];
      for (const l of lists) if (Array.isArray(l)) for (const k of l) if (typeof k === 'string' && k && !out.includes(k)) out.push(k);
      return out;
    }
    const list = await kvs().get(baseKey);
    return Array.isArray(list) ? list.filter((k) => typeof k === 'string' && k) : [];
  }

  async function writeBucketedRegistry(baseKey, list, { legacyMirror = false } = {}) {
    if (list.length <= AUTOSCAN_BUCKET_SIZE && !(await kvs().get(`${baseKey}:meta`).catch(() => null))) {
      await kvs().set(baseKey, list);
      return list;
    }
    const buckets = [];
    for (let i = 0; i < list.length; i += AUTOSCAN_BUCKET_SIZE) buckets.push(list.slice(i, i + AUTOSCAN_BUCKET_SIZE));
    await mapLimit(
      buckets.map((b, i) => [i, b]),
      5,
      ([i, b]) => kvs().set(`${baseKey}:${i}`, b),
    );
    await kvs().set(`${baseKey}:meta`, { buckets: buckets.length, total: list.length });
    if (legacyMirror) await kvs().set(baseKey, list.slice(-AUTOSCAN_BUCKET_SIZE));
    return list;
  }

  async function addToBucketedRegistry(baseKey, key, opts) {
    const cur = await readBucketedRegistry(baseKey);
    if (cur.includes(key)) return cur;
    return writeBucketedRegistry(baseKey, [...cur, key], opts);
  }

  async function removeFromBucketedRegistry(baseKey, key, opts) {
    const cur = await readBucketedRegistry(baseKey);
    if (!cur.includes(key)) return cur;
    return writeBucketedRegistry(baseKey, cur.filter((k) => k !== key), opts);
  }

  /**
   * Read all chunks. Wave 1 fetches the chunk-count hint plus chunks 0 and 1 in parallel; if the hint says
   * there are more, the rest are fetched in one parallel wave. The sequential loop below then validates the
   * prefetched chunks with the original stop rules (empty or partial chunk ends the ledger), and keeps
   * reading sequentially if the hint is missing (legacy data) or stale, so a hint can never truncate data.
   *
   * `signal` (optional AbortSignal, or any object with `aborted` / `cancelled`): once set, no further chunk
   * reads are started and the read rejects with a LedgerReadCancelled error. Gets already in flight finish.
   */
  async function readLedger(projectKey, { signal, fresh = false } = {}) {
    if (fresh) {
      if (typeof kvs().invalidateKey === 'function') kvs().invalidateKey(metaKey(projectKey));
      if (typeof kvs().invalidatePrefix === 'function') kvs().invalidatePrefix(`ledger:${projectKey}`);
    }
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
      const indices = Array.from({ length: hint - 2 }, (_, i) => i + 2);
      const rest = await mapLimit(indices, 10, (n) => kvs().get(chunkKey(projectKey, n)));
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
   * altered. Bounded via engine.boundEntryForStorage so no chunk exceeds 240 KiB, and guarded by optimistic
   * sequence comparison (`ledgerhead:<pk>`) with automatic rebase retry on concurrent writers.
   */
  async function appendLedger(projectKey, newEntries, existing, { hmacKey = null, rebase = null } = {}) {
    if (!newEntries || newEntries.length === 0) return existing || (await readLedger(projectKey));
    const headKey = `ledgerhead:${projectKey}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      let current = existing && attempt === 0 ? existing : await readLedger(projectKey, { fresh: attempt > 0 });
      const curLastSeq = lastSeq(current);
      if (attempt === 0) {
        if (typeof kvs().invalidateKey === 'function') kvs().invalidateKey(headKey);
        const head = await kvs().get(headKey);
        if (head && Number.isInteger(head.lastSeq) && head.lastSeq > curLastSeq) {
          current = await readLedger(projectKey, { fresh: true });
        }
      }
      const latestSeq = lastSeq(current);
      const firstNewMinSeq = newEntries[0] && newEntries[0].seq ? newEntries[0].seq : 0;
      let batch = newEntries;
      if (attempt > 0 || (firstNewMinSeq > 0 && firstNewMinSeq <= latestSeq)) {
        if (typeof rebase === 'function') {
          batch = rebase(current);
        } else {
          let seqCursor = latestSeq;
          const reseqed = newEntries.map((e) => ({ ...e, seq: ++seqCursor }));
          const hasAnyHash = current.some((e) => Boolean(e && e.hash)) || newEntries.some((e) => Boolean(e && e.hash));
          batch = hasAnyHash ? attachHashChain(reseqed, current, { hmacKey }) : reseqed;
        }
      }
      if (!batch || !batch.length) return current;
      const boundedNew = batch.map((e) => (e && e.hash ? e : boundEntryForStorage(e, 1150)));
      // Re-check head immediately before chunk write to narrow CAS race window.
      if (typeof kvs().invalidateKey === 'function') kvs().invalidateKey(headKey);
      const headNow = await kvs().get(headKey);
      if (attempt < 2 && headNow && Number.isInteger(headNow.lastSeq) && headNow.lastSeq > latestSeq) {
        await sleepMs(15 + Math.floor(Math.random() * 35));
        continue;
      }
      const all = [...current, ...boundedNew];
      const firstDirty = Math.floor(current.length / CHUNK_SIZE);
      const chunks = chunkEntries(all, CHUNK_SIZE);
      for (let n = firstDirty; n < chunks.length; n++) {
        await kvs().set(chunkKey(projectKey, n), chunks[n]);
      }
      await kvs().set(metaKey(projectKey), { chunks: chunks.length });
      const tail = all[all.length - 1];
      await kvs().set(headKey, { lastSeq: lastSeq(all), lastHash: (tail && tail.hash) || null });
      return all;
    }
    throw new Error(`Concurrent ledger write conflict in ${projectKey}; retry scan`);
  }

  return {
    readLedger,
    appendLedger,
    async getLedgerHead(projectKey, { fresh = false } = {}) {
      const key = `ledgerhead:${projectKey}`;
      if (fresh && typeof kvs().invalidateKey === 'function') kvs().invalidateKey(key);
      return (await kvs().get(key)) || null;
    },
    async getConfig(projectKey) {
      return (await kvs().get(`config:${projectKey}`)) || null;
    },
    /** Pending write confirmation: at most MAX_CONFIRM_SLOTS per (account, action), supporting fresh read for CAS. */
    async getConfirmTicket(ownerHash, action, { fresh = false } = {}) {
      const key = `confirmticket:${ownerHash}:${action}`;
      if (fresh && typeof kvs().invalidateKey === 'function') kvs().invalidateKey(key);
      return (await kvs().get(key)) || null;
    },
    async setConfirmTicket(ownerHash, action, value) {
      await kvs().set(`confirmticket:${ownerHash}:${action}`, value);
    },
    async deleteConfirmTicket(ownerHash, action) {
      await kvs().delete(`confirmticket:${ownerHash}:${action}`);
    },
    async setConfig(projectKey, config) {
      await kvs().set(`config:${projectKey}`, config);
    },
    async getReqCache(projectKey) {
      const base = await kvs().get(`reqcache:${projectKey}`);
      if (!base) return null;
      if (!base.sharded || !Number.isInteger(base.shards) || base.shards <= 0) return base;
      const gen = Number.isInteger(base.gen) && base.gen > 0 ? base.gen : 0;
      const shardPrefix = gen ? `reqcache:${projectKey}:v${gen}:shard:` : `reqcache:${projectKey}:shard:`;
      const shardIndices = Array.from({ length: base.shards }, (_, i) => i);
      const parts = await mapLimit(shardIndices, 6, (i) => kvs().get(`${shardPrefix}${i}`));
      const requirements = [];
      for (const p of parts) {
        if (Array.isArray(p)) requirements.push(...p);
      }
      const header = { ...base };
      delete header.sharded;
      delete header.shards;
      delete header.gen;
      return { ...header, requirements };
    },
    async setReqCache(projectKey, cache) {
      if (!cache) {
        await kvs().set(`reqcache:${projectKey}`, cache);
        return;
      }
      const prev = await kvs().get(`reqcache:${projectKey}`).catch(() => null);
      const prevShards = prev && prev.sharded && Number.isInteger(prev.shards) ? prev.shards : 0;
      const prevGen = prev && Number.isInteger(prev.gen) && prev.gen > 0 ? prev.gen : 0;
      const prevPrefix = prevGen ? `reqcache:${projectKey}:v${prevGen}:shard:` : `reqcache:${projectKey}:shard:`;
      if (Buffer.byteLength(JSON.stringify(cache), 'utf8') <= REQCACHE_SHARD_LIMIT) {
        await kvs().set(`reqcache:${projectKey}`, cache);
        if (prevShards > 0) {
          await mapLimit(Array.from({ length: prevShards }, (_, i) => i), DELETE_CONCURRENCY, (i) => kvs().delete(`${prevPrefix}${i}`).catch(() => {}));
        }
        return;
      }
      const nextGen = prevGen + 1;
      const nextPrefix = `reqcache:${projectKey}:v${nextGen}:shard:`;
      const reqs = Array.isArray(cache.requirements) ? cache.requirements : [];
      const shards = [];
      let cur = [];
      let curBytes = 2;
      for (const r of reqs) {
        const rb = Buffer.byteLength(JSON.stringify(r), 'utf8') + 1;
        if (cur.length > 0 && curBytes + rb > REQCACHE_SHARD_LIMIT) {
          shards.push(cur);
          cur = [r];
          curBytes = 2 + rb;
        } else {
          cur.push(r);
          curBytes += rb;
        }
      }
      if (cur.length > 0 || shards.length === 0) shards.push(cur);
      await mapLimit(
        shards.map((s, i) => [i, s]),
        5,
        ([i, s]) => kvs().set(`${nextPrefix}${i}`, s),
      );
      const header = { ...cache };
      delete header.requirements;
      await kvs().set(`reqcache:${projectKey}`, { ...header, gen: nextGen, sharded: true, shards: shards.length });
      if (prevShards > 0) {
        await mapLimit(Array.from({ length: prevShards }, (_, i) => i), DELETE_CONCURRENCY, (i) => kvs().delete(`${prevPrefix}${i}`).catch(() => {}));
      }
    },
    async getGateCache(projectKey) {
      return (await readShardedValue(`gatecache:${projectKey}`)) || {};
    },
    async setGateCache(projectKey, value) {
      await writeShardedValue(`gatecache:${projectKey}`, value || {});
    },
    async getSourceCache(cacheKey) {
      return (await readShardedValue(`sourcecache:${cacheKey}`)) || null;
    },
    async setSourceCache(cacheKey, value) {
      if (!value) {
        await deleteShardedValue(`sourcecache:${cacheKey}`);
        return;
      }
      await writeShardedValue(`sourcecache:${cacheKey}`, value);
    },
    async getDemo(projectKey) {
      return (await kvs().get(`demo:${projectKey}`)) || null;
    },
    async setDemo(projectKey, demo) {
      await kvs().set(`demo:${projectKey}`, demo);
    },
    async getReqHistory(projectKey, reqId) {
      const bucket = await kvs().get(reqHistBucketKey(projectKey, reqHistBucketIndex(reqId))).catch(() => null);
      if (bucket && typeof bucket === 'object' && Object.prototype.hasOwnProperty.call(bucket, reqId)) {
        return bucket[reqId] || null;
      }
      return (await kvs().get(reqHistKey(projectKey, reqId))) || null;
    },
    async setReqHistory(projectKey, reqId, hist) {
      await kvs().set(reqHistKey(projectKey, reqId), hist);
      const bKey = reqHistBucketKey(projectKey, reqHistBucketIndex(reqId));
      const prev = await kvs().get(bKey).catch(() => null);
      const next = prev && typeof prev === 'object' ? { ...prev, [reqId]: hist } : { [reqId]: hist };
      if (Buffer.byteLength(JSON.stringify(next), 'utf8') <= REQCACHE_SHARD_LIMIT) {
        await kvs().set(bKey, next);
      }
    },
    async deleteReqHistory(projectKey, reqId) {
      const bKey = reqHistBucketKey(projectKey, reqHistBucketIndex(reqId));
      const prev = await kvs().get(bKey).catch(() => null);
      if (prev && typeof prev === 'object' && Object.prototype.hasOwnProperty.call(prev, reqId)) {
        const next = { ...prev };
        delete next[reqId];
        if (Object.keys(next).length === 0) await kvs().delete(bKey).catch(() => {});
        else await kvs().set(bKey, next).catch(() => {});
      }
      await kvs().delete(reqHistKey(projectKey, reqId)).catch(() => {});
    },
    async getReqHistoriesBatch(projectKey, reqIds) {
      const ids = [...new Set((Array.isArray(reqIds) ? reqIds : []).filter(Boolean))];
      const out = new Map();
      if (!ids.length) return out;
      const byBucket = new Map();
      for (const id of ids) {
        const b = reqHistBucketIndex(id);
        if (!byBucket.has(b)) byBucket.set(b, []);
        byBucket.get(b).push(id);
      }
      const legacyMissing = [];
      await mapLimit([...byBucket.entries()], 6, async ([b, bIds]) => {
        const bucket = (await kvs().get(reqHistBucketKey(projectKey, b)).catch(() => null)) || {};
        for (const id of bIds) {
          if (Object.prototype.hasOwnProperty.call(bucket, id) && bucket[id]) out.set(id, bucket[id]);
          else legacyMissing.push(id);
        }
      });
      if (legacyMissing.length) {
        await mapLimit(legacyMissing, 10, async (id) => {
          const val = await kvs().get(reqHistKey(projectKey, id)).catch(() => null);
          if (val) out.set(id, val);
        });
      }
      return out;
    },
    async setReqHistoriesBatch(projectKey, updatesMap) {
      const entries = updatesMap instanceof Map ? [...updatesMap.entries()] : Object.entries(updatesMap || {});
      if (!entries.length) return;
      await mapLimit(entries, 10, ([id, hist]) => kvs().set(reqHistKey(projectKey, id), hist));
      const byBucket = new Map();
      for (const [id, hist] of entries) {
        const b = reqHistBucketIndex(id);
        if (!byBucket.has(b)) byBucket.set(b, []);
        byBucket.get(b).push([id, hist]);
      }
      await mapLimit([...byBucket.entries()], 6, async ([b, pairs]) => {
        const bKey = reqHistBucketKey(projectKey, b);
        const prev = (await kvs().get(bKey).catch(() => null)) || {};
        const next = { ...prev };
        for (const [id, hist] of pairs) next[id] = hist;
        if (Buffer.byteLength(JSON.stringify(next), 'utf8') <= REQCACHE_SHARD_LIMIT) {
          await kvs().set(bKey, next);
        } else {
          const trimmed = Object.fromEntries(
            Object.entries(next).map(([id, h]) => [id, h && Array.isArray(h.history) ? { ...h, history: h.history.slice(-2) } : h]),
          );
          if (Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= REQCACHE_SHARD_LIMIT) {
            await kvs().set(bKey, trimmed);
          }
        }
      });
    },
    async deleteReqHistoriesBatch(projectKey, reqIds) {
      const ids = [...new Set((Array.isArray(reqIds) ? reqIds : []).filter(Boolean))];
      if (!ids.length) return;
      const byBucket = new Map();
      for (const id of ids) {
        const b = reqHistBucketIndex(id);
        if (!byBucket.has(b)) byBucket.set(b, []);
        byBucket.get(b).push(id);
      }
      await mapLimit([...byBucket.entries()], 6, async ([b, bIds]) => {
        const bKey = reqHistBucketKey(projectKey, b);
        const prev = await kvs().get(bKey).catch(() => null);
        if (prev && typeof prev === 'object') {
          const next = { ...prev };
          let changed = false;
          for (const id of bIds) {
            if (Object.prototype.hasOwnProperty.call(next, id)) {
              delete next[id];
              changed = true;
            }
          }
          if (changed) {
            if (Object.keys(next).length === 0) await kvs().delete(bKey).catch(() => {});
            else await kvs().set(bKey, next).catch(() => {});
          }
        }
      });
      await mapLimit(ids, DELETE_CONCURRENCY, (id) => kvs().delete(reqHistKey(projectKey, id)).catch(() => {}));
    },
    /**
     * Index of reqhist keys: { v: 2, scan: <observing scans so far>, seen: { <reqId>: <scan last seen> } }.
     * A legacy plain array of ids is read as "seen at scan 0".
     */
    async getReqHistIndex(projectKey) {
      return normalizeReqHistIndex(await kvs().get(`reqhistindex:${projectKey}`));
    },
    async setReqHistIndex(projectKey, index) {
      await kvs().set(`reqhistindex:${projectKey}`, normalizeReqHistIndex(index));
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
    /** Registry of project keys monitored by background scheduled scans (bucketed, unlimited projects). */
    async getAutoScanProjects() {
      return readBucketedRegistry('projects:autoscan');
    },
    async registerAutoScanProject(projectKey) {
      return addToBucketedRegistry('projects:autoscan', projectKey, { legacyMirror: true });
    },
    async unregisterAutoScanProject(projectKey) {
      return removeFromBucketedRegistry('projects:autoscan', projectKey, { legacyMirror: true });
    },
    async getPortfolioProjectKeys() {
      const [indexed, legacy] = await Promise.all([readBucketedRegistry('portfolio:index'), kvs().get('portfolio:summary').catch(() => null)]);
      const out = [...indexed];
      if (legacy && typeof legacy === 'object') {
        for (const k of Object.keys(legacy)) if (k && !out.includes(k)) out.push(k);
      }
      return out;
    },
    async getPortfolioSummary({ projectKeys = null } = {}) {
      if (Array.isArray(projectKeys) && projectKeys.length === 0) return {};
      const keys = Array.isArray(projectKeys) ? projectKeys : await this.getPortfolioProjectKeys();
      if (!keys.length) return (await kvs().get('portfolio:summary').catch(() => null)) || {};
      const legacy = await kvs().get('portfolio:summary').catch(() => null);
      const rows = await mapLimit(keys, 8, async (pk) => [pk, (await kvs().get(`portfolio:proj:${pk}`).catch(() => null)) || (legacy && legacy[pk]) || null]);
      const out = {};
      for (const [pk, val] of rows) if (val) out[pk] = val;
      return out;
    },
    async upsertPortfolioProject(projectKey, summary) {
      await kvs().set(`portfolio:proj:${projectKey}`, summary);
      await addToBucketedRegistry('portfolio:index', projectKey);
      return summary;
    },
    async removePortfolioProject(projectKey) {
      await kvs().delete(`portfolio:proj:${projectKey}`).catch(() => {});
      await removeFromBucketedRegistry('portfolio:index', projectKey);
      const legacy = await kvs().get('portfolio:summary').catch(() => null);
      if (legacy && Object.prototype.hasOwnProperty.call(legacy, projectKey)) {
        const next = { ...legacy };
        delete next[projectKey];
        await kvs().set('portfolio:summary', next).catch(() => {});
      }
      return true;
    },
    async getSiteDeletions({ includeArchive = false } = {}) {
      const recent = await kvs().get('siteaudit:deletions');
      const tail = Array.isArray(recent) ? recent : [];
      if (!includeArchive) return tail;
      const meta = await kvs().get('siteaudit:deletions:meta').catch(() => null);
      const shards = meta && Number.isInteger(meta.shards) ? meta.shards : 0;
      if (!shards) return tail;
      const parts = await mapLimit(Array.from({ length: shards }, (_, i) => i), 6, (i) => kvs().get(`siteaudit:deletions:archive:${i}`).catch(() => []));
      const archived = [];
      for (const p of parts) if (Array.isArray(p)) archived.push(...p);
      return [...archived, ...tail];
    },
    async appendSiteDeletion(entry) {
      const recent = await kvs().get('siteaudit:deletions');
      const cur = Array.isArray(recent) ? recent : [];
      const combined = [...cur, entry];
      if (combined.length < 400) {
        await kvs().set('siteaudit:deletions', combined);
        return combined;
      }
      // Archive in full 200-entry batches to prevent 1-entry KVS shard fragmentation.
      const overflow = combined.slice(0, 200);
      const keep = combined.slice(200);
      const meta = (await kvs().get('siteaudit:deletions:meta').catch(() => null)) || { shards: 0 };
      const idx = Number.isInteger(meta.shards) ? meta.shards : 0;
      await kvs().set(`siteaudit:deletions:archive:${idx}`, overflow);
      await kvs().set('siteaudit:deletions:meta', { shards: idx + 1, archivedCount: (Number(meta.archivedCount) || 0) + overflow.length });
      await kvs().set('siteaudit:deletions', keep);
      return keep;
    },
    async getAutoScanCooldown(projectKey, { fresh = false } = {}) {
      if (fresh && typeof kvs().invalidateKey === 'function') {
        kvs().invalidateKey(`autoscan:cooldown:${projectKey}`);
      }
      return (await kvs().get(`autoscan:cooldown:${projectKey}`)) || null;
    },
    async setAutoScanCooldown(projectKey, value) {
      await kvs().set(`autoscan:cooldown:${projectKey}`, value);
    },
    async getScanStatus(projectKey) {
      return (await readShardedValue(`scanstatus:${projectKey}`)) || null;
    },
    async setScanStatus(projectKey, status) {
      await writeShardedValue(`scanstatus:${projectKey}`, status);
    },
    async getLedgerSnapshot(projectKey) {
      return (await readShardedValue(`ledgersnap:${projectKey}`)) || null;
    },
    async setLedgerSnapshot(projectKey, snap) {
      if (!snap) {
        await deleteShardedValue(`ledgersnap:${projectKey}`);
        return;
      }
      await writeShardedValue(`ledgersnap:${projectKey}`, snap);
    },
    async getAutoScanHealth() {
      return (await kvs().get('admin:autoscanHealth')) || null;
    },
    async setAutoScanHealth(health) {
      await kvs().set('admin:autoscanHealth', health);
    },
    async getAutoScanCursor() {
      return (await kvs().get('autoscan:cursor')) || null;
    },
    async setAutoScanCursor(projectKey) {
      await kvs().set('autoscan:cursor', projectKey || null);
    },
    /** Encrypted secret store (kvs.getSecret / setSecret / deleteSecret). */
    getSecret: (key) => kvs().getSecret(key),
    setSecret: (key, value) => kvs().setSecret(key, value),
    deleteSecret: (key) => kvs().deleteSecret(key),
    /**
     * Delete every per-project key written by scans and the demo: demo:, ledger chunks, ledgermeta:,
     * reqcache:, reqhist:* (via reqhistindex:). config: is kept. Data keys are deleted BEFORE metadata
     * and index keys so a partial failure never orphans chunks or reqhist keys.
     */
    async clearProjectData(projectKey) {
      const dataKeys = [`demo:${projectKey}`];
      const meta = await kvs().get(metaKey(projectKey));
      const hinted = meta && Number.isInteger(meta.chunks) ? Math.min(Math.max(meta.chunks, 0), MAX_CHUNKS) : 0;
      // Walk chunks until the first missing one (covers a stale-low hint), at least up to the hint.
      for (let n = 0; n < MAX_CHUNKS; n++) {
        if (n >= hinted && (await kvs().get(chunkKey(projectKey, n))) === undefined) break;
        dataKeys.push(chunkKey(projectKey, n));
      }
      const rc = await kvs().get(`reqcache:${projectKey}`).catch(() => null);
      dataKeys.push(`reqcache:${projectKey}`);
      if (rc && rc.sharded && Number.isInteger(rc.shards)) {
        const rcGen = Number.isInteger(rc.gen) && rc.gen > 0 ? rc.gen : 0;
        const maxSweep = Math.max(rc.shards, 8);
        if (rcGen > 0) {
          for (let i = 0; i < rc.shards; i++) dataKeys.push(`reqcache:${projectKey}:v${rcGen}:shard:${i}`);
          if (rcGen > 1) {
            for (let i = 0; i < maxSweep; i++) dataKeys.push(`reqcache:${projectKey}:v${rcGen - 1}:shard:${i}`);
          }
        }
        for (let i = 0; i < maxSweep; i++) dataKeys.push(`reqcache:${projectKey}:shard:${i}`);
      }
      await deleteShardedValue(`gatecache:${projectKey}`);
      await deleteShardedValue(`scanstatus:${projectKey}`);
      await deleteShardedValue(`ledgersnap:${projectKey}`);
      const ids = Object.keys(normalizeReqHistIndex(await kvs().get(`reqhistindex:${projectKey}`)).seen);
      for (const id of ids) dataKeys.push(reqHistKey(projectKey, id));
      for (let b = 0; b < REQHIST_BUCKETS; b++) dataKeys.push(reqHistBucketKey(projectKey, b));
      await mapLimit(dataKeys, DELETE_CONCURRENCY, (k) => kvs().delete(k));
      const tailKeys = [metaKey(projectKey), `ledgerhead:${projectKey}`, `reqhistindex:${projectKey}`, `autoscan:cooldown:${projectKey}`];
      await mapLimit(tailKeys, DELETE_CONCURRENCY, (k) => kvs().delete(k));
      await this.removePortfolioProject(projectKey).catch(() => {});
      return [...dataKeys, ...tailKeys, `gatecache:${projectKey}`, `scanstatus:${projectKey}`, `ledgersnap:${projectKey}`];
    },
    /** Clear all project data INCLUDING config:<pk> and autoscan registration. */
    async clearAllProjectData(projectKey) {
      const deleted = await this.clearProjectData(projectKey);
      await kvs().delete(`config:${projectKey}`);
      await this.unregisterAutoScanProject(projectKey);
      return [...deleted, `config:${projectKey}`];
    },
  };
}

function normalizeReqHistIndex(v) {
  if (Array.isArray(v)) {
    const seen = Object.create(null);
    for (const x of v) if (typeof x === 'string') seen[x] = 0;
    return { v: 2, scan: 0, seen };
  }
  if (v && typeof v === 'object' && v.seen && typeof v.seen === 'object') {
    const seen = Object.create(null);
    for (const [id, n] of Object.entries(v.seen)) seen[id] = Number.isInteger(n) ? n : 0;
    return { v: 2, scan: Number.isInteger(v.scan) ? v.scan : 0, seen };
  }
  return { v: 2, scan: 0, seen: Object.create(null) };
}

function reqHistKey(projectKey, reqId) {
  return `reqhist:${projectKey}:${reqId}`;
}

module.exports = { createStore, createMemoryKvs, createMemoKvs, chunkKey, metaKey, reqHistKey, reqHistBucketKey, reqHistBucketIndex, REQHIST_BUCKETS, normalizeReqHistIndex, LedgerReadCancelled };
