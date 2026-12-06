/**
 * Drift Ledger — demo fixtures (fully fictional brands; deterministic timestamps).
 * Created 2026-12-06.
 *
 * Four scenarios, each with requirement states v1 (phase 1) and v2 (phase 2) plus work items.
 * Work-item snapshots are always captured against v1, so phase 2 makes drift appear.
 */
'use strict';

const SCENARIOS = Object.freeze(['campaign', 'mold-eco', 'print-proof', 'insurance']);
const DEMO_LABEL = 'drift-ledger-demo';

const fixtures = {
  campaign: {
    title: 'Lumina Skin 12.12 Serum Launch',
    requirements: [
      {
        id: 'REQ-C01',
        pack: 'campaign',
        title: 'Lumina Skin 12.12 Serum Launch brief',
        v1: {
          at: '2026-11-10T02:00:00.000Z',
          by: 'Mei Chen (Brand Manager)',
          status: 'active',
          fields: {
            offerPrice: 1280,
            discountPct: 20,
            launchDate: '2026-12-12',
            skuList: ['LS-SER-30', 'LS-SER-50'],
            channels: ['web', 'app', 'Messaging app'],
            claimCopy: 'Visibly brighter skin in 14 days',
          },
          acceptance: ['Banner shows the discount and offer price from the brief', 'Claim copy matches the approved brief'],
        },
        v2: {
          at: '2026-12-03T06:30:00.000Z',
          by: 'Mei Chen (Brand Manager)',
          status: 'active',
          fields: {
            offerPrice: 1200,
            discountPct: 25,
            launchDate: '2026-12-11',
            skuList: ['LS-SER-30', 'LS-SER-50'],
            channels: ['web', 'app', 'Messaging app'],
            claimCopy: 'Visibly brighter-looking skin in 4 weeks*',
          },
          acceptance: [
            'Banner shows the discount and offer price from the brief',
            'Claim copy matches the approved brief',
            'Claim footnote "*based on a consumer perception study" is shown',
          ],
        },
      },
      {
        id: 'REQ-C02',
        pack: 'campaign',
        title: 'Free sample sachet bundle (gift with purchase)',
        v1: {
          at: '2026-11-10T02:00:00.000Z',
          by: 'Mei Chen (Brand Manager)',
          status: 'active',
          fields: { skuList: ['LS-SAMPLE-2ML'], channels: ['web'] },
          acceptance: ['Sachet artwork approved by brand'],
        },
        v2: {
          at: '2026-12-03T06:30:00.000Z',
          by: 'Mei Chen (Brand Manager)',
          status: 'deprecated',
          fields: { skuList: ['LS-SAMPLE-2ML'], channels: ['web'] },
          acceptance: ['Sachet artwork approved by brand'],
        },
      },
    ],
    items: [
      { id: 'campaign-banner', summary: 'Design 12.12 hero banner (20% off)', requirementId: 'REQ-C01', status: 'Done', statusCategory: 'done', statusChangedAt: '2026-11-25T08:00:00.000Z', assignee: 'Ava Lin (Designer)', labels: ['creative'] },
      { id: 'campaign-pdp-copy', summary: 'Write product page copy for serum', requirementId: 'REQ-C01', status: 'In Progress', statusCategory: 'indeterminate', statusChangedAt: '2026-11-27T03:00:00.000Z', assignee: 'Noah Wu (Copywriter)', labels: ['copy'] },
      { id: 'campaign-ad-set', summary: 'Build paid social ad set', requirementId: 'REQ-C01', status: 'To Do', statusCategory: 'new', statusChangedAt: '2026-11-12T01:00:00.000Z', assignee: 'Iris Tsai (Performance)', labels: ['ads'] },
      { id: 'campaign-sachet-art', summary: 'Sample sachet bundle artwork', requirementId: 'REQ-C02', status: 'Done', statusCategory: 'done', statusChangedAt: '2026-11-20T09:00:00.000Z', assignee: 'Ava Lin (Designer)', labels: ['creative'] },
      { id: 'campaign-orphan', summary: 'Collect influencer shipping addresses', requirementId: null, status: 'To Do', statusCategory: 'new', statusChangedAt: '2026-11-15T01:00:00.000Z', assignee: 'Iris Tsai (Performance)', labels: [] },
    ],
  },
  'mold-eco': {
    title: 'Kestrel Molds housing cavity Rev C → Rev D (ECO-0417)',
    requirements: [
      {
        id: 'REQ-M01',
        pack: 'mold-eco',
        title: 'Kestrel Molds housing cavity KM-HC-220',
        v1: {
          at: '2026-11-05T01:00:00.000Z',
          by: 'Ken Huang (Tooling Engineer)',
          status: 'active',
          fields: { drawingRev: 'C', ecoNumber: 'ECO-0388', material: 'pre-hardened mold steel', tolerance: '±0.01 mm' },
          acceptance: ['First article within drawing tolerance', 'Material certificate attached'],
        },
        v2: {
          at: '2026-12-02T02:00:00.000Z',
          by: 'Ken Huang (Tooling Engineer)',
          status: 'active',
          fields: { drawingRev: 'D', ecoNumber: 'ECO-0417', material: 'pre-hardened mold steel', tolerance: '±0.005 mm', revEffectiveDate: '2026-12-02' },
          acceptance: ['First article within drawing tolerance', 'Material certificate attached'],
        },
      },
    ],
    items: [
      { id: 'mold-cnc', summary: 'CNC machining of cavity insert', requirementId: 'REQ-M01', status: 'In Progress', statusCategory: 'indeterminate', statusChangedAt: '2026-11-20T00:30:00.000Z', assignee: 'Leo Chang (CNC)', labels: ['machining'] },
      { id: 'mold-edm', summary: 'EDM rib details', requirementId: 'REQ-M01', status: 'Done', statusCategory: 'done', statusChangedAt: '2026-11-29T07:00:00.000Z', assignee: 'Leo Chang (CNC)', labels: ['machining'] },
      { id: 'mold-qa', summary: 'QA first article inspection', requirementId: 'REQ-M01', status: 'To Do', statusCategory: 'new', statusChangedAt: '2026-11-06T01:00:00.000Z', assignee: 'Grace Lee (QA)', labels: ['qa'] },
    ],
  },
  'print-proof': {
    title: 'Inkwell Print gift box proof v3 → v4',
    requirements: [
      {
        id: 'REQ-P01',
        pack: 'print-proof',
        title: 'Inkwell Print gift box IP-GB-08',
        v1: {
          at: '2026-11-08T03:00:00.000Z',
          by: 'Sara Kuo (Account Manager)',
          status: 'active',
          fields: { approvedProofVersion: 'v3', spotColor: 'Brand Teal v1', dieline: 'DL-08-A', quantity: 5000 },
          acceptance: ['Colour within Delta E 2.0 of the approved proof', 'Dieline matches approved proof'],
        },
        v2: {
          at: '2026-12-01T05:00:00.000Z',
          by: 'Sara Kuo (Account Manager)',
          status: 'active',
          fields: { approvedProofVersion: 'v4', spotColor: 'Brand Teal v2', dieline: 'DL-08-A', quantity: 5000 },
          acceptance: ['Colour within Delta E 2.0 of the approved proof', 'Dieline matches approved proof'],
        },
      },
    ],
    items: [
      { id: 'print-plates', summary: 'Plate making for gift box', requirementId: 'REQ-P01', status: 'Done', statusCategory: 'done', statusChangedAt: '2026-11-26T02:00:00.000Z', assignee: 'Tom Hsu (Prepress)', labels: ['prepress'] },
      { id: 'print-die', summary: 'Die cutting run', requirementId: 'REQ-P01', status: 'In Progress', statusCategory: 'indeterminate', statusChangedAt: '2026-11-28T02:00:00.000Z', assignee: 'Amy Yeh (Production)', labels: ['production'] },
    ],
  },
  insurance: {
    title: 'Harbor Mutual SME property terms 2026.1 → 2026.2',
    requirements: [
      {
        id: 'REQ-I01',
        pack: 'insurance',
        title: 'Harbor Mutual SME property policy terms',
        v1: {
          at: '2026-11-01T01:00:00.000Z',
          by: 'Dan Lo (Broker Ops)',
          status: 'active',
          fields: { termsVersion: '2026.1', effectiveDate: '2026-01-01', coverageLimit: 20000000, deductible: 50000 },
          acceptance: ['Quote states coverage limit and deductible', 'Exclusions summary attached'],
        },
        v2: {
          at: '2026-11-30T01:00:00.000Z',
          by: 'Dan Lo (Broker Ops)',
          status: 'active',
          fields: { termsVersion: '2026.2', effectiveDate: '2026-12-01', coverageLimit: 20000000, deductible: 80000 },
          acceptance: ['Quote states coverage limit and deductible', 'Exclusions summary attached', 'Flood exclusion clause disclosed'],
        },
      },
      {
        id: 'REQ-I02',
        pack: 'insurance',
        title: 'Claims notification letter template',
        v1: {
          at: '2026-11-01T01:00:00.000Z',
          by: 'Dan Lo (Broker Ops)',
          status: 'active',
          fields: { termsVersion: '2026.1', effectiveDate: '2026-01-01' },
          acceptance: ['Letter lists claim documents required'],
        },
        v2: {
          at: '2026-11-01T01:00:00.000Z',
          by: 'Dan Lo (Broker Ops)',
          status: 'active',
          fields: { termsVersion: '2026.1', effectiveDate: '2026-01-01' },
          acceptance: ['Letter lists claim documents required'],
        },
      },
    ],
    items: [
      { id: 'ins-quote', summary: 'Quote document for client renewal', requirementId: 'REQ-I01', status: 'Done', statusCategory: 'done', statusChangedAt: '2026-11-18T06:00:00.000Z', assignee: 'Ella Wang (Broker)', dueDate: '2026-11-20', labels: ['quote'] },
      { id: 'ins-renewal', summary: 'Renewal case for client policy', requirementId: 'REQ-I01', status: 'In Progress', statusCategory: 'indeterminate', statusChangedAt: '2026-11-25T06:00:00.000Z', assignee: 'Ella Wang (Broker)', dueDate: '2026-12-15', labels: ['case'] },
    ],
  },
};

module.exports = { SCENARIOS, DEMO_LABEL, fixtures };
