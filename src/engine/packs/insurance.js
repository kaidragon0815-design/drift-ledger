/**
 * Drift Ledger rule pack: insurance (broker effective policy terms).
 * Created 2026-12-06.
 */
'use strict';

const { makeFinding, normalizeValue, valuesEqual, toTime, displayValue } = require('../model');
const { linkedPairs, severityFor, fieldChange, isSet, insuranceCaseDate } = require('../context');

const RULE_ID = 'TERMS_NOT_EFFECTIVE';

/**
 * A case item uses terms that are not effective on the case date:
 *  - superseded: item uses an older termsVersion while the current one is already effective on the case date;
 *  - premature: item uses the current termsVersion (or active execution) before effectiveDate;
 *  - expired: item case date is past optional expiryDate.
 * Case date = item.dueDate || (done ? statusChangedAt : now) || now.
 */
function termsNotEffective(ctx) {
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.pack !== 'insurance' || !item.snapshot) continue;
    const snap = item.snapshot.fields || {};
    const current = req.fields.termsVersion;
    const used = snap.termsVersion;
    if (!isSet(current) || !isSet(used)) continue;
    const effT = isSet(req.fields.effectiveDate) ? toTime(req.fields.effectiveDate) : NaN;
    const caseDate = insuranceCaseDate(item, ctx.now);
    const caseT = toTime(caseDate);
    if (Number.isNaN(caseT)) continue;
    const expT = isSet(req.fields.expiryDate) ? toTime(req.fields.expiryDate) : NaN;
    let kind = null;
    if (!Number.isNaN(expT) && caseT > expT) kind = 'expired';
    else if (!Number.isNaN(effT) && !valuesEqual(current, used) && effT <= caseT) kind = 'superseded';
    else if (!Number.isNaN(effT) && item.statusCategory !== 'new' && valuesEqual(current, used) && effT > caseT) kind = 'premature';
    if (!kind) continue;
    const change = fieldChange(req, 'termsVersion');
    const title =
      kind === 'expired'
        ? `${item.key} uses terms ${displayValue(used)} past expiry date ${req.fields.expiryDate} (case date ${caseDate})`
        : kind === 'superseded'
          ? `${item.key} uses terms ${displayValue(used)} but ${displayValue(current)} is effective from ${req.fields.effectiveDate} (case date ${caseDate})`
          : `${item.key} uses terms ${displayValue(used)} before they take effect on ${req.fields.effectiveDate} (case date ${caseDate})`;
    const secondEv =
      kind === 'expired'
        ? { field: 'expiryDate', expected: `>= ${caseDate}`, actual: req.fields.expiryDate, source: req.source, ...fieldChange(req, 'expiryDate') }
        : { field: 'effectiveDate', expected: `<= ${caseDate}`, actual: req.fields.effectiveDate, source: req.source, ...fieldChange(req, 'effectiveDate') };
    out.push(
      makeFinding({
        ruleId: RULE_ID,
        severity: severityFor(pack, RULE_ID, null, 'high'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: 'insurance',
        title,
        evidenceKey: `${kind}:${normalizeValue(current)}`,
        detectedAt: ctx.now,
        evidence: [
          { field: 'termsVersion', expected: current, actual: used, source: req.source, ...change },
          secondEv,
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
    DONE_BUT_DEPRECATED: 'high',
    ACCEPTANCE_CHANGED: 'high',
    'KEY_FIELD_MISMATCH:coverageLimit': 'high',
    'KEY_FIELD_MISMATCH:deductible': 'high',
  },
  extraRules: [termsNotEffective],
  termsNotEffective,
};
