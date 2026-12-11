/**
 * Drift Ledger — project health score and scan-to-scan trend (pure JS, no Forge imports).
 * Created 2026-12-06. Calibrated 2026-12-06 (diminishing returns instead of a linear penalty).
 *
 * Score (deterministic):
 *   weight per finding: high 4, medium 1.5, low 0.5; acknowledged = half weight; resolved = 0.
 *   W = sum of weights;  score = round(100 * exp(-W / 100)).
 *   Caps: any OPEN high finding → at most 79 (a high finding never reads Healthy);
 *         otherwise any OPEN medium finding → at most 94; otherwise any OPEN low finding → at most 99. No findings → 100.
 *   Label: >= 80 Healthy, >= 50 Watch, else At risk.
 * Examples: none 100; 1 low 99 (capped); 1 high 79 (raw 96, capped); 1 high + 2 medium 79; 5 medium 93; W = 100 → 37;
 *   26 high + 26 medium + 1 low (W = 143.5) → 24.
 * Trend: derived by replaying the ledger up to the last two SCAN entries, with the same score function.
 */
'use strict';

const { ENTRY_TYPES, replay } = require('./ledger');

const WEIGHTS = Object.freeze({ high: 4, medium: 1.5, low: 0.5 });
const HIGH_CAP = 79;
const MEDIUM_CAP = 94;
const FORMULA =
  '100 means every tracked work item matches the latest brief. High-risk drift carries the heaviest impact ' +
  '(keeps the score at 79 or below until resolved), medium drift keeps it at 94 or below, and low drift keeps it at 99 or below. ' +
  'Acknowledging an issue cuts its impact in half while a fix is underway; resolved issues count zero. ' +
  'Healthy >= 80, Watch >= 50, otherwise At risk.';

function labelFor(value) {
  if (value >= 80) return 'Healthy';
  if (value >= 50) return 'Watch';
  return 'At risk';
}

/** Pure score math on a weight total and the open-severity flags. */
function scoreValue(weight, { openHigh = false, openMedium = false, openLow = false } = {}) {
  let value = Math.round(100 * Math.exp(-Math.max(0, weight) / 100));
  if (openHigh) value = Math.min(value, HIGH_CAP);
  else if (openMedium) value = Math.min(value, MEDIUM_CAP);
  else if (openLow) value = Math.min(value, 99);
  return value;
}

/** @param {Array<{severity:string, status:string}>} findings current (non-resolved) findings */
function scoreFindings(findings) {
  let weight = 0;
  let openHigh = false;
  let openMedium = false;
  let openLow = false;
  for (const f of findings || []) {
    if (!f || f.status === 'resolved') continue;
    const w = WEIGHTS[f.severity] || 0;
    const acknowledged = f.status === 'acknowledged';
    weight += acknowledged ? w / 2 : w;
    if (!acknowledged && f.severity === 'high') openHigh = true;
    if (!acknowledged && f.severity === 'medium') openMedium = true;
    if (!acknowledged && f.severity === 'low') openLow = true;
  }
  const value = scoreValue(weight, { openHigh, openMedium, openLow });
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
  const empty = { previousScanAt: null, openedSinceLast: 0, resolvedSinceLast: 0, updatedSinceLast: 0, scoreDelta: null };
  if (!scans.length) return empty;
  const last = scans[scans.length - 1];
  const prev = scans.length > 1 ? scans[scans.length - 2] : null;
  const fromSeq = prev ? prev.seq : 0;
  let opened = 0;
  let resolved = 0;
  let updated = 0;
  for (const e of sorted) {
    if (e.seq <= fromSeq || e.seq > last.seq) continue;
    if (e.type === ENTRY_TYPES.OPENED) opened++;
    else if (e.type === ENTRY_TYPES.RESOLVED) resolved++;
    else if (e.type === ENTRY_TYPES.UPDATED) updated++;
  }
  return {
    previousScanAt: prev ? prev.at : null,
    openedSinceLast: opened,
    resolvedSinceLast: resolved,
    updatedSinceLast: updated,
    scoreDelta: prev ? scoreAt(sorted, last.seq) - scoreAt(sorted, prev.seq) : null,
  };
}

module.exports = { scoreFindings, scoreValue, scoreAt, trend, labelFor, WEIGHTS, HIGH_CAP, MEDIUM_CAP, FORMULA };
