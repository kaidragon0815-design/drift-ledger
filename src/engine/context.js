/**
 * Drift Ledger — rule evaluation context (pure JS, no Forge imports).
 * Created 2026-12-06.
 */
'use strict';

const { normalizeRequirement, normalizeWorkItem, valuesEqual, toTime, SEVERITIES } = require('./model');

function isSet(v) {
  return !(v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0));
}

function toCamelKey(raw) {
  const cleaned = String(raw || '')
    .normalize('NFC')
    .replace(/%/g, ' pct ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!cleaned) return '';
  const words = cleaned.split(/\s+/);
  if (words.every((w) => /^[A-Za-z0-9]+$/.test(w))) {
    if (words.length === 1) return words[0][0].toLowerCase() + words[0].slice(1);
    return words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join('');
  }
  return words.map((w, i) => (/^[A-Za-z]/.test(w) ? (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()) : w)).join('');
}

function isFutureMoldEco(req, now) {
  if (!req || req.pack !== 'mold-eco' || !req.fields || !isSet(req.fields.revEffectiveDate)) {
    return { isFuture: false, isInvalidDate: false };
  }
  const effT = toTime(req.fields.revEffectiveDate);
  if (Number.isNaN(effT)) return { isFuture: false, isInvalidDate: true };
  return { isFuture: effT > toTime(now), isInvalidDate: false };
}

function insuranceCaseDate(item, now) {
  if (!item) return now || null;
  return item.dueDate || (item.statusCategory === 'done' ? item.statusChangedAt : now) || now;
}

/**
 * True when an insurance item uses an older policy termsVersion whose case date is legitimately BEFORE
 * the newly effective termsVersion's effectiveDate (so R1/R2/R6 stay silent while premature misuse stays flagged).
 */
function isHistoricalValidInsurance(req, item, now) {
  if (!req || req.pack !== 'insurance' || !item || !item.snapshot) return false;
  if (item.statusCategory !== 'done' && item.statusCategory !== 'indeterminate') return false;
  const f = req.fields || {};
  const snap = item.snapshot.fields || {};
  if (!isSet(f.effectiveDate) || !isSet(f.termsVersion) || !isSet(snap.termsVersion)) return false;
  if (valuesEqual(f.termsVersion, snap.termsVersion)) return false;
  const effT = toTime(f.effectiveDate);
  const caseT = toTime(insuranceCaseDate(item, now));
  return !Number.isNaN(effT) && !Number.isNaN(caseT) && effT > caseT;
}

/**
 * Build the evaluation context shared by all rules.
 * @param {{requirements:object[], workItems:object[], packs:Map<string,object>, now?:string, sourcesComplete?:boolean}} input
 */
function buildContext({ requirements = [], workItems = [], packs, now, sourcesComplete = true, watchedFields = [], ignoreOrphans = false, jiraTruncated = false } = {}) {
  const reqs = requirements.map(normalizeRequirement).filter((r) => r.id);
  const items = workItems.map(normalizeWorkItem).filter((w) => w.key);
  const reqById = new Map();
  for (const r of reqs) {
    // Last one wins if duplicated; prefer the highest version.
    const prev = reqById.get(r.id);
    if (!prev || r.version >= prev.version) reqById.set(r.id, r);
  }
  const itemsByReq = new Map();
  for (const w of items) {
    if (!w.requirementId) continue;
    if (!itemsByReq.has(w.requirementId)) itemsByReq.set(w.requirementId, []);
    itemsByReq.get(w.requirementId).push(w);
  }
  const packMap = packs instanceof Map ? packs : new Map();
  const nowIso = now || new Date().toISOString();
  const watched = [...new Set((Array.isArray(watchedFields) ? watchedFields : []).map((f) => String(f || '').trim()).filter(Boolean))];
  return {
    requirements: [...reqById.values()],
    workItems: items,
    reqById,
    itemsByReq,
    packs: packMap,
    now: nowIso,
    sourcesComplete: sourcesComplete !== false,
    watchedFields: watched,
    ignoreOrphans: Boolean(ignoreOrphans),
    jiraTruncated: Boolean(jiraTruncated),
  };
}

const CORE_PACK = Object.freeze({
  key: 'core',
  label: 'Core',
  keyFields: null, // null = every field present on the requirement
  ownerField: null,
  severityOverrides: {},
  extraRules: [],
});

function packFor(ctx, req) {
  if (req && ctx.packs.has(req.pack)) return ctx.packs.get(req.pack);
  return ctx.packs.get('core') || CORE_PACK;
}

/** Resolve severity with pack overrides: `RULE:field` beats `RULE`, beats the default. */
function severityFor(pack, ruleId, field, fallback) {
  const o = (pack && pack.severityOverrides) || {};
  const candidates = [field ? `${ruleId}:${field}` : null, ruleId];
  for (const c of candidates) {
    if (c && SEVERITIES.includes(o[c])) return o[c];
  }
  return fallback;
}

/** All (item, requirement, pack) triples where the item links to a known requirement. */
function linkedPairs(ctx) {
  const out = [];
  for (const item of ctx.workItems) {
    if (!item.requirementId) continue;
    const req = ctx.reqById.get(item.requirementId);
    if (!req) continue;
    out.push({ item, req, pack: packFor(ctx, req) });
  }
  return out;
}

/**
 * When/by whom did `field` take its current value? Uses requirement.history
 * ([{version, at, by, fields}]) if present, otherwise falls back to updatedAt/updatedBy.
 */
function fieldChange(req, field) {
  const fallback = { changedAt: req.updatedAt || null, changedBy: req.updatedBy || null };
  const meta = req && req.fieldMeta && req.fieldMeta[field];
  const history = Array.isArray(req.history) ? [...req.history] : [];
  if (!history.length) {
    return meta ? { changedAt: meta.at || null, changedBy: meta.by || null } : fallback;
  }
  history.sort((a, b) => (a.version || 0) - (b.version || 0));
  let found = null;
  for (let i = 0; i < history.length; i++) {
    const cur = history[i].fields || {};
    const prev = i > 0 ? history[i - 1].fields || {} : undefined;
    if (prev && !valuesEqual(prev[field], cur[field]) && valuesEqual(cur[field], req.fields[field])) {
      found = history[i];
    }
  }
  if (found) return { changedAt: found.at || fallback.changedAt, changedBy: found.by || fallback.changedBy };
  if (meta) return { changedAt: meta.at || null, changedBy: meta.by || null };
  // If we observed multiple versions in history and none changed this field, avoid misattributing
  // the most recent unrelated editor to an older field change whose history aged out.
  if (history.length > 1) return { changedAt: null, changedBy: null };
  return fallback;
}

function isCreativeItem(item) {
  const labels = item.labels.map((l) => l.toLowerCase());
  if (labels.some((l) => ['creative', 'asset', 'design', 'copy'].includes(l))) return true;
  if (/\b(banner|creative|visual|artwork|key art|ad set|hero)\b/i.test(item.summary)) return true;
  return /(主視覺|橫幅|海報|廣告|素材|封面|影片|視覺)/.test(item.summary);
}

module.exports = {
  buildContext,
  CORE_PACK,
  packFor,
  severityFor,
  linkedPairs,
  fieldChange,
  isCreativeItem,
  isSet,
  toCamelKey,
  isFutureMoldEco,
  isHistoricalValidInsurance,
  insuranceCaseDate,
};
