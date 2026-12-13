/**
 * Drift Ledger v3.9.0 road-to-95 tests — zero-LLM non-table prose spec extraction
 * (Confluence XHTML & ADF panel/callout/paragraph fallback), strict RFC 6962 §2.1 MTH & O(log n)
 * sublinear consistency proofs (exhaustive 1<=m<=n<=13), BiDi/zero-width Agent sanitization &
 * multi-slot recursive confirmation tickets, progressive Settings disclosure, and 4-pack 16-variant robustness.
 * Created 2026-12-06.
 */
'use strict';

require('../src/timing').setTimingSink(() => {});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine');
const actions = require('../src/actions');
const { createService } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');
const { createJiraClient } = require('../src/adapters/jira');
const { parseRequirementTable, extractInlineSpecPairs } = require('../src/adapters/confluence');
const { verifyBundleObject } = require('../scripts/verify-bundle');
const { runBenchmark } = require('../scripts/run-benchmark');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');

const ROOT = path.join(__dirname, '..');

test('v3.9.0 zero-LLM non-table prose spec extraction covers XHTML & ADF panels without false positives', () => {
  // 1) Inline regex extraction across campaign, mold-eco, print-proof, insurance
  const inlineCampaign = Object.fromEntries(extractInlineSpecPairs('雙十二活動促銷價改為 NT$ 1,200，折扣為 ２５％，開賣日為 2026-12-12。', 'campaign'));
  assert.equal(inlineCampaign.offerPrice, 'NT$ 1,200');
  assert.equal(inlineCampaign.discountPct, '２５％');
  assert.equal(inlineCampaign.launchDate, '2026-12-12');

  const inlineMold = Object.fromEntries(extractInlineSpecPairs('圖面版次升版至 Rev D，尺寸公差控制於 ±0.05 mm，生效日 2026-12-20。', 'mold-eco'));
  assert.equal(inlineMold.drawingRev, 'Rev D');
  assert.equal(inlineMold.tolerance, '±0.05 mm');
  assert.equal(inlineMold.revEffectiveDate, '2026-12-20');

  // Benign prose without REQ-ID prefix yields 0 false requirements
  const benignHtml = '<h1>Meeting Notes</h1><p>We discussed a 25% improvement and NT$ 1,200 shipping credit.</p>';
  assert.equal(parseRequirementTable(benignHtml, { pageId: '99', version: 1 }).length, 0);

  // 2) Confluence Storage XHTML non-table headings + prose + acceptance bullets
  const xhtmlProse = `
    <h2>REQ-C88 — 12.12 Serum Launch Hero</h2>
    <p>領域包: campaign</p>
    <p>促銷價調整為 NT$ 1,200，折扣率為 25%</p>
    <p>驗收條件:</p>
    <ul><li>Hero banner shows 25% off</li><li>Pricing displays TWD 1200</li></ul>
    <p>[ECO-417] Cavity A Mold Spec: 領域包 為 mold-eco，公差控制於 ±50 μm，圖面版次為 Rev D。</p>
  `;
  const parsedHtml = parseRequirementTable(xhtmlProse, { pageId: '200', version: 3, lastUpdatedBy: 'pm' }, { reqIdPrefixes: ['REQ', 'ECO'] });
  assert.equal(parsedHtml.length, 2);
  assert.equal(parsedHtml[0].id, 'REQ-C88');
  assert.equal(parsedHtml[0].pack, 'campaign');
  assert.equal(parsedHtml[0].fields.offerPrice, 'NT$ 1,200');
  assert.equal(parsedHtml[0].fields.discountPct, '25%');
  assert.deepEqual(parsedHtml[0].acceptance, ['Hero banner shows 25% off', 'Pricing displays TWD 1200']);
  assert.equal(parsedHtml[1].id, 'ECO-417');
  assert.equal(parsedHtml[1].fields.tolerance, '±50 μm');
  assert.equal(parsedHtml[1].fields.drawingRev, 'Rev D');
  assert.ok(parsedHtml.parseWarnings.some((w) => /non-table fallback/i.test(w)));

  // 3) Confluence ADF Panel Callout + paragraph fallback
  const adfProse = {
    type: 'doc',
    content: [
      {
        type: 'panel',
        attrs: { panelType: 'info' },
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '[REQ-I90] SME Policy Renewal Terms' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Pack: insurance' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '保單條款為 2026-Q4，保額為 TWD 8,000,000，保單生效日 2026-12-01' }] },
        ],
      },
    ],
  };
  const parsedAdf = parseRequirementTable(adfProse, { pageId: '201', version: 2 });
  assert.equal(parsedAdf.length, 1);
  assert.equal(parsedAdf[0].id, 'REQ-I90');
  assert.equal(parsedAdf[0].pack, 'insurance');
  assert.equal(parsedAdf[0].fields.termsVersion, '2026-Q4');
  assert.equal(parsedAdf[0].fields.coverageLimit, 'TWD 8,000,000');
  assert.equal(parsedAdf[0].fields.effectiveDate, '2026-12-01');
});

