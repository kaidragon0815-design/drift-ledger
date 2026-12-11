/**
 * Drift Ledger v3.5.0 tests — beat 5-year Codegeist winners across rules, concurrency, UX & Rovo/MCP.
 * Created 2026-12-06.
 */
'use strict';

require('../src/timing').setTimingSink(() => {});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine');
const { normalizeValue, valuesEqual, hashAcceptance } = require('../src/engine/model');
const { rowsToRequirements } = require('../src/adapters/text');
const { parseRequirementTable } = require('../src/adapters/confluence');
const { detectRequirementMatches } = require('../src/services/matching');
const { createStore, createMemoryKvs, reqHistBucketKey, reqHistBucketIndex } = require('../src/storage');
const { createService } = require('../src/service');
const actions = require('../src/actions');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');

const HELPERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function helpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

test('v3.5.0 engine normalization: fullwidth folding, single-zero & symmetric tolerance, grouped currency & slash dates', () => {
  assert.equal(valuesEqual('＋0.05／－0.05mm', '±0.05mm'), true);
  assert.equal(valuesEqual('+0.05/-0.05 mm', '±50 μm'), true);
  assert.equal(valuesEqual('+0.05/0mm', '+50/0μm'), true);
  assert.equal(valuesEqual('0/-0.05mm', '0/-50 μm'), true);
  assert.equal(valuesEqual('NT$ 1,290', 'TWD 1290.00'), true);
  assert.equal(valuesEqual('1,290', 1290), true);
  assert.equal(valuesEqual('2026/12/12', '2026-12-12'), true);
  // Safeguards preserved: zero-padded strings, version strings, bare "$" untouched
  assert.equal(valuesEqual('001', '1'), false);
  assert.equal(valuesEqual('2026.1', '2026.10'), false);
  assert.equal(normalizeValue('$100'), '$100');
});

