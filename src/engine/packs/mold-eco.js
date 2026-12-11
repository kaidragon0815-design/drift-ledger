/**
 * Drift Ledger rule pack: mold-eco (precision mold drawing revision / engineering change order).
 * Created 2026-12-06.
 */
'use strict';

const { makeFinding, normalizeValue, valuesEqual, displayValue } = require('../model');
const { linkedPairs, severityFor, fieldChange, isSet, isFutureMoldEco } = require('../context');

const RULE_ID = 'SUPERSEDED_REVISION';

/**
 * Item snapshot drawingRev differs from the currently effective drawingRev.
 * If the requirement declares `revEffectiveDate` in the future, the new revision is not yet effective.
 */
function supersededRevision(ctx) {
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.pack !== 'mold-eco' || !item.snapshot) continue;
    const snap = item.snapshot.fields || {};
    const effective = req.fields.drawingRev;
    if (!isSet(effective)) continue;
    const hasSnapRev = isSet(snap.drawingRev);
    if (!hasSnapRev && item.statusCategory === 'new') continue;
    if (hasSnapRev && valuesEqual(effective, snap.drawingRev)) continue;
    const ecoDate = isFutureMoldEco(req, ctx.now);
    if (ecoDate.isFuture || ecoDate.isInvalidDate) continue;
    const change = fieldChange(req, 'drawingRev');
    const evidence = [
      { field: 'drawingRev', expected: effective, actual: hasSnapRev ? snap.drawingRev : null, source: req.source, ...change },
    ];
    if (isSet(req.fields.ecoNumber) && !valuesEqual(req.fields.ecoNumber, snap.ecoNumber)) {
      evidence.push({ field: 'ecoNumber', expected: req.fields.ecoNumber, actual: isSet(snap.ecoNumber) ? snap.ecoNumber : null, source: req.source, ...fieldChange(req, 'ecoNumber') });
    }
    out.push(
      makeFinding({
        ruleId: RULE_ID,
        severity: severityFor(pack, RULE_ID, null, 'high'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: 'mold-eco',
        title: hasSnapRev
          ? `${item.key} is working against Rev ${displayValue(snap.drawingRev)} while Rev ${displayValue(effective)} is effective${req.fields.ecoNumber ? ` (${req.fields.ecoNumber})` : ''}`
          : `${item.key} started without a recorded drawing revision (effective: Rev ${displayValue(effective)})`,
        evidenceKey: `rev=${normalizeValue(effective)}`,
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
    DONE_BUT_DEPRECATED: 'high',
    'KEY_FIELD_MISMATCH:tolerance': 'high',
    'KEY_FIELD_MISMATCH:material': 'high',
  },
  extraRules: [supersededRevision],
  supersededRevision,
};
