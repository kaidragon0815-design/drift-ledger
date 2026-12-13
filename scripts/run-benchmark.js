// Drift Ledger — zero-dependency self-audit & deterministic scale benchmark runner. Created 2026-12-06.
// Usage: node scripts/run-benchmark.js
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const timing = require('../src/timing');
timing.setTimingSink(() => {});

const engine = require('../src/engine');
const { buildDemoDataset } = require('../src/demo/loader');
const { verifyBundleObject } = require('./verify-bundle');
const { verifyRovoAndMcp } = require('./verify-rovo-actions');

function runBenchmark() {
  const root = path.join(__dirname, '..');

  // 1. Scale throughput: 100 requirements x 200 work items across all 4 industry packs
  const packs = ['campaign', 'mold-eco', 'print-proof', 'insurance'];
  const requirements = [];
  const items = [];
  for (let i = 0; i < 100; i += 1) {
    const reqId = `REQ-${String(i + 1).padStart(3, '0')}`;
    const pack = packs[i % packs.length];
    requirements.push({
      id: reqId,
      source: 'notion',
      title: `Spec ${reqId}`,
      version: 2,
      status: 'active',
      pack,
      fields: {
        discountPct: '25%',
        offerPrice: 'TWD 1200',
        tolerance: '±0.05 mm',
        approvedProofVersion: 'v4',
        termsVersion: '2026-Q4',
      },
      acceptance: ['Must match latest brief terms'],
    });
  }
  const cleanItems = [];
  const driftedItems = [];
  for (let j = 0; j < 200; j += 1) {
    const reqId = `REQ-${String((j % 100) + 1).padStart(3, '0')}`;
    const drifted = (Math.floor(j / 4) + j) % 2 === 0;
    const item = {
      key: `DL-${j + 1}`,
      summary: `Work item ${j + 1}`,
      status: 'In Progress',
      statusCategory: 'indeterminate',
      requirementId: reqId,
      snapshot: {
        requirementVersion: drifted ? 1 : 2,
        capturedAt: '2026-12-01T00:00:00Z',
        acceptance: ['Must match latest brief terms'],
        fields: drifted
          ? { discountPct: '20%', offerPrice: '1280', tolerance: '±0.10 mm', approvedProofVersion: 'v3', termsVersion: '2026-Q3' }
          : { discountPct: '25%', offerPrice: 'TWD 1,200', tolerance: '±50 um', approvedProofVersion: 'v4', termsVersion: '2026-Q4' },
      },
    };
    items.push(item);
    if (drifted) driftedItems.push(item);
    else cleanItems.push(item);
  }

  const t0 = performance.now();
  const scanRes = engine.scan({ requirements, workItems: items, packs, now: '2026-12-12T00:00:00Z' });
  const engineMs = Math.round((performance.now() - t0) * 100) / 100;

  // Verify 0 cosmetic false positives on equivalent items and detection across all 4 packs
  const equivRes = engine.scan({ requirements, workItems: cleanItems, packs, now: '2026-12-12T00:00:00Z' });
  const zeroFalsePositives = equivRes.findings.length === 0;
  const detectedPacks = new Set(scanRes.findings.map((f) => f && f.pack).filter(Boolean));
  const allFourPacksDetected = packs.every((p) => detectedPacks.has(p));

  // Rule coverage: deterministic demo dataset (phase 2, all scenarios) + one dangling link exercises all 11 rules
  const ALL_RULES = [
    'REQ_CHANGED_AFTER_START',
    'KEY_FIELD_MISMATCH',
    'DONE_BUT_DEPRECATED',
    'ORPHAN_WORK_ITEM',
    'UNCOVERED_REQUIREMENT',
    'ACCEPTANCE_CHANGED',
    'DANGLING_LINK',
    'CAMPAIGN_CREATIVE_STALE',
    'SUPERSEDED_REVISION',
    'UNAPPROVED_PROOF_IN_PRODUCTION',
    'TERMS_NOT_EFFECTIVE',
  ];
  const demo = buildDemoDataset({ scenario: 'all', phase: 2 });
  const danglingItem = {
    key: 'DEMO-999',
    summary: 'Linked to a requirement that no source returns any more',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    requirementId: 'REQ-GONE-1',
    snapshot: { requirementVersion: 1, capturedAt: '2026-12-01T00:00:00Z', fields: {} },
  };
  const coverageRes = engine.scan({ ...demo, workItems: [...demo.workItems, danglingItem], now: '2026-12-06T01:00:00.000Z' });
  const rulesCovered = ALL_RULES.filter((r) => (coverageRes.summary.byRule[r] || 0) >= 1);
  const allElevenRulesCovered = rulesCovered.length === ALL_RULES.length;

  // 2. Cryptographic dual-digest + HMAC ledger applyScan + offline tamper + Merkle + CT consistency test (200 findings)
  const hmacKey = '0123456789abcdef'.repeat(4);
  const sampleFindings = scanRes.findings.slice(0, 200);
  const t1 = performance.now();
  const entries = engine.applyScan([], sampleFindings, { now: '2026-12-12T00:00:00Z', by: 'bench', hmacKey });
  const ledgerMs = Math.round((performance.now() - t1) * 100) / 100;
  const headHash = entries.length ? entries[entries.length - 1].hash : null;
  const merkleRoot = engine.computeMerkleRoot(entries);
  const merkleProof = entries.length ? engine.buildMerkleProof(entries, entries[0].seq) : null;
  const merkleProofVerified = Boolean(
    merkleRoot &&
      merkleProof &&
      engine.verifyMerkleProof(merkleProof, merkleRoot) &&
      !engine.verifyMerkleProof({ ...merkleProof, leafHash: '0'.repeat(64) }, merkleRoot),
  );
  const checkpointIdx = Math.min(100, entries.length) - 1;
  const checkpoint = checkpointIdx >= 0 ? { seq: entries[checkpointIdx].seq, headHash: entries[checkpointIdx].hash } : null;
  const consistencyOk = checkpoint ? engine.verifyConsistencyPrefix(entries, checkpoint) : { consistent: false };
  const rollbackCheck =
    checkpoint && checkpointIdx > 10
      ? engine.verifyConsistencyPrefix(entries.slice(0, 10), checkpoint)
      : { consistent: true };
  const cleanVerify = verifyBundleObject({ projectKey: 'BENCH', summary: { headHash, merkleRoot }, entries }, { hmacKey, ...(checkpoint ? { prevSeq: checkpoint.seq, prevHead: checkpoint.headHash } : {}) });
  const tamperedEntries = entries.map((e, idx) => (idx === 0 ? { ...e, finding: { ...e.finding, title: 'tampered' } } : e));
  const forkRecomputed = engine.attachHashChain(
    tamperedEntries.map((e) => {
      const c = { ...e };
      delete c.prevHash;
      delete c.hash;
      delete c.hmac;
      return c;
    }),
    [],
    { hmacKey },
  );
  const forkCheck = checkpoint ? engine.verifyConsistencyPrefix(forkRecomputed, checkpoint) : { consistent: true };
  const tamperVerify = verifyBundleObject({ projectKey: 'BENCH', summary: { headHash, merkleRoot }, entries: tamperedEntries }, { hmacKey });

  // 2b. T7 Perturbation Robustness benchmark: 8 semantically equivalent format perturbations must yield 100% identical finding IDs & severities
  const basePerturbReqs = [
    {
      id: 'REQ-P1',
      source: 'notion',
      title: '12.12 Campaign',
      version: 2,
      status: 'active',
      pack: 'campaign',
      fields: { discountPct: '25%', offerPrice: 'TWD 1,200', launchDate: '2026-12-12', skuList: ['SKU-A', 'SKU-B'] },
      acceptance: ['Hero shows 25% off'],
    },
    {
      id: 'REQ-P2',
      source: 'confluence',
      title: 'Mold Tolerance Spec',
      version: 3,
      status: 'active',
      pack: 'mold-eco',
      fields: { tolerance: '±0.05 mm', revEffectiveDate: '2026-12-12' },
      acceptance: ['CNC cavity within 0.05 mm'],
    },
  ];
  const basePerturbItems = [
    {
      key: 'DL-901',
      summary: 'Hero banner',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      requirementId: 'REQ-P1',
      snapshot: {
        requirementVersion: 1,
        capturedAt: '2026-12-01T00:00:00Z',
        fields: { discountPct: '20%', offerPrice: 'TWD 1280', launchDate: '2026-12-12', skuList: ['SKU-A', 'SKU-B'] },
        acceptance: ['Hero shows 20% off'],
      },
    },
    {
      key: 'DL-902',
      summary: 'Tooling cavity',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      requirementId: 'REQ-P2',
      snapshot: {
        requirementVersion: 2,
        capturedAt: '2026-12-01T00:00:00Z',
        fields: { tolerance: '±0.10 mm', revEffectiveDate: '2026-12-01' },
        acceptance: ['CNC cavity within 0.05 mm'],
      },
    },
  ];
  const perturbSig = (res) => res.findings.map((f) => `${f.id}|${f.ruleId}|${f.severity}`).sort().join(';;');
  const baseSig = perturbSig(engine.scan({ requirements: basePerturbReqs, workItems: basePerturbItems, packs: ['campaign', 'mold-eco'], now: '2026-12-12T00:00:00Z' }));
  const cloneData = (r, w) => ({ reqs: JSON.parse(JSON.stringify(r)), items: JSON.parse(JSON.stringify(w)) });
  const variants = [
    () => {
      const { reqs, items } = cloneData(basePerturbReqs, basePerturbItems);
      reqs[0].fields.discountPct = '２５％';
      items[0].snapshot.fields.discountPct = '２０％';
      return { reqs, items };
    },
    () => {
      const { reqs, items } = cloneData(basePerturbReqs, basePerturbItems);
      reqs[0].fields.discountPct = '  25 % \n';
      items[0].snapshot.fields.offerPrice = '  TWD 1,280.00  ';
      return { reqs, items };
    },
    () => {
      const { reqs, items } = cloneData(basePerturbReqs, basePerturbItems);
      reqs[1].fields.tolerance = '±50 μm';
      items[1].snapshot.fields.tolerance = '+0.10mm / -0.10mm';
      return { reqs, items };
    },
    () => {
      const { reqs, items } = cloneData(basePerturbReqs, basePerturbItems);
      reqs[0].fields.offerPrice = 'NT$ 1200.00';
      items[0].snapshot.fields.offerPrice = '1280 TWD';
      return { reqs, items };
    },
    () => {
      const { reqs, items } = cloneData(basePerturbReqs, basePerturbItems);
      reqs[0].fields.launchDate = '2026/12/12';
      items[0].snapshot.fields.launchDate = '2026-12-12T00:00:00.000Z';
      return { reqs, items };
    },
    () => {
      const { reqs, items } = cloneData(basePerturbReqs, basePerturbItems);
      reqs[0].fields.skuList = ['SKU-B', 'SKU-A'];
      items[0].snapshot.fields.skuList = ['SKU-B', 'SKU-A'];
      return { reqs, items };
    },
    () => {
      const { reqs, items } = cloneData(basePerturbReqs, basePerturbItems);
      return { reqs: reqs.reverse(), items: items.reverse() };
    },
    () => {
      const { reqs, items } = cloneData(basePerturbReqs, basePerturbItems);
      reqs[1].fields.tolerance = '+50 um / -50 μm';
      reqs[0].fields.offerPrice = 'nt$   1,200';
      return { reqs, items };
    },
  ];
  let exactInvariantMatches = 0;
  for (const buildVariant of variants) {
    const { reqs, items: vItems } = buildVariant();
    const vRes = engine.scan({ requirements: reqs, workItems: vItems, packs: ['campaign', 'mold-eco'], now: '2026-12-12T00:00:00Z' });
    if (perturbSig(vRes) === baseSig) exactInvariantMatches += 1;
  }
  const invariantMatchRate = Math.round((exactInvariantMatches / variants.length) * 1000) / 1000;

  // 3. Security & UI Kit structural invariants
  const engineFiles = fs.readdirSync(path.join(root, 'src', 'engine')).filter((f) => f.endsWith('.js'));
  const forgeImportsInEngine = engineFiles.filter((f) => /@forge\//.test(fs.readFileSync(path.join(root, 'src', 'engine', f), 'utf8')));
  const feDir = path.join(root, 'src', 'frontend');
  const feFiles = fs.readdirSync(feDir).filter((f) => f.endsWith('.jsx'));
  let inlineStyleCount = 0;
  for (const f of feFiles) {
    const matches = fs.readFileSync(path.join(feDir, f), 'utf8').match(/style=/g);
    if (matches) inlineStyleCount += matches.length;
  }
  const projectPageLines = fs.readFileSync(path.join(feDir, 'projectPage.jsx'), 'utf8').split('\n').length;
  const manifestText = fs.readFileSync(path.join(root, 'manifest.yml'), 'utf8');
  const scopesCount = (manifestText.match(/^\s+- (read|write|storage):/gm) || []).length;
  const egressCount = (manifestText.match(/https:\/\/api\.notion\.com/g) || []).length;

  return verifyRovoAndMcp().then((rovo) => {
    const ok =
      engineMs < 500 &&
      scanRes.findings.length > 0 &&
      zeroFalsePositives &&
      allFourPacksDetected &&
      allElevenRulesCovered &&
      cleanVerify.ok === true &&
      tamperVerify.ok === false &&
      merkleProofVerified === true &&
      consistencyOk.consistent === true &&
      rollbackCheck.consistent === false &&
      forkCheck.consistent === false &&
      invariantMatchRate === 1 &&
      rovo.ok === true &&
      rovo.confirmationTicketSecurityVerified === true &&
      forgeImportsInEngine.length === 0 &&
      inlineStyleCount === 0 &&
      projectPageLines < 1700 &&
      scopesCount === 4 &&
      egressCount >= 1;

    return {
      ok,
      scaleBenchmark: {
        requirements: requirements.length,
        workItems: items.length,
        packs: packs.length,
        findingsGenerated: scanRes.findings.length,
        zeroFalsePositives,
        allFourPacksDetected,
        engineMs,
      },
      perturbationRobustness: {
        variantsTested: variants.length,
        exactInvariantMatches,
        invariantMatchRate,
      },
      ruleCoverage: {
        rulesExpected: ALL_RULES.length,
        rulesCovered: rulesCovered.length,
        allElevenRulesCovered,
      },
      ledgerSecurity: {
        entriesSealed: entries.length,
        ledgerMs,
        bundleVerified: cleanVerify.ok,
        tamperDetected: !tamperVerify.ok,
        merkleRootComputed: Boolean(merkleRoot),
        merkleProofVerified,
        consistencyVerified: consistencyOk.consistent === true,
        rollbackDetected: rollbackCheck.reason === 'LEDGER_ROLLBACK_DETECTED',
        forkRewriteDetected: forkCheck.reason === 'LEDGER_FORK_OR_REWRITE_DETECTED',
      },
      rovoAndMcp: {
        ok: rovo.ok,
        manifestActionSchemasVerified: rovo.manifestActionSchemasVerified,
        rovoActionsVerified: rovo.rovoActionsVerified.length,
        mcpToolsVerified: rovo.mcpToolsVerified.length,
        stringConfirmForgeryBlockedCount: rovo.stringConfirmForgeryBlockedCount,
        confirmationTicketSecurityVerified: rovo.confirmationTicketSecurityVerified,
        untrustedDataIsolationVerified: rovo.untrustedDataIsolationVerified,
        promptInjectionBlocked: rovo.promptInjectionBlocked,
      },
      invariants: {
        forgeImportsInEngine: forgeImportsInEngine.length,
        zeroLlmCalls: !/@forge\/llm/.test(manifestText),
        inlineStyleCount,
        projectPageLines,
        scopesCount,
        readOnlyNotionEgress: egressCount,
      },
    };
  });
}

if (require.main === module) {
  runBenchmark()
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }, null, 2));
      process.exit(1);
    });
}

module.exports = { runBenchmark };
