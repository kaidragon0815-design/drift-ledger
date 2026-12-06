/**
 * Drift Ledger — application service shared by UI resolvers and Rovo actions.
 * All I/O dependencies are injectable so the orchestration is unit-testable without Forge.
 * Created 2026-12-06.
 */
'use strict';

const engine = require('./engine');
const { compareFindings, buildSnapshot, SEVERITIES } = require('./engine/model');
const { PACKS_BY_KEY } = require('./engine/packs');
const { createStore, createMemoKvs } = require('./storage');
const { createTimings } = require('./timing');
const { createJiraClient, assertProjectKey, assertIssueKey, projectKeyOf } = require('./adapters/jira');
// Lazy requires: the Confluence / Notion adapters and the demo loader (with its fixtures) are only needed
// by scans, config sources and demo loading. Requiring them on first use keeps module evaluation during a
// cold start (e.g. the latency-critical issue panel) smaller. Node caches the module after the first call.
const confluenceAdapter = () => require('./adapters/confluence');
const notionAdapter = () => require('./adapters/notion');
const demoLoader = () => require('./demo/loader');
const { sanitizeMessage } = require('./errors');
const { createNotionAuth } = require('./notionAuth');
const { scoreFindings, trend } = require('./engine/health');
const { observeVersion, withObservedVersion } = require('./engine/history');

const FINDING_ID_RE = /^F-[0-9a-f]{12}$/;

/** Finding ids are `F-` + 12 hex chars (see makeFinding). Anything else is rejected before use. */
function assertFindingId(findingId) {
  const s = String(findingId == null ? '' : findingId).trim();
  if (!FINDING_ID_RE.test(s)) throw new Error('Invalid finding id (expected F- followed by 12 hex characters)');
  return s;
}

/** Thrown when the calling user cannot browse the project; message carries no project data. */
class ProjectAccessError extends Error {
  constructor(projectKey) {
    super(`You do not have permission to browse project ${projectKey} (or it does not exist).`);
    this.name = 'ProjectAccessError';
    this.code = 'FORBIDDEN';
  }
}

/** Thrown when an admin-only resolver is called by a user who is not a Jira administrator. */
class AdminRequiredError extends Error {
  constructor() {
    super('Only Jira administrators can change Drift Ledger settings.');
    this.name = 'AdminRequiredError';
    this.code = 'FORBIDDEN';
  }
}

const RESET_CONFIRM = 'RESET';
const REQ_ID_KEY_RE = /^REQ-[A-Z0-9_-]{1,60}$/;

/** Replace every occurrence of a secret in a message (defence in depth; adapters never include it). */
function redact(message, secret) {
  const m = sanitizeMessage(message);
  return secret && secret.length >= 8 ? m.split(secret).join('***') : m;
}