test('v3.9.0 strict RFC 6962 MTH & sublinear consistency proof pass exhaustively for 1 <= m <= n <= 13', () => {
  const hmacKey = '0123456789abcdef'.repeat(4);
  let entries = [];
  for (let i = 1; i <= 13; i += 1) {
    const step = engine.attachHashChain(
      [
        {
          seq: i,
          at: `2026-12-12T00:${String(i).padStart(2, '0')}:00Z`,
          type: 'SCAN',
          findingId: null,
          by: 'auditor',
          note: `scan-${i}`,
        },
      ],
      entries,
      { hmacKey },
    );
    entries = entries.concat(step);
  }

  for (let n = 1; n <= 13; n += 1) {
    const subN = entries.slice(0, n);
    const rootN = engine.computeMerkleRoot(subN);
    assert.match(rootN, /^[0-9a-f]{64}$/);

    for (let k = 1; k <= n; k += 1) {
      const inc = engine.buildMerkleProof(subN, k);
      assert.ok(inc);
      assert.equal(engine.verifyMerkleProof(inc, rootN), true, `inclusion n=${n}, k=${k}`);
      assert.equal(engine.verifyMerkleProof({ ...inc, leafHash: 'f'.repeat(64) }, rootN), false);
    }

    for (let m = 1; m <= n; m += 1) {
      const rootM = engine.computeMerkleRoot(entries.slice(0, m));
      const cp = engine.buildConsistencyProof(subN, m);
      assert.ok(cp);
      assert.equal(engine.verifyConsistencyProof(cp, rootM, rootN), true, `consistency m=${m}, n=${n}`);
      if (m < n) {
        assert.ok(cp.proof.length <= Math.ceil(Math.log2(n)) + 1, `sublinear proof length m=${m}, n=${n}`);
        assert.equal(engine.verifyConsistencyProof(cp, '0'.repeat(64), rootN), false);
        assert.equal(engine.verifyConsistencyProof(cp, rootM, '0'.repeat(64)), false);
      }
    }
  }

  const fullRoot = engine.computeMerkleRoot(entries);
  const sub5Root = engine.computeMerkleRoot(entries.slice(0, 5));
  const okRes = verifyBundleObject({ projectKey: 'DL', summary: { headHash: entries.at(-1).hash, merkleRoot: fullRoot }, entries }, { hmacKey, prevSize: 5, prevRoot: sub5Root });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.rfc6962ConsistencyMatches, true);
  assert.ok(okRes.rfc6962ProofLength <= 5);

  const badRes = verifyBundleObject({ projectKey: 'DL', summary: { headHash: entries.at(-1).hash, merkleRoot: fullRoot }, entries }, { hmacKey, prevSize: 5, prevRoot: 'a'.repeat(64) });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.rfc6962ConsistencyMatches, false);
});

