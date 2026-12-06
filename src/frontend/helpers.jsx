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
export const RESET_DEMO_CONFIRM_PHRASE = 'RESET';
export const DEFAULT_SCORE_FORMULA =
  'Starts at 100; -15 per open high, -5 per medium, -1 per low (acknowledged counts half), floor 0.';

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
 * Extract a safe external link from an evidence item when `url` is an http(s) URL.
 * Notion evidence items (source === 'notion' or notion.so/notion.site URL) label the link "Open in Notion".
 */
export function evidenceLink(ev) {
  if (!isEvidenceItem(ev) || typeof ev.url !== 'string') return null;
  const url = ev.url.trim();
  if (!/^https?:\/\/\S+$/i.test(url)) return null;
  const isNotion = ev.source === 'notion' || /^https?:\/\/([^/]*\.)?notion\.(so|site)(\/|$)/i.test(url);
  if (isNotion) return { url, label: 'Open in Notion' };
  if (ev.source === 'confluence') return { url, label: 'Open in Confluence' };
  return { url, label: 'Open source' };
}

/**
 * What to render for one finding's evidence.
 * Collapsed: at most `collapsedLines` lines, each truncated to `max` chars, plus a "+N more" count.
 * Expanded: every line in full. `canToggle` is true only when collapsing actually hides something.
 * `items` mirrors `lines` with optional `{ url, linkLabel }` metadata for clickable source links.
 */
export function evidenceView(evidence, { expanded = false, max = EVIDENCE_MAX_CHARS, collapsedLines = EVIDENCE_COLLAPSED_LINES } = {}) {
  const validItems = Array.isArray(evidence) ? evidence.filter(isEvidenceItem) : [];
  const rawEntries = validItems
    .map((ev) => {
      const text = formatEvidenceItem(ev);
      if (!text) return null;
      const link = evidenceLink(ev);
      return { text, url: link ? link.url : null, linkLabel: link ? link.label : null };
    })
    .filter(Boolean);
  const allEntries = rawEntries.length ? rawEntries : [{ text: 'No evidence recorded', url: null, linkLabel: null }];
  const allLines = allEntries.map((entry) => entry.text);
  const canToggle = allLines.length > collapsedLines || allLines.some((l) => textUnits(l).length > max);
  if (expanded) {
    return { lines: allLines, items: allEntries, hiddenCount: 0, canToggle, expanded: true };
  }
  const visibleItems = allEntries.slice(0, collapsedLines).map((entry) => ({
    ...entry,
    text: truncateText(entry.text, max),
  }));
  return {
    lines: visibleItems.map((entry) => entry.text),
    items: visibleItems,
    hiddenCount: Math.max(0, allLines.length - collapsedLines),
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

const SCORE_LABEL_APPEARANCE = {
  Healthy: 'success',
  Watch: 'moved',
  'At risk': 'removed',
};

/**
 * Deterministic fallback score matching the contract formula when the backend `score` field is absent
 * (e.g. preview mode or during parallel backend rollout).
 */
export function computeFallbackScore(findings) {
  const list = Array.isArray(findings) ? findings : [];
  let penalty = 0;
  for (const f of list) {
    if (!f || f.status === 'resolved') continue;
    const base = f.severity === 'high' ? 15 : f.severity === 'medium' ? 5 : 1;
    penalty += f.status === 'acknowledged' ? base / 2 : base;
  }
  const value = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const label = value >= 80 ? 'Healthy' : value >= 50 ? 'Watch' : 'At risk';
  return { value, label, formula: DEFAULT_SCORE_FORMULA };
}

/**
 * Normalise a Drift Score payload `{ value, label, formula }` into UI-ready view properties.
 * Tolerates missing or partial payloads.
 */
export function scoreView(score) {
  if (!score || typeof score !== 'object' || typeof score.value !== 'number' || !Number.isFinite(score.value)) {
    return {
      available: false,
      value: null,
      displayValue: '—',
      label: 'Not scored',
      appearance: 'default',
      formula: DEFAULT_SCORE_FORMULA,
    };
  }
  const value = Math.max(0, Math.min(100, Math.round(score.value)));
  const label = Object.prototype.hasOwnProperty.call(SCORE_LABEL_APPEARANCE, score.label)
    ? score.label
    : value >= 80
      ? 'Healthy'
      : value >= 50
        ? 'Watch'
        : 'At risk';
  const appearance = SCORE_LABEL_APPEARANCE[label] || 'default';
  const formula = typeof score.formula === 'string' && score.formula.trim() ? score.formula.trim() : DEFAULT_SCORE_FORMULA;
  return {
    available: true,
    value,
    displayValue: String(value),
    label,
    appearance,
    formula,
  };
}

/**
 * Format a scan trend payload `{ previousScanAt, openedSinceLast, resolvedSinceLast, scoreDelta }`
 * as `+N new, -M resolved since <previousScanAt>` with an optional score delta suffix.
 * Returns null when no previous scan timestamp is available.
 */
export function trendText(trend) {
  if (!trend || typeof trend !== 'object' || !trend.previousScanAt) return null;
  const openedRaw = Number(trend.openedSinceLast);
  const resolvedRaw = Number(trend.resolvedSinceLast);
  const opened = Number.isFinite(openedRaw) ? Math.max(0, Math.trunc(openedRaw)) : 0;
  const resolved = Number.isFinite(resolvedRaw) ? Math.max(0, Math.trunc(resolvedRaw)) : 0;
  const since = formatTimestamp(trend.previousScanAt) || String(trend.previousScanAt);
  const base = `+${opened} new, -${resolved} resolved since ${since}`;
  if (trend.scoreDelta === null || trend.scoreDelta === undefined) return base;
  const deltaNum = Number(trend.scoreDelta);
  if (!Number.isFinite(deltaNum)) return base;
  const delta = Math.trunc(deltaNum);
  const deltaStr = delta > 0 ? `+${delta}` : String(delta);
  return `${base} (score ${deltaStr})`;
}
