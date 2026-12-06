/**
 * Drift Ledger rule pack: mold-eco (precision mold drawing revision / engineering change order).
 * Created 2026-12-06.
 */
'use strict';

const { makeFinding, valuesEqual, toTime } = require('../model');
const { linkedPairs, severityFor, fieldChange } = require('../context');

const RULE_ID = 'SUPERSEDED_REVISION';

/**
 * Item snapshot drawingRev differs from the currently effective drawingRev.
 * If the requirement declares `revEffectiveDate` in the future, the new revision is not yet effective.
 */
function supersededRevision(ctx) {
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.pack !== 'mold-eco') continue;
    const snap = (item.snapshot && item.snapshot.fields) || {};
    const effective = req.fields.drawingRev;
    if (!effective || !snap.drawingRev || valuesEqual(effective, snap.drawingRev)) continue;
    const effT = toTime(req.fields.revEffectiveDate);
    if (effT > toTime(ctx.now)) continue;
    const change = fieldChange(req, 'drawingRev');
    const evidence = [
      { field: 'drawingRev', expected: effective, actual: snap.drawingRev, source: req.source, ...change },
    ];
    if (req.fields.ecoNumber && !valuesEqual(req.fields.ecoNumber, snap.ecoNumber)) {
      evidence.push({ field: 'ecoNumber', expected: req.fields.ecoNumber, actual: snap.ecoNumber || null, source: req.source, ...fieldChange(req, 'ecoNumber') });
    }
    out.push(
      makeFinding({
        ruleId: RULE_ID,
        severity: severityFor(pack, RULE_ID, null, 'high'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: 'mold-eco',
        title: `${item.key} is working against Rev ${snap.drawingRev} while Rev ${effective} is effective${req.fields.ecoNumber ? ` (${req.fields.ecoNumber})` : ''}`,
        evidenceKey: `rev=${effective}`,
        detectedAt: ctx.now,
        evidence,
      }),
    );
  }
  return out;
}

module.exports = {
  key: 'mold-eco',
  label: 'Mold drawing revision / ECO',
  keyFields: ['drawingRev', 'ecoNumber', 'material', 'tolerance'],
  ownerField: null,
  severityOverrides: {
    REQ_CHANGED_AFTER_START: 'high',
    'KEY_FIELD_MISMATCH:tolerance': 'high',
    'KEY_FIELD_MISMATCH:material': 'high',
  },
  extraRules: [supersededRevision],
  supersededRevision,
};
