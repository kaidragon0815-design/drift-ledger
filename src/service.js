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
const notionDemo = () => require('./demo/notionDemo');
const { sanitizeMessage, rawMessage } = require('./errors');
const { createNotionAuth } = require('./notionAuth');
const { scoreFindings, trend } = require('./engine/health');
const { observeVersion, withObservedVersion } = require('./engine/history');
const { compactId } = require('./notionId');
const { mapLimit } = require('./concurrency');

const FINDING_ID_RE = /^F-[0-9a-f]{12}$/;
const { NOTION_URL_RE } = engine;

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
const NOTION_DEMO_CONFIRM = 'CONFIRM';
const INVALID_NOTION_ID = 'Invalid Notion database id (expected 32 hex characters, dashes optional)';
const REQ_ID_KEY_RE = /^REQ-[A-Z0-9_-]{1,60}$/;

/**
 * Replace every occurrence of a secret in a message (defence in depth; adapters never include it).
 * The full secret is removed from the UNTRUNCATED message first; sanitizeMessage then masks any other
 * token-shaped text (ntn_/secret_/Bearer) and only then truncates.
 */
function redact(message, secret) {
  const raw = rawMessage(message);
  return sanitizeMessage(secret && secret.length >= 8 ? raw.split(secret).join('***') : raw);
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

const MAX_TRACKED_REQS = 500;
const MAX_INDEX_IDS = 1000;
const PRUNE_AFTER_SCANS = 20;
const HISTORY_CONCURRENCY = 10;
const RESET_CONCURRENCY = 4;
/** loadDemo stops STARTING new demo items after this long (items in flight + the scan still fit in 25 s). */
const DEMO_TIME_BUDGET_MS = 15000;
const REQCACHE_SOFT_LIMIT = 180 * 1024; // Forge KVS values are capped at 240 KiB

/**
 * Keep reqcache:<pk> under the KVS value limit: if the serialized cache is too large, the embedded
 * per-requirement history (only used to date field changes in evidence) is cut to 2 versions, then dropped.
 */
function fitReqCache(cache) {
  const size = (c) => Buffer.byteLength(JSON.stringify(c), 'utf8');
  if (size(cache) <= REQCACHE_SOFT_LIMIT) return cache;
  for (const keep of [2, 0]) {
    const c = { ...cache, requirements: cache.requirements.map((r) => (Array.isArray(r.history) ? { ...r, history: keep ? r.history.slice(-keep) : [] } : r)) };
    if (size(c) <= REQCACHE_SOFT_LIMIT || keep === 0) return c;
  }
  return cache;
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
  // Error messages are fixed text: they never echo the input (a token pasted into the wrong field must not
  // come back in an error shown in the UI).
  for (const id of confluencePageIds) if (!/^\d{1,20}$/.test(id)) throw new Error('Invalid Confluence page id (digits only)');
  if (confluencePageIds.length > 20) throw new Error('At most 20 Confluence pages are supported');
  const rawDb = input.notionDatabaseId ? String(input.notionDatabaseId).trim() : '';
  const notionDatabaseId = rawDb ? compactId(rawDb) : null;
  if (rawDb && !notionDatabaseId) throw new Error(INVALID_NOTION_ID);
  const packs = Array.isArray(input.packs) ? [...new Set(input.packs.map(String))] : [...ALL_PACK_KEYS];
  for (const p of packs) if (!PACKS_BY_KEY.has(p)) throw new Error(`Unknown pack (expected one of ${ALL_PACK_KEYS.join(', ')})`);
  const out = { confluencePageIds, notionDatabaseId, packs };
  if (input.watchedFields !== undefined) {
    const rawWatched = Array.isArray(input.watchedFields)
      ? input.watchedFields
      : String(input.watchedFields || '')
          .split(/[\s,]+/)
          .filter(Boolean);
    const watchedFields = [...new Set(rawWatched.map((f) => String(f).trim()).filter(Boolean))];
    for (const f of watchedFields) if (!/^[A-Za-z][A-Za-z0-9_.-]{0,49}$/.test(f)) throw new Error('Invalid custom watched field name (letters, digits, _, ., - only)');
    if (watchedFields.length > 20) throw new Error('At most 20 custom watched fields are supported');
    out.watchedFields = watchedFields;
  }
  if (input.autoScan !== undefined) {
    out.autoScan = Boolean(input.autoScan);
  }
  return out;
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
  const jira = () => jiraClient || (jiraClient = createJiraClient({ asApp: Boolean(deps.asApp) }));
  const confluence = () => deps.confluence || confluenceAdapter();
  const notion = () => deps.notion || notionAdapter();
  const clock = deps.clock || (() => new Date().toISOString());
  // Wall-clock milliseconds for time budgets (deps.clock may be a simulated clock in tests).
  const nowMs = deps.nowMs || Date.now;
  const demoBudgetMs = Number.isFinite(deps.demoBudgetMs) ? deps.demoBudgetMs : DEMO_TIME_BUDGET_MS;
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
                .then(() => fetchNotion(config.notionDatabaseId, token))
                .then(async (meta) => {
                  const h = await applyNotionHistory(projectKey, meta.requirements, { persist });
                  return { requirements: h.requirements, warnings: [...meta.warnings, ...h.warnings] };
                }),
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
        if (r.status === 'fulfilled') {
          requirements.push(...r.value.requirements);
          // Truncation (hasMore / too many data sources / untracked rows) makes the source incomplete, so
          // the scan runs with sourcesComplete=false and does not report false DANGLING_LINKs.
          for (const w of r.value.warnings) warnings.push(`Notion database: ${redact(w, token)}`);
        } else warnings.push(`Notion database: ${notionErrorMessage(r.reason, token)}`);
      } else {
        warnings.push('Notion database configured but no Notion token is set (Jira settings → Apps → Drift Ledger settings); skipped.');
      }
    }
    if (persist) await store.setReqCache(projectKey, fitReqCache({ at: clock(), requirements, warnings }));
    return { requirements: [...requirements, ...(await demoRequirements(projectKey))], warnings };
  }

  /** Notion rows with completeness metadata (older injected adapters only expose fetchNotionRequirements). */
  async function fetchNotion(databaseId, token) {
    const n = notion();
    if (typeof n.fetchNotionRequirementsWithMeta === 'function') {
      const m = (await n.fetchNotionRequirementsWithMeta(databaseId, { token })) || {};
      return { requirements: Array.isArray(m.requirements) ? m.requirements : [], warnings: Array.isArray(m.warnings) ? m.warnings : [] };
    }
    return { requirements: (await n.fetchNotionRequirements(databaseId, { token })) || [], warnings: [] };
  }

  /**
   * Notion has no property history: compare each row with its stored observed history
   * (reqhist:<pk>:<reqId>) and append a version when (fields, acceptance, status) changed.
   * persist=false computes the same versions without writing (read-only paths).
   * Bounded: at most MAX_TRACKED_REQS rows are tracked (warning beyond), KVS calls run with
   * HISTORY_CONCURRENCY, and ids not seen for PRUNE_AFTER_SCANS observing scans (or beyond MAX_INDEX_IDS)
   * are pruned. Write order keeps every reqhist key reachable from reqhistindex (for clearProjectData):
   * pruned values are deleted first (still indexed), then the index (incl. new ids), then new values.
   * @returns {Promise<{requirements:object[], warnings:string[]}>}
   */
  async function applyNotionHistory(projectKey, reqs, { persist = true } = {}) {
    const now = clock();
    const seen = new Set();
    const unique = reqs.filter((r) => r && REQ_ID_KEY_RE.test(r.id) && !seen.has(r.id) && seen.add(r.id));
    const tracked = unique.slice(0, MAX_TRACKED_REQS);
    const warnings = [];
    if (unique.length > MAX_TRACKED_REQS) {
      warnings.push(`${unique.length} requirements found; observed versions are tracked for the first ${MAX_TRACKED_REQS} only.`);
    }
    if (persist) {
      const index = await store.getReqHistIndex(projectKey);
      const scan = index.scan + 1;
      const current = new Set(tracked.map((r) => r.id));
      const others = Object.keys(index.seen)
        .filter((id) => !current.has(id))
        .sort((a, b) => index.seen[b] - index.seen[a] || (a < b ? -1 : 1)); // most recently seen first
      const room = Math.max(0, MAX_INDEX_IDS - current.size);
      const stale = others.filter((id, i) => i >= room || scan - index.seen[id] > PRUNE_AFTER_SCANS);
      await mapLimit(stale, HISTORY_CONCURRENCY, (id) => store.deleteReqHistory(projectKey, id));
      const next = { ...index.seen };
      for (const id of stale) delete next[id];
      for (const id of current) next[id] = scan;
      await store.setReqHistIndex(projectKey, { v: 2, scan, seen: next });
    }
    const observed = await mapLimit(tracked, HISTORY_CONCURRENCY, async (r) => {
      const stored = await store.getReqHistory(projectKey, r.id);
      const obs = observeVersion(stored, r, now);
      if (obs.changed && persist) await store.setReqHistory(projectKey, r.id, obs.history);
      return withObservedVersion(r, obs.history);
    });
    return { requirements: [...observed, ...unique.slice(MAX_TRACKED_REQS)], warnings };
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

  async function runScan({ projectKey }, { by, background = false } = {}) {
    const pk = background ? assertProjectKey(projectKey) : await authorize(projectKey);
    const config = await getConfig(pk);
    const { requirements, warnings } = await loadRequirements(pk, config);
    const workItems = await timings.track('jira', jira().searchProjectIssues(pk));
    const now = clock();
    const { findings } = timings.sync('engine', () =>
      engine.scan({ requirements, workItems, packs: config.packs, watchedFields: config.watchedFields || [], now, sourcesComplete: warnings.length === 0 }),
    );
    const entries = await store.readLedger(pk);
    const newEntries = engine.applyScan(entries, findings, { by: by || (background ? 'drift-ledger:auto' : 'drift-ledger'), now });
    await store.appendLedger(pk, newEntries, entries);
    if (!background && typeof store.registerAutoScanProject === 'function') {
      await store.registerAutoScanProject(pk).catch(() => {});
    }
    if (background) {
      return { ok: true, projectKey: pk, scannedAt: now, findingCount: findings.length, warnings };
    }
    return getOverview({ projectKey: pk }, { warnings });
  }

  /**
   * Read observed Notion version history for every tracked requirement in this project.
   * Returns an array sorted by most-recently-updated first, with per-version field diffs.
   */
  async function getRequirementHistory({ projectKey }) {
    const pk = await authorize(projectKey);
    const [index, cache] = await Promise.all([store.getReqHistIndex(pk), store.getReqCache(pk)]);
    const ids = Object.keys((index && index.seen) || {}).sort();
    const urlById = new Map();
    const titleById = new Map();
    const packById = new Map();
    for (const r of (cache && cache.requirements) || []) {
      if (!r || !r.id) continue;
      if (r.url) urlById.set(r.id, r.url);
      if (r.title) titleById.set(r.id, r.title);
      if (r.pack) packById.set(r.id, r.pack);
    }
    const histories = await mapLimit(ids, HISTORY_CONCURRENCY, async (reqId) => {
      const h = await store.getReqHistory(pk, reqId);
      if (!h || !Array.isArray(h.versions) || !h.versions.length) return null;
      const versions = h.versions.map((v, i) => {
        const prev = i > 0 ? h.versions[i - 1] : null;
        const changes = [];
        if (prev) {
          const allFields = new Set([...Object.keys(prev.fields || {}), ...Object.keys(v.fields || {})]);
          for (const f of [...allFields].sort()) {
            const oldVal = (prev.fields || {})[f];
            const newVal = (v.fields || {})[f];
            if (JSON.stringify(oldVal ?? null) !== JSON.stringify(newVal ?? null)) {
              changes.push({ field: f, from: oldVal ?? null, to: newVal ?? null });
            }
          }
          if (JSON.stringify(prev.acceptance || []) !== JSON.stringify(v.acceptance || [])) {
            changes.push({ field: 'acceptance', from: (prev.acceptance || []).length + ' line(s)', to: (v.acceptance || []).length + ' line(s)' });
          }
          if (prev.status !== v.status) {
            changes.push({ field: 'status', from: prev.status || 'active', to: v.status || 'active' });
          }
        }
        return {
          version: v.version,
          observedAt: v.observedAt || null,
          lastEditedTime: v.lastEditedTime || null,
          lastEditedBy: v.lastEditedBy || null,
          status: v.status || 'active',
          changes,
        };
      });
      const latest = versions[versions.length - 1];
      return {
        reqId,
        title: titleById.get(reqId) || reqId,
        pack: packById.get(reqId) || 'core',
        url: urlById.get(reqId) || null,
        currentVersion: latest.version,
        lastObservedAt: latest.observedAt || latest.lastEditedTime || null,
        versions: versions.reverse(),
      };
    });
    const items = histories.filter(Boolean).sort((a, b) => b.currentVersion - a.currentVersion || String(b.lastObservedAt || '').localeCompare(String(a.lastObservedAt || '')));
    return { projectKey: pk, items };
  }

  /** Background hourly scheduled scan across all registered auto-scan projects. */
  async function runScheduledScans() {
    const projects = typeof store.getAutoScanProjects === 'function' ? await store.getAutoScanProjects() : [];
    const results = [];
    for (const pk of projects) {
      try {
        const cfg = await getConfig(pk);
        if (cfg.autoScan === false) continue;
        if (!cfg.notionDatabaseId && !(cfg.confluencePageIds && cfg.confluencePageIds.length)) continue;
        const r = await runScan({ projectKey: pk }, { by: 'drift-ledger:scheduled', background: true });
        results.push(r);
      } catch (e) {
        results.push({ ok: false, projectKey: pk, error: sanitizeMessage(e) });
      }
    }
    return { scanned: results.length, results };
  }

  /** Background Jira event trigger: re-scan the project when a linked issue is updated. */
  async function handleIssueUpdatedEvent(event) {
    const issueKey = event && event.issue && event.issue.key ? String(event.issue.key) : null;
    const pk = issueKey ? projectKeyOf(issueKey) : null;
    if (!pk) return { skipped: true, reason: 'no project key in event' };
    const cfg = await getConfig(pk);
    if (cfg.autoScan === false) return { skipped: true, reason: 'autoScan disabled' };
    if (!cfg.notionDatabaseId && !(cfg.confluencePageIds && cfg.confluencePageIds.length)) {
      return { skipped: true, reason: 'no requirement sources configured' };
    }
    return runScan({ projectKey: pk }, { by: 'drift-ledger:issue-event', background: true });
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
      // Same URL allow-list as engine evidence: only Notion page URLs, from the highest observed version.
      const raw = t.requirement
        ? requirements
            .filter((r) => r && r.id === t.requirement.id && r.source === 'notion' && typeof r.url === 'string' && NOTION_URL_RE.test(r.url))
            .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0))[0]
        : null;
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

  async function saveConfig({ projectKey, confluencePageIds, notionDatabaseId, packs, watchedFields, autoScan }) {
    const config = normalizeConfig({ confluencePageIds, notionDatabaseId, packs, watchedFields, autoScan });
    const pk = await authorize(projectKey);
    await store.setConfig(pk, config);
    if (typeof store.registerAutoScanProject === 'function') {
      await store.registerAutoScanProject(pk).catch(() => {});
    }
    return { ok: true, config };
  }

  async function loadDemo({ projectKey, scenario = 'all', phase = 1, dryRun = true }, { by } = {}) {
    const { buildDemoDataset, loadDemoIntoJira, resolveScenarios, normalizePhase } = demoLoader();
    resolveScenarios(scenario);
    const ph = normalizePhase(phase);
    if (dryRun !== false) {
      const data = buildDemoDataset({ scenario, phase: ph, keyPrefix: 'DEMO' });
      const { findings, summary } = engine.scan({ ...data, now: DEMO_DRY_RUN_NOW });
      return { created: [], skipped: [], dryRun: true, findingsPreview: { summary, findings, score: scoreFindings(findings) } };
    }
    const startedAt = nowMs();
    const pk = await authorize(projectKey);
    // Forge resolvers time out after 25 s. Stop starting new demo items once the budget is spent (the scan
    // still has to fit afterwards); the caller re-invokes while `partial` is true and the loader resumes.
    const { created, skipped, changed, partial, progress } = await timings.track(
      'jira',
      loadDemoIntoJira({ jira: jira(), store, projectKey: pk, scenario, phase: ph, now: clock(), deadline: startedAt + demoBudgetMs, nowMs }),
    );
    if (partial) {
      return { created, skipped, dryRun: false, noop: false, partial: true, next: 'call again', progress, findingsPreview: null };
    }
    // Idempotent: re-running a scenario/phase that is already loaded changes nothing (no write, no scan),
    // unless the project was never scanned.
    let overview = changed ? null : await getOverview({ projectKey: pk });
    const noop = Boolean(overview && overview.lastScanAt);
    if (!noop) overview = await runScan({ projectKey: pk }, { by });
    return { created, skipped, dryRun: false, noop, partial: false, progress, findingsPreview: { summary: overview.summary, findings: overview.findings, score: overview.score } };
  }

  /**
   * Notion live demo: create Jira work items linked to the requirements of the project's Notion database.
   * dryRun (default) reads Notion read-only and returns the plan. A real run needs confirm === 'CONFIRM'.
   * The real run first observes the Notion rows exactly like a scan (reqhist persisted), so the snapshot
   * of every item records the CURRENT observed version as the version it was "built against". Idempotent
   * and resumable like loadDemo (same demo record, same time budget and `partial` semantics); a completed
   * run is followed by a scan. Reset demo deletes these items (they carry drift-ledger-demo).
   */
  async function createNotionDemoItems({ projectKey, confirm, dryRun = true }, { by } = {}) {
    const isDry = dryRun !== false;
    if (!isDry && confirm !== NOTION_DEMO_CONFIRM) {
      throw new Error(`Type ${NOTION_DEMO_CONFIRM} to confirm: this creates Jira work items in the project.`);
    }
    const startedAt = nowMs();
    const pk = await authorize(projectKey);
    const { buildNotionDemoPlan, createNotionItemsInJira, NOTION_DEMO_PLAN } = notionDemo();
    const [config, demo] = await Promise.all([getConfig(pk), store.getDemo(pk)]);
    if (!config.notionDatabaseId) throw new Error('No Notion database is configured for this project: add its id in the project configuration first.');
    const now = clock();
    const base = { ok: true, dryRun: isDry, created: [], skipped: [], noop: false, partial: false, warnings: [], plan: [], overview: null };

    // Re-run after a completed run: every planned item is already created and linked → nothing to read or write.
    const recorded = (id) => Boolean(demo && demo.items && demo.items[id] && demo.linked && demo.linked[id]);
    if (!isDry && NOTION_DEMO_PLAN.every((p) => recorded(p.id))) {
      let overview = await getOverview({ projectKey: pk });
      if (!overview.lastScanAt) overview = await runScan({ projectKey: pk }, { by });
      const plan = NOTION_DEMO_PLAN.map((p) => ({ id: p.id, requirementId: p.requirementId, summary: p.summary, issueKey: demo.items[p.id], action: 'exists' }));
      return { ...base, skipped: plan.map((p) => p.issueKey), noop: true, plan, overview };
    }

    const token = await notionAuth.resolveToken();
    if (!token) throw new Error('No Notion token is set (Jira settings → Apps → Drift Ledger settings).');
    // The raw Notion error is never attached (no cause): only the redacted, friendly message leaves here.
    const meta = await timings.track('sources', fetchNotion(config.notionDatabaseId, token)).catch((e) => ({ failed: notionErrorMessage(e, token) }));
    if (meta.failed) throw new Error(`Notion database: ${meta.failed}`);
    // Same history machinery as a scan: a real run records the observed version (persist), a dry run does not.
    const h = await applyNotionHistory(pk, meta.requirements, { persist: !isDry });
    const notionReqs = h.requirements.map((r) => ({ ...r, source: r.source || 'notion' }));
    const { plan, warnings } = buildNotionDemoPlan(notionReqs, { demo, now });
    warnings.unshift(...[...meta.warnings, ...h.warnings].map((w) => `Notion database: ${redact(w, token)}`));
    if (isDry) return { ...base, plan, warnings };

    const reqById = new Map(notionReqs.map((r) => [r.id, r]));
    const toDo = plan.filter((p) => p.action === 'create' || p.action === 'repair');
    if (!toDo.length) {
      let overview = await getOverview({ projectKey: pk });
      if (!overview.lastScanAt) overview = await runScan({ projectKey: pk }, { by });
      return { ...base, skipped: plan.filter((p) => p.issueKey).map((p) => p.issueKey), noop: true, warnings, plan, overview };
    }
    const r = await timings.track(
      'jira',
      createNotionItemsInJira({ jira: jira(), store, projectKey: pk, plan, reqById, now, by: by || null, deadline: startedAt + demoBudgetMs, nowMs }),
    );
    const done = { ...base, created: r.created, skipped: r.skipped, warnings, plan, progress: r.progress };
    if (r.partial) return { ...done, partial: true, next: 'call again' };
    return { ...done, overview: await runScan({ projectKey: pk }, { by }) };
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
    const notionUrls = [...new Set((f.evidence || []).map((e) => e && e.url).filter(Boolean))];
    const linkFooter = notionUrls.length ? `\n\nSource brief: ${notionUrls.join(' ')}` : '';
    const issueKey = await jira().createIssue({
      projectKey: pk,
      summary: `Fix drift: ${f.title}`,
      descriptionText: `${engine.explain(f)}${linkFooter}\n\nDrift Ledger finding ${f.id}.`,
      labels: ['drift-ledger-fix'],
    });
    let linkedTo = null;
    if (f.workItemKey && typeof jira().linkIssues === 'function') {
      const linked = await jira().linkIssues({ inwardKey: issueKey, outwardKey: f.workItemKey, linkType: 'Relates' });
      if (linked) linkedTo = f.workItemKey;
    }
    if (state.status === 'open') {
      await store.appendLedger(pk, engine.acknowledge(entries, f.id, { by, note: `Fix task ${issueKey} created`, now: clock() }), entries);
    }
    return { issueKey, linkedTo };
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
    const dbId = compactId(databaseId || defaults.notionDatabaseId || '');
    if (!dbId) throw new Error(INVALID_NOTION_ID);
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

  /** Delete issues permission in the project (fail-closed; per invocation). */
  async function canDeleteIssues(pk) {
    const client = jira();
    if (typeof client.canDeleteIssues !== 'function') return false;
    try {
      return (await timings.track('authorize', Promise.resolve().then(() => client.canDeleteIssues(pk)))) === true;
    } catch {
      return false;
    }
  }

  /**
   * Delete the demo. Requires confirm === 'RESET', Browse projects AND Delete issues in the project.
   * Nothing is touched (no Jira call beyond the permission checks, no KVS write) when no demo is recorded
   * or the caller cannot delete issues. Otherwise, for each issue recorded in demo:<pk> (4 at a time):
   *  - GET it live; it is deleted only if the LIVE key equals the recorded key (Jira resolves the old key
   *    of a moved issue to the issue under its new key: such an issue is kept, reason 'moved'), it is in
   *    project pk and it still carries the drift-ledger-demo label;
   *  - 404 counts as already gone.
   * The project's Drift Ledger data (demo:, ledger chunks, ledgermeta:, reqcache:, reqhist:*) is cleared
   * ONLY if no recorded, still-labelled issue failed to delete. Otherwise the ledger is kept and demo:<pk>
   * keeps the failed issues (resetPending) so Reset demo can be retried. config: is always kept.
   */
  async function resetDemo({ projectKey, confirm }) {
    if (confirm !== RESET_CONFIRM) throw new Error(`Type ${RESET_CONFIRM} to confirm: this deletes the demo issues and clears the Drift Ledger data of the project.`);
    const pk = await authorize(projectKey);
    const { DEMO_LABEL } = demoLoader();
    const demo = await store.getDemo(pk);
    const recorded = [...new Set(Object.values((demo && demo.items) || {}).map(String))];
    const untouched = { deleted: [], kept: [], missing: [], reasons: {}, kvsCleared: [] };
    if (!recorded.length) {
      return { ok: false, ...untouched, error: 'No demo loaded in this project: nothing was deleted and no Drift Ledger data was cleared.' };
    }
    if (!(await canDeleteIssues(pk))) {
      return { ok: false, ...untouched, error: `You need the Delete issues permission in ${pk} to reset the demo: nothing was deleted and no Drift Ledger data was cleared.` };
    }
    const client = jira();
    const outcomes = await timings.track(
      'jira',
      mapLimit(recorded, RESET_CONCURRENCY, async (key) => {
        if (projectKeyOf(key) !== pk) return { key, kind: 'kept', reason: 'not in this project' };
        let item;
        try {
          item = await client.getWorkItem(key);
        } catch (e) {
          if (e && e.status === 404) return { key, kind: 'missing' };
          return { key, kind: 'failed', reason: sanitizeMessage(e) };
        }
        if (!item || item.key !== key || projectKeyOf(item.key) !== pk) return { key, kind: 'kept', reason: 'moved' };
        if (!(item.labels || []).includes(DEMO_LABEL)) return { key, kind: 'kept', reason: `label ${DEMO_LABEL} was removed` };
        try {
          const r = await client.deleteIssue(key);
          if (r === 'deleted') return { key, kind: 'deleted' };
          if (r === 'missing') return { key, kind: 'missing' };
          return { key, kind: 'failed', reason: 'no permission to delete issues' };
        } catch (e) {
          return { key, kind: 'failed', reason: sanitizeMessage(e) };
        }
      }),
    );
    const of = (kind) => outcomes.filter((o) => o.kind === kind).map((o) => o.key);
    const deleted = of('deleted');
    const missing = of('missing');
    const failed = of('failed');
    const kept = outcomes.filter((o) => o.kind === 'kept' || o.kind === 'failed').map((o) => o.key);
    const reasons = Object.fromEntries(outcomes.filter((o) => o.reason).map((o) => [o.key, o.reason]));
    let kvsCleared = [];
    if (!failed.length) {
      kvsCleared = await store.clearProjectData(pk);
    } else {
      const keep = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([id]) => failed.includes(String((demo.items || {})[id]))));
      await store.setDemo(pk, { ...demo, items: keep(demo.items), linked: keep(demo.linked), resetPending: true });
    }
    const result = { ok: failed.length === 0, deleted, kept, missing, reasons, kvsCleared };
    if (failed.length) {
      result.error = sanitizeMessage(
        `Could not delete ${failed.map((k) => `${k} (${reasons[k]})`).join(', ')}; they stay recorded and the Drift Ledger history was kept, so Reset demo can be retried.`,
      );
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
    getRequirementHistory,
    runScheduledScans,
    handleIssueUpdatedEvent,
    getIssueTrace,
    acknowledgeFinding,
    saveConfig,
    loadDemo,
    createNotionDemoItems,
    linkRequirement,
    createFixTask,
    listDrift,
    explainDrift,
    store,
    timings: () => timings.snapshot(),
  };
}

module.exports = { createService, normalizeConfig, assertFindingId, ProjectAccessError, AdminRequiredError, FINDING_ID_RE, DEFAULT_CONFIG, ALL_PACK_KEYS, RESET_CONFIRM, NOTION_DEMO_CONFIRM, redact, fitReqCache, MAX_TRACKED_REQS, DEMO_TIME_BUDGET_MS };
