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
    // 1. Prompt injection / Context-Mismatch guard
    const injected = await actions.listDrift({ projectKey: 'OTHER', context: { jira: { projectKey: 'DL' } } });
    assert.equal(injected.ok, false);
    assert.equal(injected.errorCode, 'CONTEXT_MISMATCH');

    // 2. Link requirement (unconfirmed -> confirmationRequired, then confirmed: true)
    const linkGate = await actions.linkRequirement({ issueKey, requirementId: 'REQ-C01', context: { jira: { issueKey } } });
    assert.equal(linkGate.confirmationRequired, true);
    assert.equal(linkGate.written, false);
    const linkDone = await actions.linkRequirement({ issueKey, requirementId: 'REQ-C01', confirmed: true, context: { jira: { issueKey }, accountId: 'acc-1' } });
    assert.equal(linkDone.ok, true);

    // Bump requirement to v2 so drift fires
    ver = 2;
    discount = '25%';

    // 3. run-scan (confirmationRequired -> confirmed: true)
    const scanGate = await actions.runScan({ context: { jira: { projectKey: 'DL' } } });
    assert.equal(scanGate.confirmationRequired, true);
    assert.equal(scanGate.written, false);
    const scanDone = await actions.runScan({ confirmed: true, context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(scanDone.ok, true);
    assert.ok(scanDone.summary.total >= 1);

    // 4. Read-only MCP tool 1: list-drift
    const listed = await actions.listDrift({ projectKey: 'DL' });
    assert.equal(listed.proofMode, 'deterministic');
    assert.ok(listed.findings.length >= 1);
    const fid = listed.findings[0].id;

    // 5. Read-only MCP tool 2: explain-drift
    const explained = await actions.explainDrift({ findingId: fid, context: { jira: { projectKey: 'DL' } } });
    assert.equal(explained.found, true);
    assert.equal(explained.proofMode, 'deterministic');
    assert.ok(Array.isArray(explained.proofChain.facts) && explained.proofChain.facts.length >= 1);

    // 6. Read-only MCP tool 3: trace-issue
    const traced = await actions.traceIssue({ issueKey });
    assert.equal(traced.requirement.id, 'REQ-C01');
    assert.ok(traced.findings.length >= 1);

    // 7. Read-only MCP tool 4: portfolio-summary
    const portfolio = await actions.portfolioSummary({ limit: 10 });
    assert.ok(portfolio.totalProjects >= 1);
    assert.equal(portfolio.projects[0].projectKey, 'DL');

    // 8. acknowledge-drift (with workItemKey + confirmation gate)
    const ackGate = await actions.acknowledgeDrift({ findingId: fid, workItemKey: issueKey, note: 'On it', context: { jira: { projectKey: 'DL' } } });
    assert.equal(ackGate.confirmationRequired, true);
    assert.equal(ackGate.written, false);
    const ackDone = await actions.acknowledgeDrift({ findingId: fid, workItemKey: issueKey, note: 'On it', confirmed: true, context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.equal(ackDone.ok, true);

    // 9. create-fix-task (confirmation gate + Jira task creation)
    const fixGate = await actions.createFixTask({ findingId: fid, context: { jira: { projectKey: 'DL' } } });
    assert.equal(fixGate.confirmationRequired, true);
    assert.equal(fixGate.written, false);
    const fixDone = await actions.createFixTask({ findingId: fid, confirmed: true, context: { jira: { projectKey: 'DL' }, accountId: 'acc-1' } });
    assert.match(fixDone.issueKey, /^DL-\d+$/);

    return {
      ok: true,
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
