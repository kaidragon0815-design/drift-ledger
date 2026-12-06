/**
 * Drift Ledger — shared frontend formatting helpers and constants.
 * Created 2026-12-06.
 */

export const PACK_OPTIONS = [
  { key: 'campaign', label: 'Campaign brief (cosmetics e-commerce)' },
  { key: 'mold-eco', label: 'Mold drawing revision / ECO' },
  { key: 'print-proof', label: 'Print & packaging approved proof' },
  { key: 'insurance', label: 'Broker effective policy terms' },
];

export const PACK_LABELS = Object.fromEntries([
  ['core', 'Core'],
  ...PACK_OPTIONS.map((p) => [p.key, p.label]),
]);

export const DEMO_SCENARIO_OPTIONS = [
  { label: 'All scenarios (campaign, mold-eco, print-proof, insurance)', value: 'all' },
  { label: 'Campaign — Lumina Skin 12.12 Serum Launch', value: 'campaign' },
  { label: 'Mold ECO — Kestrel Molds Housing Cavity', value: 'mold-eco' },
  { label: 'Print Proof — Inkwell Print Gift Box', value: 'print-proof' },
  { label: 'Insurance — Harbor Mutual SME Property Terms', value: 'insurance' },
];

export const DEMO_PHASE_OPTIONS = [
  { label: 'Phase 1 — Baseline v1 requirements & linked work items', value: '1' },
  { label: 'Phase 2 — Bump requirements to v2 (triggers drift findings)', value: '2' },
];

export const JIRA_WRITE_CONFIRM_PHRASE = 'CONFIRM';

export function severityAppearance(severity) {
  if (severity === 'high') return 'removed';
  if (severity === 'medium') return 'moved';
  return 'default';
}

/** Sort rank for DynamicTable keys: high sorts before medium before low. */
export function severityRank(severity) {
  if (severity === 'high') return 0;
  if (severity === 'medium') return 1;
  return 2;
}

export function severityLabel(severity) {
  if (severity === 'high') return 'HIGH';
  if (severity === 'medium') return 'MEDIUM';
  return 'LOW';
}

export function findingStatusAppearance(status) {
  if (status === 'acknowledged') return 'inprogress';
  if (status === 'resolved') return 'success';
  return 'new';
}

export function packLabel(packKey) {
  return PACK_LABELS[packKey] || packKey || 'core';
}

export function displayValue(value) {
  if (value === undefined || value === null || value === '') return '(none)';
  if (Array.isArray(value)) return value.length ? value.join(', ') : '(none)';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function formatTimestamp(iso) {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return String(iso);
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/**
 * Format one evidence item as:
 *   `<field>: <expected> -> <actual> (<changedAt>, <changedBy>)`
 * or `<expected> -> <actual> (<changedAt>, <changedBy>)` when no field name is present.
 */
export function formatEvidenceItem(ev) {
  if (!ev || typeof ev !== 'object') return '';
  const expected = displayValue(ev.expected);
  const actual = displayValue(ev.actual);
  const changedAt = formatTimestamp(ev.changedAt) || 'unknown time';
  const changedBy = ev.changedBy || 'unknown author';
  const prefix = ev.field ? `${ev.field}: ` : '';
  return `${prefix}${expected} -> ${actual} (${changedAt}, ${changedBy})`;
}

export function formatEvidenceLines(evidence) {
  if (!Array.isArray(evidence) || evidence.length === 0) return ['No evidence recorded'];
  return evidence.map(formatEvidenceItem).filter(Boolean);
}

export function parseConfluenceIds(raw) {
  return [...new Set(String(raw || '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
}

export function errorMessage(err, fallback = 'Unexpected error occurred.') {
  if (!err) return fallback;
  if (typeof err === 'string') return err;
  if (err.message) return String(err.message);
  return fallback;
}
