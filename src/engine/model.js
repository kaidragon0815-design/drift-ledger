/**
 * Drift Ledger — domain model helpers (pure JS, no Forge imports).
 * Created 2026-12-06.
 *
 * Shapes (see SPEC.md "Domain model"):
 *  Requirement: { id, source, sourceRef, title, version, status, updatedAt, updatedBy, pack, fields, acceptance, history? }
 *  WorkItem:    { key, summary, status, statusCategory, statusChangedAt, assignee, dueDate, requirementId,
 *                 snapshot: { requirementVersion, fields, acceptanceHash, acceptance?, capturedAt }, labels }
 *  Finding:     { id, ruleId, severity, requirementId, workItemKey, title, evidence[], detectedAt, status, pack }
 */
'use strict';

const crypto = require('node:crypto');

const SEVERITIES = Object.freeze(['high', 'medium', 'low']);
const SEVERITY_RANK = Object.freeze({ high: 0, medium: 1, low: 2 });
const STATUS_CATEGORIES = Object.freeze(['new', 'indeterminate', 'done']);
const REQUIREMENT_STATUSES = Object.freeze(['active', 'deprecated']);
const SOURCES = Object.freeze(['confluence', 'notion', 'demo']);
const PACK_KEYS = Object.freeze(['campaign', 'mold-eco', 'print-proof', 'insurance', 'core']);
const FINDING_STATUSES = Object.freeze(['open', 'acknowledged', 'resolved']);

const RULE_IDS = Object.freeze({
  R1: 'REQ_CHANGED_AFTER_START',
  R2: 'KEY_FIELD_MISMATCH',
  R3: 'DONE_BUT_DEPRECATED',
  R4: 'ORPHAN_WORK_ITEM',
  R5: 'UNCOVERED_REQUIREMENT',
  R6: 'ACCEPTANCE_CHANGED',
  R7: 'DANGLING_LINK',
});

/** Short, stable hex hash (sha1, truncated). */
function stableHash(input, length = 16) {
  return crypto.createHash('sha1').update(String(input)).digest('hex').slice(0, length);
}