test('v3.5.0 rules: placeholders ignored, Chinese rejected files blocked, no-ext rejects .txt, print-proof deduped', () => {
  const reqs = [
    {
      id: 'REQ-M1',
      source: 'confluence',
      title: 'Housing cavity',
      version: 2,
      status: 'active',
      pack: 'mold-eco',
      updatedAt: '2026-12-08T10:00:00Z',
      fields: {
        drawingFile: 'TBD / 待補',
        cadFile: 'v1.2',
        dielineFile: '(TBD)',
      },
      acceptance: [],
    },
    {
      id: 'REQ-P1',
      source: 'confluence',
      title: 'Gift box print',
      version: 2,
      status: 'active',
      pack: 'print-proof',
      updatedAt: '2026-12-08T10:00:00Z',
      fields: {
        approvedProofVersion: '打樣中 (待客戶簽核)',
        proofFile: 'giftbox_final',
      },
      acceptance: [],
    },
  ];
  const workItems = [
    {
      key: 'DL-1',
      summary: 'Machining',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      statusChangedAt: '2026-12-09T09:00:00Z',
      requirementId: 'REQ-M1',
      snapshot: {
        requirementVersion: 2,
        fields: { drawingFile: 'TBD / 待補', cadFile: 'v1.2', dielineFile: '(TBD)' },
        acceptanceHash: hashAcceptance([]),
        capturedAt: '2026-12-09T09:00:00Z',
      },
      attachments: [],
      labels: [],
    },
    {
      key: 'DL-2',
      summary: 'Press run',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      statusChangedAt: '2026-12-09T09:00:00Z',
      requirementId: 'REQ-P1',
      snapshot: {
        requirementVersion: 2,
        fields: { approvedProofVersion: '打樣中 (待客戶簽核)', proofFile: 'giftbox_final' },
        acceptanceHash: hashAcceptance([]),
        capturedAt: '2026-12-09T09:00:00Z',
      },
      attachments: [
        { filename: 'giftbox_final.txt', size: 120 },
        { filename: 'giftbox_final_草稿.ai', size: 4200 },
      ],
      labels: [],
    },
  ];
  const res = engine.scan({ requirements: reqs, workItems, packs: ['mold-eco', 'print-proof'], now: '2026-12-09T10:00:00Z' });
  const f1 = res.findings.filter((f) => f.workItemKey === 'DL-1');
  assert.equal(f1.length, 0, 'placeholders & version tokens must not cause attachment false positives');

  const f2 = res.findings.filter((f) => f.workItemKey === 'DL-2');
  const unapproved = f2.filter((f) => f.ruleId === 'UNAPPROVED_PROOF_IN_PRODUCTION');
  const dupKey = f2.filter((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence.some((e) => e.field === 'approvedProofVersion'));
  assert.equal(unapproved.length, 1, 'unapproved print proof triggers once even with parenthetical note');
  assert.equal(dupKey.length, 0, 'no duplicate KEY_FIELD_MISMATCH for approvedProofVersion when started');

  const proofMismatch = f2.find((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence.some((e) => e.field === 'proofFile'));
  assert.ok(proofMismatch, 'extensionless expected filename must reject .txt note and Chinese 草稿 token');
});

test('v3.5.0 text, Confluence & bilingual matching: CJK pack headers, nested/colspan tables, 2nd-col ID, ADF sections & parseWarnings', () => {
  const cjkReqs = rowsToRequirements(
    ['REQ-ID', 'Title', 'Pack', '促銷價', '折扣', '核准打樣', '條款版次', '生效日'],
    [
      ['REQ-C9', '雙十二優惠', 'campaign', 'NT$ 1,290', '20%', '', '', '2026-12-12'],
      ['REQ-M9', '模仁設變', 'mold-eco', '', '', '', '', '2026-12-20'],
      ['REQ-I9', '火險條款', 'insurance', '', '', 'v3', '2026.2', '2026-12-15'],
    ],
    { source: 'confluence', version: 1 },
  );
  assert.equal(cjkReqs[0].fields.offerPrice, 'NT$ 1,290');
  assert.equal(cjkReqs[0].fields.discountPct, '20%');
  assert.equal(cjkReqs[1].fields.revEffectiveDate, '2026-12-20');
  assert.equal(cjkReqs[2].fields.termsVersion, '2026.2');
  assert.equal(cjkReqs[2].fields.effectiveDate, '2026-12-15');
  assert.equal(cjkReqs[2].fields.approvedProofVersion, 'v3');

  // Nested table + colspan + ID in column 2
  const nestedHtml = `
    <table>
      <tr><th>#</th><th>需求編號</th><th>Title</th><th>Pack</th><th>公差</th></tr>
      <tr><td>1</td><td>REQ-M10</td><td>Upper plate<table><tr><td>note</td></tr></table></td><td colspan="2">mold-eco</td></tr>
    </table>
    <table>
      <tr><td colspan="2">Section: Basic</td></tr>
      <tr><td>ECO ID</td><td>REQ-M11</td></tr>
      <tr><td>Title</td><td>Gate pin</td></tr>
      <tr><td>Pack</td><td>mold-eco</td></tr>
    </table>
  `;
  const parsedHtml = parseRequirementTable(nestedHtml, { pageId: '999', version: 3 });
  assert.equal(parsedHtml.length, 2);
  assert.equal(parsedHtml[0].id, 'REQ-M10');
  assert.equal(parsedHtml[1].id, 'REQ-M11');

  // ADF Heading + Bullet fallback + table without header parseWarning
  const adfNoTable = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'REQ-P5: Foil box packaging' }] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Pack: print-proof' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '特別色: Pantone 185C' }] }] },
        ],
      },
    ],
  };
  const fromAdfSections = parseRequirementTable(adfNoTable, { pageId: '888', version: 1 });
  assert.equal(fromAdfSections.length, 1);
  assert.equal(fromAdfSections[0].fields.spotColor, 'Pantone 185C');

  const tableNoId = parseRequirementTable('<table><tr><th>Foo</th><th>Bar</th></tr><tr><td>a</td><td>b</td></tr></table>', { pageId: '777' });
  assert.equal(tableNoId.length, 0);
  assert.ok(Array.isArray(tableNoId.parseWarnings) && /Detected 1 table/.test(tableNoId.parseWarnings[0]));

  // Cross-language bilingual matching (Chinese Jira issue -> English requirement fields)
  const matchRes = detectRequirementMatches(
    { summary: '更新促銷折扣與開賣日期素材', descriptionText: '調整銷售通路顯示' },
    [{ id: 'REQ-C12', title: '12.12 Serum Promo', pack: 'campaign', status: 'active', fields: { discountPct: '25%', launchDate: '2026-12-12', channels: 'Shopee' } }],
  );
  assert.equal(matchRes.suggestedCandidates[0].id, 'REQ-C12');
});

