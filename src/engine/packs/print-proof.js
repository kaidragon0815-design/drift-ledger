/**
 * Drift Ledger rule pack: print-proof (print & packaging approved proof).
 * Created 2026-12-06.
 */
'use strict';

const { makeFinding, valuesEqual } = require('../model');
const { linkedPairs, severityFor, fieldChange } = require('../context');

const RULE_ID = 'UNAPPROVED_PROOF_IN_PRODUCTION';

/** Item in production (in progress) or done references a proof version that is not the approved one. */
function unapprovedProofInProduction(ctx) {
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.pack !== 'print-proof') continue;
    if (item.statusCategory === 'new') continue;
    const snap = (item.snapshot && item.snapshot.fields) || {};
    const approved = req.fields.approvedProofVersion;
    const used = snap.approvedProofVersion;
    if (!approved || !used || valuesEqual(approved, used)) continue;
    out.push(
      makeFinding({
        ruleId: RULE_ID,
        severity: severityFor(pack, RULE_ID, null, 'high'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: 'print-proof',
        title: `${item.key} is ${item.statusCategory === 'done' ? 'produced' : 'in production'} with proof ${used}; approved proof is ${approved}`,
        evidenceKey: `proof=${approved}`,
        detectedAt: ctx.now,
        evidence: [{ field: 'approvedProofVersion', expected: approved, actual: used, source: req.source, ...fieldChange(req, 'approvedProofVersion') }],
      }),
    );
  }
  return out;
}

module.exports = {
  key: 'print-proof',
  label: 'Print & packaging approved proof',
  keyFields: ['approvedProofVersion', 'spotColor', 'dieline', 'quantity'],
  ownerField: null,
  severityOverrides: {
    'KEY_FIELD_MISMATCH:spotColor': 'high',
    'KEY_FIELD_MISMATCH:dieline': 'high',
  },
  extraRules: [unapprovedProofInProduction],
  unapprovedProofInProduction,
};
