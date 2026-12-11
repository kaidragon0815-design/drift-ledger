/**
 * Drift Ledger — trace a single work item to its requirement and findings (pure JS).
 * Created 2026-12-06.
 */
'use strict';

const { normalizeWorkItem, normalizeRequirement } = require('./model');

/**
 * @param {string} itemKey
 * @param {{workItems:object[], requirements:object[], findings?:object[], scanFn?:Function, packs?:any, now?:string}} ctx
 */
function trace(itemKey, ctx = {}) {
  const items = (ctx.workItems || []).map(normalizeWorkItem);
  const item = items.find((w) => w.key === itemKey) || null;
  if (!item) return { item: null, requirement: null, versionsBehind: null, findings: [] };
  const reqs = (ctx.requirements || []).map(normalizeRequirement);
  const requirement = item.requirementId ? reqs.find((r) => r.id === item.requirementId) || null : null;
  let versionsBehind = null;
  if (requirement) {
    const snapV = item.snapshot ? item.snapshot.requirementVersion : 0;
    versionsBehind = Math.max(0, requirement.version - snapV);
  }
  let findings = ctx.findings;
  if (!findings && typeof ctx.scanFn === 'function') {
    findings = ctx.scanFn({
      requirements: ctx.requirements || [],
      workItems: ctx.workItems || [],
      packs: ctx.packs,
      watchedFields: ctx.watchedFields,
      ignoreOrphans: Boolean(ctx.ignoreOrphans),
      now: ctx.now,
    }).findings;
  }
  findings = (findings || []).filter((f) => f.workItemKey === itemKey);
  return { item, requirement, versionsBehind, findings };
}

module.exports = { trace };
