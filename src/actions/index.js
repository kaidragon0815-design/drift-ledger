/**
 * Drift Ledger — Rovo action handlers (also exposed via rovo:mcp for GET actions).
 * Inputs arrive as top-level payload fields; Rovo context is in payload.context (never an input name).
 * Created 2026-12-06.
 */
'use strict';

const { createService } = require('../service');
const { projectKeyOf, assertProjectKey, assertIssueKey } = require('../adapters/jira');
const { assertFindingId } = require('../service');
const { proofChain, suggestFix } = require('../engine');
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
  const j = c.jira || {};
  return {
    ...j,
    ...(j.projectKey ? { projectKey: String(j.projectKey).trim().toUpperCase() } : {}),
    ...(j.issueKey ? { issueKey: String(j.issueKey).trim().toUpperCase() } : {}),
  };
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

function accountId(payload, runtimeContext) {
  const c = ctxOf(payload);
  const rc = runtimeContext || {};
  return c.accountId || c.principal?.accountId || rc.accountId || rc.principal?.accountId || null;
}

function classifyErrorCode(e) {
  if (e && typeof e.code === 'string' && e.code) return e.code;
  const msg = String((e && e.message) || e || '').toLowerCase();
  if (msg.includes('permission') || msg.includes('forbidden') || msg.includes('administrators')) return 'FORBIDDEN';
  if (msg.includes('not found') || msg.includes('does not exist')) return 'NOT_FOUND';
  if (msg.includes('already resolved')) return 'CONFLICT';
  if (msg.includes('does not match')) return 'CONTEXT_MISMATCH';
  if (msg.includes('invalid') || msg.includes('must be one of')) return 'INVALID_INPUT';
  return 'ACTION_ERROR';
}

/** Run an action with one lazily created service; never throws; logs one timing line. */
function safe(name, fn) {
  return withTiming(name, () => serviceFactory(), async (svc) => {
    try {
      return await fn(svc);
    } catch (e) {
      return { ok: false, errorCode: classifyErrorCode(e), error: sanitizeMessage(e) };
    }
  });
}

const NEED_PROJECT = { ok: false, errorCode: 'MISSING_PROJECT_KEY', error: 'projectKey is required (open a Jira project or pass projectKey).' };

async function listDrift(payload, runtimeContext) {
  return safe('listDrift', async (svc) => {
    const projectKey = resolveProjectKey(payload);
    if (!projectKey) return NEED_PROJECT;
    const args = { projectKey, severity: payload && payload.severity };
    if (payload && payload.status !== undefined) args.status = payload.status;
    if (payload && payload.pack !== undefined) args.pack = payload.pack;
    if (payload && payload.limit !== undefined) args.limit = payload.limit;
    if (payload && payload.offset !== undefined) args.offset = payload.offset;
    return svc().listDrift(args, { by: accountId(payload, runtimeContext) });
  });
}

async function explainDrift(payload) {
  return safe('explainDrift', async (svc) => {
    const findingId = resolveFindingId(payload);
    if (!findingId) return { ok: false, errorCode: 'MISSING_FINDING_ID', error: 'findingId is required.' };
    const projectKey = resolveProjectKey(payload);
    if (!projectKey) return NEED_PROJECT;
    return svc().explainDrift({ projectKey, findingId });
  });
}