test('v3.5.0 concurrency & scalability: generation-tagged shards, reqhistb bucket batching, single-append ack & dedup fix task', async () => {
  const kvs = createMemoryKvs();
  const store = createStore(kvs);
  // Large payload triggers sharding across gen 1 -> gen 2, plus backward read of legacy shard format
  const big1 = { items: Array.from({ length: 1200 }, (_, i) => ({ id: `REQ-${i}`, payload: 'x'.repeat(200) })) };
  await store.setGateCache('DL', big1);
  const meta1 = await kvs.get('gatecache:DL');
  assert.equal(meta1.__sharded, true);
  assert.equal(meta1.gen, 1);
  assert.equal((await store.getGateCache('DL')).items.length, 1200);

  const big2 = { items: Array.from({ length: 1200 }, (_, i) => ({ id: `REQ-${i}`, payload: 'y'.repeat(200) })) };
  await store.setGateCache('DL', big2);
  const meta2 = await kvs.get('gatecache:DL');
  assert.equal(meta2.gen, 2);
  assert.equal(kvs.map.has('gatecache:DL:v1:shard:0'), false, 'old generation shard cleaned');
  assert.equal((await store.getGateCache('DL')).items[0].payload[0], 'y');

  // reqhistb bucketed reads hit <= 20 bucket keys on warm scan while staying compatible with legacy keys
  await kvs.set('reqhist:DL:REQ-LEGACY', { v: 1, versions: [{ version: 1, hash: 'h', at: '2026-12-01T00:00:00Z' }] });
  const batchMap = new Map([
    ['REQ-NEW1', { v: 1, versions: [{ version: 1, hash: 'h1', at: '2026-12-02T00:00:00Z' }] }],
    ['REQ-NEW2', { v: 1, versions: [{ version: 1, hash: 'h2', at: '2026-12-02T00:00:00Z' }] }],
  ]);
  await store.setReqHistoriesBatch('DL', batchMap);
  assert.ok(kvs.map.has(reqHistBucketKey('DL', reqHistBucketIndex('REQ-NEW1'))));
  const fetched = await store.getReqHistoriesBatch('DL', ['REQ-NEW1', 'REQ-NEW2', 'REQ-LEGACY']);
  assert.equal(fetched.size, 3);

  // Service-level single-append acknowledge + intent-first fix task dedup + listDrift twoPhase
  const clock = makeClock();
  const svcKvs = createMemoryKvs();
  const baseJira = createFakeJira(clock);
  let sawTwoPhase = false;
  let createdCount = 0;
  const jira = {
    ...baseJira,
    async searchProjectIssues(pk, opts = {}) {
      if (opts && opts.twoPhase) sawTwoPhase = true;
      return baseJira.searchProjectIssues(pk, opts);
    },
    async findExistingFixTask(pk, fid) {
      for (const it of baseJira.issues.values()) {
        if (it.labels.includes('drift-ledger-fix') && String(it.descriptionText || '').includes(fid)) {
          return { key: it.key, summary: it.summary };
        }
      }
      return null;
    },
    async createIssue(args) {
      createdCount += 1;
      return baseJira.createIssue(args);
    },
  };
  let ver = 1;
  let price = 100;
  const confluence = {
    async fetchRequirementsFromPage() {
      return [
        {
          id: 'REQ-S1',
          source: 'confluence',
          sourceRef: 'confluence:1',
          title: 'Serum',
          version: ver,
          status: 'active',
          pack: 'campaign',
          updatedAt: clock(),
          updatedBy: 'pm',
          fields: { offerPrice: price },
          acceptance: [],
        },
      ];
    },
  };
  const svc = createService({ kvs: svcKvs, jira, confluence, notion: { isEnabled: () => false }, clock });
  await svc.saveConfig({ projectKey: 'DL', confluencePageIds: ['1'], packs: ['campaign'] });
  const k1 = await baseJira.createIssue({ projectKey: 'DL', summary: 'Promo page' });
  await svc.linkRequirement({ issueKey: k1, requirementId: 'REQ-S1' }, { by: 'u1' });
  await baseJira.transitionToCategory(k1, 'indeterminate');
  ver = 2;
  price = 80;
  const listed = await svc.listDrift({ projectKey: 'DL' });
  assert.equal(sawTwoPhase, true, 'listDrift unscanned preview passes twoPhase: true');
  assert.ok(listed.findings.length >= 1);

  // Acknowledge finding from unscanned trace first in a single appendLedger commit (OPENED + ACKNOWLEDGED chained atomically)
  const ackFid = listed.findings[1] ? listed.findings[1].id : listed.findings[0].id;
  const ledgerBefore = await svc.store.readLedger('DL');
  let appendCalls = 0;
  const origAppend = svc.store.appendLedger;
  svc.store.appendLedger = async (...args) => {
    appendCalls += 1;
    return origAppend(...args);
  };
  const ackRes = await svc.acknowledgeFinding({ projectKey: 'DL', findingId: ackFid, workItemKey: k1, note: 'on it' }, { by: 'u1' });
  assert.equal(ackRes.ok, true);
  assert.equal(appendCalls, 1, 'acknowledgeFinding commits OPENED + ACKNOWLEDGED in one appendLedger call');
  const ledgerAfter = await svc.store.readLedger('DL');
  assert.ok(ledgerAfter.length >= ledgerBefore.length + 2);
  assert.ok(ledgerAfter.some((e) => e.type === 'FINDING_ACKNOWLEDGED'));

  // Seed an existing Jira fix task remotely to verify intent-first deduplication before createIssue
  const fid = listed.findings[0].id;
  const preExisting = await baseJira.createIssue({
    projectKey: 'DL',
    summary: `Fix drift: ${listed.findings[0].title}`,
    labels: ['drift-ledger-fix'],
  });
  baseJira.issues.get(preExisting).descriptionText = `Existing remediation for ${fid}.`;
  createdCount = 0;
  const fixRes = await svc.createFixTask({ projectKey: 'DL', findingId: fid, workItemKey: k1 }, { by: 'u1' });
  assert.equal(fixRes.issueKey, preExisting);
  assert.equal(fixRes.alreadyExisted, true);
  assert.equal(createdCount, 0, 'did not create duplicate Jira issue');
});

