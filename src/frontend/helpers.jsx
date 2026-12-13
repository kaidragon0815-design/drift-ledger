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
  '100 means every tracked work item matches the latest brief. High-risk drift carries the heaviest impact (keeps the score at 79 or below until resolved), medium drift keeps it at 94 or below, and low drift keeps it at 99 or below. Acknowledging an issue cuts its impact in half while a fix is underway; resolved issues count zero. Healthy >= 80, Watch >= 50, otherwise At risk.';

export const RULE_DISPLAY_LABELS = {
  REQ_CHANGED_AFTER_START: 'Brief updated after start',
  KEY_FIELD_MISMATCH: 'Key spec mismatch',
  DONE_BUT_DEPRECATED: 'Completed on deprecated brief',
  ORPHAN_WORK_ITEM: 'Unlinked Jira item',
  UNCOVERED_REQUIREMENT: 'Brief missing Jira coverage',
  ACCEPTANCE_CHANGED: 'Acceptance criteria changed',
  DANGLING_LINK: 'Broken brief link',
  CAMPAIGN_CREATIVE_STALE: 'Stale finished creative',
  SUPERSEDED_REVISION: 'Superseded drawing revision',
  UNAPPROVED_PROOF_IN_PRODUCTION: 'Unapproved print proof',
  TERMS_NOT_EFFECTIVE: 'Terms not yet effective',
};

