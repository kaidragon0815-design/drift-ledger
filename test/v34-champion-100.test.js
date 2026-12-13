/**
 * Drift Ledger v3.4.0 — ledger verification, UX polish & consistency suite.
 * Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine');
const { valuesEqual, normalizeValue } = require('../src/engine/model');
const { createMemoryKvs, createStore } = require('../src/storage');
const { createService } = require('../src/service');
const actions = require('../src/actions/index');
const {
  recordSiteDeletionAudit,
  verifyDeletionAuditLog,
  computeSnapshotHmac,
  verifySnapshotHmac,
} = require('../src/auditAnchor');

const HELPERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function loadHelpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

function makeFakeJira(overrides = {}) {
  const issues = new Map();
  const links = new Map();
  const driftStatuses = new Map();
  return {
    _issues: issues,
    _links: links,
    _driftStatuses: driftStatuses,
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    canEditIssues: async () => true,
    canCreateIssues: async () => true,
    isJiraAdmin: async () => true,
    getWorkItem: async (k) => issues.get(k) || null,
    getLink: async (k) => links.get(k) || null,
    setLink: async (k, val) => {
      links.set(k, val);
      const cur = issues.get(k) || { key: k, labels: [] };
      issues.set(k, { ...cur, requirementId: val.requirementId, snapshot: val.snapshot });
      return true;
    },
    setDriftStatus: async (k, s) => {
      driftStatuses.set(k, s);
      return true;
    },
    addIssueComment: async () => ({ id: 'c1' }),
    searchProjectIssues: async () => [...issues.values()],
    ...overrides,
  };
}

test('v3.4.0 enterprise audit: deletion HMAC fail-closed, 200-entry archive batching, snapHmac, pre-ack gate, imperial/asym tolerances, currency alias & real-time gate ISO', async () => {
  // 1) Deletion audit timingSafeEqual, stripping fail-closed & 200-entry batch archival (zero 1-entry fragmentation)
  const delKvs = createMemoryKvs();
  const delStore = createStore(delKvs);
  const hmacKey = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
  for (let i = 0; i < 405; i += 1) {
    await recordSiteDeletionAudit(
      delStore,
      {
        projectKey: `P${i % 10}`,
        by: 'admin-1',
        at: `2026-12-11T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
        deletedEntries: i,
        lastSeq: i,
      },
      hmacKey,
    );
  }
  const meta = await delKvs.get('siteaudit:deletions:meta');
  assert.equal(meta.shards, 1, '405 entries must produce 1 batched 200-entry archive shard, not 205 tiny shards');
  assert.equal(meta.archivedCount, 200);
  const allDeleted = await delStore.getSiteDeletions({ includeArchive: true });
  assert.equal(allDeleted.length, 405);
  assert.equal(verifyDeletionAuditLog(allDeleted, hmacKey).verified, true);

  // Strip hmacPrefix on middle entry -> fail-closed
  const strippedDel = allDeleted.map((e, i) => (i === 5 ? { ...e, hmacPrefix: undefined } : e));
  assert.equal(verifyDeletionAuditLog(strippedDel, hmacKey).verified, false);
  assert.match(verifyDeletionAuditLog(strippedDel, hmacKey).reason, /stripped/i);

  // Active hmacKey rejects unsigned entries unless allowUnsignedHmac: true
  const unsignedStore = createStore(createMemoryKvs());
  await recordSiteDeletionAudit(unsignedStore, { projectKey: 'LEGACY', by: 'old', at: '2026-12-01T00:00:00Z' }, null);
  const unsignedLogs = await unsignedStore.getSiteDeletions();
  assert.equal(verifyDeletionAuditLog(unsignedLogs, hmacKey).verified, false);
  assert.equal(verifyDeletionAuditLog(unsignedLogs, hmacKey, { allowUnsignedHmac: true }).verified, true);

  // 2) computeSnapshotHmac / verifySnapshotHmac & hot snapshot tampering fallback
  const snapSample = { a: 1, b: [2, 3] };
  const sig = computeSnapshotHmac(hmacKey, snapSample);
  assert.equal(verifySnapshotHmac(hmacKey, snapSample, sig), true);
  assert.equal(verifySnapshotHmac(hmacKey, { a: 2, b: [2, 3] }, sig), false);

  const snapKvs = createMemoryKvs();
  await snapKvs.setSecret('ledger:hmac-key', hmacKey);
  const snapJira = makeFakeJira();
  const snapReqs = [{ id: 'REQ-S1', title: 'Snap auth', pack: 'campaign', version: 2, status: 'active', fields: { discountPct: 25 } }];
  snapJira._issues.set('SNP-1', {
    key: 'SNP-1',
    summary: 'Promo',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    labels: [],
    requirementId: 'REQ-S1',
    snapshot: { requirementId: 'REQ-S1', requirementVersion: 1, fields: { discountPct: 10 } },
  });
  const svcSnap = createService({ kvs: snapKvs, jira: snapJira, confluence: { fetchRequirementsFromPage: async () => snapReqs } });
  await svcSnap.saveConfig({ projectKey: 'SNP', confluencePageIds: ['1001'], packs: ['campaign'] });
  await svcSnap.runScan({ projectKey: 'SNP' });
  const storedSnap = await snapKvs.get('ledgersnap:SNP');
  assert.ok(storedSnap && storedSnap.snapHmac, 'hot snapshot must carry snapHmac when HMAC key active');

  // Tamper stored activeStates without updating snapHmac -> readLedgerViewFast must fall back to chunk read
  const tamperedSnap = { ...storedSnap, activeStates: [] };
  await snapKvs.set('ledgersnap:SNP', tamperedSnap);
  const chunkReadsAfterTamper = [];
  const spySnapKvs = {
    ...snapKvs,
    get: async (k) => {
      if (/^ledger:SNP($|:)/.test(String(k))) chunkReadsAfterTamper.push(k);
      return snapKvs.get(k);
    },
    set: (...a) => snapKvs.set(...a),
    delete: (...a) => snapKvs.delete(...a),
    getSecret: (...a) => snapKvs.getSecret(...a),
    setSecret: (...a) => snapKvs.setSecret(...a),
    deleteSecret: (...a) => snapKvs.deleteSecret(...a),
  };
  const svcSnapCheck = createService({ kvs: spySnapKvs, jira: snapJira, confluence: { fetchRequirementsFromPage: async () => snapReqs } });
  const ovVerifiedFromChunks = await svcSnapCheck.getOverview({ projectKey: 'SNP' });
  assert.ok(chunkReadsAfterTamper.length > 0, 'tampered snapHmac must reject cache and read verified chunks');
  assert.equal(ovVerifiedFromChunks.findings.length, 1);

  // 3) Rovo acknowledgeDrift pre-validation before confirmation prompt
  actions.setServiceFactory(() => svcSnapCheck);
  try {
    const missingPre = await actions.acknowledgeDrift({ projectKey: 'SNP', findingId: 'F-deadbeefcafe' }, {});
    assert.equal(missingPre.ok, false);
    assert.notEqual(missingPre.confirmationRequired, true);
    const badDatePre = await actions.acknowledgeDrift(
      { projectKey: 'SNP', findingId: ovVerifiedFromChunks.findings[0].id, expiresAt: 'not-a-date' },
      {},
    );
    assert.equal(badDatePre.ok, false);
    const noEditJira = makeFakeJira({ canEditIssues: async () => false });
    actions.setServiceFactory(() => createService({ kvs: snapKvs, jira: noEditJira, confluence: { fetchRequirementsFromPage: async () => snapReqs } }));
    const deniedPre = await actions.acknowledgeDrift(
      { projectKey: 'SNP', findingId: ovVerifiedFromChunks.findings[0].id },
      {},
    );
    assert.equal(deniedPre.ok, false);
  } finally {
    actions.setServiceFactory(null);
  }

  // 4) isFileField checks any array item (not only index 0)
  const dynReq = {
    id: 'ECO-DYN',
    title: 'Dynamic asset',
    pack: 'mold-eco',
    version: 1,
    status: 'active',
    fields: { cadFile: ['(TBD)', 'housing.igs'] },
  };
  const dynMissing = {
    key: 'SNP-2',
    summary: 'Missing igs',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    requirementId: 'ECO-DYN',
    snapshot: { requirementId: 'ECO-DYN', requirementVersion: 1, fields: { cadFile: ['(TBD)', 'housing.igs'] } },
    attachments: [{ filename: 'notes.txt', size: 100 }],
  };
  const dynRes = engine.scan({ requirements: [dynReq], workItems: [dynMissing], packs: ['core', 'mold-eco'] }).findings;
  assert.ok(dynRes.some((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence.some((e) => e.field === 'cadFile' && /housing\.igs/.test(String(e.expected)))));

  // 5) Imperial & asymmetric tolerances in model.js
  assert.equal(valuesEqual('±2 mil', '±50.8 μm'), true);
  assert.equal(valuesEqual('1 in', '25.4 mm'), true);
  assert.equal(valuesEqual('+0.05/-0.02 mm', '+50 / -20 μm'), true);
  assert.equal(normalizeValue('+0.05mm/-0.02mm'), '+0.05/-0.02mm');
  assert.equal(valuesEqual('+0.05/-0.02 mm', '+0.05/-0.03 mm'), false);

  // 6) Currency symbol alias normalization & imperial unit in helpers.jsx
  const h = await loadHelpers();
  const twdExp = h.estimateReworkExposure({ evidence: [{ field: 'budget', actual: 'NT$ 1,000', expected: 'TWD 1,200' }] });
  assert.doesNotMatch(twdExp, /currency changed/i);
  assert.match(twdExp, /\+20\.0%/);
  const usdExp = h.estimateReworkExposure({ evidence: [{ field: 'budget', actual: 'US$ 100', expected: 'USD 125' }] });
  assert.match(usdExp, /\+25\.0%/);
  const crossExp = h.estimateReworkExposure({ evidence: [{ field: 'budget', actual: 'US$ 100', expected: 'TWD 3200' }] });
  assert.match(crossExp, /currency changed/i);
  const milExp = h.estimateReworkExposure({ evidence: [{ field: 'tolerance', actual: '2 mil', expected: '4 mil' }] });
  assert.match(milExp, /\+100\.0%/);

  // 7) Real-time expiry ISO fields in drift-ledger.status + manifest workflowValidator expression
  const fidSnap = ovVerifiedFromChunks.findings[0].id;
  await svcSnap.acknowledgeFinding({ projectKey: 'SNP', findingId: fidSnap, expiresAt: '2026-12-30' }, { by: 'lead' });
  const gateProp = snapJira._driftStatuses.get('SNP-1');
  assert.equal(gateProp.status, 'ready');
  assert.equal(gateProp.earliestHighAckExpiresAtIso, '2026-12-30T00:00:00.000Z');
  assert.equal(gateProp.earliestStrictAckExpiresAtIso, '2026-12-30T00:00:00.000Z');
  const manifestText = fs.readFileSync(path.join(__dirname, '..', 'manifest.yml'), 'utf8');
  assert.match(manifestText, /earliestHighAckExpiresAtIso > new Date\(\)\.toISOString\(\)/);
  assert.match(manifestText, /earliestStrictAckExpiresAtIso > new Date\(\)\.toISOString\(\)/);

  // 8) bulkRebaselineFindings & batchAutoLink isolate per-issue failure & return failedKeys
  const failJira = makeFakeJira({
    setLink: async (k, v) => {
      if (k === 'BULK-2') throw new Error('Jira permission denied on BULK-2');
      failJira._links.set(k, v);
      const cur = failJira._issues.get(k);
      if (cur) failJira._issues.set(k, { ...cur, requirementId: v.requirementId, snapshot: v.snapshot });
      return true;
    },
  });
  const failReqs = [{ id: 'REQ-F1', title: 'Bulk spec', pack: 'campaign', version: 2, status: 'active', fields: { discountPct: 40 } }];
  failJira._issues.set('BULK-1', {
    key: 'BULK-1',
    summary: 'Item 1',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    labels: [],
    requirementId: 'REQ-F1',
    snapshot: { requirementId: 'REQ-F1', requirementVersion: 1, fields: { discountPct: 10 } },
  });
  failJira._issues.set('BULK-2', {
    key: 'BULK-2',
    summary: 'Item 2',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    labels: [],
    requirementId: 'REQ-F1',
    snapshot: { requirementId: 'REQ-F1', requirementVersion: 1, fields: { discountPct: 10 } },
  });
  const failSvc = createService({ kvs: createMemoryKvs(), jira: failJira, confluence: { fetchRequirementsFromPage: async () => failReqs } });
  await failSvc.saveConfig({ projectKey: 'BULK', confluencePageIds: ['9001'], packs: ['campaign'] });
  const failScan = await failSvc.runScan({ projectKey: 'BULK' });
  const bulkIds = failScan.findings.map((f) => f.id);
  const bulkRes = await failSvc.bulkRebaselineFindings({ projectKey: 'BULK', findingIds: bulkIds }, { by: 'lead' });
  assert.equal(bulkRes.count, 1);
  assert.deepEqual(bulkRes.updatedWorkItems, ['BULK-1']);
  assert.equal(bulkRes.failedKeys.length, 1);
  assert.equal(bulkRes.failedKeys[0].key, 'BULK-2');
});