/** Normalise a scalar/array value so that cosmetically different values compare equal. */
function normalizeValue(value) {
  if (value === undefined || value === null) return '';
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) return '\u0000nan';
    return normalizeValue(new Date(ms).toISOString());
  }
  if (Array.isArray(value)) {
    const items = value.map((v) => normalizeValue(v)).filter((v) => v !== '').sort();
    return items.length ? `\u0000arr:${JSON.stringify(items)}` : '';
  }
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return '0';
    if (Number.isNaN(value)) return '\u0000nan';
    return Number.isFinite(value) ? String(value) : `\u0000inf:${value > 0 ? '+' : '-'}`;
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object') {
    return `\u0000obj:${JSON.stringify(Object.keys(value).sort().map((k) => [k, normalizeValue(value[k])]))}`;
  }
  const s = String(value)
    .normalize('NFC')
    .replace(/[\uFF05\uFF0B-\uFF0F\uFF10-\uFF19]/g, (ch) => {
      const cp = ch.charCodeAt(0);
      // Fold fullwidth %, +, ,, -, ., /, 0-9 -> ASCII equivalents.
      if (cp === 0xff05 || (cp >= 0xff0b && cp <= 0xff0f) || (cp >= 0xff10 && cp <= 0xff19)) {
        return String.fromCharCode(cp - 0xfee0);
      }
      return ch;
    })
    .replace(/\s+/g, ' ')
    .trim();
  // Strings are never coerced to Number: "2026.1" and "2026.10" (or "001" and "1") are different
  // versions/identifiers. Trailing "%" on numeric values ("20%", "20.0%", "20 %") normalises cleanly.
  const pct = /^(-?\d+(?:\.\d+)?)\s*%$/.exec(s);
  if (pct) {
    const n = Number(pct[1]);
    if (Number.isFinite(n)) return Object.is(n, -0) ? '0' : String(n);
  }
  // Equivalent length/tolerance units (symmetric + asymmetric + single-sided zero tolerance, metric + imperial mil/in).
  const toMm = (num, unitRaw) => {
    const u = String(unitRaw || '').toLowerCase();
    if (u === 'in') return num * 25.4;
    if (u === 'mil') return num * 0.0254;
    if (u === 'cm') return num * 10;
    if (u === 'um' || u === 'μm') return num / 1000;
    return num;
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
      if (mm1 !== 0 && Math.abs(mm1 + mm2) < 1e-9) {
        return `±${Number(Math.abs(mm1).toFixed(6))}mm`;
      }
      const fmt = (n) => {
        const clean = Number(n.toFixed(6));
        return clean > 0 ? `+${clean}` : Object.is(clean, -0) ? '0' : String(clean);
      };
      return `${fmt(mm1)}/${fmt(mm2)}mm`;
    }
  }
  const tol = /^(±|\+\/-)?\s*(\d+(?:\.\d+)?)\s*(mm|μm|um|cm|mil|in)$/i.exec(s);
  if (tol) {
    const val = Number(tol[2]);
    if (Number.isFinite(val)) {
      const mmVal = toMm(val, tol[3]);
      const prefix = tol[1] ? '±' : '';
      const normNum = Number(mmVal.toFixed(6));
      return `${prefix}${normNum}mm`;
    }
  }
  // YYYY/MM/DD slash dates compare equal to YYYY-MM-DD.
  const slashDate = /^(\d{4})\/(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])$/.exec(s);
  if (slashDate) return `${slashDate[1]}-${slashDate[2]}-${slashDate[3]}`;
  // Explicit currency amounts ("NT$ 1,290" vs "TWD 1290.00") normalise without guessing bare "$".
  const CURRENCY_PREFIX_RE = /^(NT\$|NTD|TWD|US\$|USD|HK\$|HKD|S\$|SGD|A\$|AUD|CA\$|CAD|JP¥|JPY|€|EUR|£|GBP)\s*(-?(?:0|[1-9]\d{0,2}(?:,\d{3})*|\d+)(?:\.\d+)?)$/i;
  const CURRENCY_SUFFIX_RE = /^(-?(?:0|[1-9]\d{0,2}(?:,\d{3})*|\d+)(?:\.\d+)?)\s*(NT\$|NTD|TWD|US\$|USD|HK\$|HKD|S\$|SGD|A\$|AUD|CA\$|CAD|JP¥|JPY|€|EUR|£|GBP)$/i;
  const CURRENCY_CANON = {
    'NT$': 'TWD', NTD: 'TWD', TWD: 'TWD',
    'US$': 'USD', USD: 'USD',
    'HK$': 'HKD', HKD: 'HKD',
    'S$': 'SGD', SGD: 'SGD',
    'A$': 'AUD', AUD: 'AUD',
    'CA$': 'CAD', CAD: 'CAD',
    'JP¥': 'JPY', JPY: 'JPY',
    '€': 'EUR', EUR: 'EUR',
    '£': 'GBP', GBP: 'GBP',
  };
  const curMatch = CURRENCY_PREFIX_RE.exec(s) || CURRENCY_SUFFIX_RE.exec(s);
  if (curMatch) {
    const isPrefix = CURRENCY_PREFIX_RE.test(s);
    const rawCur = (isPrefix ? curMatch[1] : curMatch[2]).toUpperCase();
    const rawNum = (isPrefix ? curMatch[2] : curMatch[1]).replace(/,/g, '');
    const n = Number(rawNum);
    const canon = CURRENCY_CANON[rawCur];
    if (canon && Number.isFinite(n)) {
      return `${canon} ${Object.is(n, -0) ? '0' : String(n)}`;
    }
  }
  // Grouped thousand numbers ("1,290", "1,290.00") normalise to canonical numeric strings ("1290").
  const groupedNum = /^(-?(?:0|[1-9]\d{0,2})(?:,\d{3})+)(?:\.(\d+))?$/.exec(s);
  if (groupedNum) {
    const n = Number(s.replace(/,/g, ''));
    if (Number.isFinite(n)) return Object.is(n, -0) ? '0' : String(n);
  }
  // ISO midnight timestamps (UTC midnight OR local midnight T00:00:00+HH:MM) compare equal to YYYY-MM-DD.
  const localMidnight = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?(?:Z|[+-]\d{2}:?\d{2})$/.exec(s);
  if (localMidnight) return localMidnight[1];
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const ms = Date.parse(s);
    if (!Number.isNaN(ms) && ms % 86400000 === 0) return new Date(ms).toISOString().slice(0, 10);
  }
  return s;
}

