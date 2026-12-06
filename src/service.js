/**
 * Drift Ledger — application service shared by UI resolvers and Rovo actions.
 * All I/O dependencies are injectable so the orchestration is unit-testable without Forge.
 * Created 2026-12-06.
 */
'use strict';

const engine = require('./engine');
const { compareFindings, buildSnapshot, SEVERITIES } = require('./engine/model');
const { PACKS_BY_KEY } = require('./engine/packs');
const { createStore } = require('./storage');
const { createJiraClient, assertProjectKey, assertIssueKey, projectKeyOf } = require('./adapters/jira');
const confluenceAdapter = require('./adapters/confluence');
const notionAdapter = require('./adapters/notion');
const { buildDemoDataset, loadDemoIntoJira, resolveScenarios, normalizePhase } = require('./demo/loader');

const ALL_PACK_KEYS = [...PACKS_BY_KEY.keys()];
const DEFAULT_CONFIG = Object.freeze({ confluencePageIds: [], notionDatabaseId: null, packs: ALL_PACK_KEYS });
const DEMO_DRY_RUN_NOW = '2026-12-06T01:00:00.000Z';

/** Validate & normalise a config payload. Throws on invalid input. */
function normalizeConfig(input = {}) {
  const ids = Array.isArray(input.confluencePageIds)
    ? input.confluencePageIds
    : String(input.confluencePageIds || '')
        .split(/[\s,]+/)
        .filter(Boolean);
  const confluencePageIds = [...new Set(ids.map((x) => String(x).trim()).filter(Boolean))];
  for (const id of confluencePageIds) if (!/^\d{1,20}$/.test(id)) throw new Error(`Invalid Confluence page id "${id}" (digits only)`);
  if (confluencePageIds.length > 20) throw new Error('At most 20 Confluence pages are supported');
  let notionDatabaseId = input.notionDatabaseId ? String(input.notionDatabaseId).trim() : null;
  if (notionDatabaseId && !/^[0-9a-f-]{32,36}$/i.test(notionDatabaseId)) throw new Error(`Invalid Notion database id "${notionDatabaseId}"`);
  if (!notionDatabaseId) notionDatabaseId = null;
  const packs = Array.isArray(input.packs) ? [...new Set(input.packs.map(String))] : [...ALL_PACK_KEYS];
  for (const p of packs) if (!PACKS_BY_KEY.has(p)) throw new Error(`Unknown pack "${p}"`);
  return { confluencePageIds, notionDatabaseId, packs };
}

function withState(s) {
  return {
    ...s.finding,
    status: s.status,
    openedAt: s.openedAt,
    acknowledgedAt: s.acknowledgedAt,
    acknowledgedBy: s.acknowledgedBy,
    note: s.note,
  };
}

