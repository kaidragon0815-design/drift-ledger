/**
 * Drift Ledger — append-only finding ledger (pure JS, no Forge imports).
 * Created 2026-12-06.
 *
 * Entry: { seq, at, type, findingId, by, note, fixIssueKey?, finding? }
 * type ∈ FINDING_OPENED | FINDING_UPDATED | FINDING_RESOLVED | FINDING_ACKNOWLEDGED | FIX_TASK_CREATED | SCAN
 * Prior entries are never mutated; current state is derived by replay().
 */
'use strict';

const crypto = require('node:crypto');

const ENTRY_TYPES = Object.freeze({
  OPENED: 'FINDING_OPENED',
  UPDATED: 'FINDING_UPDATED',
  RESOLVED: 'FINDING_RESOLVED',
  ACKNOWLEDGED: 'FINDING_ACKNOWLEDGED',
  FIX_CREATED: 'FIX_TASK_CREATED',
  SCAN: 'SCAN',
});

const hasOwn = (obj, k) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, k);

const CHUNK_SIZE = 200;

function sortedEntries(entries) {
  return [...(entries || [])].sort((a, b) => (a.seq || 0) - (b.seq || 0));
}

function lastSeq(entries) {
  let max = 0;
  for (const e of entries || []) if ((e.seq || 0) > max) max = e.seq;
  return max;
}

/**
 * Replay entries into current state.
 * @returns {Map<string, {findingId, status, finding, openedAt, resolvedAt, acknowledgedAt, acknowledgedBy, note, timesOpened}>}
 */
function replay(entries) {
  const state = new Map();
  for (const e of sortedEntries(entries)) {
    if (!e.findingId || e.type === ENTRY_TYPES.SCAN) continue;
    const prev = state.get(e.findingId);
    if (e.type === ENTRY_TYPES.OPENED) {
      state.set(e.findingId, {
        findingId: e.findingId,
        status: 'open',
        finding: e.finding || (prev && prev.finding) || null,
        openedAt: e.at,
        resolvedAt: null,
        acknowledgedAt: null,
        acknowledgedBy: null,
        note: null,
        fixIssueKey: null,
        expiresAt: null,
        reasonCode: null,
        timesOpened: (prev ? prev.timesOpened : 0) + 1,
      });
    } else if (e.type === ENTRY_TYPES.UPDATED && prev && prev.status !== 'resolved') {
      state.set(e.findingId, { ...prev, finding: e.finding || prev.finding });
    } else if (e.type === ENTRY_TYPES.RESOLVED && prev) {
      state.set(e.findingId, { ...prev, status: 'resolved', resolvedAt: e.at });
    } else if (e.type === ENTRY_TYPES.ACKNOWLEDGED && prev && prev.status !== 'resolved') {
      state.set(e.findingId, {
        ...prev,
        status: 'acknowledged',
        acknowledgedAt: e.at,
        acknowledgedBy: e.by || null,
        note: hasOwn(e, 'note') ? e.note : prev.note,
        expiresAt: e.expiresAt || null,
        reasonCode: e.reasonCode || null,
      });
    } else if (e.type === ENTRY_TYPES.FIX_CREATED && prev && prev.status !== 'resolved') {
      state.set(e.findingId, {
        ...prev,
        status: 'acknowledged',
        acknowledgedAt: prev.acknowledgedAt || e.at,
        acknowledgedBy: prev.acknowledgedBy || e.by || null,
        fixIssueKey: e.fixIssueKey || prev.fixIssueKey || null,
        note: prev.note || (e.note ?? null),
      });
    }
  }
  return state;
}

