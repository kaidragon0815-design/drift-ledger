/**
 * Drift Ledger rule pack registry.
 * Created 2026-12-06.
 */
'use strict';

const campaign = require('./campaign');
const moldEco = require('./mold-eco');
const printProof = require('./print-proof');
const insurance = require('./insurance');
const { CORE_PACK } = require('../context');

const ALL_PACKS = Object.freeze([campaign, moldEco, printProof, insurance]);
const PACKS_BY_KEY = new Map(ALL_PACKS.map((p) => [p.key, p]));

/** Extra-rule ids declared by each pack (for docs/UI). */
const PACK_RULE_IDS = Object.freeze({
  campaign: 'CAMPAIGN_CREATIVE_STALE',
  'mold-eco': 'SUPERSEDED_REVISION',
  'print-proof': 'UNAPPROVED_PROOF_IN_PRODUCTION',
  insurance: 'TERMS_NOT_EFFECTIVE',
});

/**
 * Resolve the enabled pack registry.
 * @param {Array<string|object>|undefined} packs keys or pack objects; undefined/empty = all built-in packs.
 * @returns {Map<string, object>} always includes 'core'.
 */
function resolvePacks(packs) {
  const map = new Map([['core', CORE_PACK]]);
  const list = Array.isArray(packs) && packs.length ? packs : ALL_PACKS;
  for (const p of list) {
    const pack = typeof p === 'string' ? PACKS_BY_KEY.get(p) : p;
    if (pack && pack.key) map.set(pack.key, pack);
  }
  return map;
}

module.exports = { ALL_PACKS, PACKS_BY_KEY, PACK_RULE_IDS, resolvePacks, campaign, moldEco, printProof, insurance };
