/**
 * Drift Ledger — UI resolver (function key `resolver`). Contract defined in SPEC.md "Resolver contract".
 * Created 2026-12-06.
 */
'use strict';

const ResolverModule = require('@forge/resolver');
const { createService } = require('../service');
const { assertProjectKey, assertIssueKey, projectKeyOf } = require('../adapters/jira');
const { sanitizeMessage } = require('../errors');
const { withTiming } = require('../timing');

const Resolver = ResolverModule.default || ResolverModule;

/**
 * Trusted context first: the Forge resolver `context.extension` is set by the platform and cannot be
 * forged by the frontend. A payload key is only used when the extension has none, and a payload key
 * that disagrees with the extension is rejected. The service still verifies BROWSE permission (asUser).
 */
function projectKeyFrom(payload, context) {
  const ext = (context && context.extension) || {};
  const ctxKey = (ext.project && ext.project.key) || projectKeyOf(ext.issue && ext.issue.key) || null;
  const given = payload && payload.projectKey ? String(payload.projectKey).trim().toUpperCase() : null;
  if (ctxKey) {
    const normCtx = String(ctxKey).trim().toUpperCase();
    if (given && given !== normCtx) throw new Error(`projectKey ${clipKey(given)} does not match the current project ${normCtx}`);
    return assertProjectKey(normCtx);
  }
  return given ? assertProjectKey(given) : null;
}

function issueKeyFrom(payload, context) {
  const ext = (context && context.extension) || {};
  const ctxIssue = (ext.issue && ext.issue.key) || null;
  const ctxProject = (ext.project && ext.project.key) || null;
  const given = payload && payload.issueKey ? String(payload.issueKey).trim().toUpperCase() : null;
  if (ctxIssue) {
    const normIssue = String(ctxIssue).trim().toUpperCase();
    if (given && given !== normIssue) throw new Error(`issueKey ${clipKey(given)} does not match the current issue ${normIssue}`);
    return assertIssueKey(normIssue);
  }
  if (!given) return null;
  const key = assertIssueKey(given);
  if (ctxProject && projectKeyOf(key) !== String(ctxProject).trim().toUpperCase()) {
    throw new Error(`issueKey ${key} is not in the current project ${ctxProject}`);
  }
  return key;
}

function clipKey(v) {
  return String(v).replace(/[^A-Za-z0-9_-]/g, '?').slice(0, 24);
}

/**
 * Pure handler map (testable): each takes {payload, context} like a Forge resolver request.
 * @param {() => ReturnType<typeof createService>} serviceFactory
 */
