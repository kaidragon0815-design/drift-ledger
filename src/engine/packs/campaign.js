/**
 * Drift Ledger rule pack: campaign (cosmetics e-commerce campaign brief).
 * Created 2026-12-06.
 */
'use strict';

const { makeFinding, normalizeValue, valuesEqual, displayValue, labelForField } = require('../model');
const { linkedPairs, severityFor, fieldChange, isCreativeItem } = require('../context');

const hasOwn = (obj, k) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, k);

const RULE_ID = 'CAMPAIGN_CREATIVE_STALE';
const OFFER_FIELDS = ['offerPrice', 'discountPct', 'claimCopy', 'launchDate'];

/** Creative/asset item already done while the offer or claim copy changed under it. */
function campaignCreativeStale(ctx) {
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.pack !== 'campaign' || item.statusCategory !== 'done' || !isCreativeItem(item)) continue;
    if (!item.snapshot) continue;
    const snap = item.snapshot.fields || {};
    const evidence = [];
    for (const f of OFFER_FIELDS) {
      // Skip only when absent on both sides: an added or removed offer/claim field is also stale.
      if (!hasOwn(req.fields, f) && !hasOwn(snap, f)) continue;
      const expected = hasOwn(req.fields, f) ? req.fields[f] : null;
      const actual = hasOwn(snap, f) ? snap[f] : null;
      if (!valuesEqual(expected, actual)) {
        evidence.push({ field: f, expected, actual, source: req.source, ...fieldChange(req, f) });
      }
    }
    if (!evidence.length) continue;
    out.push(
      makeFinding({
        ruleId: RULE_ID,
        severity: severityFor(pack, RULE_ID, null, 'high'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: 'campaign',
        title: `Finished creative ${item.key} shows stale ${evidence.map((e) => `${labelForField(e.field) || e.field} ${displayValue(e.actual)}`).join(', ')}`,
        evidenceKey: evidence.map((e) => `${e.field}=${normalizeValue(e.expected)}`).join(';'),
        detectedAt: ctx.now,
        evidence,
      }),
    );
  }
  return out;
}

module.exports = {
  key: 'campaign',
  label: 'Campaign brief (cosmetics e-commerce)',
  keyFields: ['offerPrice', 'discountPct', 'launchDate', 'skuList', 'channels', 'claimCopy'],
  ownerField: 'owner',
  severityOverrides: {
    'KEY_FIELD_MISMATCH:discountPct': 'high',
    'KEY_FIELD_MISMATCH:offerPrice': 'high',
    'KEY_FIELD_MISMATCH:claimCopy': 'high',
  },
  extraRules: [campaignCreativeStale],
  campaignCreativeStale,
};
