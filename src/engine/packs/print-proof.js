/**
 * Drift Ledger rule pack: print-proof (print & packaging approved proof).
 * Created 2026-12-06.
 */
'use strict';

const { makeFinding, normalizeValue, valuesEqual, displayValue } = require('../model');
const { linkedPairs, severityFor, fieldChange, isSet } = require('../context');

const RULE_ID = 'UNAPPROVED_PROOF_IN_PRODUCTION';
const UNAPPROVED_PROOF_RE = /^(?:none|n\/a|na|tbd|pending|draft|unapproved|-+|—+|–+|－+|打樣中|待客戶回簽|待確認|未核准|草稿|送簽中)(?:\s*[(（][^()（）]{0,40}[)）])?$/i;

/** Item in production (in progress) or done references a proof version that is missing or not the approved one. */
function unapprovedProofInProduction(ctx) {
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.pack !== 'print-proof' || item.statusCategory === 'new' || !item.snapshot) continue;
    const snap = item.snapshot.fields || {};
    const approved = req.fields.approvedProofVersion;
    const used = isSet(snap.approvedProofVersion) ? snap.approvedProofVersion : null;
    const missingApproved = !isSet(approved) || UNAPPROVED_PROOF_RE.test(String(approved).trim());
    if (!missingApproved && isSet(used) && valuesEqual(approved, used)) continue;
    const verb = item.statusCategory === 'done' ? 'produced' : 'in production';
    const expectedVal = missingApproved ? 'customer-approved proof version' : approved;
    out.push(
      makeFinding({
        ruleId: RULE_ID,
        severity: severityFor(pack, RULE_ID, null, 'high'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: 'print-proof',
        title: missingApproved
          ? `${item.key} is ${verb} without an approved customer proof on ${req.id}`
          : isSet(used)
            ? `${item.key} is ${verb} with proof ${displayValue(used)}; approved proof is ${displayValue(approved)}`
            : `${item.key} is ${verb} without an approved proof recorded (required: ${displayValue(approved)})`,
        evidenceKey: `proof=${missingApproved ? 'missing' : normalizeValue(approved)}`,
        detectedAt: ctx.now,
        evidence: [{ field: 'approvedProofVersion', expected: expectedVal, actual: used, source: req.source, ...fieldChange(req, 'approvedProofVersion') }],
      }),
    );
  }
  return out;
}

module.exports = {
  key: 'print-proof',
  label: 'Print & packaging approved proof',
  keyFields: ['approvedProofVersion', 'spotColor', 'dieline', 'quantity', 'proofFile'],
  ownerField: null,
  severityOverrides: {
    DONE_BUT_DEPRECATED: 'high',
    'KEY_FIELD_MISMATCH:spotColor': 'high',
    'KEY_FIELD_MISMATCH:dieline': 'high',
  },
  extraRules: [unapprovedProofInProduction],
  unapprovedProofInProduction,
};
