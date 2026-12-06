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
  if (!isEvidenceItem(ev)) return '';
  const expected = displayValue(ev.expected);
  const actual = displayValue(ev.actual);
  const changedAt = formatTimestamp(ev.changedAt) || 'unknown time';
  const changedBy = typeof ev.changedBy === 'string' && ev.changedBy ? ev.changedBy : 'unknown author';
  const prefix = typeof ev.field === 'string' && ev.field ? `${ev.field}: ` : '';
  return `${prefix}${expected} -> ${actual} (${changedAt}, ${changedBy})`;
}

/**
 * A renderable evidence element is a plain (non-array) object with at least one of field / expected /
 * actual present. null, strings, numbers, arrays and empty objects are ignored instead of rendering
 * "undefined" or throwing.
 */
export function isEvidenceItem(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return false;
  return ['field', 'expected', 'actual'].some((k) => ev[k] !== undefined);
}

export function formatEvidenceLines(evidence) {
  const lines = Array.isArray(evidence) ? evidence.filter(isEvidenceItem).map(formatEvidenceItem).filter(Boolean) : [];
  return lines.length ? lines : ['No evidence recorded'];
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

// ---------------------------------------------------------------------------------------------
// Pure view helpers below are unit-tested by loading this file as an ES module in Node
// (test/frontend-helpers.test.js). Keep this file free of imports and JSX.
// ---------------------------------------------------------------------------------------------

export const EVIDENCE_MAX_CHARS = 90;
export const EVIDENCE_COLLAPSED_LINES = 2;

/**
 * Split into user-perceived characters: grapheme clusters via Intl.Segmenter when available (so a ZWJ family
 * emoji or a flag is never split), else code points (CJK / surrogate pairs are never split).
 */
export function textUnits(text) {
  const s = String(text == null ? '' : text);
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment);
  }
  return Array.from(s);
}

/** Truncate to at most `max` characters (graphemes, see textUnits), ending with "…". max < 2 → "…". */
export function truncateText(text, max = EVIDENCE_MAX_CHARS) {
  const units = textUnits(text);
  if (units.length <= max) return units.join('');
  if (!(max >= 2)) return '…';
  return units.slice(0, max - 1).join('').trimEnd() + '…';
}

/**
 * What to render for one finding's evidence.
 * Collapsed: at most `collapsedLines` lines, each truncated to `max` chars, plus a "+N more" count.
 * Expanded: every line in full. `canToggle` is true only when collapsing actually hides something.
 */
export function evidenceView(evidence, { expanded = false, max = EVIDENCE_MAX_CHARS, collapsedLines = EVIDENCE_COLLAPSED_LINES } = {}) {
  const all = formatEvidenceLines(evidence);
  const canToggle = all.length > collapsedLines || all.some((l) => textUnits(l).length > max);
  if (expanded) return { lines: all, hiddenCount: 0, canToggle, expanded: true };
  return {
    lines: all.slice(0, collapsedLines).map((l) => truncateText(l, max)),
    hiddenCount: Math.max(0, all.length - collapsedLines),
    canToggle,
    expanded: false,
  };
}

/** Toggle one finding id in an `{[id]: true}` map (immutable). */
export function toggleExpanded(map, id) {
  const next = { ...(map || {}) };
  if (next[id]) delete next[id];
  else next[id] = true;
  return next;
}

/** Count findings by severity. */
export function severityCounts(findings) {
  const out = { high: 0, medium: 0, low: 0, total: 0 };
  for (const f of Array.isArray(findings) ? findings : []) {
    const s = f && (f.severity === 'high' || f.severity === 'medium') ? f.severity : 'low';
    out[s]++;
    out.total++;
  }
  return out;
}

/** Lozenge text + appearance for "versions behind" (null = unlinked or requirement missing). */
export function versionsBehindView(versionsBehind, requirementId) {
  if (versionsBehind === null || versionsBehind === undefined) {
    return requirementId ? { appearance: 'moved', text: 'Requirement not found' } : { appearance: 'default', text: 'Not linked' };
  }
  if (versionsBehind === 0) return { appearance: 'success', text: '0 versions behind (up to date)' };
  return { appearance: 'removed', text: `${versionsBehind} ${versionsBehind === 1 ? 'version' : 'versions'} behind` };
}
