/**
 * Drift Ledger — Rovo action handlers (also exposed via rovo:mcp for GET actions).
 * Inputs arrive as top-level payload fields; Rovo context is in payload.context (never an input name).
 * Created 2026-12-06.
 */
'use strict';

const { createService } = require('../service');
const { projectKeyOf } = require('../adapters/jira');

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

/** projectKey input → context.jira.projectKey → project of context issue. */
function resolveProjectKey(payload) {
  const p = payload || {};
  const j = jiraCtx(p);
  return p.projectKey || j.projectKey || projectKeyOf(p.issueKey) || projectKeyOf(j.issueKey) || null;
}

/** issueKey input → context.jira.issueKey. */
function resolveIssueKey(payload) {
  const p = payload || {};
  return p.issueKey || jiraCtx(p).issueKey || null;
}

function accountId(payload) {
  const c = ctxOf(payload);
  return c.accountId || c.principal?.accountId || null;
}

async function safe(fn) {
  try {
    return await fn();
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  }
}

const NEED_PROJECT = { error: 'projectKey is required (open a Jira project or pass projectKey).' };

async function listDrift(payload) {
  const projectKey = resolveProjectKey(payload);
  if (!projectKey) return NEED_PROJECT;
  return safe(() => serviceFactory().listDrift({ projectKey, severity: payload && payload.severity }, { by: accountId(payload) }));
}

async function explainDrift(payload) {
  const findingId = payload && payload.findingId;
  if (!findingId) return { error: 'findingId is required.' };
  const projectKey = resolveProjectKey(payload);
  if (!projectKey) return NEED_PROJECT;
  return safe(() => serviceFactory().explainDrift({ projectKey, findingId }));
}

async function traceIssue(payload) {
  const issueKey = resolveIssueKey(payload);
  if (!issueKey) return { error: 'issueKey is required (open a Jira issue or pass issueKey).' };
  return safe(() => serviceFactory().getIssueTrace({ issueKey }));
}

async function linkRequirement(payload) {
  const issueKey = resolveIssueKey(payload);
  const requirementId = payload && payload.requirementId;
  if (!issueKey || !requirementId) return { error: 'issueKey and requirementId are required.' };
  return safe(() => serviceFactory().linkRequirement({ issueKey, requirementId }, { by: accountId(payload) }));
}

async function createFixTask(payload) {
  const findingId = payload && payload.findingId;
  if (!findingId) return { error: 'findingId is required.' };
  const projectKey = resolveProjectKey(payload);
  if (!projectKey) return NEED_PROJECT;
  return safe(() => serviceFactory().createFixTask({ projectKey, findingId }, { by: accountId(payload) }));
}

module.exports = {
  listDrift,
  explainDrift,
  traceIssue,
  linkRequirement,
  createFixTask,
  resolveProjectKey,
  resolveIssueKey,
  setServiceFactory,
};