/** True when the string is exactly how JS prints that number ("12.5" yes; "12.50", "007", "1e3" no). */
function isCanonicalNumber(s) {
  if (!/^-?\d+(\.\d+)?$/.test(s)) return false;
  const n = Number(s);
  return Number.isFinite(n) && String(n) === s;
}

function valuesEqual(a, b) {
  return normalizeValue(a) === normalizeValue(b);
}

/** Human readable rendering of a value for evidence. */
function displayValue(value) {
  if (value === undefined || value === null || value === '') return '(none)';
  if (Array.isArray(value)) return value.length ? value.join(', ') : '(none)';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '(invalid date)' : value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Hash of an acceptance-criteria list (order-insensitive, whitespace-insensitive). */
function hashAcceptance(acceptance) {
  const list = Array.isArray(acceptance) ? acceptance : acceptance ? [acceptance] : [];
  const norm = list
    .map((a) => String(a).replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean)
    .sort();
  return stableHash(norm.join('\n'), 12);
}

function toTime(iso) {
  if (!iso) return NaN;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? NaN : t;
}

function normalizeRequirement(raw) {
  const r = raw || {};
  const pack = PACK_KEYS.includes(String(r.pack || '').toLowerCase()) ? String(r.pack).toLowerCase() : 'core';
  const status = String(r.status || 'active').toLowerCase() === 'deprecated' ? 'deprecated' : 'active';
  const version = Number.parseInt(r.version, 10);
  return {
    id: String(r.id || '').trim().toUpperCase(),
    source: SOURCES.includes(r.source) ? r.source : 'demo',
    sourceRef: r.sourceRef || null,
    title: r.title ? String(r.title) : '',
    version: Number.isFinite(version) && version > 0 ? version : 1,
    status,
    updatedAt: r.updatedAt || null,
    updatedBy: r.updatedBy || null,
    pack,
    fields: r.fields && typeof r.fields === 'object' ? { ...r.fields } : {},
    acceptance: Array.isArray(r.acceptance) ? r.acceptance.map(String) : [],
    history: Array.isArray(r.history) ? r.history : [],
    ...(r.fieldMeta && typeof r.fieldMeta === 'object' ? { fieldMeta: r.fieldMeta } : {}),
  };
}

function normalizeWorkItem(raw) {
  const w = raw || {};
  const cat = STATUS_CATEGORIES.includes(w.statusCategory) ? w.statusCategory : 'new';
  const snap = w.snapshot && typeof w.snapshot === 'object' ? w.snapshot : null;
  return {
    key: String(w.key || ''),
    summary: w.summary ? String(w.summary) : '',
    ...(w.descriptionText ? { descriptionText: String(w.descriptionText) } : {}),
    status: w.status ? String(w.status) : '',
    statusCategory: cat,
    statusChangedAt: w.statusChangedAt || null,
    assignee: w.assignee || null,
    ...(w.assigneeAccountId ? { assigneeAccountId: String(w.assigneeAccountId) } : {}),
    dueDate: w.dueDate || null,
    requirementId: w.requirementId ? String(w.requirementId).trim().toUpperCase() || null : null,
    snapshot: snap
      ? {
          requirementVersion: Number.parseInt(snap.requirementVersion, 10) || 0,
          fields: snap.fields && typeof snap.fields === 'object' ? { ...snap.fields } : {},
          acceptanceHash: snap.acceptanceHash || null,
          acceptance: Array.isArray(snap.acceptance) ? snap.acceptance.map(String) : undefined,
          capturedAt: snap.capturedAt || null,
        }
      : null,
    labels: Array.isArray(w.labels) ? w.labels.map(String) : [],
    ...(Array.isArray(w.attachments) ? { attachments: w.attachments } : {}),
  };
}

/** Build the snapshot stored on a work item when it is linked to a requirement. */
function buildSnapshot(requirement, capturedAt) {
  const req = normalizeRequirement(requirement);
  return {
    requirementVersion: req.version,
    fields: { ...req.fields },
    acceptanceHash: hashAcceptance(req.acceptance),
    acceptance: [...req.acceptance],
    capturedAt: capturedAt || null,
  };
}

/** Construct a Finding with a stable id (hash of ruleId+reqId+itemKey+evidenceKey). */
function makeFinding({ ruleId, severity, requirementId, workItemKey, title, evidence, detectedAt, evidenceKey, pack, watched }) {
  const sev = SEVERITIES.includes(severity) ? severity : 'medium';
  const id = 'F-' + stableHash([ruleId, requirementId || '-', workItemKey || '-', evidenceKey || ''].join('|'), 12);
  return {
    id,
    ruleId,
    severity: sev,
    requirementId: requirementId || null,
    workItemKey: workItemKey || null,
    title,
    evidence: (evidence || []).map((e) => ({
      field: e.field,
      expected: e.expected === undefined ? null : e.expected,
      actual: e.actual === undefined ? null : e.actual,
      changedAt: e.changedAt || null,
      changedBy: e.changedBy || null,
      source: e.source || null,
      ...(e.watched ? { watched: true } : {}),
    })),
    detectedAt: detectedAt || null,
    status: 'open',
    pack: pack || 'core',
    ...(watched ? { watched: true } : {}),
  };
}

function compareFindings(a, b) {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    String(a.ruleId).localeCompare(String(b.ruleId)) ||
    String(a.requirementId || '').localeCompare(String(b.requirementId || '')) ||
    String(a.workItemKey || '').localeCompare(String(b.workItemKey || ''), undefined, { numeric: true }) ||
    a.id.localeCompare(b.id)
  );
}

