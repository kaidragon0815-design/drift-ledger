/**
 * Drift Ledger — project health score and scan-to-scan trend (pure JS, no Forge imports).
 * Created 2026-12-06.
 *
 * Score: start at 100; each OPEN finding costs 15 (high) / 5 (medium) / 1 (low); an ACKNOWLEDGED finding
 * costs half of that. Floor 0, rounded to an integer. Label: >= 80 Healthy, >= 50 Watch, else At risk.
 * Trend: derived by replaying the ledger up to the last two SCAN entries.
 */
'use strict';

const { ENTRY_TYPES, replay } = require('./ledger');

const PENALTY = Object.freeze({ high: 15, medium: 5, low: 1 });
const FORMULA =
  'Score = 100 - 15 per open high - 5 per open medium - 1 per open low finding (acknowledged findings count half), floored at 0. Healthy >= 80, Watch >= 50, otherwise At risk.';

function labelFor(value) {
  if (value >= 80) return 'Healthy';
  if (value >= 50) return 'Watch';
  return 'At risk';
}

/** @param {Array<{severity:string, status:string}>} findings current (non-resolved) findings */
function scoreFindings(findings) {
  let penalty = 0;
  for (const f of findings || []) {
    if (!f || f.status === 'resolved') continue;
    const p = PENALTY[f.severity] || 0;
    penalty += f.status === 'acknowledged' ? p / 2 : p;
  }
  const value = Math.max(0, Math.round(100 - penalty));
  return { value, label: labelFor(value), formula: FORMULA };
}

/** Score of the ledger state after replaying entries with seq <= maxSeq. */
function scoreAt(entries, maxSeq) {
  const state = replay((entries || []).filter((e) => (e.seq || 0) <= maxSeq));
  const findings = [...state.values()].filter((s) => s.finding).map((s) => ({ severity: s.finding.severity, status: s.status }));
  return scoreFindings(findings).value;
}

/**
 * Trend between the last two scans: findings opened / resolved by the last scan and the score change.
 * With a single scan, previousScanAt and scoreDelta are null and the counts cover that first scan.
 */
function trend(entries) {
  const sorted = [...(entries || [])].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const scans = sorted.filter((e) => e.type === ENTRY_TYPES.SCAN);
  const empty = { previousScanAt: null, openedSinceLast: 0, resolvedSinceLast: 0, scoreDelta: null };
  if (!scans.length) return empty;
  const last = scans[scans.length - 1];
  const prev = scans.length > 1 ? scans[scans.length - 2] : null;
  const fromSeq = prev ? prev.seq : 0;
  let opened = 0;
  let resolved = 0;
  for (const e of sorted) {
    if (e.seq <= fromSeq || e.seq > last.seq) continue;
    if (e.type === ENTRY_TYPES.OPENED) opened++;
    else if (e.type === ENTRY_TYPES.RESOLVED) resolved++;
  }
  return {
    previousScanAt: prev ? prev.at : null,
    openedSinceLast: opened,
    resolvedSinceLast: resolved,
    scoreDelta: prev ? scoreAt(sorted, last.seq) - scoreAt(sorted, prev.seq) : null,
  };
}

module.exports = { scoreFindings, scoreAt, trend, labelFor, PENALTY, FORMULA };
