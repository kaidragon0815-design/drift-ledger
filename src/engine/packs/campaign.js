/**
 * Drift Ledger rule pack: campaign (cosmetics e-commerce campaign brief).
 * Created 2026-12-06.
 */
'use strict';

const { makeFinding, valuesEqual, displayValue } = require('../model');
const { linkedPairs, severityFor, fieldChange, isCreativeItem } = require('../context');

const RULE_ID = 'CAMPAIGN_CREATIVE_STALE';
const OFFER_FIELDS = ['offerPrice', 'discountPct', 'claimCopy'];

/** Creative/asset item already done while the offer or claim copy changed under it. */
function campaignCreativeStale(ctx) {
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.pack !== 'campaign' || item.statusCategory !== 'done' || !isCreativeItem(item)) continue;
    const snap = (item.snapshot && item.snapshot.fields) || {};
    const evidence = [];
    for (const f of OFFER_FIELDS) {
      // Skip only when absent on both sides: an added or removed offer/claim field is also stale.
      if (!(f in req.fields) && !(f in snap)) continue;
      const expected = f in req.fields ? req.fields[f] : null;
      const actual = f in snap ? snap[f] : null;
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
        title: `Finished creative ${item.key} shows stale ${evidence.map((e) => `${e.field} ${displayValue(e.actual)}`).join(', ')}`,
        evidenceKey: evidence.map((e) => `${e.field}=${JSON.stringify(e.expected)}`).join(';'),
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