/** Business-readable short label for a rule id. */
export function formatRuleLabel(ruleId) {
  if (typeof ruleId !== 'string' || !ruleId.trim()) return 'Drift check';
  const key = ruleId.trim();
  if (RULE_DISPLAY_LABELS[key]) return RULE_DISPLAY_LABELS[key];
  const words = key.toLowerCase().replace(/[_-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Drift check';
}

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

export const PACK_SHORT_LABELS = {
  core: 'Core',
  campaign: 'Campaign',
  'mold-eco': 'Mold ECO',
  'print-proof': 'Print Proof',
  insurance: 'Insurance',
};

export function packShortLabel(packKey) {
  return PACK_SHORT_LABELS[packKey] || packKey || 'Core';
}

const UUID_AUTHOR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Replace raw Notion user UUIDs with a business-friendly label. */
export function formatAuthor(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return UUID_AUTHOR_RE.test(trimmed) ? 'Notion editor' : trimmed;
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
 * Evidence orientation (backend contract, see docs/UPGRADE-NOTES.md deviation 1):
 *   `expected` = what the requirement says NOW, `actual` = what the work item was built against.
 * The UI therefore reads old → new as `actual → expected`, labelled "Built against → Now required":
 *   `<field>: built against <actual> → now required <expected> (changed <changedAt> by <changedBy>)`
 * The field prefix is omitted when absent; unknown time / author are simply left out.
 */
export const EVIDENCE_COLUMN_LABEL = 'Evidence (built against → now required)';

export function formatEvidenceItem(ev) {
  if (!isEvidenceItem(ev)) return '';
  const nowRequired = displayValue(ev.expected);
  const builtAgainst = displayValue(ev.actual);
  const changedAt = formatTimestamp(ev.changedAt);
  const changedBy = formatAuthor(ev.changedBy);
  const when = changedAt && changedBy ? ` (changed ${changedAt} by ${changedBy})` : changedAt ? ` (changed ${changedAt})` : changedBy ? ` (changed by ${changedBy})` : '';
  const prefix = typeof ev.field === 'string' && ev.field ? `${formatFieldName(ev.field)}: ` : '';
  return `${prefix}built against ${builtAgainst} → now required ${nowRequired}${when}`;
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

export const REQ_PREFIX_RE = /^[A-Z0-9][A-Z0-9_-]{0,15}$/;

export function parseReqIdPrefixes(raw) {
  const out = [];
  for (const part of String(raw || '').split(/[\s,;]+/)) {
    const clean = part.trim().toUpperCase().replace(/-+$/, '');
    if (clean && REQ_PREFIX_RE.test(clean) && !out.includes(clean)) out.push(clean);
    if (out.length >= 10) break;
  }
  return out.length ? out : ['REQ'];
}

export function parseConfluenceIds(raw) {
  const out = [];
  for (const part of String(raw || '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /(?:\/pages\/(?:edit-v2\/)?|[?&]pageId=)(\d{1,20})(?:[/?&#]|$)/.exec(part);
    out.push(m ? m[1] : part);
  }
  return [...new Set(out)];
}

/**
 * Parse Notion database IDs from comma/newline-separated UUIDs, 32-hex IDs, or full Notion URLs
 * (automatically stripping `?v=...` view queries, `/overview` suffixes and page-title slugs).
 */
export function parseNotionDatabaseIds(raw) {
  const out = [];
  for (const part of String(raw || '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) {
    const noQuery = part.split('?')[0].split('#')[0].replace(/\/(?:overview|view|edit)\/?$/i, '');
    const hexMatch = /([0-9a-fA-F]{32}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\/?$/.exec(noQuery);
    out.push(hexMatch ? hexMatch[1] : part);
  }
  return [...new Set(out)].slice(0, 8);
}

const UNSAFE_WATCHED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  'tolocalestring',
]);

/**
 * Parse custom watched field names separated by commas or newlines.
 * Preserves multi-word labels as camelCase (e.g. "Steel Grade" -> "steelGrade") and existing camelCase.
 */
export function parseWatchedFields(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw || '').split(/[,\r\n]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (UNSAFE_WATCHED_KEYS.has(trimmed.toLowerCase()) || trimmed === '__proto__') continue;
    let key;
    if (/^[A-Za-z][A-Za-z0-9]*$/.test(trimmed)) {
      key = trimmed[0].toLowerCase() + trimmed.slice(1);
    } else {
      const cleaned = trimmed.normalize('NFC').replace(/%/g, ' pct ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      if (!cleaned) continue;
      const words = cleaned.split(/\s+/);
      if (words.every((w) => /^[A-Za-z0-9]+$/.test(w))) {
        key = words
          .map((w, idx) => {
            const isAllUpper = w.length > 1 && w === w.toUpperCase();
            const base = isAllUpper ? w.toLowerCase() : w;
            if (idx === 0) return base[0].toLowerCase() + base.slice(1);
            return base[0].toUpperCase() + base.slice(1).toLowerCase();
          })
          .join('');
      } else {
        key = words
          .map((w, idx) =>
            /^[A-Za-z]/.test(w) ? (idx === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()) : w,
          )
          .join('');
      }
    }
    if (!key || UNSAFE_WATCHED_KEYS.has(key.toLowerCase()) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/**
 * Parse custom column/header aliases separated by commas or newlines: "Epic Ref=id, 折扣價=offerPrice".
 * Rejects prototype-polluting keys and caps at 30 entries.
 */
export function parseFieldAliases(raw) {
  const out = {};
  if (!raw) return out;
  for (const part of String(raw).split(/[\r\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const src = trimmed.slice(0, eq).trim().slice(0, 60);
    const dst = trimmed.slice(eq + 1).trim().slice(0, 60);
    if (!src || !dst) continue;
    if (UNSAFE_WATCHED_KEYS.has(src.toLowerCase()) || UNSAFE_WATCHED_KEYS.has(dst.toLowerCase())) continue;
    if (Object.keys(out).length >= 30) break;
    out[src] = dst;
  }
  return out;
}

export function formatFieldAliases(aliases) {
  if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return '';
  return Object.entries(aliases)
    .filter(([k, v]) => typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim())
    .map(([k, v]) => `${k.trim()}=${v.trim()}`)
    .join(', ');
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
 * Only Notion page URLs produced by the backend (`https://www.notion.so/<page id>`) become clickable links.
 * Anything else (other hosts, http:, notion.site, javascript:, query strings, whitespace) is not linked.
 */
const NOTION_PAGE_URL_RE = /^https:\/\/www\.notion\.so\/[0-9a-f]{32}$/;

/** The trimmed URL when it is a backend-style Notion page URL, else null. */
export function notionPageUrl(raw) {
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  return NOTION_PAGE_URL_RE.test(url) ? url : null;
}

export function evidenceLink(ev) {
  if (!isEvidenceItem(ev)) return null;
  const url = notionPageUrl(ev.url);
  return url ? { url, label: 'Open in Notion' } : null;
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

/** Count findings by severity and open/acknowledged status. */
export function severityCounts(findings) {
  const out = { high: 0, medium: 0, low: 0, openHigh: 0, openMedium: 0, openLow: 0, open: 0, acknowledged: 0, total: 0 };
  for (const f of Array.isArray(findings) ? findings : []) {
    if (!f) continue;
    const s = f.severity === 'high' || f.severity === 'medium' ? f.severity : 'low';
    const st = f.status || 'open';
    out[s]++;
    out.total++;
    if (st === 'acknowledged') {
      out.acknowledged++;
    } else if (st !== 'resolved') {
      out.open++;
      if (s === 'high') out.openHigh++;
      else if (s === 'medium') out.openMedium++;
      else out.openLow++;
    }
  }
  return out;
}

/** Lozenge text + appearance for "versions behind" (null = unlinked or requirement missing). */
export function versionsBehindView(versionsBehind, requirementId, openFindingsCount = 0) {
  if (versionsBehind === null || versionsBehind === undefined) {
    return requirementId ? { appearance: 'moved', text: 'Requirement not found' } : { appearance: 'default', text: 'Not linked' };
  }
  if (versionsBehind === 0) {
    return Number(openFindingsCount) > 0
      ? { appearance: 'moved', text: 'Same version · Field drift active' }
      : { appearance: 'success', text: '0 versions behind (up to date)' };
  }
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
  // Mirrors src/engine/health.js scoreFindings (weights 4 / 1.5 / 0.5, exp decay, caps 79 / 94 / 99).
  let weight = 0;
  let openHigh = false;
  let openMedium = false;
  let openLow = false;
  for (const f of list) {
    if (!f || f.status === 'resolved') continue;
    const base = f.severity === 'high' ? 4 : f.severity === 'medium' ? 1.5 : f.severity === 'low' ? 0.5 : 0;
    const acknowledged = f.status === 'acknowledged';
    weight += acknowledged ? base / 2 : base;
    if (!acknowledged && f.severity === 'high') openHigh = true;
    if (!acknowledged && f.severity === 'medium') openMedium = true;
    if (!acknowledged && f.severity === 'low') openLow = true;
  }
  let value = Math.round(100 * Math.exp(-Math.max(0, weight) / 100));
  if (openHigh) value = Math.min(value, 79);
  else if (openMedium) value = Math.min(value, 94);
  else if (openLow) value = Math.min(value, 99);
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
  const updatedRaw = Number(trend.updatedSinceLast);
  const opened = Number.isFinite(openedRaw) ? Math.max(0, Math.trunc(openedRaw)) : 0;
  const resolved = Number.isFinite(resolvedRaw) ? Math.max(0, Math.trunc(resolvedRaw)) : 0;
  const updated = Number.isFinite(updatedRaw) ? Math.max(0, Math.trunc(updatedRaw)) : 0;
  const since = formatTimestamp(trend.previousScanAt) || String(trend.previousScanAt);
  const updatedPart = updated > 0 ? `, ${updated} updated` : '';
  const base = `+${opened} new, -${resolved} resolved${updatedPart} since ${since}`;
  if (trend.scoreDelta === null || trend.scoreDelta === undefined) return base;
  const deltaNum = Number(trend.scoreDelta);
  if (!Number.isFinite(deltaNum)) return base;
  const delta = Math.trunc(deltaNum);
  const deltaStr = delta > 0 ? `+${delta}` : String(delta);
  return `${base} (score ${deltaStr})`;
}

/** Business-readable finding status. */
export function findingStatusLabel(status) {
  if (status === 'acknowledged') return 'Acknowledged';
  if (status === 'resolved') return 'Resolved';
  return 'Open';
}

function keyList(keys) {
  return Array.isArray(keys) ? keys.filter((k) => typeof k === 'string' && k) : [];
}

/**
 * Banner for a resetDemo response `{ok, deleted, kept, missing, reasons, kvsCleared, error?}`.
 * ok:false is a PARTIAL reset (the backend already deleted what it could and cleared the stored data),
 * so the caller must still close the dialog and reload; the failed issues stay recorded for a retry.
 */
export function resetResultView(res, projectKey) {
  const r = res && typeof res === 'object' ? res : {};
  const deleted = keyList(r.deleted);
  const kept = keyList(r.kept);
  const missing = keyList(r.missing);
  const reasons = r.reasons && typeof r.reasons === 'object' ? r.reasons : {};
  const parts = [];
  parts.push(deleted.length ? `Deleted ${deleted.length} demo work item(s): ${deleted.join(', ')}.` : 'No demo work items needed deleting.');
  if (missing.length) parts.push(`Already gone: ${missing.join(', ')}.`);
  if (kept.length) {
    parts.push(`Kept: ${kept.map((k) => (typeof reasons[k] === 'string' && reasons[k] ? `${k} (${reasons[k]})` : k)).join(', ')}.`);
  }
  const cleared = Array.isArray(r.kvsCleared) ? r.kvsCleared.length > 0 : Number(r.kvsCleared) > 0;
  parts.push(
    cleared
      ? 'Drift Ledger history for this project was cleared; project settings were kept.'
      : 'Drift Ledger history for this project was kept; project settings were kept.',
  );
  if (r.ok === false) {
    return {
      appearance: 'warning',
      title: `Demo partly reset in ${projectKey}`,
      body: `${parts.join(' ')} ${typeof r.error === 'string' && r.error ? r.error : 'Some work items could not be deleted.'} You can run Reset demo again.`,
    };
  }
  return { appearance: 'success', title: `Demo reset in ${projectKey}`, body: parts.join(' ') };
}

/** One-line summary of a testNotionConnection response `{ok, databaseTitle, rowCount, hasMore, ...}`. */
export function notionTestSummary(res) {
  const r = res && typeof res === 'object' ? res : {};
  const n = Number.isFinite(Number(r.rowCount)) ? Math.max(0, Math.trunc(Number(r.rowCount))) : 0;
  const title = typeof r.databaseTitle === 'string' && r.databaseTitle ? r.databaseTitle : '(untitled database)';
  const rows = r.hasMore ? `read a sample of ${n} row(s); the database has more` : `read ${n} row(s)`;
  return `Database "${title}": ${rows}.`;
}

export const FIELD_DISPLAY_LABELS = {
  offerPrice: 'Offer price',
  discountPct: 'Discount (%)',
  launchDate: 'Launch date',
  launchDateEnd: 'Launch end date',
  skuList: 'SKU list',
  channels: 'Channels',
  claimCopy: 'Claim copy',
  drawingRev: 'Drawing revision',
  drawingFile: 'Drawing file',
  cadFile: 'CAD file',
  ecoNumber: 'ECO number',
  revEffectiveDate: 'Revision effective date',
  material: 'Material spec',
  tolerance: 'Tolerance',
  approvedProofVersion: 'Approved proof version',
  proofFile: 'Approved proof file',
  spotColor: 'Spot color',
  dieline: 'Dieline',
  dielineFile: 'Dieline file',
  quantity: 'Quantity',
  termsVersion: 'Policy terms version',
  effectiveDate: 'Effective date',
  coverageLimit: 'Coverage limit',
  deductible: 'Deductible',
  requirementVersion: 'Requirement version',
  statusChangedAt: 'Work status changed',
  snapshotCapturedAt: 'Baseline captured at',
  acceptance: 'Acceptance criteria',
  requirementStatus: 'Requirement status',
  linkedWorkItems: 'Linked work items',
  requirementId: 'Requirement ID',
  dueDate: 'Due date',
  assignee: 'Assignee',
};

/** Business-friendly label for a requirement/evidence field key (camelCase / snake_case -> Title Case). */
export function formatFieldName(field) {
  if (typeof field !== 'string' || !field.trim()) return 'Value';
  const key = field.trim();
  if (FIELD_DISPLAY_LABELS[key]) return FIELD_DISPLAY_LABELS[key];
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spaced) return 'Value';
  return spaced[0].toUpperCase() + spaced.slice(1).toLowerCase();
}

/** Business-level rework risk hint + SectionMessage appearance for the Finding Diff Detail modal. */
export function reworkRiskHint(packKey, severity) {
  const appearance = severity === 'high' ? 'error' : severity === 'medium' ? 'warning' : 'information';
  if (severity === 'low') {
    return { appearance, text: 'Low-severity hygiene check — address during regular planning.' };
  }
  switch (packKey) {
    case 'campaign':
      return { appearance, text: 'Live campaign banner, copy, or pricing may ship with outdated promotion terms.' };
    case 'mold-eco':
      return { appearance, text: 'Tooling or CNC machining against a superseded drawing revision can cause scrap and rework.' };
    case 'print-proof':
      return { appearance, text: 'Plate-making or printing against an older proof version risks full batch reprint cost.' };
    case 'insurance':
      return { appearance, text: 'Quoting or issuing documents under superseded policy terms creates compliance exposure.' };
    default:
      return { appearance, text: 'Work item is out of sync with the current requirement version.' };
  }
}

/** Client-side filter for the Drift findings table (query, severity, status, pack, requirementId, assigneeAccountId, hideToDo). */
export function filterFindings(findings, { query = '', severity = 'all', status = 'all', pack = 'all', requirementId = '', assigneeAccountId = '', hideToDo = false } = {}) {
  const list = Array.isArray(findings) ? findings : [];
  const q = String(query || '').trim().toLowerCase();
  const reqFilter = String(requirementId || '').trim().toUpperCase();
  const meFilter = String(assigneeAccountId || '').trim();
  return list.filter((f) => {
    if (!f) return false;
    if (hideToDo && f.workItemStatusCategory === 'new') return false;
    if (severity && severity !== 'all' && f.severity !== severity) return false;
    const st = f.status || 'open';
    if (status && status !== 'all' && st !== status) return false;
    if (pack && pack !== 'all' && (f.pack || 'core') !== pack) return false;
    if (reqFilter && String(f.requirementId || '').toUpperCase() !== reqFilter) return false;
    if (meFilter && String(f.workItemAssigneeAccountId || '') !== meFilter) return false;
    if (q) {
      const hay = [
        f.workItemKey,
        f.workItemSummary,
        f.workItemAssignee,
        f.requirementId,
        f.requirementTitle,
        f.title,
        f.ruleId,
        formatRuleLabel(f.ruleId),
        packShortLabel(f.pack),
        ...(Array.isArray(f.evidence) ? f.evidence.map((e) => `${e?.field || ''} ${formatFieldName(e?.field)} ${displayValue(e?.expected)} ${displayValue(e?.actual)}`) : []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function summarizeFindingsForFilter(findings) {
  const summary = { total: 0, bySeverity: { high: 0, medium: 0, low: 0 }, byPack: {} };
  for (const f of Array.isArray(findings) ? findings : []) {
    if (!f || typeof f !== 'object') continue;
    const sev = f.severity === 'high' || f.severity === 'medium' ? f.severity : 'low';
    const p = f.pack || 'core';
    summary.total += 1;
    summary.bySeverity[sev] += 1;
    summary.byPack[p] = (summary.byPack[p] || 0) + 1;
  }
  return summary;
}

/** Group filtered findings into one card per Jira work item (eliminates alert multiplication fatigue). */
export function groupFindingsByWorkItem(findings) {
  const map = new Map();
  for (const f of Array.isArray(findings) ? findings : []) {
    if (!f || typeof f !== 'object') continue;
    const key = f.workItemKey ? String(f.workItemKey) : `UNASSIGNED:${f.requirementId || f.id}`;
    if (!map.has(key)) {
      map.set(key, {
        groupKey: key,
        workItemKey: f.workItemKey || null,
        workItemSummary: f.workItemSummary || '',
        workItemStatus: f.workItemStatus || '',
        workItemStatusCategory: f.workItemStatusCategory || 'new',
        workItemAssignee: f.workItemAssignee || null,
        requirementId: f.requirementId || null,
        requirementTitle: f.requirementTitle || '',
        topSeverity: 'low',
        openCount: 0,
        ackCount: 0,
        blocksShipGate: false,
        findings: [],
      });
    }
    const g = map.get(key);
    const sev = f.severity === 'high' || f.severity === 'medium' ? f.severity : 'low';
    if (severityRank(sev) < severityRank(g.topSeverity)) g.topSeverity = sev;
    if ((f.status || 'open') === 'acknowledged') g.ackCount += 1;
    else {
      g.openCount += 1;
      if (sev === 'high') g.blocksShipGate = true;
    }
    g.findings.push(f);
  }
  return [...map.values()]
    .map((g) => ({
      ...g,
      findings: [...g.findings].sort((a, b) => severityRank(a.severity) - severityRank(b.severity)),
    }))
    .sort(
      (a, b) =>
        Number(b.blocksShipGate) - Number(a.blocksShipGate) ||
        severityRank(a.topSeverity) - severityRank(b.topSeverity) ||
        b.findings.length - a.findings.length ||
        String(a.groupKey).localeCompare(String(b.groupKey)),
    );
}

/**
 * Build dataset for HorizontalStackBarChart: rows of `{ pack, severity, count }`
 * ordered by total findings descending, preserving High / Medium / Low stack order.
 */
export function buildPackSeverityChartData(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const buckets = new Map();
  for (const f of list) {
    if (!f || f.status === 'resolved') continue;
    const key = f.pack || 'core';
    if (!buckets.has(key)) buckets.set(key, { pack: packShortLabel(key), high: 0, medium: 0, low: 0, total: 0 });
    const b = buckets.get(key);
    const sev = f.severity === 'high' || f.severity === 'medium' ? f.severity : 'low';
    b[sev] += 1;
    b.total += 1;
  }
  const sorted = [...buckets.values()].sort((a, b) => b.total - a.total);
  const data = [];
  for (const b of sorted) {
    if (b.high > 0) data.push({ pack: b.pack, severity: 'High', count: b.high });
    if (b.medium > 0) data.push({ pack: b.pack, severity: 'Medium', count: b.medium });
    if (b.low > 0) data.push({ pack: b.pack, severity: 'Low', count: b.low });
  }
  return data;
}

/**
 * Group findings by requirementId for the "By requirement" impact radar view.
 * Returns array sorted by highest severity then open finding count descending.
 */
export function groupFindingsByRequirement(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const groups = new Map();
  for (const f of list) {
    if (!f) continue;
    const reqId = f.requirementId || '(Unlinked work)';
    if (!groups.has(reqId)) {
      groups.set(reqId, {
        requirementId: reqId,
        pack: f.pack || 'core',
        high: 0,
        medium: 0,
        low: 0,
        total: 0,
        workItems: new Set(),
        notionUrl: null,
        findings: [],
      });
    }
    const g = groups.get(reqId);
    const sev = f.severity === 'high' || f.severity === 'medium' ? f.severity : 'low';
    g[sev] += 1;
    g.total += 1;
    if (f.workItemKey) g.workItems.add(f.workItemKey);
    if (!g.notionUrl && Array.isArray(f.evidence)) {
      for (const ev of f.evidence) {
        const link = evidenceLink(ev);
        if (link) {
          g.notionUrl = link.url;
          break;
        }
      }
    }
    g.findings.push(f);
  }
  return [...groups.values()]
    .map((g) => ({
      ...g,
      workItems: [...g.workItems].sort(),
      topSeverity: g.high > 0 ? 'high' : g.medium > 0 ? 'medium' : 'low',
    }))
    .sort((a, b) => severityRank(a.topSeverity) - severityRank(b.topSeverity) || b.high - a.high || b.total - a.total);
}

/** Extract structured side-by-side diff rows for the Finding Detail modal. */
export function structuredEvidenceRows(evidence) {
  const items = Array.isArray(evidence) ? evidence.filter(isEvidenceItem) : [];
  return items.map((ev) => ({
    field: typeof ev.field === 'string' && ev.field ? ev.field : 'Value',
    fieldLabel: formatFieldName(ev.field),
    builtAgainst: displayValue(ev.actual),
    nowRequired: displayValue(ev.expected),
    changedAt: formatTimestamp(ev.changedAt),
    changedBy: formatAuthor(ev.changedBy),
    source: typeof ev.source === 'string' && ev.source ? ev.source : null,
    link: evidenceLink(ev),
    wordDiff: extractWordDiff(displayValue(ev.actual), displayValue(ev.expected)),
  }));
}

const NEGATION_RE = /^(?:not|never|no|without|exclude|excluded|excludes|excluding|must not|prohibit|prohibited|不|無|非|免|禁|禁止|嚴禁|不准|勿|切勿|無法|不得|不可|不含|排除|取消)$/i;

function tokenizeDiff(s) {
  const clean = String(s || '').normalize('NFC').trim();
  if (!clean) return [];
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segs = Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(clean))
      .map((x) => x.segment.trim())
      .filter((w) => w && !/^[,.;:!?、，。；：]+$/.test(w));
    if (segs.length) return segs.slice(0, 120);
  }
  return clean.split(/\s+|(?=[,.;:])|(?<=[,.;:])/).map((w) => w.trim()).filter(Boolean).slice(0, 120);
}

/** Deterministic sequence-aware LCS word diff with CJK Intl.Segmenter and negation polarity flip alerts. */
export function extractWordDiff(oldVal, newVal) {
  const a = String(oldVal == null ? '' : oldVal).trim();
  const b = String(newVal == null ? '' : newVal).trim();
  if (!a || !b || a === b) return null;
  const aTok = tokenizeDiff(a);
  const bTok = tokenizeDiff(b);
  if (aTok.length < 2 && bTok.length < 2) return null;
  const m = aTok.length;
  const n = bTok.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = aTok[i - 1] === bTok[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const ops = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && aTok[i - 1] === bTok[j - 1]) {
      ops.push({ type: 'same', text: aTok[i - 1] });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      ops.push({ type: 'added', text: bTok[j - 1] });
      j -= 1;
    } else {
      ops.push({ type: 'removed', text: aTok[i - 1] });
      i -= 1;
    }
  }
  ops.reverse();
  const removed = [];
  const added = [];
  const segments = [];
  for (const op of ops) {
    if (op.type === 'removed') removed.push(op.text);
    else if (op.type === 'added') added.push(op.text);
    const prev = segments[segments.length - 1];
    if (prev && prev.type === op.type) prev.text = `${prev.text} ${op.text}`;
    else segments.push({ type: op.type, text: op.text });
  }
  if (!removed.length && !added.length) return null;
  const aNeg = aTok.filter((t) => NEGATION_RE.test(t)).length;
  const bNeg = bTok.filter((t) => NEGATION_RE.test(t)).length;
  const polarityFlip = aNeg % 2 !== bNeg % 2 || [...removed, ...added].some((t) => NEGATION_RE.test(t));
  return {
    removed: [...new Set(removed)].slice(0, 8),
    added: [...new Set(added)].slice(0, 8),
    polarityFlip,
    segments: segments.slice(0, 30),
  };
}

const CURRENCY_ALIAS = Object.freeze({
  'NT$': 'TWD',
  NTD: 'TWD',
  TWD: 'TWD',
  'US$': 'USD',
  USD: 'USD',
  'HK$': 'HKD',
  HKD: 'HKD',
  'S$': 'SGD',
  SGD: 'SGD',
  'A$': 'AUD',
  AUD: 'AUD',
  'CA$': 'CAD',
  CAD: 'CAD',
  'JP¥': 'JPY',
  '¥': 'JPY',
  JPY: 'JPY',
  '€': 'EUR',
  EUR: 'EUR',
  '£': 'GBP',
  GBP: 'GBP',
});

/** Parse currency, percentages, plain numbers, and symmetric/asymmetric mm/μm/mil/in engineering tolerances into comparable floats. */
export function parseQuantitativeValue(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? { value: raw, unit: '', currency: '' } : null;
  const s = String(raw == null ? '' : raw)
    .normalize('NFC')
    .replace(/[\uFF05\uFF0B-\uFF0F\uFF10-\uFF19]/g, (ch) => {
      const cp = ch.charCodeAt(0);
      return cp === 0xff05 || (cp >= 0xff0b && cp <= 0xff0f) || (cp >= 0xff10 && cp <= 0xff19)
        ? String.fromCharCode(cp - 0xfee0)
        : ch;
    })
    .trim();
  if (!s) return null;
  const toMm = (val, unitRaw) => {
    const u = String(unitRaw || '').toLowerCase();
    if (u === 'in') return val * 25.4;
    if (u === 'mil') return val * 0.0254;
    if (u === 'cm') return val * 10;
    if (u === 'um' || u === 'μm') return val / 1000;
    return val;
  };
  const asymTol = /^([+-]\s*\d+(?:\.\d+)?|0(?:\.0+)?)\s*(mm|μm|um|cm|mil|in)?\s*\/\s*([+-]\s*\d+(?:\.\d+)?|0(?:\.0+)?)\s*(mm|μm|um|cm|mil|in)$/i.exec(s);
  if (asymTol && (/[+-]/.test(asymTol[1]) || /[+-]/.test(asymTol[3]))) {
    const v1 = Number(asymTol[1].replace(/\s+/g, ''));
    const v2 = Number(asymTol[3].replace(/\s+/g, ''));
    if (Number.isFinite(v1) && Number.isFinite(v2)) {
      const u2 = asymTol[4].toLowerCase();
      const u1 = asymTol[2] ? asymTol[2].toLowerCase() : u2;
      const mm1 = toMm(v1, u1);
      const mm2 = toMm(v2, u2);
      const band = mm1 !== 0 && Math.abs(mm1 + mm2) < 1e-9 ? Math.abs(mm1) : Number(Math.abs(mm1 - mm2).toFixed(6));
      return { value: Number(band.toFixed(6)), unit: 'mm', currency: '', isTolerance: true };
    }
  }
  const tol = /^(±|\+\/-)?\s*(\d+(?:\.\d+)?)\s*(mm|μm|um|cm|mil|in)$/i.exec(s);
  if (tol) {
    const val = Number(tol[2]);
    if (!Number.isFinite(val)) return null;
    return { value: Number(toMm(val, tol[3]).toFixed(6)), unit: 'mm', currency: '', isTolerance: Boolean(tol[1]) };
  }
  const curMatch = /\b(TWD|NTD|USD|EUR|JPY|HKD|GBP|SGD|AUD|CAD)\b|NT\$|US\$|HK\$|CA\$|S\$|A\$|JP¥|[$€¥£]/i.exec(s);
  const rawCur = curMatch ? curMatch[0].toUpperCase() : '';
  const currency = CURRENCY_ALIAS[rawCur] || rawCur;
  const cleaned = s
    .replace(/(?:NT\$|US\$|HK\$|CA\$|S\$|A\$|JP¥|TWD|NTD|USD|EUR|JPY|HKD|GBP|SGD|AUD|CAD|[$€¥£,])/gi, '')
    .replace(/%$/, '')
    .trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? { value: num, unit: /%$/.test(s) ? '%' : '', currency } : null;
}

/**
 * Deterministic quantitative variance readout across all comparable numeric/currency/tolerance fields.
 * Returns null when no comparable numeric delta exists.
 */
export function estimateReworkExposure(finding) {
  const evList = Array.isArray(finding && finding.evidence) ? finding.evidence : [];
  const notes = [];
  for (const ev of evList) {
    if (!ev || typeof ev.field !== 'string') continue;
    const pOld = parseQuantitativeValue(ev.actual);
    const pNew = parseQuantitativeValue(ev.expected);
    if (!pOld || !pNew) continue;
    const label = formatFieldName(ev.field);
    if (pOld.currency && pNew.currency && pOld.currency !== pNew.currency) {
      notes.push(`${label} currency changed (${displayValue(ev.actual)} → ${displayValue(ev.expected)}) — verify cross-currency financial exposure.`);
      continue;
    }
    if (pOld.value === pNew.value) continue;
    const oldN = pOld.value;
    const newN = pNew.value;
    const diff = Number((newN - oldN).toFixed(4));
    const sign = diff > 0 ? '+' : '';
    const pct = oldN !== 0 ? ` (${sign}${(((newN - oldN) / Math.abs(oldN)) * 100).toFixed(1)}%)` : '';
    if (/discount|pct/i.test(ev.field)) {
      notes.push(`${label} shifted by ${sign}${diff} percentage points (${oldN}% → ${newN}%) — check pricing & margin before ship.`);
    } else if (/tolerance/i.test(ev.field) || pOld.unit === 'mm' || pNew.unit === 'mm') {
      const tolPrefix = /tolerance/i.test(label) ? label : `${label} tolerance`;
      notes.push(`${tolPrefix} shifted${pct}: ${oldN}mm → ${newN}mm — verify CNC/tooling scrap & QA risk.`);
    } else if (/price|limit|deductible|budget|cost/i.test(ev.field)) {
      notes.push(`${label} variance: ${sign}${diff}${pct} (${displayValue(ev.actual)} → ${displayValue(ev.expected)}) — verify financial exposure.`);
    } else if (/quantity|qty/i.test(ev.field)) {
      notes.push(`${label} variance: ${sign}${diff}${pct} (${oldN} → ${newN} units) — confirm inventory & tooling capacity.`);
    } else {
      notes.push(`${label} shifted by ${sign}${diff}${pct} (${displayValue(ev.actual)} → ${displayValue(ev.expected)})`);
    }
  }
  return notes.length ? notes.join(' | ') : null;
}

function csvCell(v) {
  let s = String(v == null ? '' : v);
  // Neutralize CSV formula injection (CWE-1236) including leading whitespace/control chars.
  if (/^[\t\r\n ]*[=+\-@]/.test(s) || /^[\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function mdCell(v) {
  return String(v == null ? '' : v)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\|[\]<>`]/g, (ch) => `\\${ch}`);
}

function suggestAuditAction(f) {
  if (f && typeof f.suggestedFix === 'string' && f.suggestedFix.trim()) return f.suggestedFix.trim();
  const firstEv = Array.isArray(f && f.evidence) ? f.evidence.find(isEvidenceItem) : null;
  const fieldText = firstEv && firstEv.field ? formatFieldName(firstEv.field) : null;
  const item = (f && f.workItemKey) || 'the work item';
  const req = (f && f.requirementId) || 'the latest brief';
  switch (f && f.ruleId) {
    case 'ORPHAN_WORK_ITEM':
      return `Link ${item} to a requirement or add label no-req.`;
    case 'UNCOVERED_REQUIREMENT':
      return `Create or link a Jira work item covering ${req}.`;
    case 'DANGLING_LINK':
      return `Relink ${item} to an active requirement ID.`;
    case 'DONE_BUT_DEPRECATED':
      return `Review completed work on ${item} against deprecated ${req}.`;
    case 'CAMPAIGN_CREATIVE_STALE':
    case 'SUPERSEDED_REVISION':
    case 'UNAPPROVED_PROOF_IN_PRODUCTION':
    case 'TERMS_NOT_EFFECTIVE':
    case 'KEY_FIELD_MISMATCH':
      return fieldText ? `Update ${item} to match ${req} (${fieldText}).` : `Align ${item} with ${req}.`;
    default:
      return `Review ${item} against ${req} and create a follow-up task if needed.`;
  }
}

/** Generate a plain-language 3-line Slack / LINE digest for non-technical team updates. */
export function formatSlackDigest({ projectKey, findings, score } = {}) {
  const active = (Array.isArray(findings) ? findings : []).filter((f) => f && f.status !== 'resolved');
  const high = active.filter((f) => f.severity === 'high' && f.status !== 'acknowledged');
  const scoreText = score && typeof score.value === 'number' ? `${score.value}/100` : 'N/A';
  const topLines = high.slice(0, 3).map((f) => {
    const exp = estimateReworkExposure(f);
    return `• ${f.workItemKey || f.requirementId || 'Item'}: ${f.title}${exp ? ` (${exp.split(' — ')[0]})` : ''}`;
  });
  return [
    `[Drift Ledger · ${projectKey || 'Project'}] Health ${scoreText} — ${high.length} high-risk item(s) need attention (${active.length} total open).`,
    ...(topLines.length ? topLines : ['• All deliverables are currently aligned with their requirements.']),
    high.length ? 'Action: Inspect diffs & confirm Re-baseline or Acknowledge in Jira before release.' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Generate a clean Markdown audit report ready to paste into Confluence, Notion, or email. */
export function formatAuditMarkdown({ projectKey, score, lastScanAt, findings, ledgerIntegrity, filtered = false }) {
  const list = Array.isArray(findings) ? findings : [];
  const scoreLine = score && typeof score.value === 'number' ? `${score.value}/100 (${score.label || ''})` : 'N/A';
  const scanLine = formatTimestamp(lastScanAt) || 'Not scanned yet';
  const counts = severityCounts(list);
  const active = list.filter((f) => f && f.status !== 'resolved');
  const affectedReqs = new Set(active.map((f) => f.requirementId).filter(Boolean));
  const affectedItems = new Set(active.map((f) => f.workItemKey).filter(Boolean));
  const topRisks = [...active]
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .slice(0, 3);
  const lines = [
    `# Drift Ledger Audit Report — ${mdCell(projectKey || 'Project')}`,
    '',
    ...(filtered ? ['> **[Partial / Filtered View — Not Full Audit Snapshot]** Active filters narrowed the rows below.', ''] : []),
    `- **Drift Score:** ${scoreLine}`,
    `- **Last scan:** ${scanLine}`,
    `- **Total findings:** ${list.length}`,
    ...(ledgerIntegrity && ledgerIntegrity.verified
      ? [`- **Ledger integrity:** Verified (${ledgerIntegrity.hashedEntries || 0} hash-chained entries)`]
      : []),
    '',
    '## Executive Summary',
    '',
    `- **Severity breakdown:** ${counts.high} High · ${counts.medium} Medium · ${counts.low} Low (${active.length} active)`,
    `- **Blast radius:** ${affectedReqs.size} requirement(s) across ${affectedItems.size} work item(s)`,
  ];
  if (topRisks.length) {
    lines.push('- **Top priorities:**');
    for (const f of topRisks) {
      const firstEv = formatEvidenceLines(f.evidence)[0];
      const who = [f.workItemKey, f.requirementId].filter(Boolean).join(' ↔ ') || 'Project';
      lines.push(
        `  - [${severityLabel(f.severity)}] **${mdCell(who)}** — ${mdCell(f.title || formatRuleLabel(f.ruleId))}${firstEv ? ` (${mdCell(firstEv)})` : ''}`,
      );
    }
  } else {
    lines.push('- **Status:** All tracked work items are in sync.');
  }
  lines.push(
    '',
    '| Severity | Status | Pack | Requirement | Work Item | Assignee | Summary | Evidence | Recommended Action |',
    '|---|---|---|---|---|---|---|---|---|',
  );
  for (const f of list) {
    const evSummary = mdCell(formatEvidenceLines(f.evidence).join('; '));
    const workParts = [f.workItemKey || '—'];
    if (f.workItemSummary) workParts.push(f.workItemSummary);
    if (f.workItemStatus) workParts.push(`(${f.workItemStatus})`);
    const workCell = mdCell(workParts.join(' '));
    const assigneeCell = mdCell(f.workItemAssignee || 'Unassigned');
    lines.push(
      `| ${severityLabel(f.severity)} | ${findingStatusLabel(f.status)} | ${packShortLabel(f.pack)} | ${mdCell(f.requirementId || '—')} | ${workCell} | ${assigneeCell} | ${mdCell(f.title || formatRuleLabel(f.ruleId))} | ${evSummary} | ${mdCell(suggestAuditAction(f))} |`,
    );
  }
  return lines.join('\n');
}

/** Generate RFC-4180 CSV export of current drift findings for spreadsheets & compliance archives. */
export function formatAuditCsv(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const header = [
    'FindingID',
    'Severity',
    'Status',
    'Pack',
    'RuleID',
    'RequirementID',
    'WorkItemKey',
    'Title',
    'Evidence',
    'SourceURL',
    'WorkItemSummary',
    'WorkItemStatus',
    'WorkItemAssignee',
    'RecommendedAction',
  ];
  const rows = [header.join(',')];
  for (const f of list) {
    const evText = formatEvidenceLines(f.evidence).join(' ; ');
    const urls = [...new Set((Array.isArray(f.evidence) ? f.evidence : []).map((e) => (e && notionPageUrl(e.url)) || null).filter(Boolean))];
    rows.push(
      [
        f.id || '',
        severityLabel(f.severity),
        findingStatusLabel(f.status),
        packShortLabel(f.pack),
        f.ruleId || '',
        f.requirementId || '',
        f.workItemKey || '',
        f.title || '',
        evText,
        urls.join(' '),
        f.workItemSummary || '',
        f.workItemStatus || '',
        f.workItemAssignee || '',
        suggestAuditAction(f),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return rows.join('\n');
}

export function isWorkItemDone(finding) {
  if (!finding) return false;
  if (finding.workItemStatusCategory === 'done') return true;
  return typeof finding.workItemStatus === 'string' && /done|closed|resolved|完成|已完成|已結案|已關閉/i.test(finding.workItemStatus);
}

/**
 * Executive Rework Risk Telemetry: rolls up active findings into 3-second business KPIs
 * (Done at risk, Ship Gate blockers, mean versions behind, and deduplicated numeric rework highlights).
 */
export function computeProjectRiskTelemetry(findings) {
  const list = Array.isArray(findings) ? findings.filter(Boolean) : [];
  let openHigh = 0;
  let openCount = 0;
  let ackCount = 0;
  let doneAtRisk = 0;
  let inProgressAtRisk = 0;
  let versionsSum = 0;
  let versionsCount = 0;
  const exposures = [];
  const seenExp = new Set();

  for (const f of list) {
    const st = f.status || 'open';
    if (st === 'resolved') continue;
    if (st === 'acknowledged') {
      ackCount += 1;
      continue;
    }
    openCount += 1;
    if (f.severity === 'high') openHigh += 1;
    if (isWorkItemDone(f)) {
      doneAtRisk += 1;
    } else if (f.workItemStatusCategory === 'indeterminate' || /in progress|review|doing|開發|進行中|審核/i.test(String(f.workItemStatus || ''))) {
      inProgressAtRisk += 1;
    }
    const vb = Number(f.versionsBehind);
    if (Number.isFinite(vb) && vb > 0) {
      versionsSum += vb;
      versionsCount += 1;
    }
    const exp = estimateReworkExposure(f);
    if (exp && !seenExp.has(exp) && exposures.length < 3) {
      seenExp.add(exp);
      exposures.push(exp);
    }
  }

  const avgVersionsBehind = versionsCount > 0 ? Math.round((versionsSum / versionsCount) * 10) / 10 : 0;
  const parts = [];
  if (openHigh > 0) parts.push(`${openHigh} Ship Gate blocker(s)`);
  if (doneAtRisk > 0) parts.push(`${doneAtRisk} Done item(s) out of sync`);
  if (inProgressAtRisk > 0) parts.push(`${inProgressAtRisk} In-Progress item(s) drifting`);
  if (avgVersionsBehind > 0) parts.push(`avg ${avgVersionsBehind} version(s) behind`);

  const headline = parts.length
    ? parts.join(' · ')
    : ackCount > 0
      ? `0 open risks (${ackCount} acknowledged)`
      : 'All tracked deliverables match their current requirement';

  return {
    openCount,
    ackCount,
    openHigh,
    doneAtRisk,
    inProgressAtRisk,
    shipGateBlockedCount: openHigh,
    avgVersionsBehind,
    topExposures: exposures,
    headline,
  };
}