const FIELD_LABELS = Object.freeze({
  offerPrice: 'Offer price',
  discountPct: 'Discount (%)',
  launchDate: 'Launch date',
  launchDateEnd: 'Launch end date',
  skuList: 'SKU list',
  channels: 'Channels',
  claimCopy: 'Claim copy',
  drawingRev: 'Drawing revision',
  drawingFile: 'Drawing file',
  ecoNumber: 'ECO number',
  revEffectiveDate: 'Revision effective date',
  material: 'Material spec',
  tolerance: 'Tolerance',
  approvedProofVersion: 'Approved proof version',
  proofFile: 'Proof file',
  spotColor: 'Spot color',
  dieline: 'Dieline',
  quantity: 'Quantity',
  termsVersion: 'Policy terms version',
  effectiveDate: 'Effective date',
  effectiveDateEnd: 'Effective end date',
  expiryDate: 'Expiry date',
  coverageLimit: 'Coverage limit',
  deductible: 'Deductible',
  requirementVersion: 'Requirement version',
  statusChangedAt: 'Work status changed',
  snapshotCapturedAt: 'Baseline captured',
  dueDate: 'Due date',
  assignee: 'Assignee',
  requirementId: 'Linked requirement',
  requirementStatus: 'Requirement status',
  linkedWorkItems: 'Linked work items',
  acceptance: 'Acceptance criteria',
});

/** Human-readable business label for an engine field key. */
function labelForField(field) {
  if (!field || typeof field !== 'string') return '';
  if (FIELD_LABELS[field]) return FIELD_LABELS[field];
  return field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
}

module.exports = {
  SEVERITIES,
  SEVERITY_RANK,
  STATUS_CATEGORIES,
  REQUIREMENT_STATUSES,
  SOURCES,
  PACK_KEYS,
  FINDING_STATUSES,
  RULE_IDS,
  FIELD_LABELS,
  labelForField,
  stableHash,
  normalizeValue,
  isCanonicalNumber,
  valuesEqual,
  displayValue,
  hashAcceptance,
  toTime,
  normalizeRequirement,
  normalizeWorkItem,
  buildSnapshot,
  makeFinding,
  compareFindings,
};