async function traceIssue(payload) {
  return safe('traceIssue', async (svc) => {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) return { ok: false, errorCode: 'MISSING_ISSUE_KEY', error: 'issueKey is required (open a Jira issue or pass issueKey).' };
    const raw = await svc().getIssueTrace({ issueKey });
    if (!raw || typeof raw !== 'object') return raw;
    const out = { ...raw };
    delete out.timings;
    if (out.requirement && Array.isArray(out.requirement.history)) {
      const h = out.requirement.history;
      out.requirement = {
        ...out.requirement,
        historyCount: h.length,
        history: h.slice(-3).map((v) => ({ version: v.version, at: v.at || null, by: v.by || null })),
      };
    }
    if (Array.isArray(out.availableRequirements)) {
      out.availableRequirementsCount = out.availableRequirements.length;
      delete out.availableRequirements;
    }
    if (Array.isArray(out.suggestedCandidates)) {
      out.suggestedCandidates = out.suggestedCandidates.slice(0, 3);
    }
    if (Array.isArray(out.findings)) {
      out.findings = out.findings.map((f) => {
        const pc = f.proofChain || proofChain(f);
        const boundedPc = pc && Array.isArray(pc.facts) ? { ...pc, facts: pc.facts.slice(0, 5) } : pc;
        return {
          ...f,
          suggestedFix: f.suggestedFix || suggestFix(f),
          proofChain: boundedPc,
        };
      });
    }
    return out;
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

async function linkRequirement(payload, runtimeContext) {
  return safe('linkRequirement', async (svc) => {
    const issueKey = resolveIssueKey(payload);
    const raw = payload && payload.requirementId;
    if (!issueKey || !raw) return { ok: false, errorCode: 'INVALID_INPUT', error: 'issueKey and requirementId are required.' };
    const requirementId = String(raw).trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{0,15}-[A-Z0-9_-]{1,60}$/.test(requirementId)) {
      return { ok: false, errorCode: 'INVALID_INPUT', error: 'Invalid requirement id (expected <PREFIX>-...).' };
    }
    if (!isConfirmed(payload)) {
      const s = svc();
      const preview = typeof s.previewLinkRequirement === 'function' ? await s.previewLinkRequirement({ issueKey, requirementId }) : { issueKey, requirementId };
      return confirmationRequest('link-requirement', preview);
    }
    return svc().linkRequirement({ issueKey, requirementId }, { by: accountId(payload, runtimeContext) });
  });
}

async function createFixTask(payload, runtimeContext) {
  return safe('createFixTask', async (svc) => {
    const findingId = resolveFindingId(payload);
    if (!findingId) return { ok: false, errorCode: 'MISSING_FINDING_ID', error: 'findingId is required.' };
    const projectKey = resolveProjectKey(payload);
    if (!projectKey) return NEED_PROJECT;
    const rawItemKey = payload && typeof payload.workItemKey === 'string' && payload.workItemKey.trim() ? payload.workItemKey.trim().toUpperCase() : undefined;
    const args = rawItemKey ? { projectKey, findingId, workItemKey: rawItemKey } : { projectKey, findingId };
    if (!isConfirmed(payload)) {
      const s = svc();
      const preview = typeof s.previewFixTask === 'function' ? await s.previewFixTask(args) : args;
      return confirmationRequest('create-fix-task', preview);
    }
    return svc().createFixTask(args, { by: accountId(payload, runtimeContext) });
  });
}

async function acknowledgeDrift(payload, runtimeContext) {
  return safe('acknowledgeDrift', async (svc) => {
    const findingId = resolveFindingId(payload);
    if (!findingId) return { ok: false, errorCode: 'MISSING_FINDING_ID', error: 'findingId is required.' };
    const projectKey = resolveProjectKey(payload);
    if (!projectKey) return NEED_PROJECT;
    const rawItemKey = payload && typeof payload.workItemKey === 'string' && payload.workItemKey.trim()
      ? assertIssueKey(payload.workItemKey.trim().toUpperCase())
      : undefined;
    if (rawItemKey && projectKeyOf(rawItemKey) !== projectKey) {
      return { ok: false, errorCode: 'CONTEXT_MISMATCH', error: `workItemKey ${rawItemKey} does not match project ${projectKey}.` };
    }
    const args = {
      projectKey,
      findingId,
      ...(rawItemKey ? { workItemKey: rawItemKey } : {}),
      ...(typeof payload?.note === 'string' && payload.note.trim() ? { note: payload.note.trim().slice(0, 500) } : {}),
      ...(typeof payload?.expiresAt === 'string' && payload.expiresAt.trim() ? { expiresAt: payload.expiresAt.trim().slice(0, 40) } : {}),
    };
    if (!isConfirmed(payload)) {
      const s = svc();
      const preview = typeof s.previewAcknowledgeFinding === 'function' ? await s.previewAcknowledgeFinding(args) : args;
      return confirmationRequest('acknowledge-drift', preview);
    }
    return svc().acknowledgeFinding(args, { by: accountId(payload, runtimeContext) });
  });
}

async function portfolioSummary(payload) {
  return safe('portfolioSummary', async (svc) =>
    svc().getPortfolioSummary({
      limit: payload && payload.limit,
      offset: payload && payload.offset,
    }),
  );
}

async function runScan(payload, runtimeContext) {
  return safe('runScan', async (svc) => {
    const projectKey = resolveProjectKey(payload);
    if (!projectKey) return NEED_PROJECT;
    const s = svc();
    if (!isConfirmed(payload)) {
      const preview = typeof s.previewRunScan === 'function' ? await s.previewRunScan({ projectKey }) : { projectKey };
      return confirmationRequest('run-scan', preview);
    }
    const ov = await s.runScan({ projectKey }, { by: accountId(payload, runtimeContext) });
    return {
      ok: true,
      projectKey,
      proofMode: 'deterministic',
      lastScanAt: (ov && ov.lastScanAt) || null,
      score: (ov && ov.score) || null,
      summary: (ov && ov.summary) || null,
      ledgerIntegrity: (ov && ov.ledgerIntegrity) || null,
      warnings: (ov && ov.warnings) || [],
    };
  });
}

module.exports = {
  listDrift,
  explainDrift,
  traceIssue,
  linkRequirement,
  createFixTask,
  acknowledgeDrift,
  portfolioSummary,
  runScan,
  resolveProjectKey,
  resolveIssueKey,
  isConfirmed,
  setServiceFactory,
};
