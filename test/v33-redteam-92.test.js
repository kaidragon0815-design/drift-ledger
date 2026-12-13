/**
 * Drift Ledger v3.3.0 — Red-Team 92+ & Enterprise Champion comprehensive regression suite.
 * Created 2026-12-06.
 * Covers tamper-evident dual-digest/HMAC ledger, Jira checkpoints, offline CLI verifier,
 * CAS concurrency retries, resetDemo/clearProjectData protections, replay expiry,
 * 0-attachment & strict filename matching, metric unit equivalence (mm/um), Confluence 2-col KV,
 * CJK lifecycle words, two-phase JQL & jiraTruncated R5 guard, Delta Ship Gate >100 items,
 * O(1) incremental updates + closed-loop Fix-task Done rebaseline, reqcache sharding,
 * smart matching/batch auto-link/bulk actions, RBAC, Rovo acknowledge-drift, and frontend helpers.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine');
const { verifyBundleObject } = require('../scripts/verify-bundle');
const {
  ensureSiteHmacKey,
  readSiteHmacKey,
  writeJiraCheckpoint,
  buildOfflineAuditBundle,
  getSiteDeletionAudit,
} = require('../src/auditAnchor');
const { createMemoryKvs, createStore } = require('../src/storage');
const { createService } = require('../src/service');
const { detectRequirementMatches } = require('../src/services/matching');
const { parseRequirementTable } = require('../src/adapters/confluence');
const { rowsToRequirements } = require('../src/adapters/text');
const { createJiraClient } = require('../src/adapters/jira');
const actions = require('../src/actions/index');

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
  const comments = [];
  const base = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    canEditIssues: async () => true,
    canCreateIssues: async () => true,
    canDeleteIssues: async () => true,
    isJiraAdmin: async () => true,
    getMyself: async () => ({ accountId: 'acc-pm-1', displayName: 'Alex Chen' }),
    searchProjectIssues: async () => [...issues.values()],
    getWorkItem: async (key) => issues.get(key) || null,
    getLink: async (key) => links.get(key) || null,
    setLink: async (key, snap) => {
      links.set(key, snap);
      if (issues.has(key)) issues.set(key, { ...issues.get(key), requirementId: snap?.requirementId || null, snapshot: snap?.snapshot || null });
      return true;
    },
    deleteLink: async (key) => {
      links.delete(key);
      if (issues.has(key)) issues.set(key, { ...issues.get(key), requirementId: null, snapshot: null });
      return true;
    },
    deleteLinkProperty: async (key) => {
      links.delete(key);
      if (issues.has(key)) issues.set(key, { ...issues.get(key), requirementId: null, snapshot: null });
      return true;
    },
    setDriftStatus: async (key, st) => {
      driftStatuses.set(key, st);
      return true;
    },
    updateLabels: async (key, labels) => {
      if (issues.has(key)) issues.set(key, { ...issues.get(key), labels });
      return true;
    },
    syncDriftLabels: async (key, { add = [], remove = [] } = {}) => {
      if (!issues.has(key)) return false;
      const item = issues.get(key);
      const next = new Set(Array.isArray(item.labels) ? item.labels : []);
      for (const l of add) next.add(l);
      for (const l of remove) next.delete(l);
      issues.set(key, { ...item, labels: [...next] });
      return true;
    },
    addIssueComment: async (issueKey, body) => {
      comments.push({ issueKey, body });
      return true;
    },
    createIssue: async ({ projectKey, summary, labels = [], issueType = 'Task', assigneeAccountId = null }) => {
      const key = `${projectKey}-${issues.size + 101}`;
      issues.set(key, {
        key,
        summary,
        labels,
        issueType,
        assigneeAccountId,
        status: 'To Do',
        statusCategory: 'new',
        statusChangedAt: '2026-12-11T00:00:00Z',
        requirementId: null,
      });
      return key;
    },
    linkIssues: async () => true,
    deleteIssue: async (key) => (issues.delete(key) ? 'deleted' : 'missing'),
    _issues: issues,
    _links: links,
    _driftStatuses: driftStatuses,
    _comments: comments,
  };
  return Object.assign(base, overrides);
}

test('v3.3 tamper-evident ledger: storedDigest catches truncated tampering, partial_legacy fail-closed, HMAC, checkpoint & CLI bundle verifier', async () => {
  const kvs = createMemoryKvs();
  const store = createStore(kvs);
  assert.equal(await readSiteHmacKey(store), null);
  const hmacKey = await ensureSiteHmacKey(store);
  assert.equal(typeof hmacKey, 'string');
  assert.equal(hmacKey.length, 64);

  const hugeFinding = {
    id: 'F-TRUNC-1',
    ruleId: 'KEY_FIELD_MISMATCH',
    pack: 'core',
    severity: 'high',
    requirementId: 'REQ-01',
    workItemKey: 'DL-1',
    title: 'Long specification divergence '.repeat(30),
    evidence: [{ field: 'claimCopy', expected: 'X'.repeat(650), actual: 'Y'.repeat(650) }],
  };
  const entries = engine.applyScan([], [hugeFinding], { now: '2026-12-11T01:00:00Z', by: 'alice', hmacKey });
  const stored = await store.appendLedger('DL', entries, [], { hmacKey });
  assert.equal(stored[0].truncated, true);
  assert.ok(stored[0].storedDigest);
  assert.ok(stored[0].hmac);

  const okVerify = engine.verifyLedgerIntegrity(stored, { hmacKey });
  assert.equal(okVerify.verified, true);
  assert.equal(okVerify.status, 'verified');
  assert.equal(okVerify.hmacVerifiedCount, stored.length);

  // Tamper finding.title on truncated entry without updating storedDigest -> must fail!
  const tamperedTruncated = stored.map((e, i) =>
    i === 0 ? { ...e, finding: { ...e.finding, title: 'Tampered title' } } : e,
  );
  const badTrunc = engine.verifyLedgerIntegrity(tamperedTruncated, { hmacKey });
  assert.equal(badTrunc.verified, false);
  assert.equal(badTrunc.status, 'tampered');
  assert.match(badTrunc.reason, /Stored digest mismatch|Hash mismatch/);

  // Wrong HMAC key fails verification cleanly
  const wrongHmac = engine.verifyLedgerIntegrity(stored, { hmacKey: '0'.repeat(64) });
  assert.equal(wrongHmac.verified, false);
  assert.equal(wrongHmac.status, 'tampered');
  assert.match(wrongHmac.reason, /HMAC verification failed/);

  // Legacy unhashed prefix + hashed tail -> verified: false, chainIntact: true, status: 'partial_legacy'
  const legacyPrefix = [{ seq: 1, at: '2026-12-01T00:00:00Z', type: 'SCAN', openedCount: 0, resolvedCount: 0, totalActive: 0 }];
  const hashedTail = engine.attachHashChain([{ seq: 2, at: '2026-12-11T00:00:00Z', type: 'SCAN', openedCount: 0, resolvedCount: 0, totalActive: 0 }], [], { hmacKey });
  const mixedRes = engine.verifyLedgerIntegrity([...legacyPrefix, ...hashedTail], { hmacKey });
  assert.equal(mixedRes.verified, false);
  assert.equal(mixedRes.chainIntact, true);
  assert.equal(mixedRes.status, 'partial_legacy');

  // Offline bundle + scripts/verify-bundle.js verifyBundleObject
  const bundle = buildOfflineAuditBundle({
    projectKey: 'DL',
    entries: stored,
    integrity: okVerify,
    checkpointIssueKey: 'DL-999',
  });
  assert.equal(verifyBundleObject(bundle).ok, true);
  const tamperedBundle = { ...bundle, entries: tamperedTruncated };
  assert.equal(verifyBundleObject(tamperedBundle).ok, false);

  // Jira comment checkpoint
  const jira = makeFakeJira();
  const cp = await writeJiraCheckpoint({
    jira,
    issueKey: 'DL-999',
    projectKey: 'DL',
    seq: stored[0].seq,
    totalEntries: stored.length,
    headHash: stored[0].hash,
    hmac: stored[0].hmac,
    by: 'alice',
    at: '2026-12-11T01:00:00Z',
  });
  assert.equal(cp.written, true);
  assert.equal(jira._comments.length, 1);
  assert.match(jira._comments[0].body, /\[DRIFT-LEDGER-CHECKPOINT v1\] project=DL/);
});

test('v3.3 appendLedger optimistic CAS concurrency retry never drops concurrent writes', async () => {
  const kvs = createMemoryKvs();
  const origGet = kvs.get.bind(kvs);
  const origSet = kvs.set.bind(kvs);
  let headGetCount = 0;
  // Inject a concurrent writer bumping ledgerhead:DL between writer A's initial read and CAS head re-check
  kvs.get = async (k) => {
    if (k === 'ledgerhead:DL') {
      headGetCount += 1;
      if (headGetCount === 2) {
        await origSet('ledger:DL', [{ seq: 1, at: '2026-12-11T00:00:00Z', type: 'SCAN', openedCount: 0, resolvedCount: 0, totalActive: 0 }]);
        await origSet('ledgermeta:DL', { chunks: 1 });
        await origSet('ledgerhead:DL', { lastSeq: 1, lastHash: null });
        return { lastSeq: 1, lastHash: null };
      }
    }
    return origGet(k);
  };
  const store = createStore(kvs);
  const newEntry = engine.attachHashChain(
    [{ seq: 1, at: '2026-12-11T00:01:00Z', type: 'SCAN', openedCount: 0, resolvedCount: 0, totalActive: 0 }],
    [],
  );
  const result = await store.appendLedger('DL', newEntry, []);
  assert.equal(result.length, 2, 'CAS retry reads concurrent entry seq=1 and appends rebased seq=2');
  assert.ok(result.some((e) => e.seq === 1), 'concurrent entry seq=1 preserved');
  assert.ok(result.some((e) => e.seq === 2), 'new entry re-chained as seq=2 cleanly');
  const full = await store.readLedger('DL', { fresh: true });
  assert.equal(full.length, 2);
});

test('v3.3 data safety & expiry: resetDemo blocks production-ledger wipe, clearProjectData requires DELETE <PK> + logs deletion, replay expires live', async () => {
  const kvs = createMemoryKvs();
  const jira = makeFakeJira();
  const svc = createService({
    kvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => [] },
    clock: () => '2026-12-11T10:00:00.000Z',
  });

  // 1) Replay expiry evaluates live against `now`
  const f = {
    id: 'F-EXP-1',
    ruleId: 'KEY_FIELD_MISMATCH',
    pack: 'core',
    severity: 'high',
    requirementId: 'REQ-1',
    workItemKey: 'DL-1',
    title: 'Discount drifted',
    evidence: [{ field: 'discountPct', expected: 25, actual: 20 }],
  };
  const opened = engine.applyScan([], [f], { now: '2026-12-10T00:00:00Z', by: 'pm' });
  const acked = engine.acknowledge(opened, 'F-EXP-1', { by: 'pm', note: 'waive today', now: '2026-12-10T01:00:00Z', expiresAt: '2026-12-11T00:00:00Z' });
  const allEntries = [...opened, ...acked];
  assert.equal(engine.replay(allEntries, { now: '2026-12-10T12:00:00Z' }).get('F-EXP-1').status, 'acknowledged');
  const expiredState = engine.replay(allEntries, { now: '2026-12-11T01:00:00Z' }).get('F-EXP-1');
  assert.equal(expiredState.status, 'open');
  assert.equal(expiredState.expiredAcknowledgement, true);

  // 2) resetDemo preserves non-demo production ledgers & enforces canAdministerProject before wiping project KVS
  await createStore(kvs).appendLedger('DL', [
    {
      seq: 1,
      at: '2026-12-10T00:00:00Z',
      type: 'FINDING_OPENED',
      findingId: 'F-PROD-1',
      finding: { id: 'F-PROD-1', workItemKey: 'DL-900', requirementId: 'REQ-900', severity: 'high', title: 'Prod drift' },
    },
  ], []);
  jira._issues.set('DL-1', { key: 'DL-1', summary: 'Demo item', labels: ['drift-ledger-demo'] });
  await kvs.set('demo:DL', { items: { 'demo-1': 'DL-1' } });
  const resetProdRes = await svc.resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(resetProdRes.ok, true);
  assert.equal(resetProdRes.ledgerPreserved, true);
  assert.equal((await createStore(kvs).readLedger('DL', { fresh: true })).length, 1, 'production ledger preserved');

  // Non-admin user deleting demo issues also cannot wipe full project KVS
  await kvs.set('ledger:DL:0', [{ seq: 1, at: '2026-12-10T00:00:00Z', type: 'SCAN', openedCount: 0, resolvedCount: 0, totalActive: 0 }]);
  jira._issues.set('DL-1', { key: 'DL-1', summary: 'Demo item', labels: ['drift-ledger-demo'] });
  await kvs.set('demo:DL', { items: { 'demo-1': 'DL-1' } });
  const nonAdminJira = makeFakeJira({ canAdministerProject: async () => false, deleteIssue: async (k) => (jira._issues.delete(k) ? 'deleted' : 'missing') });
  const nonAdminSvc = createService({ kvs, jira: nonAdminJira, confluence: { fetchRequirementsFromPage: async () => [] } });
  const nonAdminReset = await nonAdminSvc.resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(nonAdminReset.ledgerPreserved, true);

  // 3) clearProjectData rejects 'DELETE ALL', accepts 'DELETE DL', and records immutable siteaudit:deletions
  await assert.rejects(
    () => svc.clearProjectData({ projectKey: 'DL', confirm: 'DELETE ALL' }),
    /DELETE DL/,
  );

  const rOk = await svc.clearProjectData({ projectKey: 'DL', confirm: 'DELETE DL' }, { by: 'sec-admin' });
  assert.equal(rOk.ok, true);
  const deletions = await getSiteDeletionAudit(createStore(kvs));
  assert.equal(deletions.length, 1);
  assert.equal(deletions[0].projectKey, 'DL');
  assert.equal(deletions[0].by, 'sec-admin');
});

test('v3.3 deterministic rules & adapters: 0-attachment, strict filename, dynamic creativeFile, mm/um equivalence, invalid revEffectiveDate, Confluence 2-col KV & CJK', async () => {
  // 1) Attachment rules: 0 attachments on done/indeterminate -> HIGH mismatch; 'new' exempt; 'v10' != 'v1', 0-byte & 'draft' rejected; creativeFile dynamic field
  const proofReq = {
    id: 'REQ-P1',
    title: 'Proof spec',
    pack: 'print-proof',
    version: 1,
    status: 'active',
    fields: { approvedProofVersion: 'v4', proofFile: 'poster-v1.pdf' },
  };
  const noAttWork = {
    key: 'DL-10',
    summary: 'Print poster',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    requirementId: 'REQ-P1',
    snapshot: { requirementId: 'REQ-P1', requirementVersion: 1, fields: { approvedProofVersion: 'v4', proofFile: 'poster-v1.pdf' } },
    attachments: [],
  };
  const fNoAtt = engine.scan({ requirements: [proofReq], workItems: [noAttWork], packs: ['core', 'print-proof'] }).findings;
  assert.ok(fNoAtt.some((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.severity === 'high' && f.evidence.some((e) => e.field === 'proofFile' && /No attachment/i.test(String(e.actual)))));

  const newStatusExempt = { ...noAttWork, key: 'DL-11', status: 'To Do', statusCategory: 'new' };
  const fNew = engine.scan({ requirements: [proofReq], workItems: [newStatusExempt], packs: ['core', 'print-proof'] }).findings;
  assert.ok(!fNew.some((f) => f.ruleId === 'KEY_FIELD_MISMATCH'));

  // 'poster-v10.pdf' must NOT falsely satisfy 'poster-v1.pdf', and 0-byte / draft files must be rejected
  const falsePrefixWork = {
    ...noAttWork,
    key: 'DL-12',
    attachments: [
      { filename: 'poster-v10.pdf', size: 1200 },
      { filename: 'poster-v1-draft.pdf', size: 1200 },
    ],
  };
  const fPrefix = engine.scan({ requirements: [proofReq], workItems: [falsePrefixWork], packs: ['core', 'print-proof'] }).findings;
  assert.ok(fPrefix.some((f) => f.ruleId === 'KEY_FIELD_MISMATCH'));

  const zeroByteWork = { ...noAttWork, key: 'DL-13', attachments: [{ filename: 'poster-v1.pdf', size: 0 }] };
  const fZero = engine.scan({ requirements: [proofReq], workItems: [zeroByteWork], packs: ['core', 'print-proof'] }).findings;
  assert.ok(fZero.some((f) => f.ruleId === 'KEY_FIELD_MISMATCH'));

  const validAttWork = { ...noAttWork, key: 'DL-14', attachments: [{ filename: 'poster-v1.pdf', size: 4096 }] };
  const fValid = engine.scan({ requirements: [proofReq], workItems: [validAttWork], packs: ['core', 'print-proof'] }).findings;
  assert.equal(fValid.length, 0);

  // Dynamic file field `creativeFile` in campaign pack
  const creativeReq = {
    id: 'REQ-C1',
    title: 'Hero creative',
    pack: 'campaign',
    version: 1,
    status: 'active',
    fields: { creativeFile: 'hero-1212.png' },
  };
  const creativeMissing = {
    key: 'DL-15',
    summary: 'Hero asset',
    status: 'Done',
    statusCategory: 'done',
    requirementId: 'REQ-C1',
    snapshot: { requirementId: 'REQ-C1', requirementVersion: 1, fields: { creativeFile: 'hero-1212.png' } },
    attachments: [{ filename: 'wrong.png', size: 100 }],
  };
  const fDyn = engine.scan({ requirements: [creativeReq], workItems: [creativeMissing], packs: ['core', 'campaign'] }).findings;
  assert.ok(fDyn.some((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence.some((e) => e.field === 'creativeFile')));

  // 2) Tolerance unit equivalence: '0.05 mm' === '50 μm' (both +/- variants), versions like '2026.10' untouched
  const moldReq = {
    id: 'ECO-2',
    title: 'Tolerance check',
    pack: 'mold-eco',
    version: 1,
    status: 'active',
    fields: { tolerance: '±0.05 mm' },
  };
  const moldUmWork = {
    key: 'DL-16',
    summary: 'Cavity machining',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    requirementId: 'ECO-2',
    snapshot: { requirementId: 'ECO-2', requirementVersion: 1, fields: { tolerance: '±50 μm' } },
  };
  assert.equal(engine.scan({ requirements: [moldReq], workItems: [moldUmWork], packs: ['core', 'mold-eco'] }).findings.length, 0);

  // 3) Invalid revEffectiveDate fails closed instead of silently waiving drift
  const badDateReq = {
    id: 'ECO-3',
    title: 'Mold change',
    pack: 'mold-eco',
    version: 2,
    status: 'active',
    fields: { drawingRev: 'D', revEffectiveDate: 'TBD-next-month' },
  };
  const badDateWork = {
    key: 'DL-17',
    summary: 'Cavity rev C',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    requirementId: 'ECO-3',
    snapshot: { requirementId: 'ECO-3', requirementVersion: 1, fields: { drawingRev: 'C' } },
  };
  const fBadDate = engine.scan({ requirements: [badDateReq], workItems: [badDateWork], packs: ['core', 'mold-eco'] }).findings;
  assert.ok(fBadDate.some((f) => f.ruleId === 'SUPERSEDED_REVISION'));

  // 4) Confluence 2-column vertical Key-Value Page Properties transposition + CJK deprecated '已作廢'
  const confHtml = `
    <p>Spec ID: ECO-88 — Housing Cavity</p>
    <table>
      <tbody>
        <tr><th>Property</th><th>Value</th></tr>
        <tr><td>ID</td><td>ECO-88</td></tr>
        <tr><td>Status</td><td>已作廢</td></tr>
        <tr><td>料號</td><td>KM-HC-220</td></tr>
        <tr><td>公差</td><td>0.05 mm</td></tr>
      </tbody>
    </table>`;
  const parsed = parseRequirementTable(confHtml, {}, { reqIdPrefixes: ['REQ', 'ECO'] });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'ECO-88');
  assert.equal(parsed[0].status, 'deprecated');
  assert.equal(parsed[0].fields.property, undefined, '2-col header row Property/Value stripped cleanly');
  assert.equal(parsed[0].fields['料號'], 'KM-HC-220');
  assert.equal(parsed[0].fields.tolerance, '0.05 mm', 'CJK 公差 mapped cleanly to tolerance');

  const textParsed = rowsToRequirements(
    ['ID', 'Title', 'Status', '料號'],
    [['REQ-CJK1', '測試規格', '已取消', '007']],
    { source: 'confluence', sourceRef: 'conf:1' },
  );
  assert.equal(textParsed[0].status, 'deprecated');
  assert.equal(textParsed[0].fields.料號, '007');
});

test('v3.3 scalability, two-phase JQL, jiraTruncated R5 guard, Delta Ship Gate >100 items, O(1) update & closed-loop Fix-task Done rebaseline', async () => {
  // 1) Two-phase JQL queries linked items first + falls back on HTTP 400
  const queries = [];
  const fakeForge = () => ({
    route: (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (vals[i] ?? ''), ''),
    api: {
      asUser: () => ({
        requestJira: async (_url, init) => {
          const body = init && init.body ? JSON.parse(init.body) : {};
          queries.push(body.jql);
          return { ok: true, status: 200, text: async () => JSON.stringify({ issues: [], isLast: true }) };
        },
      }),
    },
  });
  const jClient = createJiraClient({ forge: fakeForge });
  await jClient.searchProjectIssues('DL', { twoPhase: true });
  assert.equal(queries.length, 2);
  assert.match(queries[0], /issue\.property\["drift-ledger\.link"\]\.requirementId IS NOT EMPTY/);

  // 2) jiraTruncated suppresses R5 UNCOVERED_REQUIREMENT false positives + Delta Ship Gate >100 issues + RESOLVED unlock
  const kvs = createMemoryKvs();
  const jira = makeFakeJira();
  const reqs = [];
  for (let i = 1; i <= 105; i += 1) {
    const reqId = `REQ-${String(i).padStart(3, '0')}`;
    const key = `DL-${i}`;
    reqs.push({
      id: reqId,
      title: `Requirement ${i}`,
      pack: 'campaign',
      version: 2,
      status: 'active',
      fields: { discountPct: 25, offerPrice: 200 },
    });
    jira._issues.set(key, {
      key,
      summary: `Work item ${i}`,
      status: 'In Progress',
      statusCategory: 'indeterminate',
      statusChangedAt: '2026-12-01T00:00:00Z',
      requirementId: reqId,
      snapshot: { requirementId: reqId, requirementVersion: 1, fields: { discountPct: 20, offerPrice: 100 } },
    });
  }
  const origSearch = jira.searchProjectIssues;
  const svc = createService({
    kvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => [] },
    notion: { fetchNotionRequirements: async () => reqs },
    notionAuth: { resolveToken: async () => 'ntn_test', status: async () => ({ configured: true }) },
    clock: () => '2026-12-11T05:00:00.000Z',
  });
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: '0123456789abcdef0123456789abcdef', packs: ['campaign', 'mold-eco'] });
  await svc.runScan({ projectKey: 'DL' });
  assert.equal(jira._driftStatuses.size, 105, 'all 105 issues synced without .slice(0, 100) cap');
  assert.equal(jira._driftStatuses.get('DL-105').blocked, true);

  // Align DL-105 via requirementVersion: 1 snapshot matching Notion's observed v1 -> RESOLVED auto-unlocks Ship Gate!
  jira._issues.set('DL-105', {
    ...jira._issues.get('DL-105'),
    snapshot: { requirementId: 'REQ-105', requirementVersion: 1, fields: { discountPct: 25, offerPrice: 200 } },
  });
  await svc.runScan({ projectKey: 'DL' });
  assert.equal(jira._driftStatuses.get('DL-105').blocked, false);
  assert.equal(jira._driftStatuses.get('DL-105').status, 'ready', JSON.stringify(jira._driftStatuses.get('DL-105')));

  // 3) Closed-loop Fix-task Done rebaseline (Won't Do does NOT rebaseline; Done DOES rebaseline)
  // Setup DL-1 linked with a drift fix task DL-500 having label drift-ledger-fix and Relates link
  const fixNotionReq = {
    id: 'REQ-001',
    title: 'Requirement 1',
    pack: 'campaign',
    version: 1,
    status: 'active',
    fields: { discountPct: 20, offerPrice: 100 },
  };
  const fixJira = makeFakeJira();
  fixJira._issues.set('DL-1', {
    key: 'DL-1',
    summary: 'Banner task',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    statusChangedAt: '2026-12-01T00:00:00Z',
    requirementId: 'REQ-001',
    snapshot: { requirementId: 'REQ-001', requirementVersion: 1, fields: { discountPct: 20, offerPrice: 100 } },
  });
  fixJira._links.set('DL-1', {
    requirementId: 'REQ-001',
    observedVersion: 1,
    snapshot: { requirementId: 'REQ-001', requirementVersion: 1, fields: { discountPct: 20, offerPrice: 100 } },
  });
  const fixKvs = createMemoryKvs();
  const fixSvc = createService({
    kvs: fixKvs,
    jira: fixJira,
    confluence: { fetchRequirementsFromPage: async () => [] },
    notion: { fetchNotionRequirements: async () => [fixNotionReq] },
    notionAuth: { resolveToken: async () => 'ntn_test', status: async () => ({ configured: true }) },
    clock: () => '2026-12-11T05:00:00.000Z',
  });
  await fixSvc.saveConfig({
    projectKey: 'DL',
    notionDatabaseId: '0123456789abcdef0123456789abcdef',
    packs: ['campaign'],
    autoScan: true,
    autoRebaselineOnFixDone: true,
  });
  await fixSvc.runScan({ projectKey: 'DL' });
  // Advance Notion brief to v2 via second scan so DL-1 gets a high finding linked to REQ-001 v2
  fixNotionReq.fields = { discountPct: 30, offerPrice: 100 };
  const scanV2 = await fixSvc.runScan({ projectKey: 'DL' });
  const targetFinding = scanV2.findings.find((f) => f.workItemKey === 'DL-1' && f.severity === 'high') || scanV2.findings[0];
  const createdFix = await fixSvc.createFixTask({ projectKey: 'DL', findingId: targetFinding.id }, { by: 'pm-1' });
  const fixKey = createdFix.issueKey;

  // Won't Do must NOT auto-rebaseline DL-1
  fixJira._issues.set(fixKey, {
    ...fixJira._issues.get(fixKey),
    status: 'Done',
    statusCategory: 'done',
    resolution: "Won't Do",
  });
  await fixSvc.handleIssueUpdatedEvent({
    issue: { key: fixKey, fields: { project: { key: 'DL' }, labels: ['drift-ledger-fix'] } },
    changelog: { items: [{ field: 'status', fromString: 'In Progress', toString: 'Done' }] },
  });
  assert.equal(fixJira._links.get('DL-1').observedVersion, 1);

  // Changing resolution to Done triggers closed-loop auto-rebaseline to v2 and records REBASELINED
  fixJira._issues.set(fixKey, { ...fixJira._issues.get(fixKey), resolution: 'Done' });
  await fixSvc.handleIssueUpdatedEvent({
    issue: { key: fixKey, fields: { project: { key: 'DL' }, labels: ['drift-ledger-fix'] } },
    changelog: { items: [{ field: 'status', fromString: 'In Progress', toString: 'Done' }] },
  });
  assert.equal(fixJira._links.get('DL-1').observedVersion, 2);
  const ledgerAfterFix = await createStore(fixKvs).readLedger('DL', { fresh: true });
  assert.ok(ledgerAfterFix.some((e) => e.type === engine.ENTRY_TYPES.REBASELINED && e.workItemKey === 'DL-1'));

  // 4) reqcache >180KiB auto-sharding roundtrip
  const store = createStore(kvs);
  const bigReqs = Array.from({ length: 450 }, (_, idx) => ({
    id: `REQ-BIG-${idx}`,
    title: 'Very long specification description '.repeat(15),
    pack: 'core',
    version: 1,
    status: 'active',
    fields: { note: 'Payload '.repeat(25) },
  }));
  await store.setReqCache('DLBIG', { at: '2026-12-11T00:00:00Z', requirements: bigReqs });
  const meta = await kvs.get('reqcache:DLBIG');
  assert.equal(meta.sharded, true);
  assert.ok(meta.shards >= 2);
  const loaded = await store.getReqCache('DLBIG');
  assert.equal(loaded.requirements.length, 450);

  // 5) jiraTruncated guards R5 UNCOVERED_REQUIREMENT
  const truncOut = engine.scan({
    requirements: [reqs[0]],
    workItems: [],
    packs: ['core'],
    jiraTruncated: true,
  }).findings;
  assert.equal(truncOut.some((f) => f.ruleId === 'UNCOVERED_REQUIREMENT'), false);
  assert.equal(typeof origSearch, 'function');
});

test('v3.3 smart matching, batchAutoLink, bulk actions, unlinkRequirement, RBAC portfolio, real linkRequirement gate & Rovo acknowledgeDrift', async () => {
  const kvs = createMemoryKvs();
  const jira = makeFakeJira();
  const reqs = [
    {
      id: 'REQ-N01',
      title: '12.12 Serum Hero Banner',
      pack: 'campaign',
      version: 2,
      status: 'active',
      source: 'notion',
      pageId: 'abcdef0123456789abcdef0123456789',
      url: 'https://www.notion.so/abcdef0123456789abcdef0123456789',
      fields: { discountPct: 25, offerPrice: 1200 },
    },
    {
      id: 'REQ-DEP',
      title: 'Deprecated Mold ECO Spec',
      pack: 'mold-eco',
      version: 1,
      status: 'deprecated',
      source: 'notion',
      fields: { drawingRev: 'D' },
    },
  ];
  jira._issues.set('DL-1', {
    key: 'DL-1',
    summary: 'Implement 12.12 Serum Hero Banner graphics',
    descriptionText: 'Ref https://www.notion.so/abcdef0123456789abcdef0123456789',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    labels: [],
    requirementId: null,
  });
  jira._issues.set('DL-2', {
    key: 'DL-2',
    summary: 'Weekly team sync',
    descriptionText: '',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    labels: [],
    requirementId: null,
  });

  const svc = createService({
    kvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => [] },
    notion: { fetchNotionRequirements: async () => reqs },
    notionAuth: { resolveToken: async () => 'ntn_test', status: async () => ({ configured: true }) },
    clock: () => '2026-12-11T08:00:00.000Z',
  });
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: '0123456789abcdef0123456789abcdef', packs: ['campaign', 'mold-eco'] });

  // Matching engine detects Notion URL & lexical candidate
  const match = detectRequirementMatches(jira._issues.get('DL-1'), reqs);
  assert.equal(match.exactMatch.id, 'REQ-N01');
  assert.equal(match.suggestedCandidates[0].id, 'REQ-N01');

  // batchAutoLink dryRun -> apply
  const preview = await svc.batchAutoLink({ projectKey: 'DL', dryRun: true });
  assert.equal(preview.count, 1);
  assert.equal(preview.matches[0].issueKey, 'DL-1');
  const applied = await svc.batchAutoLink({ projectKey: 'DL', dryRun: false }, { by: 'pm-1' });
  assert.equal(applied.count, 1);
  assert.equal(jira._links.get('DL-1').requirementId, 'REQ-N01');

  // linking a deprecated requirement runs real trace and MUST block Ship Gate instead of hardcoding ready=true
  await svc.linkRequirement({ issueKey: 'DL-2', requirementId: 'REQ-DEP' }, { by: 'pm-1' });
  assert.equal(jira._driftStatuses.get('DL-2').blocked, true, 'deprecated link runs real rules & blocks Ship Gate');

  // unlinkRequirement cleans property and records action
  await svc.unlinkRequirement({ issueKey: 'DL-2' }, { by: 'pm-1' });
  assert.equal(jira._links.get('DL-2'), undefined);

  // bulkMarkNoReq adds no-req label
  const noReqRes = await svc.bulkMarkNoReq({ projectKey: 'DL', issueKeys: ['DL-2'] }, { by: 'pm-1' });
  assert.equal(noReqRes.ok, true);
  assert.deepEqual(noReqRes.updated, ['DL-2']);
  assert.ok(jira._issues.get('DL-2').labels.includes('no-req'));

  // Portfolio RBAC filters by canBrowseProject (fail-closed) & getSiteAuditLog requires Jira ADMINISTER
  await svc.runScan({ projectKey: 'DL' });
  const noBrowseSvc = createService({ kvs, jira: makeFakeJira({ canBrowseProject: async () => false }), confluence: { fetchRequirementsFromPage: async () => [] } });
  const emptyPort = await noBrowseSvc.getPortfolioSummary();
  assert.equal(emptyPort.projects.length, 0);
  const nonAdminSvc = createService({ kvs, jira: makeFakeJira({ isJiraAdmin: async () => false }), confluence: { fetchRequirementsFromPage: async () => [] } });
  await assert.rejects(() => nonAdminSvc.getSiteAuditLog(), /Jira administrator/i);
  const port = await svc.getPortfolioSummary();
  assert.equal(port.projects.length, 1);

  // Rovo acknowledgeDrift requires confirmed: true then acknowledges real finding
  reqs[0].fields = { discountPct: 35, offerPrice: 1200 };
  const rovoScan = await svc.runScan({ projectKey: 'DL' });
  const ackTargetFinding = rovoScan.findings[0];
  assert.ok(ackTargetFinding && /^F-[a-f0-9]{12}$/i.test(ackTargetFinding.id));
  actions.setServiceFactory(() => svc);
  try {
    const confirmReq = await actions.acknowledgeDrift(
      { projectKey: 'DL', findingId: ackTargetFinding.id, note: 'Approved via Rovo', expiresAt: '2026-12-20' },
      {},
    );
    assert.equal(confirmReq.confirmationRequired, true);
    assert.equal(confirmReq.action, 'acknowledge-drift');
    assert.ok(confirmReq.confirmationTicket);
    const ackDone = await actions.acknowledgeDrift(
      {
        projectKey: 'DL',
        findingId: ackTargetFinding.id,
        note: 'Approved via Rovo',
        expiresAt: '2026-12-20',
        confirmationTicket: confirmReq.confirmationTicket,
        confirmed: true,
      },
      {},
    );
    assert.equal(ackDone.ok, true);
  } finally {
    actions.setServiceFactory(null);
  }
});

test('v3.3 frontend helpers: CJK word diff + polarityFlip, multi-unit rework exposure, issue grouping, hideToDo & Slack Digest', async () => {
  const h = await loadHelpers();

  // 1) Intl.Segmenter CJK word diff + polarityFlip
  const cjkDiff = h.extractWordDiff('允許高階方案免費加購贈品', '禁止免費加購贈品，僅限滿千折扣');
  assert.ok(cjkDiff);
  assert.equal(cjkDiff.polarityFlip, true);

  const enPolarity = h.extractWordDiff('Allow weekend delivery window', 'Must not allow weekend delivery window');
  assert.equal(enPolarity.polarityFlip, true);

  // 2) parseQuantitativeValue & multi-field estimateReworkExposure
  assert.equal(h.parseQuantitativeValue('0.05 mm').value, 0.05);
  assert.equal(h.parseQuantitativeValue('50 μm').value, 0.05);
  const exp = h.estimateReworkExposure({
    evidence: [
      { field: 'discountPct', actual: 20, expected: 25 },
      { field: 'offerPrice', actual: '$1,280', expected: '$1,200' },
      { field: 'tolerance', actual: '±0.05 mm', expected: '±20 μm' },
    ],
  });
  assert.match(exp, /Discount/);
  assert.match(exp, /Offer price/);
  assert.match(exp, /Tolerance/);

  // 3) groupFindingsByWorkItem, hideToDo, summarizeFindingsForFilter
  const sampleFindings = [
    { id: '1', severity: 'high', status: 'open', workItemKey: 'DL-1', workItemStatus: 'Done', workItemStatusCategory: 'done', blocksShipGate: true, title: 'Shipped wrong discount' },
    { id: '2', severity: 'medium', status: 'open', workItemKey: 'DL-1', workItemStatus: 'Done', workItemStatusCategory: 'done', title: 'Copy changed' },
    { id: '3', severity: 'low', status: 'open', workItemKey: 'DL-2', workItemStatus: 'To Do', workItemStatusCategory: 'new', title: 'Uncovered task' },
  ];
  const noToDo = h.filterFindings(sampleFindings, { hideToDo: true });
  assert.equal(noToDo.length, 2);
  const summary = h.summarizeFindingsForFilter(noToDo);
  assert.equal(summary.total, 2);
  assert.equal(summary.bySeverity.high, 1);
  assert.equal(summary.bySeverity.medium, 1);
  const grouped = h.groupFindingsByWorkItem(sampleFindings);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].workItemKey, 'DL-1');
  assert.equal(grouped[0].findings.length, 2);

  // 4) formatSlackDigest & formatAuditMarkdown filtered disclosure & REQ_PREFIX_RE
  const slack = h.formatSlackDigest({ projectKey: 'DL', score: { value: 62, label: 'At risk' }, findings: sampleFindings });
  assert.match(slack, /\[Drift Ledger · DL\] Health 62\/100/);
  const mdFiltered = h.formatAuditMarkdown({ projectKey: 'DL', score: { value: 62, label: 'At risk' }, findings: noToDo, filtered: true });
  assert.match(mdFiltered, /Partial \/ Filtered View/);
  assert.equal(h.REQ_PREFIX_RE.test('ECO_TW'), true);
});

test('v3.3.1 critical hardening: 850-1149B boundary self-corruption fixed, HMAC strip fail-closed, bundle flags, RBAC & PLM ext/array files', async () => {
  const kvs = createMemoryKvs();
  const store = createStore(kvs);
  const hmacKey = await ensureSiteHmacKey(store);

  // 1) Boundary 850-1149B mid-size entry MUST NOT self-corrupt across attachHashChain -> store.appendLedger
  for (const len of [220, 280, 340]) {
    const midFinding = {
      id: `F-MID-${len}`,
      ruleId: 'KEY_FIELD_MISMATCH',
      pack: 'campaign',
      severity: 'high',
      requirementId: 'REQ-MID',
      workItemKey: 'DL-77',
      title: 'Medium size claim divergence with Notion URL',
      evidence: [{ field: 'claimCopy', expected: 'E'.repeat(len), actual: 'A'.repeat(len), url: 'https://www.notion.so/abcdef0123456789abcdef0123456789' }],
    };
    const rawEntries = engine.applyScan([], [midFinding], { now: '2026-12-11T09:00:00Z', by: 'alice', hmacKey });
    for (const e of rawEntries) {
      assert.ok(Buffer.byteLength(JSON.stringify(e), 'utf8') <= 1150, `sealed entry bytes <= 1150 at len=${len}`);
    }
    const stored = await store.appendLedger(`MID${len}`, rawEntries, [], { hmacKey });
    const v = engine.verifyLedgerIntegrity(stored, { hmacKey });
    assert.equal(v.verified, true, `len=${len} failed: ${v.reason}`);
    assert.equal(v.status, 'verified');

    // 2) HMAC stripping blocked when hmacKey is active (mid-chain strip AND full-strip)
    const strippedAll = stored.map((e) => {
      const c = { ...e };
      delete c.hmac;
      return c;
    });
    const stripRes = engine.verifyLedgerIntegrity(strippedAll, { hmacKey });
    assert.equal(stripRes.verified, false);
    assert.equal(stripRes.status, 'hmac_missing');

    const strippedTail = stored.map((e, i) => {
      if (i === stored.length - 1) {
        const c = { ...e };
        delete c.hmac;
        return c;
      }
      return e;
    });
    assert.equal(engine.verifyLedgerIntegrity(strippedTail, { hmacKey }).status, 'tampered');
  }

  // 3) verifyBundleObject enforces headHash presence, expectedHead checkpoint match, and hmacKey/hmacCount
  const okEntries = await store.readLedger('MID280');
  const okInt = engine.verifyLedgerIntegrity(okEntries, { hmacKey });
  const bundle = buildOfflineAuditBundle({ projectKey: 'MID280', entries: okEntries, integrity: okInt, checkpointIssueKey: 'MID280-1' });
  const headHash = okEntries.at(-1).hash;
  assert.equal(verifyBundleObject(bundle, { expectedHead: headHash, hmacKey }).ok, true);
  assert.equal(verifyBundleObject(bundle, { expectedHead: 'deadbeef'.repeat(8), hmacKey }).ok, false);
  const noSummaryHead = { ...bundle, summary: { ...bundle.summary, headHash: null } };
  assert.equal(verifyBundleObject(noSummaryHead, { hmacKey }).ok, false);

  // 4) auditCheckpointIssueKey rejects cross-project issue & refreshSingleRequirement enforces Notion allowlist
  const jira = makeFakeJira();
  jira._issues.set('DL-1', {
    key: 'DL-1',
    summary: 'Spec',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    requirementId: 'REQ-1',
    snapshot: { requirementId: 'REQ-1', requirementVersion: 1, fields: {} },
  });
  let notionCalls = 0;
  const secSvc = createService({
    kvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => [] },
    notion: {
      fetchNotionRequirements: async () => [],
      fetchNotionPageRequirement: async () => {
        notionCalls += 1;
        return null;
      },
    },
    notionAuth: { resolveToken: async () => 'ntn_test', status: async () => ({ configured: true }) },
    clock: () => '2026-12-11T09:30:00.000Z',
  });
  await assert.rejects(
    () => secSvc.saveConfig({ projectKey: 'DL', auditCheckpointIssueKey: 'OTHER-99' }),
    /must belong to project DL/i,
  );
  await secSvc.saveAdminPolicy({ allowedProjects: ['ALLOWED'] });
  await secSvc.saveConfig({ projectKey: 'DL', notionDatabaseId: '0123456789abcdef0123456789abcdef' });
  await store.setReqCache('DL', {
    at: '2026-12-11T09:00:00Z',
    requirements: [{ id: 'REQ-1', source: 'notion', pageId: 'abcdef0123456789abcdef0123456789', version: 1, status: 'active', fields: {} }],
  });
  await secSvc.refreshSingleRequirement({ issueKey: 'DL-1' });
  assert.equal(notionCalls, 0, 'blocked project cannot call Notion via refreshSingleRequirement');

  // 5) CAD/PLM strict extension check (.png/.txt cannot spoof .step/.pdf; .stp matches .step; multi-file array checked)
  const cadReq = {
    id: 'ECO-CAD',
    title: 'Mold BOM',
    pack: 'mold-eco',
    version: 1,
    status: 'active',
    fields: { drawingRev: 'D', drawingFile: ['cavity-main.step', 'cavity-sub.pdf'] },
  };
  const spoofPng = {
    key: 'DL-21',
    summary: 'Spoof attempt',
    status: 'Done',
    statusCategory: 'done',
    requirementId: 'ECO-CAD',
    snapshot: { requirementId: 'ECO-CAD', requirementVersion: 1, fields: { drawingRev: 'D', drawingFile: ['cavity-main.step', 'cavity-sub.pdf'] } },
    attachments: [
      { filename: 'cavity-main.png', size: 1024 },
      { filename: 'cavity-sub.pdf', size: 1024 },
    ],
  };
  const cadFail = engine.scan({ requirements: [cadReq], workItems: [spoofPng], packs: ['core', 'mold-eco'] }).findings;
  assert.ok(
    cadFail.some(
      (f) =>
        f.ruleId === 'KEY_FIELD_MISMATCH' &&
        f.evidence.some(
          (e) =>
            e.field === 'drawingFile' &&
            e.source === 'jira' &&
            /Missing:\s*cavity-main\.step/.test(String(e.expected)) &&
            /cavity-main\.png/.test(String(e.actual)),
        ),
    ),
    '.png must not spoof .step',
  );

  const missingSecond = {
    ...spoofPng,
    key: 'DL-22',
    attachments: [{ filename: 'cavity-main.stp', size: 2048 }],
  };
  const subFail = engine.scan({ requirements: [cadReq], workItems: [missingSecond], packs: ['core', 'mold-eco'] }).findings;
  assert.ok(
    subFail.some(
      (f) =>
        f.ruleId === 'KEY_FIELD_MISMATCH' &&
        f.evidence.some((e) => e.field === 'drawingFile' && e.source === 'jira' && /Missing:\s*cavity-sub\.pdf/.test(String(e.expected))),
    ),
    'second file in array must be verified',
  );

  const cadPass = {
    ...spoofPng,
    key: 'DL-23',
    attachments: [
      { filename: 'cavity-main.stp', size: 2048 },
      { filename: 'cavity-sub.pdf', size: 2048 },
    ],
  };
  assert.equal(engine.scan({ requirements: [cadReq], workItems: [cadPass], packs: ['core', 'mold-eco'] }).findings.length, 0);

  // 6) Enterprise sharding (>180KiB gatecache, per-project portfolio + pagination, batch single-checkpoint, bulkRebaselineFindings, notionDatabaseIds scheduled scan, helpers cross-currency)
  const bigGate = {};
  for (let i = 0; i < 3200; i += 1) bigGate[`DL-${i}`] = `ready|0|0|0|0||${'x'.repeat(30)}`;
  await store.setGateCache('DLGATE', bigGate);
  const loadedGate = await store.getGateCache('DLGATE');
  assert.equal(Object.keys(loadedGate).length, 3200);

  await store.upsertPortfolioProject('P1', { projectKey: 'P1', openHigh: 3, scoreValue: 60 });
  await store.upsertPortfolioProject('P2', { projectKey: 'P2', openHigh: 1, scoreValue: 75 });
  await store.upsertPortfolioProject('P3', { projectKey: 'P3', openHigh: 0, scoreValue: 100 });
  const portSvc = createService({ kvs, jira, confluence: { fetchRequirementsFromPage: async () => [] } });
  const page1 = await portSvc.getPortfolioSummary({ limit: 2, offset: 0 });
  assert.equal(page1.projects.length, 2);
  assert.equal(page1.hasMore, true);

  // batchAutoLink writes ONE checkpoint & bulkRebaselineFindings works in single batch
  const batchJira = makeFakeJira();
  const batchReqs = [
    { id: 'REQ-B1', title: 'Spec 1', pack: 'campaign', version: 2, status: 'active', fields: { discountPct: 25 } },
    { id: 'REQ-B2', title: 'Spec 2', pack: 'campaign', version: 2, status: 'active', fields: { discountPct: 30 } },
  ];
  batchJira._issues.set('DL-1', { key: 'DL-1', summary: 'Work for REQ-B1', status: 'In Progress', statusCategory: 'indeterminate', labels: [], requirementId: null });
  batchJira._issues.set('DL-2', { key: 'DL-2', summary: 'Work for REQ-B2', status: 'In Progress', statusCategory: 'indeterminate', labels: [], requirementId: null });
  batchJira._issues.set('DL-99', { key: 'DL-99', summary: 'Checkpoint anchor', status: 'To Do', statusCategory: 'new', labels: [] });
  const bKvs = createMemoryKvs();
  const bSvc = createService({
    kvs: bKvs,
    jira: batchJira,
    confluence: { fetchRequirementsFromPage: async () => [] },
    notion: { fetchNotionRequirements: async () => batchReqs },
    notionAuth: { resolveToken: async () => 'ntn_test', status: async () => ({ configured: true }) },
    clock: () => '2026-12-11T10:00:00.000Z',
  });
  await bSvc.saveConfig({ projectKey: 'DL', notionDatabaseId: '0123456789abcdef0123456789abcdef', packs: ['campaign'], autoScan: true, auditCheckpointIssueKey: 'DL-99' });
  await bSvc.runScan({ projectKey: 'DL' });
  batchJira._comments.length = 0;
  const bRes = await bSvc.batchAutoLink({ projectKey: 'DL', dryRun: false }, { by: 'pm' });
  assert.equal(bRes.count, 2);
  assert.equal(batchJira._comments.length, 1, 'batchAutoLink emits ONE checkpoint comment per batch, not N');

  // bulkRebaselineFindings updates multiple drifted findings in a single batch
  batchReqs[0].fields = { discountPct: 40 };
  batchReqs[1].fields = { discountPct: 45 };
  const postBatchScan = await bSvc.runScan({ projectKey: 'DL' });
  const rebIds = postBatchScan.findings.filter((f) => f.severity === 'high' && f.workItemKey).map((f) => f.id);
  const rebRes = await bSvc.bulkRebaselineFindings({ projectKey: 'DL', findingIds: rebIds }, { by: 'pm' });
  assert.equal(rebRes.count, 2);

  // CJK 2-col Page Properties directly feeds mold-eco without manual watchedFields
  const ecoHtml = `<table><tr><th>Property</th><th>Value</th></tr><tr><td>規格編號</td><td>ECO-CJK</td></tr><tr><td>圖面版次</td><td>Rev D</td></tr><tr><td>公差</td><td>0.05 mm</td></tr><tr><td>材質</td><td>NAK80</td></tr></table>`;
  const ecoReqs = parseRequirementTable(ecoHtml, {}, { reqIdPrefixes: ['ECO'] });
  assert.equal(ecoReqs.length, 1);
  assert.equal(ecoReqs[0].fields.drawingRev, 'Rev D');
  assert.equal(ecoReqs[0].fields.material, 'NAK80');
  const ecoWork = {
    key: 'DL-88',
    summary: 'Cavity',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    requirementId: 'ECO-CJK',
    snapshot: { requirementId: 'ECO-CJK', requirementVersion: 1, fields: { drawingRev: 'Rev C', tolerance: '50 μm', material: 'S136' } },
  };
  const ecoFindings = engine.scan({ requirements: [{ ...ecoReqs[0], pack: 'mold-eco' }], workItems: [ecoWork], packs: ['core', 'mold-eco'] }).findings;
  assert.ok(ecoFindings.some((f) => f.ruleId === 'SUPERSEDED_REVISION'));
  assert.ok(ecoFindings.some((f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence.some((e) => e.field === 'material')));

  // deletion audit chain verification
  await bSvc.clearProjectData({ projectKey: 'DL', confirm: 'DELETE DL' }, { by: 'sec-admin' });
  const logOut = await bSvc.getSiteAuditLog();
  assert.equal(logOut.verification.verified, true);

  // helpers tolerance double-word fix & cross-currency alert
  const h = await loadHelpers();
  const tolExp = h.estimateReworkExposure({ evidence: [{ field: 'tolerance', actual: '±0.05 mm', expected: '±0.02 mm' }] });
  assert.doesNotMatch(tolExp, /Tolerance tolerance/i);
  const curExp = h.estimateReworkExposure({ evidence: [{ field: 'offerPrice', actual: 'USD 100', expected: 'TWD 3200' }] });
  assert.match(curExp, /currency changed/i);

  // scheduled scan supports notionDatabaseIds array without falsely unregistering
  const multiDbSvc = createService({
    kvs,
    jira: makeFakeJira(),
    confluence: { fetchRequirementsFromPage: async () => [] },
    notion: { fetchNotionRequirements: async () => [] },
    notionAuth: { resolveToken: async () => 'ntn_test', status: async () => ({ configured: true }) },
  });
  await multiDbSvc.saveConfig({
    projectKey: 'MDB',
    notionDatabaseIds: ['0123456789abcdef0123456789abcdef', 'fedcba9876543210fedcba9876543210'],
    autoScan: true,
  });
  const sched = await multiDbSvc.runScheduledScans();
  assert.ok(sched.results.some((r) => r && r.projectKey === 'MDB' && r.ok !== false));
});

test('v3.3.2 O(1) hot ledger snapshots, 11/11 CAS rebase, atomic link write, empty portfolio pagination & allowlist bound', async () => {
  // 1) O(1) hot snapshot hit: 0 chunk reads on getOverview / getIssueTrace / findFinding / no-delta incremental
  const kvs = createMemoryKvs();
  const reqs = [
    { id: 'REQ-H1', title: 'Hot snap spec', pack: 'campaign', version: 2, status: 'active', fields: { discountPct: 25 } },
  ];
  const jira = makeFakeJira();
  jira._issues.set('HOT-1', {
    key: 'HOT-1',
    summary: 'Promo work',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    labels: [],
    requirementId: 'REQ-H1',
    snapshot: { requirementId: 'REQ-H1', requirementVersion: 1, fields: { discountPct: 10 } },
  });
  let clockIso = '2026-12-11T10:00:00.000Z';
  const svc1 = createService({
    kvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => reqs },
    clock: () => clockIso,
    nowMs: () => Date.parse(clockIso),
  });
  await svc1.saveConfig({ projectKey: 'HOT', confluencePageIds: ['1001'], packs: ['campaign'], autoScan: true });
  const scanRes = await svc1.runScan({ projectKey: 'HOT' });
  assert.equal(scanRes.findings.length, 1);
  const fid = scanRes.findings[0].id;

  const ledgerChunkReads = [];
  const trackedKvs = {
    ...kvs,
    get: async (k) => {
      if (/^ledger:HOT($|:)/.test(String(k))) ledgerChunkReads.push(k);
      return kvs.get(k);
    },
    set: (...args) => kvs.set(...args),
    delete: (...args) => kvs.delete(...args),
    getSecret: (...args) => kvs.getSecret(...args),
    setSecret: (...args) => kvs.setSecret(...args),
    deleteSecret: (...args) => kvs.deleteSecret(...args),
  };
  const svcWarm = createService({
    kvs: trackedKvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => reqs },
    clock: () => clockIso,
    nowMs: () => Date.parse(clockIso),
  });
  const ovWarm = await svcWarm.getOverview({ projectKey: 'HOT' });
  const trWarm = await svcWarm.getIssueTrace({ issueKey: 'HOT-1' });
  const expWarm = await svcWarm.explainDrift({ projectKey: 'HOT', findingId: fid });
  const incWarm = await svcWarm.handleIssueUpdatedEvent({
    issue: { key: 'HOT-1', fields: { labels: [] } },
    changelog: { items: [{ field: 'summary' }] },
  });
  assert.equal(ovWarm.findings.length, 1);
  assert.equal(ovWarm.ledgerIntegrity.verified, true);
  assert.equal(trWarm.findings.length, 1);
  assert.ok(expWarm && expWarm.explanation);
  assert.equal(incWarm.mode, 'o1_incremental');
  assert.equal(incWarm.updatedEntries, 0);
  assert.equal(ledgerChunkReads.length, 0, 'warm hot-snapshot reads must perform 0 ledger chunk reads');

  // 2) Hot snapshot live ack-expiry evaluation without full chunk replay
  await svcWarm.acknowledgeFinding({ projectKey: 'HOT', findingId: fid, expiresAt: '2026-12-11T12:00:00.000Z', note: 'temp' }, { by: 'lead' });
  clockIso = '2026-12-11T13:00:00.000Z';
  const expiredTraceCountBefore = ledgerChunkReads.length;
  const svcExpired = createService({
    kvs: trackedKvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => reqs },
    clock: () => clockIso,
  });
  const ovExpired = await svcExpired.getOverview({ projectKey: 'HOT' });
  assert.equal(ovExpired.findings[0].status, 'open');
  assert.equal(ovExpired.findings[0].expiresAt, '2026-12-11T12:00:00.000Z');
  assert.equal(ledgerChunkReads.length, expiredTraceCountBefore, 'expired ack on hot snapshot still avoids chunk reads');

  // 3) Stale head fallback + HMAC key change fallback
  const curHead = await kvs.get('ledgerhead:HOT');
  await kvs.set('ledgerhead:HOT', { ...curHead, lastSeq: (curHead.lastSeq || 0) + 1 });
  const svcStaleHead = createService({
    kvs: trackedKvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => reqs },
    clock: () => clockIso,
  });
  await svcStaleHead.getOverview({ projectKey: 'HOT' });
  assert.ok(ledgerChunkReads.length > 0, 'stale snapshot vs ledgerhead must fall back to readLedger');
  await kvs.set('ledgerhead:HOT', curHead);

  // Also trigger fallback when HMAC key availability changes externally (true -> false)
  const prevReadCount = ledgerChunkReads.length;
  await kvs.deleteSecret('ledger:hmac-key');
  const svcHmacMismatch = createService({
    kvs: trackedKvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => reqs },
    clock: () => clockIso,
  });
  const ovMismatch = await svcHmacMismatch.getOverview({ projectKey: 'HOT' });
  assert.ok(ledgerChunkReads.length > prevReadCount, 'hmacActive change must invalidate hot snapshot');
  assert.equal(ovMismatch.ledgerIntegrity.hmacVerifiedCount, 0);

  // 4) Semantic CAS rebase across acknowledgeFinding + createFixTask + atomic applyLinkSnapshot
  const casKvs = createMemoryKvs();
  const casJira = makeFakeJira();
  const casReqs = [{ id: 'REQ-C1', title: 'CAS spec', pack: 'campaign', version: 2, status: 'active', fields: { discountPct: 30 } }];
  casJira._issues.set('CAS-1', {
    key: 'CAS-1',
    summary: 'Task 1',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    labels: [],
    requirementId: 'REQ-C1',
    snapshot: { requirementId: 'REQ-C1', requirementVersion: 1, fields: { discountPct: 10 } },
  });
  let injectOnPreWriteCheck = false;
  let ackHeadReads = 0;
  const origCasSet = casKvs.set.bind(casKvs);
  const raceKvs = {
    ...casKvs,
    set: async (k, v) => origCasSet(k, v),
    get: async (k) => {
      if (k === 'ledgerhead:CAS' && injectOnPreWriteCheck) {
        ackHeadReads += 1;
        if (ackHeadReads === 3) {
          injectOnPreWriteCheck = false;
          const head = await casKvs.get('ledgerhead:CAS');
          const curChunks = (await casKvs.get('ledger:CAS')) || [];
          const hmac = await casKvs.getSecret('ledger:hmac-key');
          const openEntry = curChunks.find((e) => e.findingId);
          if (head && openEntry) {
            const resSealed = engine.attachHashChain(
              [{ seq: head.lastSeq + 1, at: '2026-12-11T10:05:00.000Z', type: engine.ENTRY_TYPES.RESOLVED, findingId: openEntry.findingId, workItemKey: 'CAS-1', by: 'bg-scan', note: 'resolved concurrently' }],
              curChunks,
              { hmacKey: hmac },
            );
            await origCasSet('ledger:CAS', [...curChunks, ...resSealed]);
            await origCasSet('ledgerhead:CAS', { lastSeq: head.lastSeq + 1, lastHash: resSealed[0].hash });
            return { lastSeq: head.lastSeq + 1, lastHash: resSealed[0].hash };
          }
        }
      }
      return casKvs.get(k);
    },
  };
  const svcCasPrep = createService({ kvs: casKvs, jira: casJira, confluence: { fetchRequirementsFromPage: async () => casReqs } });
  await svcCasPrep.saveConfig({ projectKey: 'CAS', confluencePageIds: ['2001'], packs: ['campaign'] });
  const casScan = await svcCasPrep.runScan({ projectKey: 'CAS' });
  const casFid = casScan.findings[0].id;
  injectOnPreWriteCheck = true;
  const svcCasRace = createService({ kvs: raceKvs, jira: casJira, confluence: { fetchRequirementsFromPage: async () => casReqs } });
  await svcCasRace.acknowledgeFinding({ projectKey: 'CAS', findingId: casFid, note: 'late ack' }, { by: 'user' });
  const finalCasEntries = await createStore(casKvs).readLedger('CAS');
  assert.ok(ackHeadReads >= 3, 'CAS pre-write race window must trigger');
  assert.equal(finalCasEntries.filter((e) => e.type === engine.ENTRY_TYPES.ACKNOWLEDGED).length, 0, 'concurrently resolved finding must not get ACKed on rebase');

  // atomic applyLinkSnapshot via linkRequirement: counts single appendLedger even with active finding
  const linkKvs = createMemoryKvs();
  const linkJira = makeFakeJira();
  const linkReqs = [{ id: 'REQ-L1', title: 'Link spec', pack: 'campaign', version: 2, status: 'active', fields: { discountPct: 30, launchDate: '2026-12-20' } }];
  linkJira._issues.set('LNK-1', { key: 'LNK-1', summary: 'Work L1', status: 'In Progress', statusCategory: 'indeterminate', labels: [], dueDate: '2026-12-25' });
  let headWrites = 0;
  const countLinkKvs = {
    ...linkKvs,
    set: async (k, v) => {
      if (k === 'ledgerhead:LNK') headWrites += 1;
      return linkKvs.set(k, v);
    },
  };
  const svcLink = createService({ kvs: countLinkKvs, jira: linkJira, confluence: { fetchRequirementsFromPage: async () => linkReqs } });
  await svcLink.saveConfig({ projectKey: 'LNK', confluencePageIds: ['3001'], packs: ['campaign'] });
  headWrites = 0;
  await svcLink.linkRequirement({ issueKey: 'LNK-1', requirementId: 'REQ-L1' }, { by: 'lead' });
  assert.equal(headWrites, 1, 'linkRequirement must commit REBASELINED + delta findings in 1 atomic ledger write');

  // 5) Empty portfolioKeys must not leak legacy summary & allowedProjects > 500 throws
  await kvs.set('portfolio:summary', { LEGACY: { projectKey: 'LEGACY', openHigh: 99 } });
  const emptyPage = await createStore(kvs).getPortfolioSummary({ projectKeys: [] });
  assert.deepEqual(emptyPage, {});
  const tooMany = Array.from({ length: 501 }, (_, i) => `P${i}`);
  await assert.rejects(() => svc1.saveAdminPolicy({ allowedProjects: tooMany }), /at most 500 projects/i);
});
