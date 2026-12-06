/**
 * Drift Ledger — engine public API (pure JS, no Forge imports; testable with node --test).
 * Created 2026-12-06.
 */
'use strict';

const model = require('./model');
const { buildContext } = require('./context');
const { CORE_RULES } = require('./rules');
const { resolvePacks, ALL_PACKS, PACK_RULE_IDS } = require('./packs');
const ledger = require('./ledger');
const { explain, suggestFix } = require('./explain');
const traceMod = require('./trace');

function summarize(findings) {
  const summary = { total: findings.length, byRule: {}, bySeverity: { high: 0, medium: 0, low: 0 }, byPack: {} };
  for (const f of findings) {
    summary.byRule[f.ruleId] = (summary.byRule[f.ruleId] || 0) + 1;
    summary.bySeverity[f.severity] = (summary.bySeverity[f.severity] || 0) + 1;
    const p = f.pack || 'core';
    summary.byPack[p] = (summary.byPack[p] || 0) + 1;
  }
  return summary;
}

/**
 * Run all core rules plus the extra rules of every enabled pack.
 * @param {{requirements:object[], workItems:object[], packs?:Array<string|object>, now?:string, sourcesComplete?:boolean}} input
 *   sourcesComplete=false (some requirement source failed to load) suppresses DANGLING_LINK.
 * @returns {{findings:object[], summary:object}}
 */
function scan({ requirements = [], workItems = [], packs, now, sourcesComplete = true } = {}) {
  const registry = resolvePacks(packs);
  const ctx = buildContext({ requirements, workItems, packs: registry, now, sourcesComplete });
  const rules = [...CORE_RULES];
  for (const pack of registry.values()) for (const r of pack.extraRules || []) rules.push(r);
  const byId = new Map();
  for (const rule of rules) {
    for (const f of rule(ctx)) if (!byId.has(f.id)) byId.set(f.id, f);
  }
  const findings = [...byId.values()].sort(model.compareFindings);
  return { findings, summary: summarize(findings) };
}

function trace(itemKey, ctx = {}) {
  return traceMod.trace(itemKey, { ...ctx, scanFn: ctx.scanFn || scan });
}

module.exports = {
  scan,
  summarize,
  applyScan: ledger.applyScan,
  acknowledge: ledger.acknowledge,
  replay: ledger.replay,
  lastScanAt: ledger.lastScanAt,
  chunkEntries: ledger.chunkEntries,
  explain,
  suggestFix,
  trace,
  ALL_PACKS,
  PACK_RULE_IDS,
  model,
};
