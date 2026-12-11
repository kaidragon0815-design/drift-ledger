/**
 * Drift Ledger v3.2.0 — Red-Team architectural closure & Zero-Touch UX tests.
 * Covers active-first JQL, attachment mismatch detection, 256-bit evidenceDigest + truncation survival,
 * background Ship Gate property sync (label-safe), ignoreOrphans, auto-link detection,
 * URL ID extraction, word diff & rework exposure helpers.
 * Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine');
const { createJiraClient, issueToWorkItem } = require('../src/adapters/jira');
const { createService } = require('../src/service');
const { createMemoryKvs, createStore } = require('../src/storage');

const HELPERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function loadHelpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

test('v3.2 Jira JQL prioritizes updated DESC and extracts ADF descriptionText & assigneeAccountId', async () => {
  const capturedBodies = [];
  const fakeForge = () => ({
    route: (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (vals[i] ?? ''), ''),
    api: {
      asUser: () => ({
        requestJira: async (_url, init) => {
          if (init && init.body) capturedBodies.push(JSON.parse(init.body));
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ issues: [], isLast: true }),
          };
        },
      }),
    },
  });
  const client = createJiraClient({ forge: fakeForge });
  await client.searchProjectIssues('DL');
  assert.equal(capturedBodies.length, 1);
  assert.equal(capturedBodies[0].jql, 'project = "DL" ORDER BY updated DESC');

  const item = issueToWorkItem({
    key: 'DL-501',
    fields: {
      summary: 'Implement new checkout copy',
      description: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Ref brief https://www.notion.so/abcdef0123456789abcdef0123456789 and REQ-C09' }],
          },
        ],
      },
      assignee: { displayName: 'Alex Lin', accountId: 'acc-123' },
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      attachment: [],
    },
  });
  assert.equal(item.assigneeAccountId, 'acc-123');
  assert.match(item.descriptionText, /REQ-C09/);
  assert.match(item.descriptionText, /abcdef0123456789abcdef0123456789/);
});

test('v3.2 Attachment fingerprints cross-check proofFile / drawingFile in engine.scan', () => {
  const req = {
    id: 'REQ-P1',
    title: '化妝品彩盒校稿',
    pack: 'print-proof',
    version: 1,
    status: 'active',
    fields: { approvedProofVersion: 'v4', proofFile: 'box-dieline-v4.pdf' },
  };
  const mismatched = engine.scan({
    requirements: [req],
    workItems: [
      {
        key: 'DL-700',
        summary: '彩盒檔案',
        requirementId: 'REQ-P1',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        snapshot: { requirementVersion: 1, fields: { approvedProofVersion: 'v4', proofFile: 'box-dieline-v4.pdf' } },
        attachments: [{ filename: 'box-dieline-v3-old.pdf', size: 50000 }],
      },
    ],
    packs: ['print-proof'],
  });
  const attFinding = mismatched.findings.find(
    (f) => f.ruleId === 'KEY_FIELD_MISMATCH' && f.evidence.some((e) => e.field === 'proofFile'),
  );
  assert.ok(attFinding, 'mismatched Jira attachment filename must trigger KEY_FIELD_MISMATCH');
  assert.equal(attFinding.severity, 'high');

  const matched = engine.scan({
    requirements: [req],
    workItems: [
      {
        key: 'DL-701',
        summary: '彩盒檔案正確',
        requirementId: 'REQ-P1',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        snapshot: { requirementVersion: 1, fields: { approvedProofVersion: 'v4', proofFile: 'box-dieline-v4.pdf' } },
        attachments: [{ filename: 'box-dieline-v4.pdf', size: 52000 }],
      },
    ],
    packs: ['print-proof'],
  });
  assert.equal(
    matched.findings.some((f) => f.evidence.some((e) => e.field === 'proofFile')),
    false,
    'matching attachment must not trigger mismatch',
  );
});

test('v3.2 256-bit SHA-256 ledger evidenceDigest catches evidence tampering and survives KVS 1150B compression', async () => {
  assert.deepEqual(engine.verifyLedgerIntegrity([]), {
    verified: false,
    status: 'empty',
    totalEntries: 0,
    hashedEntries: 0,
    brokenAtSeq: null,
    reason: 'Ledger has no entries yet',
  });
  assert.equal(
    engine.verifyLedgerIntegrity([{ seq: 1, type: 'SCAN', at: '2026-12-01T00:00:00Z' }]).status,
    'unverified_legacy',
  );

  const f = {
    id: 'F-DIGEST-1',
    ruleId: 'KEY_FIELD_MISMATCH',
    pack: 'core',
    severity: 'high',
    requirementId: 'REQ-99',
    workItemKey: 'DL-99',
    title: 'Spec changed',
    evidence: [{ field: 'offerPrice', expected: 1200, actual: 1490 }],
  };
  const entries = engine.applyScan([], [f], { now: '2026-12-10T00:00:00Z', by: 'alice' });
  assert.equal(entries[0].hash.length, 64);
  assert.equal(entries[0].evidenceDigest.length, 64);
  assert.equal(engine.verifyLedgerIntegrity(entries).status, 'verified');

  // Tampering finding.evidence on an untruncated entry is caught by evidenceDigest
  const tamperedEvidence = entries.map((e, i) =>
    i === 0 ? { ...e, finding: { ...e.finding, evidence: [{ field: 'offerPrice', expected: 9999, actual: 1490 }] } } : e,
  );
  const resBad = engine.verifyLedgerIntegrity(tamperedEvidence);
  assert.equal(resBad.verified, false);
  assert.equal(resBad.status, 'tampered');
  assert.match(resBad.reason, /Evidence digest mismatch/);

  // Long entry compressed by storage.js (> 1150 bytes) stays verified with truncated: true
  const store = createStore(createMemoryKvs());
  const hugeFinding = {
    ...f,
    id: 'F-HUGE-1',
    title: 'Long title '.repeat(40),
    evidence: [{ field: 'claimCopy', expected: 'A'.repeat(600), actual: 'B'.repeat(600) }],
  };
  const hugeEntries = engine.applyScan([], [hugeFinding], { now: '2026-12-10T00:00:00Z', by: 'alice' });
  const stored = await store.appendLedger('DL', hugeEntries, []);
  assert.equal(stored[0].truncated, true);
  assert.equal(stored[0].evidenceDigest, hugeEntries[0].evidenceDigest);
  assert.equal(engine.verifyLedgerIntegrity(stored).verified, true);
});

test('v3.2 service: ignoreOrphans suppresses R4 & getIssueTrace detects suggestedRequirement via ID or Notion URL', async () => {
  const kvs = createMemoryKvs();
  const reqs = [
    {
      id: 'ECO-88',
      title: 'Mold Tolerance Update',
      pack: 'mold-eco',
      version: 1,
      status: 'active',
      source: 'notion',
      pageId: '0123456789abcdef0123456789abcdef',
      url: 'https://www.notion.so/0123456789abcdef0123456789abcdef',
      fields: { tolerance: '0.02 mm' },
      acceptance: ['ok'],
    },
  ];
  const jira = {
    canBrowseProject: async () => true,
    canAdministerProject: async () => true,
    canEditIssues: async () => true,
    canCreateIssues: async () => true,
    searchProjectIssues: async () => [
      {
        key: 'DL-101',
        summary: 'Routine office hygiene task',
        descriptionText: '',
        status: 'To Do',
        statusCategory: 'new',
        statusChangedAt: '2026-12-10T01:00:00Z',
        requirementId: null,
        labels: [],
      },
    ],
    getWorkItem: async () => ({
      key: 'DL-102',
      summary: 'Update mold tolerance for cavity',
      descriptionText: 'Please check spec https://www.notion.so/Mold-0123456789abcdef0123456789abcdef',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      statusChangedAt: '2026-12-10T01:00:00Z',
      requirementId: null,
      labels: [],
    }),
    setDriftStatus: async () => true,
  };
  const svc = createService({
    kvs,
    jira,
    confluence: { fetchRequirementsFromPage: async () => [] },
    notion: { fetchNotionRequirements: async () => reqs },
    notionAuth: { resolveToken: async () => 'ntn_test', status: async () => ({ configured: true }) },
    clock: () => '2026-12-11T00:00:00.000Z',
  });

  await svc.saveConfig({
    projectKey: 'DL',
    notionDatabaseIds: ['11111111111111111111111111111111'],
    reqIdPrefixes: ['ECO'],
    packs: ['mold-eco'],
    ignoreOrphans: true,
  });

  const scanRes = await svc.runScan({ projectKey: 'DL' });
  assert.equal(scanRes.findings.some((f) => f.ruleId === 'ORPHAN_WORK_ITEM'), false);

  const trace = await svc.getIssueTrace({ issueKey: 'DL-102' });
  assert.deepEqual(trace.suggestedRequirement, {
    id: 'ECO-88',
    title: 'Mold Tolerance Update',
    matchedBy: 'notion_url',
  });
});

test('v3.2 frontend helpers: URL ID extraction, word diff, rework exposure & assigneeAccountId filter', async () => {
  const { parseConfluenceIds, parseNotionDatabaseIds, extractWordDiff, estimateReworkExposure, filterFindings } = await loadHelpers();
  assert.deepEqual(
    parseConfluenceIds('https://team.atlassian.net/wiki/spaces/PM/pages/987654321/Brief, 12345'),
    ['987654321', '12345'],
  );
  assert.deepEqual(
    parseNotionDatabaseIds('https://www.notion.so/myworkspace/abcdef0123456789abcdef0123456789?v=999888'),
    ['abcdef0123456789abcdef0123456789'],
  );

  const wd = extractWordDiff('Free shipping on orders over 1280', 'Free shipping on orders over 999 plus sample');
  assert.ok(wd.removed.includes('1280'));
  assert.ok(wd.added.includes('999'));

  const exp = estimateReworkExposure({ evidence: [{ field: 'discountPct', actual: 20, expected: 25 }] });
  assert.match(exp, /\+5 percentage points/);

  const mine = filterFindings(
    [
      { id: '1', workItemAssigneeAccountId: 'u1' },
      { id: '2', workItemAssigneeAccountId: 'u2' },
    ],
    { assigneeAccountId: 'u1' },
  );
  assert.deepEqual(
    mine.map((x) => x.id),
    ['1'],
  );
});
