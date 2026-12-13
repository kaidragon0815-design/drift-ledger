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
const { explain, suggestFix, proofChain } = require('./explain');
const traceMod = require('./trace');
const health = require('./health');
const history = require('./history');

const NOTION_URL_RE = /^https:\/\/www\.notion\.so\/[0-9a-f]{32}$/;

/**
 * Attach the Notion page link to every Notion-sourced evidence entry of a finding whose requirement came
 * from Notion. Only well-formed https://www.notion.so/<32 hex> links are used. Finding ids are unchanged.
 */
function attachSourceUrls(findings, requirements) {
  const urls = new Map();
  for (const r of requirements || []) {
    if (r && r.source === 'notion' && typeof r.url === 'string' && NOTION_URL_RE.test(r.url)) urls.set(String(r.id).toUpperCase(), r.url);
  }
  if (!urls.size) return findings;
  return findings.map((f) => {
    const url = f.requirementId ? urls.get(String(f.requirementId).trim().toUpperCase()) : null;
    if (!url) return f;
    return { ...f, evidence: f.evidence.map((e) => (e.source === 'notion' ? { ...e, url } : e)) };
  });
}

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
function scan({ requirements = [], workItems = [], packs, now, sourcesComplete = true, watchedFields = [], ignoreOrphans = false, jiraTruncated = false } = {}) {
  const registry = resolvePacks(packs);
  const ctx = buildContext({ requirements, workItems, packs: registry, now, sourcesComplete, watchedFields, ignoreOrphans, jiraTruncated });
  const rules = [...CORE_RULES];
  for (const pack of registry.values()) for (const r of pack.extraRules || []) rules.push(r);
  const byId = new Map();
  for (const rule of rules) {
    for (const f of rule(ctx)) if (!byId.has(f.id)) byId.set(f.id, f);
  }
  const findings = attachSourceUrls([...byId.values()], requirements).sort(model.compareFindings);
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
  recordRebaseline: ledger.recordRebaseline,
  recordFixTask: ledger.recordFixTask,
  openSingleFinding: ledger.openSingleFinding,
  boundEntryForStorage: ledger.boundEntryForStorage,
  attachHashChain: ledger.attachHashChain,
  computeEntryHmac: ledger.computeEntryHmac,
  ENTRY_TYPES: ledger.ENTRY_TYPES,
  replay: ledger.replay,
  verifyLedgerIntegrity: ledger.verifyLedgerIntegrity,
  computeMerkleRoot: ledger.computeMerkleRoot,
  buildMerkleProof: ledger.buildMerkleProof,
  verifyMerkleProof: ledger.verifyMerkleProof,
  buildConsistencyProof: ledger.buildConsistencyProof,
  verifyConsistencyProof: ledger.verifyConsistencyProof,
  verifyConsistencyPrefix: ledger.verifyConsistencyPrefix,
  computeRuleHealth: ledger.computeRuleHealth,
  lastScanAt: ledger.lastScanAt,
  chunkEntries: ledger.chunkEntries,
  explain,
  suggestFix,
  proofChain,
  trace,
  ALL_PACKS,
  PACK_RULE_IDS,
  model,
  attachSourceUrls,
  NOTION_URL_RE,
  scoreFindings: health.scoreFindings,
  trend: health.trend,
  observeVersion: history.observeVersion,
  withObservedVersion: history.withObservedVersion,
};