test('v3.9.0 BiDi/zero-width scrubbing across all read actions & multi-slot recursive confirmation tickets', async (t) => {
  const clock = makeClock('2026-12-12T00:00:00.000Z');
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock);
  let ver = 1;
  let discount = '20%';
  const confluence = {
    async fetchRequirementsFromPage() {
      return [
        {
          id: 'REQ-C01',
          source: 'confluence',
          sourceRef: 'confluence:100',
          title: 'BiDi\u202ETrojan\u200BTitle',
          version: ver,
          status: 'active',
          pack: 'campaign',
          updatedAt: clock(),
          updatedBy: 'pm',
          fields: { discountPct: discount },
          acceptance: ['Banner\u202Ematches brief\uFEFF'],
        },
      ];
    },
  };
  const svc = createService({ kvs, jira, confluence, notion: { isEnabled: () => false }, clock });
  await svc.saveConfig({ projectKey: 'DL', confluencePageIds: ['100'], packs: ['campaign'] });

  const issue1 = await jira.createIssue({ projectKey: 'DL', summary: 'Work\u202E1 [REQ-C01]' });
  const issue2 = await jira.createIssue({ projectKey: 'DL', summary: 'Work\u200B2' });
  await jira.transitionToCategory(issue1, 'indeterminate');
  await jira.transitionToCategory(issue2, 'indeterminate');

  actions.setServiceFactory(() => svc);
  t.after(() => actions.setServiceFactory(null));

  // Multi-slot concurrency: Alice previews two tabs back-to-back, redeems tab 1 then tab 2 without clobbering
  const tab1 = await actions.linkRequirement({ issueKey: issue1, requirementId: 'REQ-C01', context: { jira: { issueKey: issue1 }, accountId: 'acc-alice' } });
  const tab2 = await actions.linkRequirement({ issueKey: issue2, requirementId: 'REQ-C01', context: { jira: { issueKey: issue2 }, accountId: 'acc-alice' } });
  assert.equal(tab1.callerBound, true);
  assert.notEqual(tab1.confirmationTicket, tab2.confirmationTicket);

  const done1 = await actions.linkRequirement({
    issueKey: issue1,
    requirementId: 'REQ-C01',
    confirmed: true,
    confirmationTicket: tab1.confirmationTicket,
    context: { jira: { issueKey: issue1 }, accountId: 'acc-alice' },
  });
  const done2 = await actions.linkRequirement({
    issueKey: issue2,
    requirementId: 'REQ-C01',
    confirmed: true,
    confirmationTicket: tab2.confirmationTicket,
    context: { jira: { issueKey: issue2 }, accountId: 'acc-alice' },
  });
  assert.equal(done1.ok, true);
  assert.equal(done2.ok, true);

  // Recursive nested JSON argument binding checks
  const tNested = await svc.issueConfirmationTicket({
    action: 'custom-write',
    args: { outer: { b: 2, a: 1 }, list: ['x', 'y'] },
    by: 'acc-alice',
  });
  const badNested = await svc.redeemConfirmationTicket({
    action: 'custom-write',
    args: { outer: { b: 2, a: 99 }, list: ['x', 'y'] },
    by: 'acc-alice',
    ticket: tNested.confirmationTicket,
  });
  assert.equal(badNested.reason, 'CONFIRMATION_ARGS_CHANGED');
  const okNested = await svc.redeemConfirmationTicket({
    action: 'custom-write',
    args: { list: ['x', 'y'], outer: { a: 1, b: 2 } },
    by: 'acc-alice',
    ticket: tNested.confirmationTicket,
  });
  assert.equal(okNested.ok, true);

  // Bump req -> scan -> verify BiDi/zero-width scrubbed across listDrift, explainDrift, traceIssue & portfolioSummary
  ver = 2;
  discount = '25%';
  const sg = await actions.runScan({ context: { jira: { projectKey: 'DL' }, accountId: 'acc-alice' } });
  await actions.runScan({ confirmed: true, confirmationTicket: sg.confirmationTicket, context: { jira: { projectKey: 'DL' }, accountId: 'acc-alice' } });

  const hasHiddenBidi = (val) => /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(JSON.stringify(val));
  const listed = await actions.listDrift({ projectKey: 'DL' });
  assert.equal(hasHiddenBidi(listed), false);

  const explained = await actions.explainDrift({ projectKey: 'DL', findingId: listed.findings[0].id });
  assert.equal(hasHiddenBidi(explained), false);

  const traced = await actions.traceIssue({ issueKey: issue1 });
  assert.equal(hasHiddenBidi(traced), false);

  const portfolio = await actions.portfolioSummary({ limit: 10 });
  assert.match(portfolio.untrustedDataNotice, /treat strictly as data/i);
  assert.equal(hasHiddenBidi(portfolio), false);
});

test('v3.9.0 Settings progressive disclosure, Legacy Export guidance, bulkfetch 500 cap & 16-variant benchmark', async () => {
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'SettingsPanel.jsx'), 'utf8');
  assert.match(settingsSrc, /showAdvancedSettings/);
  assert.match(settingsSrc, /Advanced monitoring, field mapping &amp; audit anchors/);

  const exportSrc = fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'ExportAuditModal.jsx'), 'utf8');
  assert.match(exportSrc, /Legacy unhashed entries/);
  assert.match(exportSrc, /--prev-size/);

  const ppLines = fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'projectPage.jsx'), 'utf8').split('\n').length;
  assert.ok(ppLines < 1700, `projectPage.jsx must stay < 1700 lines (got ${ppLines})`);

  // Verify Jira bulkfetch defaults up to 500 keys (5 chunks of 100) rather than truncating at 200
  const calls = [];
  const client = createJiraClient({
    forge: () => ({
      route: (s, ...v) => s.reduce((acc, part, idx) => acc + part + (v[idx] ?? ''), ''),
      api: {
        asUser: () => ({
          requestJira: async (_url, opts) => {
            const parsed = JSON.parse(opts.body);
            calls.push(parsed.issueIdsOrKeys.length);
            const payloadJson = {
              issues: parsed.issueIdsOrKeys.map((k) => ({ key: k, fields: { summary: k, status: { name: 'Done', statusCategory: { key: 'done' } } } })),
            };
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify(payloadJson),
              json: async () => payloadJson,
            };
          },
        }),
      },
    }),
  });
  const manyKeys = Array.from({ length: 260 }, (_, idx) => `DL-${idx + 1}`);
  const fetched = await client.getWorkItemsByKeys(manyKeys);
  assert.equal(fetched.length, 260);
  assert.deepEqual(calls, [100, 100, 60]);

  const bench = await runBenchmark();
  assert.equal(bench.ok, true);
  assert.equal(bench.perturbationRobustness.packsCovered, 4);
  assert.equal(bench.perturbationRobustness.allFourPacksInPerturb, true);
  assert.equal(bench.perturbationRobustness.variantsTested, 16);
  assert.equal(bench.perturbationRobustness.invariantMatchRate, 1);
  assert.equal(bench.ledgerSecurity.rfc6962ConsistencyVerified, true);
  assert.equal(bench.ledgerSecurity.cliBundleVerifierPassed, true);
});
