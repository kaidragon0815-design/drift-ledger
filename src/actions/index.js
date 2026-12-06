/**
 * Drift Ledger — Rovo action handlers (also exposed via rovo:mcp for GET actions).
 * Inputs arrive as top-level payload fields; Rovo context is in payload.context (never an input name).
 * Created 2026-12-06.
 */
'use strict';

const { createService } = require('../service');
const { projectKeyOf, assertProjectKey, assertIssueKey } = require('../adapters/jira');
const { assertFindingId } = require('../service');
const { sanitizeMessage } = require('../errors');
const { withTiming } = require('../timing');

let serviceFactory = () => createService();

/** Test hook: inject a service factory. */
function setServiceFactory(fn) {
  serviceFactory = fn || (() => createService());
}

function ctxOf(payload) {
  return (payload && payload.context) || {};
}

function jiraCtx(payload) {
  const c = ctxOf(payload);
  return c.jira || {};
}

function clip(v) {
  return String(v).replace(/[^A-Za-z0-9_-]/g, '?').slice(0, 24);
}

/**
 * Trusted context first: payload.context.jira.* is supplied by Rovo from the page the user is on,
 * whereas top-level inputs are chosen by the LLM (and can be steered by prompt injection). When both
 * exist they must agree; the LLM input is only used when there is no page context. Formats are
 * validated here, and the service additionally verifies BROWSE permission via api.asUser().
 */
function resolveProjectKey(payload) {
  const p = payload || {};
  const j = jiraCtx(p);
  const ctxKey = j.projectKey || projectKeyOf(j.issueKey) || null;
  const given = p.projectKey ? String(p.projectKey).trim().toUpperCase() : null;
  if (ctxKey) {
    if (given && given !== ctxKey) throw new Error(`projectKey ${clip(given)} does not match the project in context (${ctxKey}).`);
    return assertProjectKey(ctxKey);
  }
  if (given) return assertProjectKey(given);
  const fromIssue = p.issueKey ? projectKeyOf(String(p.issueKey).trim().toUpperCase()) : null;
  return fromIssue ? assertProjectKey(fromIssue) : null;
}

/** Context issue → issueKey input (must be in the context project, if any). */
function resolveIssueKey(payload) {
  const p = payload || {};
  const j = jiraCtx(p);
  const given = p.issueKey ? String(p.issueKey).trim().toUpperCase() : null;
  if (j.issueKey) {
    if (given && given !== j.issueKey) throw new Error(`issueKey ${clip(given)} does not match the issue in context (${j.issueKey}).`);
    return assertIssueKey(j.issueKey);
  }
  if (!given) return null;
  const key = assertIssueKey(given);
  if (j.projectKey && projectKeyOf(key) !== j.projectKey) throw new Error(`issueKey ${key} is not in the project in context (${j.projectKey}).`);
  return key;
}

function resolveFindingId(payload) {
  const raw = payload && payload.findingId;
  if (raw === undefined || raw === null || raw === '') return null;
  return assertFindingId(String(raw).trim());
}

/** Write actions run only with an explicit boolean `confirmed: true` (not "true", not 1). */
function isConfirmed(payload) {
  return Boolean(payload) && payload.confirmed === true;
}

function accountId(payload) {
  const c = ctxOf(payload);
  return c.accountId || c.principal?.accountId || null;
}

/** Run an action with one lazily created service; never throws; logs one timing line. */
function safe(name, fn) {
  return withTiming(name, () => serviceFactory(), async (svc) => {
    try {
      return await fn(svc);
    } catch (e) {
      return { error: sanitizeMessage(e) };
    }
  });
}

const NEED_PROJECT = { error: 'projectKey is required (open a Jira project or pass projectKey).' };

async function listDrift(payload) {
  return safe('listDrift', async (svc) => {
    const projectKey = resolveProjectKey(payload);
    if (!projectKey) return NEED_PROJECT;
    return svc().listDrift({ projectKey, severity: payload && payload.severity }, { by: accountId(payload) });
  });
}

async function explainDrift(payload) {
  return safe('explainDrift', async (svc) => {
    const findingId = resolveFindingId(payload);
    if (!findingId) return { error: 'findingId is required.' };
    const projectKey = resolveProjectKey(payload);
    if (!projectKey) return NEED_PROJECT;
    return svc().explainDrift({ projectKey, findingId });
  });
}

async function traceIssue(payload) {
  return safe('traceIssue', async (svc) => {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) return { error: 'issueKey is required (open a Jira issue or pass issueKey).' };
    return svc().getIssueTrace({ issueKey });
  });
}

function confirmationRequest(action, details) {
  return {
    confirmationRequired: true,
    written: false,
    action,
    ...details,
    message: `Nothing was written. Show the user exactly what ${action} will do, ask for an explicit "yes", and only then call ${action} again with confirmed=true.`,
  };
}

async function linkRequirement(payload) {
  return safe('linkRequirement', async (svc) => {
    const issueKey = resolveIssueKey(payload);
    const raw = payload && payload.requirementId;
    if (!issueKey || !raw) return { error: 'issueKey and requirementId are required.' };
    const requirementId = String(raw).trim().toUpperCase();
    if (!/^REQ-[A-Z0-9_-]{1,40}$/.test(requirementId)) return { error: 'Invalid requirement id (expected REQ-...).' };
    if (!isConfirmed(payload)) return confirmationRequest('link-requirement', { issueKey, requirementId });
    return svc().linkRequirement({ issueKey, requirementId }, { by: accountId(payload) });
  });
}

async function createFixTask(payload) {
  return safe('createFixTask', async (svc) => {
    const findingId = resolveFindingId(payload);
    if (!findingId) return { error: 'findingId is required.' };
    const projectKey = resolveProjectKey(payload);
    if (!projectKey) return NEED_PROJECT;
    if (!isConfirmed(payload)) return confirmationRequest('create-fix-task', { findingId, projectKey });
    return svc().createFixTask({ projectKey, findingId }, { by: accountId(payload) });
  });
}

module.exports = {
  listDrift,
  explainDrift,
  traceIssue,
  linkRequirement,
  createFixTask,
  resolveProjectKey,
  resolveIssueKey,
  isConfirmed,
  setServiceFactory,
};
