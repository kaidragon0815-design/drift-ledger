/**
 * Drift Ledger — tamper-evident audit anchors (site secret HMAC, Jira checkpoint comments,
 * append-only deletion audit log & offline SOC 2 verification bundle). Created 2026-12-06.
 */
'use strict';

const crypto = require('node:crypto');
const { computeMerkleRoot } = require('./engine/ledger');

const HMAC_SECRET_KEY = 'ledger:hmac-key';

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function stableJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((x) => (x === undefined ? 'null' : stableJson(x))).join(',')}]`;
  const keys = Object.keys(val)
    .filter((k) => val[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(val[k])}`).join(',')}}`;
}

function computeSnapshotHmac(hmacKey, payload) {
  if (!hmacKey || !payload || typeof payload !== 'object') return null;
  return crypto.createHmac('sha256', String(hmacKey)).update(stableJson(payload)).digest('hex');
}

function verifySnapshotHmac(hmacKey, payload, snapHmac) {
  if (!hmacKey) return true;
  if (!snapHmac || typeof snapHmac !== 'string') return false;
  const expected = computeSnapshotHmac(hmacKey, payload);
  return timingSafeHexEqual(snapHmac, expected);
}

/** Read existing site HMAC key without writing (strictly read-only for GET resolvers/actions). */
async function readSiteHmacKey(store) {
  if (!store || typeof store.getSecret !== 'function') return null;
  try {
    const key = await store.getSecret(HMAC_SECRET_KEY);
    return typeof key === 'string' && key.length >= 32 ? key : null;
  } catch {
    return null;
  }
}

/**
 * Retrieve or lazily initialize the site-scoped 256-bit HMAC key inside Forge's encrypted secret store.
 * Returns null gracefully if the storage implementation does not support getSecret/setSecret.
 */
async function ensureSiteHmacKey(store) {
  const existing = await readSiteHmacKey(store);
  if (existing) return existing;
  if (!store || typeof store.setSecret !== 'function') return null;
  const key = crypto.randomBytes(32).toString('hex');
  try {
    await store.setSecret(HMAC_SECRET_KEY, key);
    const verified = await readSiteHmacKey(store);
    return verified || key;
  } catch {
    return null;
  }
}

/**
 * Write an external, Jira-witnessed checkpoint comment on a designated audit issue.
 * Uses only existing `write:jira-work` scope and gives auditors an immutable anchor outside Forge KVS.
 */
async function writeJiraCheckpoint({ jira, issueKey, projectKey, seq = 0, totalEntries = 0, headHash = null, hmac = null, by = null, at = null, reason = 'scan' }) {
  if (!jira || typeof jira.addIssueComment !== 'function' || !issueKey || !headHash) {
    return { written: false, reason: 'unavailable' };
  }
  const hmacPrefix = hmac ? String(hmac).slice(0, 16) : 'none';
  const line = `[DRIFT-LEDGER-CHECKPOINT v1] project=${projectKey} | seq=${seq} | entries=${totalEntries} | headHash=${headHash} | hmacPrefix=${hmacPrefix} | reason=${reason} | by=${by || 'system'} | at=${at || new Date().toISOString()}`;
  try {
    await jira.addIssueComment(issueKey, line);
    return { written: true, issueKey, seq, headHash, hmacPrefix };
  } catch (e) {
    return { written: false, reason: (e && e.message) || 'comment failed' };
  }
}

async function recordSiteDeletionAudit(store, record, hmacKey = null) {
  if (!store || typeof store.appendSiteDeletion !== 'function') return null;
  const existing = typeof store.getSiteDeletions === 'function' ? await store.getSiteDeletions().catch(() => []) : [];
  const prev = Array.isArray(existing) && existing.length ? existing[existing.length - 1] : null;
  const payload = {
    projectKey: record.projectKey,
    by: record.by || null,
    at: record.at || new Date().toISOString(),
    deletedEntries: Number(record.deletedEntries) || 0,
    lastSeq: Number(record.lastSeq) || 0,
    deletedHeadHash: record.deletedHeadHash || null,
    clearLinks: Boolean(record.clearLinks),
    prevDigest: (prev && prev.digest) || null,
  };
  const sigInput = stableJson(payload);
  const digest = crypto.createHash('sha256').update(sigInput).digest('hex');
  const hmac = hmacKey ? crypto.createHmac('sha256', String(hmacKey)).update(digest).digest('hex') : null;
  const entry = { ...payload, digest, ...(hmac ? { hmacPrefix: hmac.slice(0, 16) } : {}) };
  await store.appendSiteDeletion(entry);
  return entry;
}

function verifyDeletionAuditLog(entries, hmacKey = null, { allowUnsignedHmac = false } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return { verified: true, count: 0, hmacVerifiedCount: 0, reason: null };
  let expectedPrev = null;
  let seenHmac = false;
  let hmacVerifiedCount = 0;
  let firstUnsignedIndex = -1;
  for (let i = 0; i < list.length; i += 1) {
    const e = list[i];
    if (!e || typeof e !== 'object' || !e.digest) {
      return { verified: false, count: list.length, brokenAtIndex: i, reason: `Missing deletion digest at index ${i}` };
    }
    const payload = {
      projectKey: e.projectKey,
      by: e.by || null,
      at: e.at || null,
      deletedEntries: Number(e.deletedEntries) || 0,
      lastSeq: Number(e.lastSeq) || 0,
      deletedHeadHash: e.deletedHeadHash || null,
      clearLinks: Boolean(e.clearLinks),
      prevDigest: e.prevDigest || null,
    };
    const expectedDigest = crypto.createHash('sha256').update(stableJson(payload)).digest('hex');
    if (!timingSafeHexEqual(e.digest, expectedDigest)) {
      return { verified: false, count: list.length, brokenAtIndex: i, reason: `Deletion audit digest mismatch at index ${i}` };
    }
    if (i > 0 && expectedPrev && e.prevDigest !== expectedPrev) {
      return { verified: false, count: list.length, brokenAtIndex: i, reason: `Broken deletion audit chain at index ${i}` };
    }
    if (e.hmacPrefix) {
      seenHmac = true;
      if (hmacKey) {
        const expectedPrefix = crypto.createHmac('sha256', String(hmacKey)).update(e.digest).digest('hex').slice(0, 16);
        if (!timingSafeHexEqual(e.hmacPrefix, expectedPrefix)) {
          return { verified: false, count: list.length, brokenAtIndex: i, reason: `Deletion audit HMAC mismatch at index ${i}` };
        }
        hmacVerifiedCount += 1;
      }
    } else {
      if (firstUnsignedIndex === -1) firstUnsignedIndex = i;
      if (seenHmac) {
        return { verified: false, count: list.length, brokenAtIndex: i, reason: `Deletion audit HMAC stripped at index ${i}` };
      }
    }
    expectedPrev = e.digest;
  }
  if (hmacKey && !allowUnsignedHmac && hmacVerifiedCount < list.length) {
    return {
      verified: false,
      count: list.length,
      brokenAtIndex: firstUnsignedIndex >= 0 ? firstUnsignedIndex : 0,
      reason: 'Deletion audit HMAC missing while site HMAC key is active',
    };
  }
  return { verified: true, count: list.length, hmacVerifiedCount, reason: null };
}

async function getSiteDeletionAudit(store) {
  if (!store || typeof store.getSiteDeletions !== 'function') return [];
  return (await store.getSiteDeletions().catch(() => [])) || [];
}

/** Build a self-contained offline verifiable JSON Evidence Bundle for external auditors. */
function buildOfflineAuditBundle({ projectKey, entries = [], integrity = null, checkpointIssueKey = null, filtered = false, generatedAt = null }) {
  const list = Array.isArray(entries) ? [...entries].sort((a, b) => (a.seq || 0) - (b.seq || 0)) : [];
  const last = list.length ? list[list.length - 1] : null;
  return {
    schema: 'drift-ledger-audit-bundle/v1',
    generatedAt: generatedAt || new Date().toISOString(),
    projectKey,
    partialExport: Boolean(filtered),
    partialWarning: filtered ? 'Filtered view metadata was active in UI; bundle contains full hash-chained ledger entries for integrity verification.' : null,
    checkpointIssueKey: checkpointIssueKey || null,
    summary: {
      totalEntries: list.length,
      lastSeq: (last && last.seq) || 0,
      headHash: (last && last.hash) || null,
      merkleRoot: computeMerkleRoot(list),
      integrityStatus: (integrity && integrity.status) || 'unknown',
      legacyCount: (integrity && integrity.legacyCount) || 0,
      truncatedCount: (integrity && integrity.truncatedCount) || 0,
      hmacProtectedCount: (integrity && integrity.hmacVerifiedCount) || 0,
    },
    entries: list,
  };
}

module.exports = {
  HMAC_SECRET_KEY,
  readSiteHmacKey,
  ensureSiteHmacKey,
  writeJiraCheckpoint,
  recordSiteDeletionAudit,
  verifyDeletionAuditLog,
  getSiteDeletionAudit,
  buildOfflineAuditBundle,
  computeSnapshotHmac,
  verifySnapshotHmac,
};