function stableJson(v) {
  if (v === null || v === undefined || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
}

/** Full 256-bit SHA-256 digest over pre-truncation evidence, work item, requirement, title and note. */
function computeEvidenceDigest(entry) {
  const f = (entry && entry.finding) || {};
  const payload = stableJson({
    workItemKey: f.workItemKey || null,
    requirementId: f.requirementId || null,
    title: f.title || null,
    evidence: Array.isArray(f.evidence) ? f.evidence : [],
    note: entry && entry.note !== undefined ? entry.note : null,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/** Compute 256-bit SHA-256 chain hash over an entry's immutable transition payload, evidence digest & prior hash. */
function computeEntryHash(entry, prevHash = null) {
  const f = (entry && entry.finding) || {};
  const evDigest = entry && entry.evidenceDigest ? entry.evidenceDigest : computeEvidenceDigest(entry);
  const payload = stableJson({
    seq: (entry && entry.seq) || 0,
    at: (entry && entry.at) || null,
    type: (entry && entry.type) || null,
    findingId: (entry && entry.findingId) || null,
    by: (entry && entry.by) || null,
    fixIssueKey: (entry && entry.fixIssueKey) || null,
    expiresAt: (entry && entry.expiresAt) || null,
    reasonCode: (entry && entry.reasonCode) || null,
    severity: f.severity || null,
    ruleId: f.ruleId || null,
    workItemKey: f.workItemKey || null,
    requirementId: f.requirementId || null,
    evidenceDigest: evDigest,
    prevHash: prevHash || null,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function attachHashChain(newEntries, priorEntries) {
  const sortedPrior = sortedEntries(priorEntries);
  let prevHash = sortedPrior.length && sortedPrior[sortedPrior.length - 1].hash ? sortedPrior[sortedPrior.length - 1].hash : null;
  for (const e of newEntries) {
    e.evidenceDigest = computeEvidenceDigest(e);
    if (prevHash) e.prevHash = prevHash;
    e.hash = computeEntryHash(e, prevHash);
    prevHash = e.hash;
  }
  return newEntries;
}

/** Verify tamper-evident 256-bit SHA-256 hash chain and pre-truncation evidence integrity. */
function verifyLedgerIntegrity(entries) {
  const list = sortedEntries(entries);
  if (!list.length) {
    return { verified: false, status: 'empty', totalEntries: 0, hashedEntries: 0, brokenAtSeq: null, reason: 'Ledger has no entries yet' };
  }
  const hashed = list.filter((e) => typeof e.hash === 'string' && e.hash.length > 0);
  if (!hashed.length) {
    return { verified: false, status: 'unverified_legacy', totalEntries: list.length, hashedEntries: 0, brokenAtSeq: null, reason: 'Legacy unhashed entries only' };
  }
  let started = false;
  let prevHash = null;
  for (const e of list) {
    if (!started && !e.hash) continue;
    started = true;
    const expectedPrev = prevHash;
    if ((e.prevHash || null) !== expectedPrev) {
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        brokenAtSeq: e.seq,
        reason: `Broken chain link before seq ${e.seq}`,
      };
    }
    if (!e.truncated && e.evidenceDigest && computeEvidenceDigest(e) !== e.evidenceDigest) {
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        brokenAtSeq: e.seq,
        reason: `Evidence digest mismatch at seq ${e.seq}`,
      };
    }
    const expectedHash = computeEntryHash(e, expectedPrev);
    if (e.hash !== expectedHash) {
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        brokenAtSeq: e.seq,
        reason: `Hash mismatch at seq ${e.seq}`,
      };
    }
    prevHash = e.hash;
  }
  return { verified: true, status: 'verified', totalEntries: list.length, hashedEntries: hashed.length, brokenAtSeq: null, reason: null };
}

/** Timestamp of the latest SCAN entry, or null. */
function lastScanAt(entries) {
  let at = null;
  for (const e of sortedEntries(entries)) if (e.type === ENTRY_TYPES.SCAN) at = e.at;
  return at;
}

function findingNeedsUpdate(prev, next) {
  if (!prev || !next) return false;
  if (prev.severity !== next.severity || prev.title !== next.title) return true;
  return stableJson(prev.evidence || []) !== stableJson(next.evidence || []);
}

/**
 * Compute the new entries produced by a scan. Idempotent: applying the same findings twice
 * opens nothing new. Vanished findings are resolved (unless `allowResolve` is false because a source failed,
 * or an item fell outside a truncated Jira page window).
 */
function applyScan(ledgerEntries, findings, { by = 'drift-ledger', now, allowResolve = true, scopeWorkItemKeys = null, skipNoopScan = false } = {}) {
  const at = now || new Date().toISOString();
  const state = replay(ledgerEntries);
  let seq = lastSeq(ledgerEntries);
  const out = [];
  const current = new Map();
  for (const f of findings || []) current.set(f.id, f);
  let opened = 0;
  let updated = 0;
  let resolved = 0;
  for (const [id, f] of current) {
    const s = state.get(id);
    const ackExpired =
      s &&
      s.status === 'acknowledged' &&
      s.expiresAt &&
      !Number.isNaN(Date.parse(s.expiresAt)) &&
      Date.parse(at) >= Date.parse(s.expiresAt);
    if (!s || s.status === 'resolved' || ackExpired) {
      const note = ackExpired ? 'acknowledgement expired' : s ? 'reopened' : null;
      out.push({ seq: ++seq, at, type: ENTRY_TYPES.OPENED, findingId: id, by, note, finding: f });
      opened++;
    } else if (findingNeedsUpdate(s.finding, f)) {
      out.push({ seq: ++seq, at, type: ENTRY_TYPES.UPDATED, findingId: id, by, note: 'finding details updated', finding: f });
      updated++;
    }
  }
  const inScopeSet = scopeWorkItemKeys ? new Set(scopeWorkItemKeys) : null;
  if (allowResolve !== false) {
    for (const [id, s] of state) {
      if (s.status !== 'resolved' && !current.has(id)) {
        if (inScopeSet && s.finding) {
          if (s.finding.ruleId === 'UNCOVERED_REQUIREMENT') continue;
          if (s.finding.workItemKey && !inScopeSet.has(s.finding.workItemKey)) continue;
        }
        out.push({ seq: ++seq, at, type: ENTRY_TYPES.RESOLVED, findingId: id, by, note: 'no longer detected' });
        resolved++;
      }
    }
  }
  if (skipNoopScan && opened === 0 && updated === 0 && resolved === 0 && lastScanAt(ledgerEntries)) {
    return attachHashChain(out, ledgerEntries);
  }
  out.push({ seq: seq + 1, at, type: ENTRY_TYPES.SCAN, findingId: null, by, note: `findings=${current.size} opened=${opened} updated=${updated} resolved=${resolved}` });
  return attachHashChain(out, ledgerEntries);
}

/** New ACKNOWLEDGED entry (or [] if the finding is unknown or already resolved). */
function acknowledge(ledgerEntries, findingId, { by, note, now, expiresAt, reasonCode } = {}) {
  const s = replay(ledgerEntries).get(findingId);
  if (!s || s.status === 'resolved') return [];
  const nextNote = note === undefined || note === null ? null : String(note).slice(0, 500) || null;
  const cleanExp = expiresAt && !Number.isNaN(Date.parse(expiresAt)) ? String(expiresAt).trim().slice(0, 40) : null;
  const cleanReason = reasonCode ? String(reasonCode).trim().slice(0, 40) : null;
  return attachHashChain(
    [
      {
        seq: lastSeq(ledgerEntries) + 1,
        at: now || new Date().toISOString(),
        type: ENTRY_TYPES.ACKNOWLEDGED,
        findingId,
        by: by || null,
        note: nextNote,
        ...(cleanExp ? { expiresAt: cleanExp } : {}),
        ...(cleanReason ? { reasonCode: cleanReason } : {}),
      },
    ],
    ledgerEntries,
  );
}

/** New FIX_TASK_CREATED entry recording the linked fix issue key independently from user notes. */
function recordFixTask(ledgerEntries, findingId, { fixIssueKey, by, note, now } = {}) {
  const s = replay(ledgerEntries).get(findingId);
  if (!s || s.status === 'resolved' || !fixIssueKey) return [];
  return attachHashChain(
    [
      {
        seq: lastSeq(ledgerEntries) + 1,
        at: now || new Date().toISOString(),
        type: ENTRY_TYPES.FIX_CREATED,
        findingId,
        fixIssueKey,
        by: by || null,
        note: note ? String(note).slice(0, 500) : `Fix task ${fixIssueKey} created`,
      },
    ],
    ledgerEntries,
  );
}

/** Split entries into storage chunks of CHUNK_SIZE. */
function chunkEntries(entries, size = CHUNK_SIZE) {
  const sorted = sortedEntries(entries);
  const chunks = [];
  for (let i = 0; i < sorted.length; i += size) chunks.push(sorted.slice(i, i + size));
  return chunks;
}

/** Open a single finding (e.g. direct Issue Panel action on unscanned project) with hash-chain integrity. */
function openSingleFinding(ledgerEntries, finding, { by = 'drift-ledger', note = 'opened from issue trace', now } = {}) {
  if (!finding || !finding.id) return [];
  return attachHashChain(
    [
      {
        seq: lastSeq(ledgerEntries) + 1,
        at: now || new Date().toISOString(),
        type: ENTRY_TYPES.OPENED,
        findingId: finding.id,
        by,
        note,
        finding,
      },
    ],
    ledgerEntries,
  );
}

module.exports = {
  ENTRY_TYPES,
  CHUNK_SIZE,
  replay,
  applyScan,
  acknowledge,
  recordFixTask,
  openSingleFinding,
  computeEntryHash,
  computeEvidenceDigest,
  verifyLedgerIntegrity,
  lastScanAt,
  lastSeq,
  chunkEntries,
};
