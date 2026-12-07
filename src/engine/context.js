/**
 * Drift Ledger — rule evaluation context (pure JS, no Forge imports).
 * Created 2026-12-06.
 */
'use strict';

const { normalizeRequirement, normalizeWorkItem, valuesEqual, SEVERITIES } = require('./model');

/**
 * Build the evaluation context shared by all rules.
 * @param {{requirements:object[], workItems:object[], packs:Map<string,object>, now?:string, sourcesComplete?:boolean}} input
 */
function buildContext({ requirements = [], workItems = [], packs, now, sourcesComplete = true, watchedFields = [] } = {}) {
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
  const history = Array.isArray(req.history) ? [...req.history] : [];
  if (!history.length) return fallback;
  history.sort((a, b) => (a.version || 0) - (b.version || 0));
  let found = null;
  for (let i = 0; i < history.length; i++) {
    const cur = history[i].fields || {};
    const prev = i > 0 ? history[i - 1].fields || {} : undefined;
    if (prev && !valuesEqual(prev[field], cur[field]) && valuesEqual(cur[field], req.fields[field])) {
      found = history[i];
    }
  }
  return found ? { changedAt: found.at || fallback.changedAt, changedBy: found.by || fallback.changedBy } : fallback;
}

function isCreativeItem(item) {
  const labels = item.labels.map((l) => l.toLowerCase());
  if (labels.some((l) => ['creative', 'asset', 'design', 'copy'].includes(l))) return true;
  return /\b(banner|creative|asset|visual|artwork|key art|ad set|copy)\b/i.test(item.summary);
}

module.exports = { buildContext, CORE_PACK, packFor, severityFor, linkedPairs, fieldChange, isCreativeItem };
