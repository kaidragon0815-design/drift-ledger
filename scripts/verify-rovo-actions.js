// Drift Ledger — zero-dependency offline Rovo Agent & MCP end-to-end verifier. Created 2026-12-06.
// Usage: node scripts/verify-rovo-actions.js
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const timing = require('../src/timing');
timing.setTimingSink(() => {});

const actions = require('../src/actions');
const { createService } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');
const { createFakeJira, makeClock } = require('../test/helpers/fakeJira');

async function verifyRovoAndMcp() {
  const manifestPath = path.join(__dirname, '..', 'manifest.yml');
  const manifest = fs.readFileSync(manifestPath, 'utf8');
  const mcpBlock = manifest.split('rovo:mcp:')[1].split('action:')[0];
  const mcpTools = [...mcpBlock.matchAll(/^\s+- ([a-z-]+)$/gm)].map((m) => m[1]);
  assert.deepEqual(mcpTools, ['list-drift', 'explain-drift', 'trace-issue', 'portfolio-summary']);

  // Parse and cross-check all 8 Rovo action keys and declared input schemas in manifest.yml
  const actionSection = '\n' + manifest.split('  action:\n')[1].split('  scheduledTrigger:')[0];
  const actionBlocks = actionSection.split(/\n {4}- key: /).slice(1);
  const declaredInputs = {};
  for (const rawBlock of actionBlocks) {
    const key = rawBlock.split('\n')[0].trim();
    const inputSection = rawBlock.split('\n      inputs:\n')[1] || '';
    const keys = [...inputSection.matchAll(/^ {8}([a-zA-Z0-9_]+):$/gm)].map((m) => m[1]);
    declaredInputs[key] = keys;
  }
  const expectedSchema = {
    'list-drift': ['projectKey', 'severity', 'status', 'pack', 'limit', 'offset'],
    'explain-drift': ['findingId', 'projectKey'],
    'trace-issue': ['issueKey'],
    'link-requirement': ['issueKey', 'requirementId', 'confirmationTicket', 'confirmed'],
    'create-fix-task': ['findingId', 'projectKey', 'workItemKey', 'confirmationTicket', 'confirmed'],
    'acknowledge-drift': ['findingId', 'projectKey', 'workItemKey', 'note', 'expiresAt', 'confirmationTicket', 'confirmed'],
    'portfolio-summary': ['limit', 'offset'],
    'run-scan': ['projectKey', 'confirmationTicket', 'confirmed'],
  };
  assert.deepEqual(Object.keys(declaredInputs).sort(), Object.keys(expectedSchema).sort());
  for (const [k, cols] of Object.entries(expectedSchema)) {
    assert.deepEqual(declaredInputs[k], cols, `manifest inputs schema mismatch for ${k}`);
  }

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
          title: '12.12 Serum Launch',
          version: ver,
          status: 'active',
          pack: 'campaign',
          updatedAt: clock(),
          updatedBy: 'pm',
          fields: { discountPct: discount, offerPrice: 'TWD 1200' },
          acceptance: ['Hero banner reflects 12.12 promo terms'],
        },
      ];
    },
  };
  const svc = createService({ kvs, jira, confluence, notion: { isEnabled: () => false }, clock });
  await svc.saveConfig({ projectKey: 'DL', confluencePageIds: ['100'], packs: ['campaign'] });

  const issueKey = await jira.createIssue({ projectKey: 'DL', summary: 'Serum hero banner [REQ-C01]' });
  await jira.transitionToCategory(issueKey, 'indeterminate');

  actions.setServiceFactory(() => svc);
  try {
    // 1. Prompt injection / Context-Mismatch guard & string-confirm forgery guard ("true" !== true)
    const injected = await actions.listDrift({ projectKey: 'OTHER', context: { jira: { projectKey: 'DL' } } });
    assert.equal(injected.ok, false);
    assert.equal(injected.errorCode, 'CONTEXT_MISMATCH');
    const crossExplain = await actions.explainDrift({ findingId: 'F-000000000000', projectKey: 'OTHER', context: { jira: { projectKey: 'DL' } } });
    assert.equal(crossExplain.ok, false);
    assert.equal(crossExplain.errorCode, 'CONTEXT_MISMATCH');

    // 2. Link requirement + CaMeL-style single-use ticket negative tests
    const linkGate = await actions.linkRequirement({ issueKey, requirementId: 'REQ-C01', context: { jira: { issueKey }, accountId: 'acc-1' } });
    assert.equal(linkGate.confirmationRequired, true);
    assert.equal(linkGate.written, false);
    assert.ok(linkGate.confirmationTicket);
    const linkForged = await actions.linkRequirement({ issueKey, requirementId: 'REQ-C01', confirmed: 'true', context: { jira: { issueKey }, accountId: 'acc-1' } });
    assert.equal(linkForged.confirmationRequired, true);
    assert.equal(linkForged.written, false);
    assert.ok(linkForged.confirmationTicket);

    // Attack 1: confirmed: true without ticket -> CONFIRMATION_TICKET_MISSING
    const linkNoTicket = await actions.linkRequirement({ issueKey, requirementId: 'REQ-C01', confirmed: true, context: { jira: { issueKey }, accountId: 'acc-1' } });
    assert.equal(linkNoTicket.confirmationRequired, true);
    assert.equal(linkNoTicket.confirmationRejectedReason, 'CONFIRMATION_TICKET_MISSING');

    // Attack 2: fake ticket -> CONFIRMATION_TICKET_MISMATCH
    const linkFakeTicket = await actions.linkRequirement({ issueKey, requirementId: 'REQ-C01', confirmed: true, confirmationTicket: 'deadbeef', context: { jira: { issueKey }, accountId: 'acc-1' } });
    assert.equal(linkFakeTicket.confirmationRequired, true);
    assert.equal(linkFakeTicket.confirmationRejectedReason, 'CONFIRMATION_TICKET_MISMATCH');

    // Redeem valid ticket once
    const linkDone = await actions.linkRequirement({ issueKey, requirementId: 'REQ-C01', confirmed: true, confirmationTicket: linkFakeTicket.confirmationTicket, context: { jira: { issueKey }, accountId: 'acc-1' } });
    assert.equal(linkDone.ok, true);

    // Attack 3: replay consumed ticket -> NO_PENDING_CONFIRMATION
    const linkReplay = await actions.linkRequirement({ issueKey, requirementId: 'REQ-C01', confirmed: true, confirmationTicket: linkFakeTicket.confirmationTicket, context: { jira: { issueKey }, accountId: 'acc-1' } });
    assert.equal(linkReplay.confirmationRequired, true);
    assert.equal(linkReplay.confirmationRejectedReason, 'NO_PENDING_CONFIRMATION');

    // Bump requirement to v2 so drift fires
    ver = 2;
    discount = '25%';

    // 3. run-scan (confirmationRequired + string "true" forgery -> confirmed: true + ticket)
    const scanGate = await actions.runScan({ context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(scanGate.confirmationRequired, true);
    assert.equal(scanGate.written, false);
    const scanForged = await actions.runScan({ confirmed: 'true', context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(scanForged.confirmationRequired, true);
    assert.equal(scanForged.written, false);
    const scanDone = await actions.runScan({ confirmed: true, confirmationTicket: scanForged.confirmationTicket, context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(scanDone.ok, true);
    assert.ok(scanDone.summary.total >= 1);

    // 4. Read-only MCP tool 1: list-drift
    const listed = await actions.listDrift({ projectKey: 'DL' });
    assert.equal(listed.proofMode, 'deterministic');
    assert.ok(listed.untrustedDataNotice);
    assert.ok(listed.findings.length >= 1);
    const fid = listed.findings[0].id;

    // 5. Read-only MCP tool 2: explain-drift
    const explained = await actions.explainDrift({ findingId: fid, context: { jira: { projectKey: 'DL' } } });
    assert.equal(explained.found, true);
    assert.equal(explained.proofMode, 'deterministic');
    assert.ok(explained.untrustedDataNotice);
    assert.ok(Array.isArray(explained.proofChain.facts) && explained.proofChain.facts.length >= 1);

    // 6. Read-only MCP tool 3: trace-issue
    const traced = await actions.traceIssue({ issueKey });
    assert.equal(traced.requirement.id, 'REQ-C01');
    assert.ok(traced.untrustedDataNotice);
    assert.ok(traced.findings.length >= 1);

    // 7. Read-only MCP tool 4: portfolio-summary
    const portfolio = await actions.portfolioSummary({ limit: 10 });
    assert.ok(portfolio.totalProjects >= 1);
    assert.equal(portfolio.projects[0].projectKey, 'DL');

    // 8. acknowledge-drift (with workItemKey + confirmation gate + string "true" forgery + Attack 4: tampered args)
    const ackGate = await actions.acknowledgeDrift({ findingId: fid, workItemKey: issueKey, note: 'On it', context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(ackGate.confirmationRequired, true);
    assert.equal(ackGate.written, false);
    const ackForged = await actions.acknowledgeDrift({ findingId: fid, workItemKey: issueKey, note: 'On it', confirmed: 'true', context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(ackForged.confirmationRequired, true);
    assert.equal(ackForged.written, false);
    const ackTampered = await actions.acknowledgeDrift({ findingId: fid, workItemKey: issueKey, note: 'Tampered bypass note', confirmed: true, confirmationTicket: ackForged.confirmationTicket, context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(ackTampered.confirmationRequired, true);
    assert.equal(ackTampered.confirmationRejectedReason, 'CONFIRMATION_ARGS_CHANGED');
    const ackFresh = await actions.acknowledgeDrift({ findingId: fid, workItemKey: issueKey, note: 'On it', context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    const ackDone = await actions.acknowledgeDrift({ findingId: fid, workItemKey: issueKey, note: 'On it', confirmed: true, confirmationTicket: ackFresh.confirmationTicket, context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(ackDone.ok, true);

    // 9. create-fix-task (confirmation gate + string "true" forgery + ticket + Jira task creation)
    const fixGate = await actions.createFixTask({ findingId: fid, context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(fixGate.confirmationRequired, true);
    assert.equal(fixGate.written, false);
    const fixForged = await actions.createFixTask({ findingId: fid, confirmed: 'true', context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(fixForged.confirmationRequired, true);
    assert.equal(fixForged.written, false);
    const fixDone = await actions.createFixTask({ findingId: fid, confirmed: true, confirmationTicket: fixForged.confirmationTicket, context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.match(fixDone.issueKey, /^DL-\d+$/);

    return {
      ok: true,
      manifestActionSchemasVerified: Object.keys(expectedSchema).length,
      mcpToolsVerified: mcpTools,
      rovoActionsVerified: [
        'list-drift',
        'explain-drift',
        'trace-issue',
        'portfolio-summary',
        'link-requirement',
        'run-scan',
        'acknowledge-drift',
        'create-fix-task',
      ],
      promptInjectionBlocked: true,
      stringConfirmForgeryBlocked: true,
      stringConfirmForgeryBlockedCount: 4,
      confirmationTicketSecurityVerified: true,
      untrustedDataIsolationVerified: true,
      confirmationGatesVerified: 4,
      createdFixIssueKey: fixDone.issueKey,
    };
  } finally {
    actions.setServiceFactory(null);
  }
}

if (require.main === module) {
  verifyRovoAndMcp()
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }, null, 2));
      process.exit(1);
    });
}

module.exports = { verifyRovoAndMcp };