test('v3.5.0 frontend helpers & Rovo/MCP complete closure (portfolio-summary & confirmed run-scan)', async (t) => {
  const { FIELD_DISPLAY_LABELS, parseQuantitativeValue, extractWordDiff } = await helpers();
  assert.equal(FIELD_DISPLAY_LABELS.launchDateEnd, 'Launch end date');
  assert.equal(FIELD_DISPLAY_LABELS.revEffectiveDate, 'Revision effective date');
  assert.equal(FIELD_DISPLAY_LABELS.proofFile, 'Approved proof file');
  assert.equal(FIELD_DISPLAY_LABELS.drawingFile, 'Drawing file');
  assert.equal(FIELD_DISPLAY_LABELS.cadFile, 'CAD file');
  assert.equal(FIELD_DISPLAY_LABELS.dielineFile, 'Dieline file');
  assert.equal(FIELD_DISPLAY_LABELS.snapshotCapturedAt, 'Baseline captured at');

  assert.equal(parseQuantitativeValue('+0.05/-0.02mm').value, 0.07);
  assert.equal(parseQuantitativeValue('＋0.05／0mm').value, 0.05);
  const wd = extractWordDiff('Free shipping for VIP only', 'Free shipping excluded for VIP');
  assert.equal(wd.polarityFlip, true);
  assert.ok(Array.isArray(wd.segments) && wd.segments.some((s) => s.type === 'same') && wd.segments.some((s) => s.type === 'added'));

  // Rovo action handlers
  const calls = [];
  const fakeSvc = {
    async previewAcknowledgeFinding(args) {
      calls.push(['previewAck', args]);
      return { ...args, currentStatus: 'open' };
    },
    async acknowledgeFinding(args, meta) {
      calls.push(['ack', args, meta]);
      return { ok: true };
    },
    async getPortfolioSummary(args) {
      calls.push(['portfolio', args]);
      return { projects: [{ projectKey: 'DL', scoreValue: 79, openHigh: 2 }], totalProjects: 1 };
    },
    async previewRunScan(args) {
      calls.push(['previewScan', args]);
      return { ...args, currentOpenTotal: 3 };
    },
    async runScan(args, meta) {
      calls.push(['runScan', args, meta]);
      return { lastScanAt: '2026-12-12T00:00:00Z', score: { value: 79 }, summary: { total: 2 }, warnings: [] };
    },
  };
  actions.setServiceFactory(() => fakeSvc);
  t.after(() => actions.setServiceFactory(null));

  const ackPre = await actions.acknowledgeDrift({ findingId: 'F-0123456789ab', workItemKey: 'DL-4', context: { jira: { projectKey: 'DL' } } });
  assert.equal(ackPre.confirmationRequired, true);
  assert.equal(calls.at(-1)[1].workItemKey, 'DL-4');

  const ps = await actions.portfolioSummary({ limit: 10 });
  assert.equal(ps.totalProjects, 1);

  const scanGate = await actions.runScan({ context: { jira: { projectKey: 'DL' } } });
  assert.equal(scanGate.confirmationRequired, true);
  assert.equal(scanGate.written, false);
  const scanGo = await actions.runScan({ confirmed: true, context: { jira: { projectKey: 'DL' }, accountId: 'acc-9' } });
  assert.equal(scanGo.ok, true);
  assert.equal(scanGo.score.value, 79);
});
