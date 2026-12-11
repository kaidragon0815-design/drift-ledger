/**
 * Drift Ledger — append-only finding ledger (pure JS, no Forge imports).
 * Created 2026-12-06.
 *
 * Entry: { seq, at, type, findingId, by, note, fixIssueKey?, finding? }
 * type ∈ FINDING_OPENED | FINDING_UPDATED | FINDING_RESOLVED | FINDING_ACKNOWLEDGED | FIX_TASK_CREATED | SCAN
 * Prior entries are never mutated; current state is derived by replay().
 */
'use strict';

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

/** Timestamp of the latest SCAN entry, or null. */
function lastScanAt(entries) {
  let at = null;
  for (const e of sortedEntries(entries)) if (e.type === ENTRY_TYPES.SCAN) at = e.at;
  return at;
}

function stableJson(v) {
  if (v === null || v === undefined || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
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
    if (!s || s.status === 'resolved') {
      out.push({ seq: ++seq, at, type: ENTRY_TYPES.OPENED, findingId: id, by, note: s ? 'reopened' : null, finding: f });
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
    return out;
  }
  out.push({ seq: seq + 1, at, type: ENTRY_TYPES.SCAN, findingId: null, by, note: `findings=${current.size} opened=${opened} updated=${updated} resolved=${resolved}` });
  return out;
}

/** New ACKNOWLEDGED entry (or [] if the finding is unknown or already resolved). */
function acknowledge(ledgerEntries, findingId, { by, note, now } = {}) {
  const s = replay(ledgerEntries).get(findingId);
  if (!s || s.status === 'resolved') return [];
  const nextNote = note === undefined || note === null ? null : String(note).slice(0, 500) || null;
  return [{ seq: lastSeq(ledgerEntries) + 1, at: now || new Date().toISOString(), type: ENTRY_TYPES.ACKNOWLEDGED, findingId, by: by || null, note: nextNote }];
}

/** New FIX_TASK_CREATED entry recording the linked fix issue key independently from user notes. */
function recordFixTask(ledgerEntries, findingId, { fixIssueKey, by, note, now } = {}) {
  const s = replay(ledgerEntries).get(findingId);
  if (!s || s.status === 'resolved' || !fixIssueKey) return [];
  return [
    {
      seq: lastSeq(ledgerEntries) + 1,
      at: now || new Date().toISOString(),
      type: ENTRY_TYPES.FIX_CREATED,
      findingId,
      fixIssueKey,
      by: by || null,
      note: note ? String(note).slice(0, 500) : `Fix task ${fixIssueKey} created`,
    },
  ];
}

/** Split entries into storage chunks of CHUNK_SIZE. */
function chunkEntries(entries, size = CHUNK_SIZE) {
  const sorted = sortedEntries(entries);
  const chunks = [];
  for (let i = 0; i < sorted.length; i += size) chunks.push(sorted.slice(i, i + size));
  return chunks;
}

module.exports = { ENTRY_TYPES, CHUNK_SIZE, replay, applyScan, acknowledge, recordFixTask, lastScanAt, lastSeq, chunkEntries };
