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
  REBASELINED: 'REBASELINED',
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
function replay(entries, { now } = {}) {
  const nowMs = now && !Number.isNaN(Date.parse(now)) ? Date.parse(now) : NaN;
  const state = new Map();
  for (const e of sortedEntries(entries)) {
    if (!e.findingId || e.type === ENTRY_TYPES.SCAN || e.type === ENTRY_TYPES.REBASELINED) continue;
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
        expiredAcknowledgement: false,
        timesOpened: (prev ? prev.timesOpened : 0) + 1,
      });
    } else if (e.type === ENTRY_TYPES.UPDATED && prev && prev.status !== 'resolved') {
      state.set(e.findingId, { ...prev, finding: e.finding || prev.finding });
    } else if (e.type === ENTRY_TYPES.RESOLVED && prev) {
      state.set(e.findingId, { ...prev, status: 'resolved', resolvedAt: e.at, expiredAcknowledgement: false });
    } else if (e.type === ENTRY_TYPES.ACKNOWLEDGED && prev && prev.status !== 'resolved') {
      state.set(e.findingId, {
        ...prev,
        status: 'acknowledged',
        acknowledgedAt: e.at,
        acknowledgedBy: e.by || null,
        note: hasOwn(e, 'note') ? e.note : prev.note,
        expiresAt: e.expiresAt || null,
        reasonCode: e.reasonCode || null,
        expiredAcknowledgement: false,
      });
    } else if (e.type === ENTRY_TYPES.FIX_CREATED && prev && prev.status !== 'resolved') {
      state.set(e.findingId, {
        ...prev,
        status: 'acknowledged',
        acknowledgedAt: prev.acknowledgedAt || e.at,
        acknowledgedBy: prev.acknowledgedBy || e.by || null,
        fixIssueKey: e.fixIssueKey || prev.fixIssueKey || null,
        note: prev.note || (e.note ?? null),
        expiredAcknowledgement: false,
      });
    }
  }
  if (!Number.isNaN(nowMs)) {
    for (const [id, st] of state) {
      if (st.status === 'acknowledged' && st.expiresAt && !Number.isNaN(Date.parse(st.expiresAt)) && nowMs >= Date.parse(st.expiresAt)) {
        state.set(id, { ...st, status: 'open', expiredAcknowledgement: true });
      }
    }
  }
  return state;
}

function stableJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : stableJson(x))).join(',')}]`;
  const keys = Object.keys(v)
    .filter((k) => v[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
}

/** Deterministically bound oversized entries under 1150 bytes before sealing storedDigest & entry hash. */
function boundEntryForStorage(e, maxBytes = 1150) {
  if (!e || Buffer.byteLength(JSON.stringify(e), 'utf8') <= maxBytes) return e;
  const clipStr = (v, max) => (typeof v === 'string' && v.length > max ? `${v.slice(0, max)}…` : v);
  const shrinkVal = (v, max) => (typeof v === 'string' ? clipStr(v, max) : JSON.stringify(v).length > max ? clipStr(JSON.stringify(v), max) : v);
  let copy = { ...e, truncated: true, note: clipStr(e.note, 160) };
  if (!copy.finding) return copy;
  let ev = Array.isArray(copy.finding.evidence)
    ? copy.finding.evidence.slice(0, 4).map((item) => ({
        ...item,
        expected: shrinkVal(item.expected, 80),
        actual: shrinkVal(item.actual, 80),
      }))
    : [];
  copy = { ...copy, finding: { ...copy.finding, title: clipStr(copy.finding.title, 160), evidence: ev } };
  if (Buffer.byteLength(JSON.stringify(copy), 'utf8') > maxBytes) {
    ev = ev.map((item) => ({
      field: item.field,
      expected: shrinkVal(item.expected, 60),
      actual: shrinkVal(item.actual, 60),
      ...(item.source ? { source: item.source } : {}),
      ...(item.url ? { url: item.url } : {}),
    }));
    while (ev.length > 1 && Buffer.byteLength(JSON.stringify({ ...copy, finding: { ...copy.finding, title: clipStr(copy.finding.title, 120), evidence: ev } }), 'utf8') > maxBytes) {
      ev = ev.slice(0, ev.length - 1);
    }
    copy = { ...copy, finding: { ...copy.finding, title: clipStr(copy.finding.title, 120), evidence: ev } };
  }
  if (Buffer.byteLength(JSON.stringify(copy), 'utf8') > maxBytes) {
    ev = ev.slice(0, 1).map((item) => ({
      field: item.field,
      expected: shrinkVal(item.expected, 25),
      actual: shrinkVal(item.actual, 25),
      ...(item.source ? { source: item.source } : {}),
      ...(item.url ? { url: item.url } : {}),
    }));
    copy = {
      ...copy,
      note: clipStr(copy.note, 50),
      finding: { ...copy.finding, title: clipStr(copy.finding.title, 50), evidence: ev },
    };
  }
  return copy;
}

/** Full 256-bit SHA-256 digest over evidence, work item, requirement, title and note. */
function computeEvidenceDigest(entry) {
  const f = (entry && entry.finding) || {};
  const payload = stableJson({
    workItemKey: (entry && entry.workItemKey) || f.workItemKey || null,
    requirementId: (entry && entry.requirementId) || f.requirementId || null,
    title: f.title || null,
    evidence: Array.isArray(f.evidence) ? f.evidence : [],
    note: entry && entry.note !== undefined ? entry.note : null,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/** Digest over the exact persisted fields (remains verifiable even when truncated: true). */
function computeStoredDigest(entry) {
  return computeEvidenceDigest(entry);
}

function computeEntryHmac(hash, hmacKey) {
  if (!hmacKey || !hash) return null;
  return crypto.createHmac('sha256', String(hmacKey)).update(String(hash)).digest('hex');
}

/** Compute 256-bit SHA-256 chain hash over an entry's immutable transition payload, digests & prior hash. */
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
    workItemKey: (entry && entry.workItemKey) || f.workItemKey || null,
    requirementId: (entry && entry.requirementId) || f.requirementId || null,
    fromVersion: entry && entry.fromVersion !== undefined ? entry.fromVersion : null,
    toVersion: entry && entry.toVersion !== undefined ? entry.toVersion : null,
    truncated: Boolean(entry && entry.truncated),
    evidenceDigest: evDigest,
    ...(entry && entry.storedDigest ? { storedDigest: entry.storedDigest } : {}),
    prevHash: prevHash || null,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function attachHashChain(newEntries, priorEntries, { hmacKey } = {}) {
  const sortedPrior = sortedEntries(priorEntries);
  let prevHash = sortedPrior.length && sortedPrior[sortedPrior.length - 1].hash ? sortedPrior[sortedPrior.length - 1].hash : null;
  const sealed = [];
  for (const raw of newEntries || []) {
    const cleanRaw = { ...(raw || {}) };
    delete cleanRaw.storedDigest;
    delete cleanRaw.prevHash;
    delete cleanRaw.hash;
    delete cleanRaw.hmac;
    const preDigest = cleanRaw.truncated && cleanRaw.evidenceDigest ? cleanRaw.evidenceDigest : computeEvidenceDigest(cleanRaw);
    // Reserve ~245B (no HMAC) or ~320B (with HMAC) for storedDigest, prevHash, hash and hmac; fall back to 680B only if sealed exceeds 1150B.
    const rawBudget = hmacKey ? 830 : 905;
    let copy = boundEntryForStorage({ ...cleanRaw, evidenceDigest: preDigest }, rawBudget);
    const sealEntry = (target) => {
      target.evidenceDigest = preDigest;
      target.storedDigest = computeStoredDigest(target);
      if (prevHash) target.prevHash = prevHash;
      else delete target.prevHash;
      target.hash = computeEntryHash(target, prevHash);
      if (hmacKey) target.hmac = computeEntryHmac(target.hash, hmacKey);
      return target;
    };
    sealEntry(copy);
    if (Buffer.byteLength(JSON.stringify(copy), 'utf8') > 1150) {
      copy = sealEntry(boundEntryForStorage({ ...cleanRaw, evidenceDigest: preDigest }, 680));
    }
    prevHash = copy.hash;
    sealed.push(copy);
  }
  return sealed;
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

/** Verify tamper-evident 256-bit SHA-256 hash chain, stored digests (including truncated entries), and optional HMAC. */
function verifyLedgerIntegrity(entries, { hmacKey, allowUnsignedHmac = false } = {}) {
  const list = sortedEntries(entries);
  if (!list.length) {
    return { verified: false, status: 'empty', totalEntries: 0, hashedEntries: 0, brokenAtSeq: null, reason: 'Ledger has no entries yet' };
  }
  const hashed = list.filter((e) => typeof e.hash === 'string' && e.hash.length > 0);
  if (!hashed.length) {
    return { verified: false, status: 'unverified_legacy', totalEntries: list.length, hashedEntries: 0, brokenAtSeq: null, reason: 'Legacy unhashed entries only' };
  }
  let started = false;
  let seenHmac = false;
  let prevHash = null;
  let legacyCount = 0;
  let truncatedCount = 0;
  let hmacVerifiedCount = 0;
  for (const e of list) {
    if (!started && !e.hash) {
      legacyCount += 1;
      continue;
    }
    if (started && !e.hash) {
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        legacyCount,
        truncatedCount,
        brokenAtSeq: e.seq,
        reason: `Missing hash inside hashed segment at seq ${e.seq}`,
      };
    }
    started = true;
    if (e.truncated) truncatedCount += 1;
    const expectedPrev = prevHash;
    const prevOk = expectedPrev === null ? !e.prevHash : typeof e.prevHash === 'string' && timingSafeHexEqual(e.prevHash, expectedPrev);
    if (!prevOk) {
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        legacyCount,
        truncatedCount,
        brokenAtSeq: e.seq,
        reason: `Broken chain link before seq ${e.seq}`,
      };
    }
    // Verify full evidenceDigest on untruncated entries first, and ALWAYS verify storedDigest (including truncated: true)
    // so truncated entries can never bypass tamper detection.
    if (!e.truncated && e.evidenceDigest && !timingSafeHexEqual(computeEvidenceDigest(e), e.evidenceDigest)) {
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        legacyCount,
        truncatedCount,
        brokenAtSeq: e.seq,
        reason: `Evidence digest mismatch at seq ${e.seq}`,
      };
    }
    if (e.storedDigest) {
      if (!timingSafeHexEqual(computeStoredDigest(e), e.storedDigest)) {
        return {
          verified: false,
          status: 'tampered',
          totalEntries: list.length,
          hashedEntries: hashed.length,
          legacyCount,
          truncatedCount,
          brokenAtSeq: e.seq,
          reason: `Stored digest mismatch at seq ${e.seq}`,
        };
      }
    } else if (e.truncated) {
      // Legacy truncated entry written without storedDigest cannot prove persisted content integrity.
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        legacyCount,
        truncatedCount,
        brokenAtSeq: e.seq,
        reason: `Truncated entry missing storedDigest at seq ${e.seq}`,
      };
    }
    const expectedHash = computeEntryHash(e, expectedPrev);
    if (!timingSafeHexEqual(e.hash, expectedHash)) {
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        legacyCount,
        truncatedCount,
        brokenAtSeq: e.seq,
        reason: `Hash mismatch at seq ${e.seq}`,
      };
    }
    if (seenHmac && !e.hmac) {
      return {
        verified: false,
        status: 'tampered',
        totalEntries: list.length,
        hashedEntries: hashed.length,
        legacyCount,
        truncatedCount,
        brokenAtSeq: e.seq,
        reason: `HMAC stripped after HMAC-signed entry at seq ${e.seq}`,
      };
    }
    if (e.hmac) seenHmac = true;
    if (hmacKey && e.hmac) {
      const expectedHmac = computeEntryHmac(e.hash, hmacKey);
      if (!timingSafeHexEqual(e.hmac, expectedHmac)) {
        return {
          verified: false,
          status: 'tampered',
          totalEntries: list.length,
          hashedEntries: hashed.length,
          legacyCount,
          truncatedCount,
          brokenAtSeq: e.seq,
          reason: `HMAC verification failed at seq ${e.seq}`,
        };
      }
      hmacVerifiedCount += 1;
    }
    prevHash = e.hash;
  }
  if (legacyCount > 0) {
    return {
      verified: false,
      chainIntact: true,
      status: 'partial_legacy',
      totalEntries: list.length,
      hashedEntries: hashed.length,
      legacyCount,
      truncatedCount,
      hmacVerifiedCount,
      headHash: prevHash,
      lastSeq: list[list.length - 1].seq || 0,
      brokenAtSeq: null,
      reason: `${legacyCount} legacy unhashed prefix entry(ies) before hash chain start`,
    };
  }
  if (hmacKey && !allowUnsignedHmac && hmacVerifiedCount < hashed.length) {
    return {
      verified: false,
      chainIntact: true,
      status: 'hmac_missing',
      totalEntries: list.length,
      hashedEntries: hashed.length,
      legacyCount: 0,
      truncatedCount,
      hmacVerifiedCount,
      headHash: prevHash,
      lastSeq: list[list.length - 1].seq || 0,
      brokenAtSeq: null,
      reason: `Site HMAC key active, but ${hashed.length - hmacVerifiedCount} hashed entry(ies) lack HMAC signature`,
    };
  }
  return {
    verified: true,
    status: 'verified',
    totalEntries: list.length,
    hashedEntries: hashed.length,
    legacyCount: 0,
    truncatedCount,
    hmacVerifiedCount,
    headHash: prevHash,
    lastSeq: list[list.length - 1].seq || 0,
    brokenAtSeq: null,
    reason: null,
  };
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
function applyScan(ledgerEntries, findings, { by = 'drift-ledger', now, allowResolve = true, scopeWorkItemKeys = null, skipNoopScan = false, hmacKey = null } = {}) {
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
        out.push({
          seq: ++seq,
          at,
          type: ENTRY_TYPES.RESOLVED,
          findingId: id,
          ...(s.finding && s.finding.workItemKey ? { workItemKey: s.finding.workItemKey } : {}),
          by,
          note: 'no longer detected',
        });
        resolved++;
      }
    }
  }
  if (skipNoopScan && opened === 0 && updated === 0 && resolved === 0 && lastScanAt(ledgerEntries)) {
    return attachHashChain(out, ledgerEntries, { hmacKey });
  }
  out.push({ seq: seq + 1, at, type: ENTRY_TYPES.SCAN, findingId: null, by, note: `findings=${current.size} opened=${opened} updated=${updated} resolved=${resolved}` });
  return attachHashChain(out, ledgerEntries, { hmacKey });
}

/** New ACKNOWLEDGED entry (or [] if the finding is unknown or already resolved). */
function acknowledge(ledgerEntries, findingId, { by, note, now, expiresAt, reasonCode, hmacKey } = {}) {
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
        workItemKey: (s.finding && s.finding.workItemKey) || null,
        by: by || null,
        note: nextNote,
        ...(cleanExp ? { expiresAt: cleanExp } : {}),
        ...(cleanReason ? { reasonCode: cleanReason } : {}),
      },
    ],
    ledgerEntries,
    { hmacKey },
  );
}

/** Record an immutable REBASELINED event when a work item links or updates its requirement snapshot. */
function recordRebaseline(ledgerEntries, { workItemKey, requirementId, fromVersion = null, toVersion = null, by = null, note = null, now, hmacKey } = {}) {
  if (!workItemKey || !requirementId) return [];
  const at = now || new Date().toISOString();
  const cleanNote = note ? String(note).slice(0, 300) : `Baseline set to ${requirementId} v${toVersion || 1}`;
  return attachHashChain(
    [
      {
        seq: lastSeq(ledgerEntries) + 1,
        at,
        type: ENTRY_TYPES.REBASELINED,
        findingId: null,
        workItemKey: String(workItemKey),
        requirementId: String(requirementId),
        fromVersion: fromVersion != null ? Number(fromVersion) : null,
        toVersion: toVersion != null ? Number(toVersion) : null,
        by: by || null,
        note: cleanNote,
      },
    ],
    ledgerEntries,
    { hmacKey },
  );
}

/** New FIX_TASK_CREATED entry recording the linked fix issue key independently from user notes. */
function recordFixTask(ledgerEntries, findingId, { fixIssueKey, by, note, now, hmacKey } = {}) {
  const s = replay(ledgerEntries).get(findingId);
  if (!s || s.status === 'resolved' || !fixIssueKey) return [];
  return attachHashChain(
    [
      {
        seq: lastSeq(ledgerEntries) + 1,
        at: now || new Date().toISOString(),
        type: ENTRY_TYPES.FIX_CREATED,
        findingId,
        workItemKey: (s.finding && s.finding.workItemKey) || null,
        fixIssueKey,
        by: by || null,
        note: note ? String(note).slice(0, 500) : `Fix task ${fixIssueKey} created`,
      },
    ],
    ledgerEntries,
    { hmacKey },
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
function openSingleFinding(ledgerEntries, finding, { by = 'drift-ledger', note = 'opened from issue trace', now, hmacKey } = {}) {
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
    { hmacKey },
  );
}

function merkleLeafHash(entry) {
  const digestInput = entry && entry.hash ? String(entry.hash) : computeEntryHash(entry || {}, null);
  return crypto.createHash('sha256').update(`00:${digestInput}`).digest('hex');
}

function merkleNodeHash(leftHex, rightHex) {
  return crypto.createHash('sha256').update(`01:${leftHex}:${rightHex}`).digest('hex');
}

function largestPowerOf2LessThan(n) {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/** Strict RFC 6962 §2.1 recursive Merkle Tree Hash (MTH). */
function merkleTreeHash(leaves) {
  const n = leaves.length;
  if (n === 0) return null;
  if (n === 1) return leaves[0];
  const k = largestPowerOf2LessThan(n);
  return merkleNodeHash(merkleTreeHash(leaves.slice(0, k)), merkleTreeHash(leaves.slice(k)));
}

/** Compute deterministic strict RFC 6962 SHA-256 Merkle root over sorted ledger entries. */
function computeMerkleRoot(entries) {
  const list = sortedEntries(entries);
  if (!list.length) return null;
  return merkleTreeHash(list.map(merkleLeafHash));
}

function buildAuditSteps(leaves, m) {
  const n = leaves.length;
  if (n <= 1) return [];
  const k = largestPowerOf2LessThan(n);
  if (m < k) {
    return buildAuditSteps(leaves.slice(0, k), m).concat([{ position: 'right', hash: merkleTreeHash(leaves.slice(k)) }]);
  }
  return buildAuditSteps(leaves.slice(k), m - k).concat([{ position: 'left', hash: merkleTreeHash(leaves.slice(0, k)) }]);
}

/** Build a strict RFC 6962 inclusion proof for a single entry seq. */
function buildMerkleProof(entries, targetSeq) {
  const list = sortedEntries(entries);
  const seqNum = Number(targetSeq);
  const idx = list.findIndex((e) => Number(e && e.seq) === seqNum);
  if (idx === -1) return null;
  const leaves = list.map(merkleLeafHash);
  const leafHash = leaves[idx];
  const root = merkleTreeHash(leaves);
  const steps = buildAuditSteps(leaves, idx);
  return { targetSeq: seqNum, leafHash, root, steps };
}

/** Verify a single-entry Merkle inclusion proof against a known Merkle root. */
function verifyMerkleProof(proof, expectedRoot) {
  if (!proof || typeof proof.leafHash !== 'string' || !Array.isArray(proof.steps) || typeof expectedRoot !== 'string') {
    return false;
  }
  let cur = proof.leafHash;
  for (const step of proof.steps) {
    if (!step || typeof step.hash !== 'string') return false;
    if (step.position === 'left') cur = merkleNodeHash(step.hash, cur);
    else if (step.position === 'right') cur = merkleNodeHash(cur, step.hash);
    else return false;
  }
  return timingSafeHexEqual(cur, expectedRoot);
}

function rfcSubproof(m, leaves, b) {
  const n = leaves.length;
  if (m === n) return b ? [] : [merkleTreeHash(leaves)];
  const k = largestPowerOf2LessThan(n);
  if (m <= k) {
    return rfcSubproof(m, leaves.slice(0, k), b).concat([merkleTreeHash(leaves.slice(k))]);
  }
  return rfcSubproof(m - k, leaves.slice(k), false).concat([merkleTreeHash(leaves.slice(0, k))]);
}

/** Build a sublinear O(log n) RFC 6962 §2.1.2 consistency proof between firstSize and full entries. */
function buildConsistencyProof(entries, firstSize) {
  const list = sortedEntries(entries);
  const m = Number(firstSize);
  const n = list.length;
  if (!Number.isInteger(m) || m < 1 || m > n) return null;
  const leaves = list.map(merkleLeafHash);
  return {
    firstSize: m,
    secondSize: n,
    firstRoot: merkleTreeHash(leaves.slice(0, m)),
    secondRoot: merkleTreeHash(leaves),
    proof: rfcSubproof(m, leaves, true),
  };
}

/** Verify a sublinear RFC 6962 §2.1.4.2 consistency proof against prior & current Merkle roots. */
function verifyConsistencyProof(cp, expectedFirstRoot, expectedSecondRoot) {
  if (!cp || !Array.isArray(cp.proof) || typeof expectedFirstRoot !== 'string' || typeof expectedSecondRoot !== 'string') {
    return false;
  }
  const m = Number(cp.firstSize);
  const n = Number(cp.secondSize);
  if (!Number.isInteger(m) || !Number.isInteger(n) || m < 1 || m > n) return false;
  if (m === n) {
    return cp.proof.length === 0 && timingSafeHexEqual(expectedFirstRoot, expectedSecondRoot);
  }
  if (cp.proof.length === 0) return false;
  let fn = m - 1;
  let sn = n - 1;
  while ((fn & 1) === 1) {
    fn >>= 1;
    sn >>= 1;
  }
  let fr;
  let sr;
  let idx = 0;
  if (fn === 0) {
    fr = expectedFirstRoot;
    sr = expectedFirstRoot;
  } else {
    if (typeof cp.proof[0] !== 'string') return false;
    fr = cp.proof[0];
    sr = cp.proof[0];
    idx = 1;
  }
  while (idx < cp.proof.length) {
    const c = cp.proof[idx++];
    if (typeof c !== 'string' || sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      fr = merkleNodeHash(c, fr);
      sr = merkleNodeHash(c, sr);
      while (fn !== 0 && (fn & 1) === 0) {
        fn >>= 1;
        sn >>= 1;
      }
    } else {
      sr = merkleNodeHash(sr, c);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return sn === 0 && timingSafeHexEqual(fr, expectedFirstRoot) && timingSafeHexEqual(sr, expectedSecondRoot);
}

/**
 * CT-style append-only consistency verification: checks that the current ledger strictly extends
 * an externally anchored checkpoint { seq, headHash } without history rollback, deletion, or rewrite.
 */
function verifyConsistencyPrefix(entries, checkpoint) {
  if (!checkpoint || checkpoint.seq === undefined || checkpoint.seq === null || !checkpoint.headHash) {
    return { consistent: false, reason: 'INVALID_CHECKPOINT' };
  }
  const list = sortedEntries(entries);
  const targetSeq = Number(checkpoint.seq);
  const headSeq = list.length ? Number(list[list.length - 1].seq || 0) : 0;
  if (!list.length || headSeq < targetSeq) {
    return { consistent: false, reason: 'LEDGER_ROLLBACK_DETECTED', checkpointSeq: targetSeq, headSeq };
  }
  const found = list.find((e) => Number(e && e.seq) === targetSeq);
  if (!found) {
    return { consistent: false, reason: 'CHECKPOINT_SEQ_MISSING', checkpointSeq: targetSeq, headSeq };
  }
  const actualHash = typeof found.hash === 'string' ? found.hash : '';
  if (!timingSafeHexEqual(actualHash, String(checkpoint.headHash))) {
    return {
      consistent: false,
      reason: 'LEDGER_FORK_OR_REWRITE_DETECTED',
      checkpointSeq: targetSeq,
      headSeq,
      expectedHash: String(checkpoint.headHash),
      actualHash: actualHash || null,
    };
  }
  return {
    consistent: true,
    checkpointSeq: found.seq,
    headSeq,
    newEntriesSinceCheckpoint: list.filter((e) => Number(e && e.seq) > targetSeq).length,
  };
}

/** Compute per-rule noise health (exception/acknowledgement ratio) from replayed ledger state. */
function computeRuleHealth(entries, { now } = {}) {
  const state = replay(entries, { now });
  const byRule = {};
  let totalFindings = 0;
  let totalAcknowledged = 0;
  for (const st of state.values()) {
    const ruleId = (st && st.finding && st.finding.ruleId) || 'UNKNOWN';
    if (!byRule[ruleId]) byRule[ruleId] = { total: 0, open: 0, acknowledged: 0, resolved: 0, exceptionRate: 0 };
    const bucket = byRule[ruleId];
    bucket.total += 1;
    totalFindings += 1;
    if (st.status === 'acknowledged') {
      bucket.acknowledged += 1;
      totalAcknowledged += 1;
    } else if (st.status === 'resolved') {
      bucket.resolved += 1;
    } else {
      bucket.open += 1;
    }
  }
  for (const bucket of Object.values(byRule)) {
    bucket.exceptionRate = bucket.total ? Math.round((bucket.acknowledged / bucket.total) * 1000) / 1000 : 0;
  }
  return {
    byRule,
    summary: {
      totalFindings,
      acknowledged: totalAcknowledged,
      exceptionRate: totalFindings ? Math.round((totalAcknowledged / totalFindings) * 1000) / 1000 : 0,
    },
  };
}

module.exports = {
  ENTRY_TYPES,
  CHUNK_SIZE,
  replay,
  applyScan,
  acknowledge,
  recordRebaseline,
  recordFixTask,
  openSingleFinding,
  boundEntryForStorage,
  attachHashChain,
  computeEntryHash,
  computeEvidenceDigest,
  computeStoredDigest,
  computeEntryHmac,
  verifyLedgerIntegrity,
  computeMerkleRoot,
  buildMerkleProof,
  verifyMerkleProof,
  buildConsistencyProof,
  verifyConsistencyProof,
  verifyConsistencyPrefix,
  computeRuleHealth,
  lastScanAt,
  lastSeq,
  chunkEntries,
};
