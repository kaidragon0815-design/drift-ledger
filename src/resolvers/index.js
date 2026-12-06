/**
 * Drift Ledger — UI resolver (function key `resolver`). Contract defined in SPEC.md "Resolver contract".
 * Created 2026-12-06.
 */
'use strict';

const ResolverModule = require('@forge/resolver');
const { createService } = require('../service');

const Resolver = ResolverModule.default || ResolverModule;

function projectKeyFrom(payload, context) {
  const ext = (context && context.extension) || {};
  return (payload && payload.projectKey) || (ext.project && ext.project.key) || null;
}

function issueKeyFrom(payload, context) {
  const ext = (context && context.extension) || {};
  return (payload && payload.issueKey) || (ext.issue && ext.issue.key) || null;
}

/**
 * Pure handler map (testable): each takes {payload, context} like a Forge resolver request.
 * @param {() => ReturnType<typeof createService>} serviceFactory
 */
function buildHandlers(serviceFactory = () => createService()) {
  const svc = () => serviceFactory();
  const who = (context) => ({ by: (context && context.accountId) || null });
  return {
    getOverview: ({ payload, context }) => svc().getOverview({ projectKey: projectKeyFrom(payload, context) }),
    runScan: ({ payload, context }) => svc().runScan({ projectKey: projectKeyFrom(payload, context) }, who(context)),
    getIssueTrace: ({ payload, context }) => svc().getIssueTrace({ issueKey: issueKeyFrom(payload, context) }),
    acknowledgeFinding: ({ payload, context }) =>
      svc().acknowledgeFinding({ projectKey: projectKeyFrom(payload, context), findingId: payload && payload.findingId, note: payload && payload.note }, who(context)),
    saveConfig: ({ payload, context }) =>
      svc().saveConfig({
        projectKey: projectKeyFrom(payload, context),
        confluencePageIds: payload && payload.confluencePageIds,
        notionDatabaseId: payload && payload.notionDatabaseId,
        packs: payload && payload.packs,
      }),
    loadDemo: ({ payload, context }) =>
      svc().loadDemo(
        {
          projectKey: projectKeyFrom(payload, context),
          scenario: (payload && payload.scenario) || 'all',
          phase: payload && payload.phase,
          dryRun: !(payload && payload.dryRun === false),
        },
        who(context),
      ),
    linkRequirement: ({ payload, context }) =>
      svc().linkRequirement({ issueKey: issueKeyFrom(payload, context), requirementId: payload && payload.requirementId }, who(context)),
    createFixTask: ({ payload, context }) =>
      svc().createFixTask({ projectKey: projectKeyFrom(payload, context), findingId: payload && payload.findingId }, who(context)),
  };
}

function createResolver(serviceFactory) {
  const resolver = new Resolver();
  const handlers = buildHandlers(serviceFactory);
  for (const [name, fn] of Object.entries(handlers)) resolver.define(name, fn);
  return resolver;
}

const handler = createResolver().getDefinitions();

module.exports = { handler, buildHandlers, projectKeyFrom, issueKeyFrom };