/** Friendly, token-free message for a failed Notion call. */
function notionErrorMessage(e, token) {
  const status = e && Number.isInteger(e.status) ? e.status : 0;
  if (status === 401) return 'Notion rejected the token (HTTP 401). Paste a current internal integration token.';
  if (status === 403) return 'The integration has no access to this database (HTTP 403). Share the database with the integration (… → Connections).';
  if (status === 404) return 'Database not found (HTTP 404). Check the id and share the database with the integration (… → Connections).';
  if (status === 429) return 'Notion rate limit reached (HTTP 429). Try again in a minute.';
  return redact(e, token);
}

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
  // A service instance lives for one resolver / action invocation, so these per-instance caches are
  // per-invocation: every KVS key is read at most once (see createMemoKvs) and all reads are timed.
  const timings = deps.timings || createTimings(deps.now);
  const store =
    deps.store ||
    createStore(createMemoKvs(() => deps.kvs || require('@forge/kvs').kvs, { track: (p) => timings.track('kvs', p) }));
  let jiraClient = deps.jira || null;
  const jira = () => jiraClient || (jiraClient = createJiraClient());
  const confluence = () => deps.confluence || confluenceAdapter();
  const notion = () => deps.notion || notionAdapter();
  const clock = deps.clock || (() => new Date().toISOString());
  const notionAuth = deps.notionAuth || createNotionAuth(store, { env: deps.env || process.env, clock });

  // Per-invocation cache (a service instance is created per resolver / action call).
  const access = new Map();
  /**
   * Verify via api.asUser() that the caller can browse `projectKey` BEFORE any KVS read/write keyed by
   * that project. KVS is app-scoped, so without this a caller could read/modify another project's ledger.
   */
  async function authorize(projectKey) {
    const pk = assertProjectKey(projectKey);
    if (!access.has(pk)) {
      const client = jira();
      if (typeof client.canBrowseProject !== 'function') throw new Error('Project permission check unavailable');
      access.set(pk, timings.track('authorize', Promise.resolve().then(() => client.canBrowseProject(pk))).then(Boolean));
    }
    let ok;
    try {
      ok = await access.get(pk);
    } catch (e) {
      access.delete(pk);
      throw e;
    }
    if (!ok) throw new ProjectAccessError(pk);
    return pk;
  }

  async function getConfig(projectKey) {
    const saved = await store.getConfig(projectKey);
    return saved ? { ...DEFAULT_CONFIG, ...saved } : { ...DEFAULT_CONFIG, packs: [...DEFAULT_CONFIG.packs] };
  }

  async function demoRequirements(projectKey) {
    const demo = await store.getDemo(projectKey);
    return demo && Array.isArray(demo.requirements) ? demo.requirements : [];
  }

  /**
   * Fetch requirements from all configured sources (errors are collected, not thrown).
   * persist=false keeps the call read-only (used by GET actions); warnings are sanitised either way.
   */
  async function loadRequirements(projectKey, config, { persist = true } = {}) {
    const requirements = [];
    const warnings = [];
    // All sources are fetched in parallel; results and warnings keep the configured order.
    const pageIds = config.confluencePageIds || [];
    const token = config.notionDatabaseId ? await notionAuth.resolveToken() : null;
    const notionWanted = Boolean(config.notionDatabaseId) && Boolean(token);
    const settled = await timings.track(
      'sources',
      Promise.allSettled([
        ...pageIds.map((pageId) => Promise.resolve().then(() => confluence().fetchRequirementsFromPage(pageId))),
        ...(notionWanted
          ? [
              Promise.resolve()
                .then(() => notion().fetchNotionRequirements(config.notionDatabaseId, { token }))
                .then((reqs) => applyNotionHistory(projectKey, reqs || [], { persist })),
            ]
          : []),
      ]),
    );
    pageIds.forEach((pageId, i) => {
      const r = settled[i];
      if (r.status === 'fulfilled') requirements.push(...(r.value || []));
      else warnings.push(`Confluence page ${pageId}: ${sanitizeMessage(r.reason)}`);
    });
    if (config.notionDatabaseId) {
      if (notionWanted) {
        const r = settled[pageIds.length];
        if (r.status === 'fulfilled') requirements.push(...(r.value || []));
        else warnings.push(`Notion database: ${notionErrorMessage(r.reason, token)}`);
      } else {
        warnings.push('Notion database configured but no Notion token is set (Jira settings → Apps → Drift Ledger settings); skipped.');
      }
    }
    if (persist) await store.setReqCache(projectKey, { at: clock(), requirements, warnings });
    return { requirements: [...requirements, ...(await demoRequirements(projectKey))], warnings };
  }

  /**
   * Notion has no property history: compare each row with its stored observed history
   * (reqhist:<pk>:<reqId>) and append a version when (fields, acceptance, status) changed.
   * persist=false computes the same versions without writing (read-only paths).
   */
  async function applyNotionHistory(projectKey, reqs, { persist = true } = {}) {
    const now = clock();
    const seen = new Set();
    const unique = reqs.filter((r) => r && REQ_ID_KEY_RE.test(r.id) && !seen.has(r.id) && seen.add(r.id));
    const observed = await Promise.all(
      unique.map(async (r) => {
        const stored = await store.getReqHistory(projectKey, r.id);
        const obs = observeVersion(stored, r, now);
        if (obs.changed && persist) await store.setReqHistory(projectKey, r.id, obs.history);
        return withObservedVersion(r, obs.history);
      }),
    );
    if (persist && unique.length) {
      const index = await store.getReqHistIndex(projectKey);
      const missing = unique.map((r) => r.id).filter((id) => !index.includes(id));
      if (missing.length) await store.setReqHistIndex(projectKey, [...index, ...missing]);
    }
    return observed;
  }

  /** Cached requirements, else a live fetch. Never writes KVS (safe for GET actions). */
  async function cachedRequirements(projectKey) {
    const cache = await store.getReqCache(projectKey);
    if (!cache) return loadRequirements(projectKey, await getConfig(projectKey), { persist: false });
    return { requirements: [...(cache.requirements || []), ...(await demoRequirements(projectKey))], warnings: cache.warnings || [] };
  }

  async function getOverview({ projectKey }, extra = {}) {
    const pk = await authorize(projectKey);
    const [config, entries, demo, notionStatus] = await Promise.all([getConfig(pk), store.readLedger(pk), store.getDemo(pk), notionAuth.status()]);
    const state = engine.replay(entries);
    const findings = [...state.values()]
      .filter((s) => s.status !== 'resolved' && s.finding)
      .map(withState)
      .sort(compareFindings);
    const lastScanAt = engine.lastScanAt(entries);
    const demoLoaded = Boolean(demo && demo.items && Object.keys(demo.items).length);
    return {
      config,
      summary: engine.summarize(findings),
      findings,
      lastScanAt,
      demoLoaded,
      score: scoreFindings(findings),
      trend: trend(entries),
      onboarding: {
        demoLoaded,
        hasScan: Boolean(lastScanAt),
        sourcesConfigured: Boolean((config.confluencePageIds && config.confluencePageIds.length) || config.notionDatabaseId),
        notionConfigured: Boolean(notionStatus && notionStatus.configured),
      },
      warnings: extra.warnings || [],
    };
  }

  async function runScan({ projectKey }, { by } = {}) {
    const pk = await authorize(projectKey);
    const config = await getConfig(pk);
    const { requirements, warnings } = await loadRequirements(pk, config);
    const workItems = await timings.track('jira', jira().searchProjectIssues(pk));
    const now = clock();
    const { findings } = timings.sync('engine', () => engine.scan({ requirements, workItems, packs: config.packs, now, sourcesComplete: warnings.length === 0 }));
    const entries = await store.readLedger(pk);
    const newEntries = engine.applyScan(entries, findings, { by: by || 'drift-ledger', now });
    await store.appendLedger(pk, newEntries, entries);
    return getOverview({ projectKey: pk }, { warnings });
  }

  /** Requirements from an already-read cache + demo record (no extra KVS read). */
  function requirementsFrom(cache, demo) {
    const demoReqs = demo && Array.isArray(demo.requirements) ? demo.requirements : [];
    return { requirements: [...(cache.requirements || []), ...demoReqs], warnings: cache.warnings || [] };
  }

  /**
   * Issue panel / issue context / trace-issue. Latency-critical, so every independent read starts at once:
   * the BROWSE check, the Jira work item (one GET incl. the link property) and all KVS reads (config,
   * ledger chunks, requirement cache, demo). Nothing is returned (and nothing is written) unless the
   * permission check succeeded: the speculative results are discarded and the permission error is thrown.
   * Serial awaited round-trips: max(authorize, workItem, KVS wave(s)) instead of authorize → reads → cache.
   * If authorize fails, the ledger read is cancelled: KVS gets already in flight may finish (their results
   * are discarded), but no further ledger chunk reads are started.
   */
  async function getIssueTrace({ issueKey }) {
    const key = assertIssueKey(issueKey);
    const pk = assertProjectKey(projectKeyOf(key));
    const authP = authorize(pk);
    const itemP = timings.track('workItem', Promise.resolve().then(() => jira().getWorkItem(key)));
    const cancel = new AbortController();
    const kvsP = Promise.all([getConfig(pk), store.readLedger(pk, { signal: cancel.signal }), store.getReqCache(pk), store.getDemo(pk)]);
    // Speculative reads must never surface as unhandled rejections when authorization fails first.
    itemP.catch(() => {});
    kvsP.catch(() => {});
    try {
      await authP;
    } catch (e) {
      cancel.abort(); // stop starting further ledger chunk reads; the error drops all speculative results
      throw e;
    }
    const [item, [config, entries, cache, demo]] = await Promise.all([itemP, kvsP]);
    const { requirements, warnings } = cache ? requirementsFrom(cache, demo) : await loadRequirements(pk, config, { persist: false });
    const result = timings.sync('engine', () => {
      const scanFn = (input) => engine.scan({ ...input, sourcesComplete: warnings.length === 0 });
      const t = engine.trace(key, { workItems: [item], requirements, packs: config.packs, now: clock(), scanFn });
      const state = engine.replay(entries);
      const findings = t.findings
        .filter((f) => f.ruleId !== 'UNCOVERED_REQUIREMENT')
        .map((f) => {
          const st = state.get(f.id);
          return st ? withState({ ...st, finding: f }) : f;
        });
      const raw = t.requirement ? requirements.find((r) => r && r.id === t.requirement.id && r.url) : null;
      const requirement = t.requirement && raw ? { ...t.requirement, url: raw.url } : t.requirement;
      return { item: t.item, requirement, versionsBehind: t.versionsBehind, findings };
    });
    return { ...result, timings: timings.snapshot() };
  }

  async function acknowledgeFinding({ projectKey, findingId, note }, { by } = {}) {
    const fid = assertFindingId(findingId);
    const pk = await authorize(projectKey);
    const entries = await store.readLedger(pk);
    const add = engine.acknowledge(entries, fid, { by, note: note == null ? note : String(note).slice(0, 500), now: clock() });
    if (!add.length) return { ok: false, error: 'Finding not found or already resolved' };
    await store.appendLedger(pk, add, entries);
    return { ok: true };
  }

  async function saveConfig({ projectKey, confluencePageIds, notionDatabaseId, packs }) {
    const config = normalizeConfig({ confluencePageIds, notionDatabaseId, packs });
    const pk = await authorize(projectKey);
    await store.setConfig(pk, config);
    return { ok: true, config };
  }

  async function loadDemo({ projectKey, scenario = 'all', phase = 1, dryRun = true }, { by } = {}) {
    const { buildDemoDataset, loadDemoIntoJira, resolveScenarios, normalizePhase } = demoLoader();
    resolveScenarios(scenario);
    const ph = normalizePhase(phase);
    if (dryRun !== false) {
      const data = buildDemoDataset({ scenario, phase: ph, keyPrefix: 'DEMO' });
      const { findings, summary } = engine.scan({ ...data, now: DEMO_DRY_RUN_NOW });
      return { created: [], skipped: [], dryRun: true, findingsPreview: { summary, findings } };
    }
    const pk = await authorize(projectKey);
    const { created, skipped, changed } = await loadDemoIntoJira({ jira: jira(), store, projectKey: pk, scenario, phase: ph, now: clock() });
    // Idempotent: re-running a scenario/phase that is already loaded changes nothing (no write, no scan),
    // unless the project was never scanned.
    let overview = changed ? null : await getOverview({ projectKey: pk });
    const noop = Boolean(overview && overview.lastScanAt);
    if (!noop) overview = await runScan({ projectKey: pk }, { by });
    return { created, skipped, dryRun: false, noop, findingsPreview: { summary: overview.summary, findings: overview.findings } };
  }

  async function linkRequirement({ issueKey, requirementId }, { by } = {}) {
    const key = assertIssueKey(issueKey);
    const reqId = String(requirementId || '').trim().toUpperCase();
    if (!/^REQ-[A-Z0-9_-]{1,40}$/.test(reqId)) throw new Error('Invalid requirement id (expected REQ-...)');
    const pk = await authorize(projectKeyOf(key));
    let req = (await cachedRequirements(pk)).requirements.filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    if (!req) {
      const fresh = await loadRequirements(pk, await getConfig(pk));
      req = fresh.requirements.filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    }
    if (!req) throw new Error(`Requirement ${reqId} not found in configured sources`);
    const now = clock();
    // The snapshot records the requirement version as observed now (for Notion: our observed version).
    await jira().setLink(key, {
      requirementId: reqId,
      snapshot: buildSnapshot(req, now),
      requirementSource: req.source || null,
      observedVersion: req.version,
      linkedAt: now,
      linkedBy: by || null,
    });
    return { ok: true, requirementId: reqId, observedVersion: req.version, source: req.source || null };
  }

  async function findFinding(projectKey, findingId) {
    const fid = assertFindingId(findingId);
    const pk = await authorize(projectKey);
    const entries = await store.readLedger(pk);
    const s = engine.replay(entries).get(fid);
    return { pk, fid, entries, state: s && s.finding ? s : null };
  }

  async function createFixTask({ projectKey, findingId }, { by } = {}) {
    const { pk, fid, entries, state } = await findFinding(projectKey, findingId);
    if (!state) throw new Error(`Finding ${fid} not found in project ${pk}`);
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

  /**
   * Rovo/MCP (GET): list current drift. Strictly read-only: if the project has never been scanned,
   * findings are computed in memory (preview) and nothing is written to KVS.
   */
  async function listDrift({ projectKey, severity }) {
    const sev = severity ? String(severity).toLowerCase() : null;
    if (sev && !SEVERITIES.includes(sev)) throw new Error(`severity must be one of ${SEVERITIES.join(', ')}`);
    const pk = await authorize(projectKey);
    let ov = await getOverview({ projectKey: pk });
    let preview = false;
    if (!ov.lastScanAt) {
      const config = await getConfig(pk);
      const { requirements, warnings } = await cachedRequirements(pk);
      const workItems = await timings.track('jira', jira().searchProjectIssues(pk));
      const { findings, summary } = engine.scan({ requirements, workItems, packs: config.packs, now: clock(), sourcesComplete: warnings.length === 0 });
      ov = { ...ov, findings, summary, warnings };
      preview = true;
    }
    const findings = ov.findings.filter((f) => !sev || f.severity === sev);
    return {
      projectKey: pk,
      lastScanAt: ov.lastScanAt,
      preview,
      ...(preview ? { message: 'No scan recorded yet: these findings were computed in memory and not saved. Run a scan from the Drift Ledger project page to record them.' } : {}),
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
    const { pk, fid, state } = await findFinding(projectKey, findingId);
    if (!state) return { findingId: fid, found: false, explanation: `No finding ${fid} exists in the ledger of ${pk}.` };
    return { findingId: fid, found: true, status: state.status, explanation: engine.explain(state.finding), suggestedFix: engine.suggestFix(state.finding) };
  }

  // ---- Admin (Jira administrators only) -------------------------------------------------------------
  let adminCheck = null;
  /** Verify via api.asUser() (GET /mypermissions?permissions=ADMINISTER) before any admin operation. */
  async function assertAdmin() {
    if (!adminCheck) {
      const client = jira();
      if (typeof client.isJiraAdmin !== 'function') throw new Error('Admin permission check unavailable');
      adminCheck = timings.track('authorize', Promise.resolve().then(() => client.isJiraAdmin())).then(Boolean);
    }
    let ok;
    try {
      ok = await adminCheck;
    } catch {
      adminCheck = null;
      ok = false;
    }
    if (!ok) throw new AdminRequiredError();
  }

  function publicNotionStatus(st) {
    return { configured: Boolean(st.configured), last4: st.last4 || null, savedAt: st.savedAt || null, savedBy: st.savedBy || null, source: st.source || null };
  }

  async function getAdminSettings() {
    await assertAdmin();
    const [st, defaults] = await Promise.all([notionAuth.status(), store.getAdminDefaults()]);
    return { notion: publicNotionStatus(st), defaults: { notionDatabaseId: (defaults && defaults.notionDatabaseId) || null } };
  }

  async function saveNotionToken({ token }, { by } = {}) {
    await assertAdmin();
    const saved = await notionAuth.save(token, { by: by || null });
    return { ok: true, notion: { configured: true, last4: saved.last4, savedAt: saved.savedAt } };
  }

  async function clearNotionToken() {
    await assertAdmin();
    await notionAuth.clear();
    return { ok: true };
  }

  /** Read-only Notion query (page_size <= 10). On success the database id becomes the suggested default. */
  async function testNotionConnection({ databaseId }) {
    await assertAdmin();
    const defaults = (await store.getAdminDefaults()) || {};
    const dbId = String(databaseId || defaults.notionDatabaseId || '').trim();
    if (!/^[0-9a-f-]{32,36}$/i.test(dbId)) throw new Error('Invalid Notion database id (expected 32 hex characters, dashes optional)');
    const token = await notionAuth.resolveToken();
    if (!token) return { ok: false, error: 'No Notion token configured. Save an internal integration token first.', databaseTitle: null, rowCount: 0, sampleRequirementIds: [], warnings: [] };
    try {
      const r = await timings.track('notion', notion().testNotionConnection(dbId, { token }));
      await store.setAdminDefaults({ ...defaults, notionDatabaseId: dbId });
      return { ok: true, databaseTitle: r.databaseTitle, rowCount: r.rowCount, hasMore: Boolean(r.hasMore), sampleRequirementIds: r.sampleRequirementIds, warnings: r.warnings || [] };
    } catch (e) {
      return { ok: false, error: notionErrorMessage(e, token), databaseTitle: null, rowCount: 0, sampleRequirementIds: [], warnings: [] };
    }
  }

  /**
   * Delete the demo: ONLY issues that are recorded in demo:<pk> AND still carry the drift-ledger-demo
   * label (checked live) are deleted, as the calling user. Then demo:, ledger chunks, ledgermeta:,
   * reqcache:, reqhist: of the project are cleared (config: is kept). Requires confirm === 'RESET'.
   * Issues whose deletion failed stay recorded in demo:<pk> so a retry can remove them.
   */
  async function resetDemo({ projectKey, confirm }) {
    if (confirm !== RESET_CONFIRM) throw new Error(`Type ${RESET_CONFIRM} to confirm: this deletes the demo issues and clears the Drift Ledger data of the project.`);
    const pk = await authorize(projectKey);
    const { DEMO_LABEL } = demoLoader();
    const demo = (await store.getDemo(pk)) || {};
    const recorded = [...new Set(Object.values(demo.items || {}).map(String))];
    const deleted = [];
    const kept = [];
    const missing = [];
    const failed = [];
    const reasons = {};
    for (const key of recorded) {
      if (projectKeyOf(key) !== pk) {
        kept.push(key);
        reasons[key] = 'not in this project';
        continue;
      }
      let item;
      try {
        item = await jira().getWorkItem(key);
      } catch (e) {
        if (e && e.status === 404) {
          missing.push(key);
          continue;
        }
        kept.push(key);
        failed.push(key);
        reasons[key] = sanitizeMessage(e);
        continue;
      }
      if (!(item.labels || []).includes(DEMO_LABEL)) {
        kept.push(key);
        reasons[key] = `label ${DEMO_LABEL} was removed`;
        continue;
      }
      try {
        const r = await jira().deleteIssue(key);
        if (r === 'deleted') deleted.push(key);
        else if (r === 'missing') missing.push(key);
        else {
          kept.push(key);
          failed.push(key);
          reasons[key] = 'no permission to delete issues';
        }
      } catch (e) {
        kept.push(key);
        failed.push(key);
        reasons[key] = sanitizeMessage(e);
      }
    }
    const kvsCleared = await store.clearProjectData(pk);
    if (failed.length) {
      const items = Object.fromEntries(Object.entries(demo.items || {}).filter(([, k]) => failed.includes(k)));
      await store.setDemo(pk, { items, scenarios: {}, requirements: [], resetPending: true });
    }
    const result = { ok: failed.length === 0, deleted, kept, missing, reasons, kvsCleared };
    if (failed.length) {
      result.error = sanitizeMessage(`Could not delete ${failed.map((k) => `${k} (${reasons[k]})`).join(', ')}; they stay recorded so Reset demo can be retried.`);
    }
    return result;
  }

  return {
    getAdminSettings,
    saveNotionToken,
    clearNotionToken,
    testNotionConnection,
    resetDemo,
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
    timings: () => timings.snapshot(),
  };
}

module.exports = { createService, normalizeConfig, assertFindingId, ProjectAccessError, AdminRequiredError, FINDING_ID_RE, DEFAULT_CONFIG, ALL_PACK_KEYS, RESET_CONFIRM, redact };
