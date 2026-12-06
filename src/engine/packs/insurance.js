/**
 * Drift Ledger rule pack: insurance (broker effective policy terms).
 * Created 2026-12-06.
 */
'use strict';

const { makeFinding, valuesEqual, toTime } = require('../model');
const { linkedPairs, severityFor, fieldChange } = require('../context');

const RULE_ID = 'TERMS_NOT_EFFECTIVE';

/**
 * A case item uses terms that are not effective on the case date:
 *  - superseded: item uses an older termsVersion while the current one is already effective on the case date; or
 *  - premature: item uses the current termsVersion but its effectiveDate is after the case date.
 * Case date = item.dueDate, else item.statusChangedAt, else now.
 */
function termsNotEffective(ctx) {
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.pack !== 'insurance') continue;
    const snap = (item.snapshot && item.snapshot.fields) || {};
    const current = req.fields.termsVersion;
    const used = snap.termsVersion;
    if (!current || !used) continue;
    const effT = toTime(req.fields.effectiveDate);
    if (Number.isNaN(effT)) continue;
    const caseDate = item.dueDate || item.statusChangedAt || ctx.now;
    const caseT = toTime(caseDate);
    if (Number.isNaN(caseT)) continue;
    let kind = null;
    if (!valuesEqual(current, used) && effT <= caseT) kind = 'superseded';
    else if (valuesEqual(current, used) && effT > caseT) kind = 'premature';
    if (!kind) continue;
    const change = fieldChange(req, 'termsVersion');
    out.push(
      makeFinding({
        ruleId: RULE_ID,
        severity: severityFor(pack, RULE_ID, null, 'high'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: 'insurance',
        title:
          kind === 'superseded'
            ? `${item.key} uses terms ${used} but ${current} is effective from ${req.fields.effectiveDate} (case date ${caseDate})`
            : `${item.key} uses terms ${used} before they take effect on ${req.fields.effectiveDate} (case date ${caseDate})`,
        evidenceKey: `${kind}:${current}`,
        detectedAt: ctx.now,
        evidence: [
          { field: 'termsVersion', expected: current, actual: used, source: req.source, ...change },
          { field: 'effectiveDate', expected: `<= ${caseDate}`, actual: req.fields.effectiveDate, source: req.source, ...fieldChange(req, 'effectiveDate') },
        ],
      }),
    );
  }
  return out;
}

module.exports = {
  key: 'insurance',
  label: 'Broker effective policy terms',
  keyFields: ['termsVersion', 'effectiveDate', 'coverageLimit', 'deductible'],
  ownerField: null,
  severityOverrides: {
    ACCEPTANCE_CHANGED: 'high',
    'KEY_FIELD_MISMATCH:coverageLimit': 'high',
    'KEY_FIELD_MISMATCH:deductible': 'high',
  },
  extraRules: [termsNotEffective],
  termsNotEffective,
};