function createService(deps = {}) {
  const store = deps.store || createStore(deps.kvs);
  let jiraClient = deps.jira || null;
  const jira = () => jiraClient || (jiraClient = createJiraClient());
  const confluence = deps.confluence || confluenceAdapter;
  const notion = deps.notion || notionAdapter;
  const clock = deps.clock || (() => new Date().toISOString());

  async function getConfig(projectKey) {
    const saved = await store.getConfig(projectKey);
    return saved ? { ...DEFAULT_CONFIG, ...saved } : { ...DEFAULT_CONFIG, packs: [...DEFAULT_CONFIG.packs] };
  }

  async function demoRequirements(projectKey) {
    const demo = await store.getDemo(projectKey);
    return demo && Array.isArray(demo.requirements) ? demo.requirements : [];
  }

  /** Fetch requirements from all configured sources (errors are collected, not thrown). */
  async function loadRequirements(projectKey, config) {
    const requirements = [];
    const warnings = [];
    for (const pageId of config.confluencePageIds || []) {
      try {
        requirements.push(...(await confluence.fetchRequirementsFromPage(pageId)));
      } catch (e) {
        warnings.push(`Confluence page ${pageId}: ${e.message}`);
      }
    }
    if (config.notionDatabaseId) {
      if (notion.isEnabled()) {
        try {
          requirements.push(...(await notion.fetchNotionRequirements(config.notionDatabaseId)));
        } catch (e) {
          warnings.push(`Notion database: ${e.message}`);
        }
      } else {
        warnings.push('Notion database configured but NOTION_TOKEN is not set; skipped.');
      }
    }
    await store.setReqCache(projectKey, { at: clock(), requirements, warnings });
    return { requirements: [...requirements, ...(await demoRequirements(projectKey))], warnings };
  }

  async function cachedRequirements(projectKey) {
    const cache = await store.getReqCache(projectKey);
    if (!cache) return (await loadRequirements(projectKey, await getConfig(projectKey))).requirements;
    return [...(cache.requirements || []), ...(await demoRequirements(projectKey))];
  }

  async function getOverview({ projectKey }, extra = {}) {
    const pk = assertProjectKey(projectKey);
    const [config, entries, demo] = await Promise.all([getConfig(pk), store.readLedger(pk), store.getDemo(pk)]);
    const state = engine.replay(entries);
    const findings = [...state.values()]
      .filter((s) => s.status !== 'resolved' && s.finding)
      .map(withState)
      .sort(compareFindings);
    return {
      config,
      summary: engine.summarize(findings),
      findings,
      lastScanAt: engine.lastScanAt(entries),
      demoLoaded: Boolean(demo && demo.items && Object.keys(demo.items).length),
      warnings: extra.warnings || [],
    };
  }

  async function runScan({ projectKey }, { by } = {}) {
    const pk = assertProjectKey(projectKey);
    const config = await getConfig(pk);
    const { requirements, warnings } = await loadRequirements(pk, config);
    const workItems = await jira().searchProjectIssues(pk);
    const now = clock();
    const { findings } = engine.scan({ requirements, workItems, packs: config.packs, now });
    const entries = await store.readLedger(pk);
    const newEntries = engine.applyScan(entries, findings, { by: by || 'drift-ledger', now });
    await store.appendLedger(pk, newEntries, entries);
    return getOverview({ projectKey: pk }, { warnings });
  }

  async function getIssueTrace({ issueKey }) {
    const key = assertIssueKey(issueKey);
    const pk = projectKeyOf(key);
    const [item, config, entries] = await Promise.all([jira().getWorkItem(key), getConfig(pk), store.readLedger(pk)]);
    const requirements = await cachedRequirements(pk);
    const t = engine.trace(key, { workItems: [item], requirements, packs: config.packs, now: clock() });
    const state = engine.replay(entries);
    const findings = t.findings
      .filter((f) => f.ruleId !== 'UNCOVERED_REQUIREMENT')
      .map((f) => {
        const s = state.get(f.id);
        return s ? withState({ ...s, finding: f }) : f;
      });
    return { item: t.item, requirement: t.requirement, versionsBehind: t.versionsBehind, findings };
  }

  async function acknowledgeFinding({ projectKey, findingId, note }, { by } = {}) {
    const pk = assertProjectKey(projectKey);
    const entries = await store.readLedger(pk);
    const add = engine.acknowledge(entries, String(findingId || ''), { by, note, now: clock() });
    if (!add.length) return { ok: false, error: 'Finding not found or already resolved' };
    await store.appendLedger(pk, add, entries);
    return { ok: true };
  }

  async function saveConfig({ projectKey, confluencePageIds, notionDatabaseId, packs }) {
    const pk = assertProjectKey(projectKey);
    const config = normalizeConfig({ confluencePageIds, notionDatabaseId, packs });
    await store.setConfig(pk, config);
    return { ok: true, config };
  }

  async function loadDemo({ projectKey, scenario = 'all', phase = 1, dryRun = true }, { by } = {}) {
    resolveScenarios(scenario);
    const ph = normalizePhase(phase);
    if (dryRun !== false) {
      const data = buildDemoDataset({ scenario, phase: ph, keyPrefix: 'DEMO' });
      const { findings, summary } = engine.scan({ ...data, now: DEMO_DRY_RUN_NOW });
      return { created: [], skipped: [], dryRun: true, findingsPreview: { summary, findings } };
    }
    const pk = assertProjectKey(projectKey);
    const { created, skipped } = await loadDemoIntoJira({ jira: jira(), store, projectKey: pk, scenario, phase: ph, now: clock() });
    const overview = await runScan({ projectKey: pk }, { by });
    return { created, skipped, dryRun: false, findingsPreview: { summary: overview.summary, findings: overview.findings } };
  }

  async function linkRequirement({ issueKey, requirementId }, { by } = {}) {
    const key = assertIssueKey(issueKey);
    const reqId = String(requirementId || '').trim().toUpperCase();
    if (!/^REQ-[A-Z0-9_-]+$/.test(reqId)) throw new Error(`Invalid requirement id "${requirementId}"`);
    const pk = projectKeyOf(key);
    let req = (await cachedRequirements(pk)).filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    if (!req) {
      const fresh = await loadRequirements(pk, await getConfig(pk));
      req = fresh.requirements.filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    }
    if (!req) throw new Error(`Requirement ${reqId} not found in configured sources`);
    const now = clock();
    await jira().setLink(key, { requirementId: reqId, snapshot: buildSnapshot(req, now), linkedAt: now, linkedBy: by || null });
    return { ok: true };
  }

  async function findFinding(projectKey, findingId) {
    const pk = assertProjectKey(projectKey);
    const entries = await store.readLedger(pk);
    const s = engine.replay(entries).get(String(findingId || ''));
    return { pk, entries, state: s && s.finding ? s : null };
  }

  async function createFixTask({ projectKey, findingId }, { by } = {}) {
    const { pk, entries, state } = await findFinding(projectKey, findingId);
    if (!state) throw new Error(`Finding ${findingId} not found in project ${pk}`);
    const f = state.finding;
    const issueKey = await jira().createIssue({
      projectKey: pk,
      summary: `Fix drift: ${f.title}`,
      descriptionText: `${engine.explain(f)}\n\nDrift Ledger finding ${f.id}.`,
      labels: ['drift-ledger-fix'],
    });
    if (state.status === 'open') {
      await store.appendLedger(pk, engine.acknowledge(entries, f.id, { by, note: `Fix task ${issueKey} created`, now: clock() }), entries);
    }
    return { issueKey };
  }

  /** Rovo: list current drift (scans first if the project has never been scanned). */
  async function listDrift({ projectKey, severity }, { by } = {}) {
    const pk = assertProjectKey(projectKey);
    const sev = severity ? String(severity).toLowerCase() : null;
    if (sev && !SEVERITIES.includes(sev)) throw new Error(`severity must be one of ${SEVERITIES.join(', ')}`);
    let ov = await getOverview({ projectKey: pk });
    if (!ov.lastScanAt) ov = await runScan({ projectKey: pk }, { by });
    const findings = ov.findings.filter((f) => !sev || f.severity === sev);
    return {
      projectKey: pk,
      lastScanAt: ov.lastScanAt,
      summary: ov.summary,
      count: findings.length,
      findings: findings.slice(0, 50).map((f) => ({
        id: f.id,
        ruleId: f.ruleId,
        severity: f.severity,
        status: f.status,
        requirementId: f.requirementId,
        workItemKey: f.workItemKey,
        title: f.title,
        evidence: f.evidence,
      })),
      truncated: findings.length > 50,
    };
  }

  async function explainDrift({ projectKey, findingId }) {
    const { state } = await findFinding(projectKey, findingId);
    if (!state) return { findingId, found: false, explanation: `No finding ${findingId} exists in the ledger of ${projectKey}.` };
    return { findingId, found: true, status: state.status, explanation: engine.explain(state.finding), suggestedFix: engine.suggestFix(state.finding) };
  }

  return {
    getConfig,
    getOverview,
    runScan,
    getIssueTrace,
    acknowledgeFinding,
    saveConfig,
    loadDemo,
    linkRequirement,
    createFixTask,
    listDrift,
    explainDrift,
    store,
  };
}

module.exports = { createService, normalizeConfig, DEFAULT_CONFIG, ALL_PACK_KEYS };