function buildHandlers(serviceFactory = () => createService()) {
  const who = (context) => ({ by: (context && context.accountId) || null });
  const handlers = {
    getOverview: async ({ payload, context, svc }) => svc().getOverview({ projectKey: projectKeyFrom(payload, context) }),
    runScan: async ({ payload, context, svc }) => svc().runScan({ projectKey: projectKeyFrom(payload, context) }, who(context)),
    getRequirementHistory: async ({ payload, context, svc }) => svc().getRequirementHistory({ projectKey: projectKeyFrom(payload, context) }),
    getIssueTrace: async ({ payload, context, svc }) => svc().getIssueTrace({ issueKey: issueKeyFrom(payload, context) }),
    acknowledgeFinding: async ({ payload, context, svc }) =>
      svc().acknowledgeFinding(
        {
          projectKey: projectKeyFrom(payload, context),
          findingId: payload && payload.findingId,
          workItemKey: payload && payload.workItemKey,
          note: payload && payload.note,
          expiresAt: payload && payload.expiresAt,
          reasonCode: payload && payload.reasonCode,
        },
        who(context),
      ),
    saveConfig: async ({ payload, context, svc }) =>
      svc().saveConfig(
        {
          projectKey: projectKeyFrom(payload, context),
          confluencePageIds: payload && payload.confluencePageIds,
          notionDatabaseId: payload && payload.notionDatabaseId,
          notionDatabaseIds: payload && payload.notionDatabaseIds,
          packs: payload && payload.packs,
          watchedFields: payload && payload.watchedFields,
          fieldAliases: payload && payload.fieldAliases,
          reqIdPrefixes: payload && payload.reqIdPrefixes,
          syncLabels: payload && payload.syncLabels,
          ignoreOrphans: payload && payload.ignoreOrphans,
          autoScan: payload && payload.autoScan,
          auditCheckpointIssueKey: payload && payload.auditCheckpointIssueKey,
          autoRebaselineOnFixDone: payload && payload.autoRebaselineOnFixDone,
        },
        who(context),
      ),
    loadDemo: async ({ payload, context, svc }) =>
      svc().loadDemo(
        {
          projectKey: projectKeyFrom(payload, context),
          scenario: (payload && payload.scenario) || 'all',
          phase: payload && payload.phase,
          dryRun: !(payload && payload.dryRun === false),
          confirm: payload && payload.confirm,
        },
        who(context),
      ),
    // Notion live demo (dryRun default true; a real write needs confirm === 'CONFIRM'). The service checks
    // BROWSE on the trusted project key before any KVS or Notion read.
    createNotionDemoItems: async ({ payload, context, svc }) =>
      svc().createNotionDemoItems(
        {
          projectKey: projectKeyFrom(payload, context),
          confirm: payload && payload.confirm,
          dryRun: !(payload && payload.dryRun === false),
        },
        who(context),
      ),
    linkRequirement: async ({ payload, context, svc }) =>
      svc().linkRequirement(
        { issueKey: issueKeyFrom(payload, context), requirementId: payload && payload.requirementId, note: payload && payload.note },
        who(context),
      ),
    unlinkRequirement: async ({ payload, context, svc }) =>
      svc().unlinkRequirement({ issueKey: issueKeyFrom(payload, context) }, who(context)),
    markNoReq: async ({ payload, context, svc }) =>
      svc().markNoReq({ issueKey: issueKeyFrom(payload, context) }, who(context)),
    bulkMarkNoReq: async ({ payload, context, svc }) =>
      svc().bulkMarkNoReq({ projectKey: projectKeyFrom(payload, context), issueKeys: payload && payload.issueKeys }, who(context)),
    bulkAcknowledgeFindings: async ({ payload, context, svc }) =>
      svc().bulkAcknowledgeFindings(
        {
          projectKey: projectKeyFrom(payload, context),
          findingIds: payload && payload.findingIds,
          note: payload && payload.note,
          expiresAt: payload && payload.expiresAt,
          reasonCode: payload && payload.reasonCode,
        },
        who(context),
      ),
    batchAutoLink: async ({ payload, context, svc }) =>
      svc().batchAutoLink(
        { projectKey: projectKeyFrom(payload, context), dryRun: !(payload && payload.dryRun === false) },
        who(context),
      ),
    bulkRebaselineFindings: async ({ payload, context, svc }) =>
      svc().bulkRebaselineFindings(
        { projectKey: projectKeyFrom(payload, context), findingIds: payload && payload.findingIds },
        who(context),
      ),
    getOfflineAuditBundle: async ({ payload, context, svc }) =>
      svc().getOfflineAuditBundle({ projectKey: projectKeyFrom(payload, context), filtered: Boolean(payload && payload.filtered) }),
    getPortfolioSummary: async ({ payload, svc }) =>
      svc().getPortfolioSummary({
        limit: payload && payload.limit,
        offset: payload && payload.offset,
      }),
    getSiteAuditLog: async ({ svc }) => svc().getSiteAuditLog(),
    refreshSingleRequirement: async ({ payload, context, svc }) =>
      svc().refreshSingleRequirement({ issueKey: issueKeyFrom(payload, context) }),
    createFixTask: async ({ payload, context, svc }) =>
      svc().createFixTask(
        {
          projectKey: projectKeyFrom(payload, context),
          findingId: payload && payload.findingId,
          workItemKey: payload && payload.workItemKey,
        },
        who(context),
      ),
    resetDemo: async ({ payload, context, svc }) => svc().resetDemo({ projectKey: projectKeyFrom(payload, context), confirm: payload && payload.confirm }),
    clearProjectData: async ({ payload, context, svc }) =>
      svc().clearProjectData(
        {
          projectKey: projectKeyFrom(payload, context),
          confirm: payload && payload.confirm,
          clearLinks: Boolean(payload && payload.clearLinks),
        },
        who(context),
      ),
    // Admin page (Jira admins only; the service checks ADMINISTER as the calling user before anything else).
    // The Notion token is accepted here but never returned, logged or echoed in an error.
    getAdminSettings: async ({ svc }) => svc().getAdminSettings(),
    saveNotionToken: async ({ payload, context, svc }) =>
      svc().saveNotionToken(
        {
          token: payload && payload.token,
          verify: Boolean(payload && payload.verify),
          allowedProjects: payload && payload.allowedProjects,
          strictAllowlist: payload && payload.strictAllowlist,
        },
        who(context),
      ),
    saveAdminPolicy: async ({ payload, svc }) =>
      svc().saveAdminPolicy({
        allowedProjects: payload && payload.allowedProjects,
        strictAllowlist: payload && payload.strictAllowlist,
      }),
    clearNotionToken: async ({ svc }) => svc().clearNotionToken(),
    testNotionConnection: async ({ payload, svc }) =>
      svc().testNotionConnection({ databaseId: payload && payload.databaseId, setAsDefault: Boolean(payload && payload.setAsDefault) }),
  };
  // One service per call; each call logs exactly one timing line ({fn, ok, totalMs, steps}) when it settles.
  return Object.fromEntries(
    Object.entries(handlers).map(([name, fn]) => [
      name,
      (req) =>
        withTiming(name, serviceFactory, async (svc) => {
          try {
            return await fn({ ...req, svc });
          } catch (e) {
            const msg = sanitizeMessage(e);
            if (e && e.message === msg) throw e;
            const safeErr = new Error(msg);
            if (e && typeof e.code === 'string') safeErr.code = e.code;
            throw safeErr;
          }
        }),
    ]),
  );
}

function createResolver(serviceFactory) {
  const resolver = new Resolver();
  const handlers = buildHandlers(serviceFactory);
  for (const [name, fn] of Object.entries(handlers)) resolver.define(name, fn);
  return resolver;
}

const handler = createResolver().getDefinitions();

module.exports = { handler, buildHandlers, projectKeyFrom, issueKeyFrom };
