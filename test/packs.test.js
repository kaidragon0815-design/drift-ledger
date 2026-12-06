/**
 * Drift Ledger tests — rule packs and their extra rules. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scan } = require('../src/engine');
const { ALL_PACKS, resolvePacks, PACK_RULE_IDS } = require('../src/engine/packs');
const { NOW, req, item } = require('./helpers/build');

const ids = (r) => r.findings.map((f) => f.ruleId);

test('every pack has the required shape', () => {
  assert.deepEqual(ALL_PACKS.map((p) => p.key).sort(), ['campaign', 'insurance', 'mold-eco', 'print-proof']);
  for (const p of ALL_PACKS) {
    assert.ok(p.label);
    assert.ok(Array.isArray(p.keyFields) && p.keyFields.length >= 4);
    assert.equal(typeof p.severityOverrides, 'object');
    assert.ok(p.extraRules.length >= 1 && p.extraRules.every((f) => typeof f === 'function'));
    assert.ok(PACK_RULE_IDS[p.key]);
  }
  assert.ok(resolvePacks(['campaign']).has('core'));
  assert.ok(!resolvePacks(['campaign']).has('insurance'));
  assert.equal(resolvePacks().size, 5);
});

test('campaign: CAMPAIGN_CREATIVE_STALE positive / negative and severity override', () => {
  const v1 = req({ pack: 'campaign', fields: { offerPrice: 1280, discountPct: 20, claimCopy: 'A' } });
  const v2 = req({ pack: 'campaign', version: 2, fields: { offerPrice: 1280, discountPct: 25, claimCopy: 'A' } });
  const banner = item({ summary: 'Hero banner', statusCategory: 'done', labels: ['creative'] }, v1);
  const r = scan({ requirements: [v2], workItems: [banner], now: NOW });
  const stale = r.findings.find((f) => f.ruleId === 'CAMPAIGN_CREATIVE_STALE');
  assert.ok(stale);
  assert.equal(stale.severity, 'high');
  assert.equal(stale.evidence[0].field, 'discountPct');
  assert.equal(r.findings.find((f) => f.ruleId === 'KEY_FIELD_MISMATCH').severity, 'high', 'discountPct override');
  // not done → no stale
  assert.ok(!ids(scan({ requirements: [v2], workItems: [{ ...banner, statusCategory: 'indeterminate' }], now: NOW })).includes('CAMPAIGN_CREATIVE_STALE'));
  // non-creative item → no stale
  assert.ok(!ids(scan({ requirements: [v2], workItems: [{ ...banner, summary: 'Warehouse picking', labels: [] }], now: NOW })).includes('CAMPAIGN_CREATIVE_STALE'));
  // pack disabled → no stale
  assert.ok(!ids(scan({ requirements: [v2], workItems: [banner], packs: ['insurance'], now: NOW })).includes('CAMPAIGN_CREATIVE_STALE'));
});

test('mold-eco: SUPERSEDED_REVISION positive / negative / not-yet-effective', () => {
  const v1 = req({ pack: 'mold-eco', fields: { drawingRev: 'C', ecoNumber: 'ECO-1' } });
  const v2 = req({ pack: 'mold-eco', version: 2, fields: { drawingRev: 'D', ecoNumber: 'ECO-2' } });
  const r = scan({ requirements: [v2], workItems: [item({}, v1)], now: NOW });
  const f = r.findings.find((x) => x.ruleId === 'SUPERSEDED_REVISION');
  assert.ok(f);
  assert.match(f.title, /Rev C while Rev D/);
  assert.ok(!ids(scan({ requirements: [v1], workItems: [item({}, v1)], now: NOW })).includes('SUPERSEDED_REVISION'));
  const future = req({ pack: 'mold-eco', version: 2, fields: { drawingRev: 'D', revEffectiveDate: '2027-01-01' } });
  assert.ok(!ids(scan({ requirements: [future], workItems: [item({}, v1)], now: NOW })).includes('SUPERSEDED_REVISION'));
});

test('print-proof: UNAPPROVED_PROOF_IN_PRODUCTION positive / negative', () => {
  const v1 = req({ pack: 'print-proof', fields: { approvedProofVersion: 'v3' } });
  const v2 = req({ pack: 'print-proof', version: 2, fields: { approvedProofVersion: 'v4' } });
  assert.ok(ids(scan({ requirements: [v2], workItems: [item({ statusCategory: 'done' }, v1)], now: NOW })).includes('UNAPPROVED_PROOF_IN_PRODUCTION'));
  assert.ok(!ids(scan({ requirements: [v2], workItems: [item({ statusCategory: 'new' }, v1)], now: NOW })).includes('UNAPPROVED_PROOF_IN_PRODUCTION'));
  assert.ok(!ids(scan({ requirements: [v1], workItems: [item({ statusCategory: 'done' }, v1)], now: NOW })).includes('UNAPPROVED_PROOF_IN_PRODUCTION'));
});

test('insurance: TERMS_NOT_EFFECTIVE superseded / premature / ok', () => {
  const v1 = req({ pack: 'insurance', fields: { termsVersion: '2026.1', effectiveDate: '2026-01-01' } });
  const v2 = req({ pack: 'insurance', version: 2, fields: { termsVersion: '2026.2', effectiveDate: '2026-12-01' } });
  const lateCase = item({ dueDate: '2026-12-15' }, v1);
  const earlyCase = item({ dueDate: '2026-11-20' }, v1);
  const sup = scan({ requirements: [v2], workItems: [lateCase], now: NOW }).findings.find((f) => f.ruleId === 'TERMS_NOT_EFFECTIVE');
  assert.ok(sup);
  assert.match(sup.title, /2026\.2 is effective/);
  assert.ok(!ids(scan({ requirements: [v2], workItems: [earlyCase], now: NOW })).includes('TERMS_NOT_EFFECTIVE'));
  const premature = item({ dueDate: '2026-11-20' }, v2);
  assert.ok(ids(scan({ requirements: [v2], workItems: [premature], now: NOW })).includes('TERMS_NOT_EFFECTIVE'));
});
