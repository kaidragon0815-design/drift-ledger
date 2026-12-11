/**
 * Drift Ledger — application service shared by UI resolvers and Rovo actions.
 * All I/O dependencies are injectable so the orchestration is unit-testable without Forge.
 * Created 2026-12-06.
 */
'use strict';

const engine = require('./engine');
const { compareFindings, buildSnapshot, SEVERITIES, valuesEqual, hashAcceptance } = require('./engine/model');
const { PACKS_BY_KEY } = require('./engine/packs');
const { createStore, createMemoKvs } = require('./storage');
const { createTimings } = require('./timing');
const { createJiraClient, assertProjectKey, assertIssueKey, projectKeyOf } = require('./adapters/jira');
const { FORBIDDEN_FIELD_KEYS, buildReqIdRegex, normalizeReqIdPrefixes } = require('./adapters/text');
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
const { observeVersion, withObservedVersion, effectiveEditTime } = require('./engine/history');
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
const CLEAR_DATA_CONFIRM = 'DELETE ALL';
const NOTION_DEMO_CONFIRM = 'CONFIRM';
const AUTOSCAN_COOLDOWN_MS = 60000;
const SCHEDULED_BUDGET_MS = 25000;
const RELEVANT_CHANGELOG_FIELDS = new Set(['summary', 'status', 'assignee', 'duedate', 'labels', 'fixversions']);
const INVALID_NOTION_ID = 'Invalid Notion database id (expected 32 hex characters, dashes optional)';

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
 * per-requirement history is cut to 2 versions, then dropped, then long strings are bounded.
 */
function fitReqCache(cache) {
  const size = (c) => Buffer.byteLength(JSON.stringify(c), 'utf8');
  if (size(cache) <= REQCACHE_SOFT_LIMIT) return cache;
  for (const keep of [2, 0]) {
    const c = { ...cache, requirements: cache.requirements.map((r) => (Array.isArray(r.history) ? { ...r, history: keep ? r.history.slice(-keep) : [] } : r)) };
    if (size(c) <= REQCACHE_SOFT_LIMIT) return c;
  }
  const clipField = (v) => {
    if (typeof v === 'string') return v.length > 200 ? v.slice(0, 200) : v;
    if (Array.isArray(v)) return v.slice(0, 15).map((x) => (typeof x === 'string' && x.length > 120 ? x.slice(0, 120) : x));
    return v;
  };
  let trimmedReqs = (cache.requirements || []).map((r) => ({
    ...r,
    history: [],
    acceptance: Array.isArray(r.acceptance) ? r.acceptance.slice(0, 10).map((a) => String(a).slice(0, 200)) : [],
    fields: Object.fromEntries(Object.entries(r.fields || {}).slice(0, 20).map(([k, v]) => [k, clipField(v)])),
  }));
  let compact = { ...cache, requirements: trimmedReqs };
  if (size(compact) <= REQCACHE_SOFT_LIMIT) return compact;
  trimmedReqs = trimmedReqs.slice(0, 200);
  compact = { ...compact, requirements: trimmedReqs };
  while (trimmedReqs.length > 0 && size(compact) > REQCACHE_SOFT_LIMIT) {
    trimmedReqs.pop();
    compact = { ...compact, requirements: trimmedReqs };
  }
  return compact;
}

const ALL_PACK_KEYS = [...PACKS_BY_KEY.keys()];
const DEFAULT_CONFIG = Object.freeze({ confluencePageIds: [], notionDatabaseId: null, packs: ALL_PACK_KEYS, autoScan: false });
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
  const notionDatabaseIds =
    input.notionDatabaseIds !== undefined
      ? [
          ...new Set(
            (Array.isArray(input.notionDatabaseIds)
              ? input.notionDatabaseIds
              : String(input.notionDatabaseIds || '').split(/[\s,]+/)
            )
              .map((x) => String(x).trim())
              .filter(Boolean),
          ),
        ]
      : null;
  if (notionDatabaseIds !== null) {
    if (notionDatabaseIds.length > 8) throw new Error('At most 8 Notion databases are supported');
    for (let i = 0; i < notionDatabaseIds.length; i++) {
      const c = compactId(notionDatabaseIds[i]);
      if (!c) throw new Error(INVALID_NOTION_ID);
      notionDatabaseIds[i] = c;
    }
  }
  const rawDb = input.notionDatabaseId ? String(input.notionDatabaseId).trim() : '';
  const singleDb = rawDb ? compactId(rawDb) : null;
  if (rawDb && !singleDb) throw new Error(INVALID_NOTION_ID);
  const notionDatabaseId = notionDatabaseIds !== null ? singleDb || notionDatabaseIds[0] || null : singleDb;
  const packs = Array.isArray(input.packs) ? [...new Set(input.packs.map(String))] : [...ALL_PACK_KEYS];
  for (const p of packs) if (!PACKS_BY_KEY.has(p)) throw new Error(`Unknown pack (expected one of ${ALL_PACK_KEYS.join(', ')})`);
  const out = { confluencePageIds, notionDatabaseId, packs };
  if (notionDatabaseIds !== null) {
    out.notionDatabaseIds = [...new Set([...(notionDatabaseId ? [notionDatabaseId] : []), ...notionDatabaseIds])];
  }
  if (input.reqIdPrefixes !== undefined) {
    const rawPrefixes = Array.isArray(input.reqIdPrefixes)
      ? input.reqIdPrefixes
      : String(input.reqIdPrefixes || '')
          .split(/[\s,]+/)
          .filter(Boolean);
    const cleanedPrefixes = [...new Set(rawPrefixes.map((p) => String(p).trim().toUpperCase()).filter(Boolean))];
    for (const p of cleanedPrefixes) {
      if (!/^[A-Z0-9][A-Z0-9_-]{0,15}$/.test(p)) {
        throw new Error('Invalid requirement ID prefix (letters, digits, _, - only; up to 16 chars)');
      }
    }
    if (cleanedPrefixes.length > 10) throw new Error('At most 10 custom requirement ID prefixes are supported');
    out.reqIdPrefixes = cleanedPrefixes.length ? cleanedPrefixes : ['REQ'];
  }
  if (input.watchedFields !== undefined) {
    const rawWatched = Array.isArray(input.watchedFields)
      ? input.watchedFields
      : String(input.watchedFields || '')
          .split(/[\s,]+/)
          .filter(Boolean);
    const watchedFields = [...new Set(rawWatched.map((f) => String(f).trim()).filter(Boolean))];
    for (const f of watchedFields) {
      if (!/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,49}$/u.test(f) || FORBIDDEN_FIELD_KEYS.has(f)) {
        throw new Error('Invalid custom watched field name (letters, digits, _, ., - only)');
      }
    }
    if (watchedFields.length > 20) throw new Error('At most 20 custom watched fields are supported');
    out.watchedFields = watchedFields;
  }
  if (input.syncLabels !== undefined) {
    out.syncLabels = Boolean(input.syncLabels);
  }
  if (input.ignoreOrphans !== undefined) {
    out.ignoreOrphans = Boolean(input.ignoreOrphans);
  }
  if (input.autoScan !== undefined) {
    out.autoScan = Boolean(input.autoScan);
  }
  return out;
}

function configNotionDbIds(config) {
  const arr =
    Array.isArray(config && config.notionDatabaseIds) && config.notionDatabaseIds.length
      ? config.notionDatabaseIds
      : config && config.notionDatabaseId
        ? [config.notionDatabaseId]
        : [];
  return [...new Set(arr.filter(Boolean))];
}

function computeShipGate(findingsList) {
  const list = Array.isArray(findingsList) ? findingsList : [];
  let openHigh = 0;
  let openMedium = 0;
  let openLow = 0;
  let acknowledged = 0;
  let topRule = null;
  for (const f of list) {
    if (!f || f.status === 'resolved') continue;
    if (f.status === 'acknowledged') {
      acknowledged += 1;
      continue;
    }
    if (f.severity === 'high') {
      openHigh += 1;
      if (!topRule) topRule = f.ruleId || null;
    } else if (f.severity === 'medium') {
      openMedium += 1;
    } else {
      openLow += 1;
    }
  }
  return {
    status: openHigh > 0 ? 'blocked' : openMedium > 0 ? 'strict_blocked' : 'ready',
    blocked: openHigh > 0,
    strictBlocked: openHigh > 0 || openMedium > 0,
    openHigh,
    openMedium,
    openLow,
    acknowledged,
    total: openHigh + openMedium + openLow + acknowledged,
    topRule,
    propertyKey: 'drift-ledger.status',
  };
}

function withState(s, extra = {}) {
  return {
    ...s.finding,
    status: s.status,
    openedAt: s.openedAt,
    acknowledgedAt: s.acknowledgedAt,
    acknowledgedBy: s.acknowledgedBy,
    note: s.note,
    ...(s.expiresAt ? { expiresAt: s.expiresAt } : {}),
    ...(s.reasonCode ? { reasonCode: s.reasonCode } : {}),
    ...(s.fixIssueKey ? { fixIssueKey: s.fixIssueKey } : {}),
    ...extra,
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

  async function authorizeProjectAdmin(projectKey) {
    const pk = await authorize(projectKey);
    const client = jira();
    if (typeof client.canAdministerProject !== 'function') {
      throw new Error('Project admin permission check unavailable');
    }
    const ok = (await timings.track('authorize', Promise.resolve().then(() => client.canAdministerProject(pk)))) === true;
    if (!ok) {
      const err = new Error(`Only project administrators can change configuration or clear data in ${pk}.`);
      err.code = 'FORBIDDEN';
      throw err;
    }
    return pk;
  }

  async function authorizeEditIssues(projectKey) {
    const pk = await authorize(projectKey);
    const client = jira();
    if (typeof client.canEditIssues !== 'function') {
      throw new Error('Edit issues permission check unavailable');
    }
    const ok = (await timings.track('authorize', Promise.resolve().then(() => client.canEditIssues(pk)))) === true;
    if (!ok) {
      const err = new Error(`You need Edit issues permission in ${pk} to update Drift Ledger findings.`);
      err.code = 'FORBIDDEN';
      throw err;
    }
    return pk;
  }

  async function authorizeCreateIssues(projectKey) {
    const pk = await authorizeEditIssues(projectKey);
    const client = jira();
    if (typeof client.canCreateIssues !== 'function') {
      throw new Error('Create issues permission check unavailable');
    }
    const ok = (await timings.track('authorize', Promise.resolve().then(() => client.canCreateIssues(pk)))) === true;
    if (!ok) {
      const err = new Error(`You need Create issues permission in ${pk} to create a fix task.`);
      err.code = 'FORBIDDEN';
      throw err;
    }
    return pk;
  }

  async function getNotionAllowlistPolicy(projectKey) {
    const defaults = await store.getAdminDefaults();
    const allowlist = defaults && Array.isArray(defaults.allowedProjects) ? defaults.allowedProjects.map((x) => String(x).toUpperCase()) : [];
    const allowed = !allowlist.length || allowlist.includes(projectKey);
    return { allowlist, allowed };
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
    const rawRequirements = [];
    const warnings = [];
    const pageIds = config.confluencePageIds || [];
    const dbIds = configNotionDbIds(config);
    const reqIdPrefixes = normalizeReqIdPrefixes(config.reqIdPrefixes);
    const { allowlist, allowed: notionAllowed } = dbIds.length ? await getNotionAllowlistPolicy(projectKey) : { allowlist: [], allowed: true };
    const token = dbIds.length && notionAllowed ? await notionAuth.resolveToken() : null;
    const notionWanted = dbIds.length > 0 && notionAllowed && Boolean(token);
    const settled = await timings.track(
      'sources',
      Promise.allSettled([
        ...pageIds.map((pageId) =>
          Promise.resolve().then(() => confluence().fetchRequirementsFromPage(pageId, { asApp: Boolean(deps.asApp), reqIdPrefixes })),
        ),
        ...(notionWanted
          ? dbIds.map((dbId) => Promise.resolve().then(() => fetchNotion(dbId, token, { reqIdPrefixes })))
          : []),
      ]),
    );
    let sourceFailed = false;
    pageIds.forEach((pageId, i) => {
      const r = settled[i];
      if (r.status === 'fulfilled') {
        const val = r.value;
        const reqList = Array.isArray(val) ? val : (val && val.requirements) || [];
        rawRequirements.push(...reqList);
        if (val && Array.isArray(val.warnings)) {
          for (const w of val.warnings) warnings.push(`Confluence page ${pageId}: ${sanitizeMessage(w)}`);
        }
      } else {
        sourceFailed = true;
        warnings.push(`Confluence page ${pageId}: ${sanitizeMessage(r.reason)}`);
      }
    });
    if (dbIds.length) {
      if (!notionAllowed) {
        sourceFailed = true;
        warnings.push(`Notion database: access is restricted to administrator allowlisted projects (${allowlist.join(', ')}).`);
      } else if (notionWanted) {
        dbIds.forEach((dbId, j) => {
          const r = settled[pageIds.length + j];
          const label = dbIds.length > 1 ? `Notion database ${dbId.slice(0, 8)}` : 'Notion database';
          if (r && r.status === 'fulfilled') {
            rawRequirements.push(...((r.value && r.value.requirements) || []));
            for (const w of (r.value && r.value.warnings) || []) warnings.push(`${label}: ${redact(w, token)}`);
          } else {
            sourceFailed = true;
            warnings.push(`${label}: ${notionErrorMessage(r && r.reason, token)}`);
          }
        });
      } else {
        sourceFailed = true;
        warnings.push('Notion database configured but no Notion token is set (Jira settings → Apps → Drift Ledger settings); skipped.');
      }
    }
    const histResult = rawRequirements.length
      ? await applyNotionHistory(projectKey, rawRequirements, { persist, skipPrune: sourceFailed, reqIdPrefixes })
      : { requirements: [], warnings: [] };
    const requirements = histResult.requirements;
    warnings.push(...(histResult.warnings || []));
    if (persist) {
      const existingCache = sourceFailed ? await store.getReqCache(projectKey) : null;
      if (!sourceFailed || !existingCache || !(existingCache.requirements || []).length) {
        try {
          await store.setReqCache(projectKey, fitReqCache({ at: clock(), requirements, warnings }));
        } catch {
          warnings.push('Requirement cache exceeded storage size limit; running with live data only.');
        }
      }
    }
    return { requirements: [...requirements, ...(await demoRequirements(projectKey))], warnings };
  }

  /** Notion rows with completeness metadata (older injected adapters only expose fetchNotionRequirements). */
  async function fetchNotion(databaseId, token, { reqIdPrefixes } = {}) {
    const n = notion();
    if (typeof n.fetchNotionRequirementsWithMeta === 'function') {
      const m = (await n.fetchNotionRequirementsWithMeta(databaseId, { token, reqIdPrefixes })) || {};
      return { requirements: Array.isArray(m.requirements) ? m.requirements : [], warnings: Array.isArray(m.warnings) ? m.warnings : [] };
    }
    return { requirements: (await n.fetchNotionRequirements(databaseId, { token, reqIdPrefixes })) || [], warnings: [] };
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
  async function applyNotionHistory(projectKey, reqs, { persist = true, skipPrune = false, reqIdPrefixes } = {}) {
    const reqIdRe = buildReqIdRegex(reqIdPrefixes);
    const now = clock();
    const seen = new Set();
    const duplicates = [];
    const unique = [];
    for (const r of reqs || []) {
      const id = String(r?.id || '').trim().toUpperCase();
      if (!reqIdRe.test(id)) continue;
      if (seen.has(id)) {
        duplicates.push(id);
        continue;
      }
      seen.add(id);
      unique.push(id === r.id ? r : { ...r, id });
    }
    const tracked = unique.slice(0, MAX_TRACKED_REQS);
    const warnings = [];
    if (duplicates.length) {
      const dupList = [...new Set(duplicates)];
      warnings.push(`Duplicate REQ-ID(s) ignored (kept first row): ${dupList.slice(0, 5).join(', ')}${dupList.length > 5 ? '…' : ''}.`);
    }
    if (unique.length > MAX_TRACKED_REQS) {
      warnings.push(`${unique.length} requirements found; observed versions are tracked for the first ${MAX_TRACKED_REQS} only.`);
    }
    if (persist && !skipPrune) {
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

  function buildWorkMeta(workItems) {
    const out = {};
    for (const w of workItems || []) {
      if (!w || !w.key) continue;
      out[w.key] = {
        summary: w.summary ? String(w.summary).slice(0, 140) : '',
        status: w.status ? String(w.status).slice(0, 40) : '',
        statusCategory: w.statusCategory || 'new',
        assignee: w.assignee ? String(w.assignee).slice(0, 80) : null,
        ...(w.assigneeAccountId ? { assigneeAccountId: String(w.assigneeAccountId).slice(0, 80) } : {}),
      };
    }
    return out;
  }

  function enrichFindings(findings, workMeta = {}, reqTitles = {}) {
    return findings.map((f) => {
      const wm = f.workItemKey ? workMeta[f.workItemKey] : null;
      const reqTitle = f.requirementId ? reqTitles[f.requirementId] || null : null;
      return {
        ...f,
        ...(reqTitle ? { requirementTitle: reqTitle } : {}),
        ...(wm
          ? {
              workItemSummary: wm.summary,
              workItemStatus: wm.status,
              workItemStatusCategory: wm.statusCategory,
              workItemAssignee: wm.assignee,
              ...(wm.assigneeAccountId ? { workItemAssigneeAccountId: wm.assigneeAccountId } : {}),
            }
          : {}),
      };
    });
  }

  async function currentPermissions(pk) {
    const client = jira();
    if (typeof client.getProjectPermissions === 'function') {
      try {
        const p = await client.getProjectPermissions(pk);
        if (p) return p;
      } catch {
        // fall through to safe defaults
      }
    }
    return null;
  }

  /**
   * Sync per-issue drift summary to Jira Issue Property `drift-ledger.status` on both interactive and background scans
   * so Forge Workflow Validators & Jira Automation stay current in real time with zero extra scopes.
   * Visible Jira labels (`drift-high`) are only synced during interactive user scans (`!background`).
   */
  async function syncIssueDriftStatuses(pk, targetKeys, ledgerEntries, config, { background = false, workItemsByKey } = {}) {
    const client = jira();
    const hasSetProp = typeof client.setDriftStatus === 'function';
    const hasSyncLabels = !background && Boolean(config && config.syncLabels) && typeof client.syncDriftLabels === 'function';
    if (!hasSetProp && !hasSyncLabels) return;
    const keys = [...new Set((targetKeys || []).filter((k) => k && projectKeyOf(k) === pk))].slice(0, 100);
    if (!keys.length) return;
    const replayed = engine.replay(ledgerEntries);
    const byItem = new Map();
    for (const st of replayed.values()) {
      if (!st || st.status === 'resolved' || !st.finding || !st.finding.workItemKey) continue;
      const wk = st.finding.workItemKey;
      if (!byItem.has(wk)) byItem.set(wk, []);
      byItem.get(wk).push(withState(st));
    }
    const updatedAt = clock();
    await mapLimit(keys, 5, async (k) => {
      const gate = computeShipGate(byItem.get(k) || []);
      if (hasSetProp) {
        await client
          .setDriftStatus(k, {
            status: gate.status,
            blocked: gate.blocked,
            openHigh: gate.openHigh,
            openMedium: gate.openMedium,
            openLow: gate.openLow,
            acknowledged: gate.acknowledged,
            total: gate.total,
            topRule: gate.topRule,
            updatedAt,
          })
          .catch(() => {});
      }
      if (hasSyncLabels) {
        const existingLabels = workItemsByKey && workItemsByKey.get(k) ? workItemsByKey.get(k).labels || [] : null;
        const hasLabel = existingLabels ? existingLabels.some((l) => String(l).toLowerCase() === 'drift-high') : null;
        if (gate.openHigh > 0 && hasLabel !== true) {
          await client.syncDriftLabels(k, { add: ['drift-high'] }).catch(() => {});
        } else if (gate.openHigh === 0 && hasLabel !== false) {
          await client.syncDriftLabels(k, { remove: ['drift-high'] }).catch(() => {});
        }
      }
    });
  }

  async function getOverview({ projectKey }, extra = {}) {
    const pk = await authorize(projectKey);
    const [config, entries, demo, notionStatus, scanStatus, cache, permissions] = await Promise.all([
      getConfig(pk),
      store.readLedger(pk),
      store.getDemo(pk),
      notionAuth.status(),
      typeof store.getScanStatus === 'function' ? store.getScanStatus(pk) : Promise.resolve(null),
      store.getReqCache(pk),
      extra.skipPermissions ? Promise.resolve(null) : currentPermissions(pk),
    ]);
    const state = engine.replay(entries);
    const reqTitles = {};
    for (const r of [...((cache && cache.requirements) || []), ...((demo && demo.requirements) || [])]) {
      if (r && r.id && r.title) reqTitles[r.id] = r.title;
    }
    const workMeta = extra.workMeta || (scanStatus && scanStatus.workMeta) || {};
    const rawFindings = [...state.values()]
      .filter((s) => s.status !== 'resolved' && s.finding)
      .map((s) => withState(s))
      .sort(compareFindings);
    const findings = enrichFindings(rawFindings, workMeta, reqTitles);
    const lastScanAt = (scanStatus && scanStatus.lastScanAt) || engine.lastScanAt(entries);
    const demoLoaded = Boolean(demo && demo.items && Object.keys(demo.items).length);
    const persistedWarnings = scanStatus && Array.isArray(scanStatus.warnings) ? scanStatus.warnings : [];
    const warnings = extra.warnings !== undefined ? extra.warnings : persistedWarnings;
    const configStale = Boolean(config.configChangedAt && (!lastScanAt || config.configChangedAt > lastScanAt));
    const ledgerIntegrity = engine.verifyLedgerIntegrity(entries);
    return {
      config,
      summary: engine.summarize(findings),
      findings,
      lastScanAt,
      demoLoaded,
      score: scoreFindings(findings),
      trend: trend(entries),
      ledgerIntegrity,
      onboarding: {
        demoLoaded,
        hasScan: Boolean(lastScanAt),
        sourcesConfigured: Boolean((config.confluencePageIds && config.confluencePageIds.length) || configNotionDbIds(config).length),
        notionConfigured: Boolean(notionStatus && notionStatus.configured),
      },
      warnings,
      ...(scanStatus ? { scanStatus: { ok: scanStatus.ok !== false, at: scanStatus.lastScanAt || scanStatus.at || null, mode: scanStatus.mode || 'manual', error: scanStatus.error || null } } : {}),
      configStale,
      reqTitles,
      ...(permissions ? { permissions } : {}),
    };
  }

  async function runScan({ projectKey }, { by, background = false } = {}) {
    const pk = background ? assertProjectKey(projectKey) : await authorize(projectKey);
    if (background && typeof jira().canBrowseProject === 'function') {
      const accessible = await jira().canBrowseProject(pk).catch(() => false);
      if (!accessible) {
        const msg = 'Background app lacks project browse access (add Drift Ledger to this project permission scheme).';
        if (typeof store.setScanStatus === 'function') {
          await store.setScanStatus(pk, { ok: false, at: clock(), mode: 'background', error: msg, warnings: [] }).catch(() => {});
        }
        return { ok: false, projectKey: pk, error: msg };
      }
    }
    const config = await getConfig(pk);
    const { requirements, warnings } = await loadRequirements(pk, config);
    const workItems = await timings.track('jira', jira().searchProjectIssues(pk));
    const jiraTruncated = Boolean(workItems && workItems.hasMore);
    const securitySkipped = background ? Number(workItems && workItems.securitySkippedCount) || 0 : 0;
    if (jiraTruncated) {
      warnings.push('Jira project has more than 500 issues; scan truncated at 500 items so uncovered/dangling checks stay guarded.');
    }
    if (securitySkipped > 0) {
      warnings.push(`Background scan skipped ${securitySkipped} security-restricted Jira issue(s); existing findings stay open until a manual scan.`);
    }
    const reqSourcesComplete = warnings.every(
      (w) => w.startsWith('Jira project has more than 500') || w.startsWith('Background scan skipped '),
    );
    const sourcesComplete = reqSourcesComplete && !jiraTruncated && securitySkipped === 0;
    const allowResolve = reqSourcesComplete && securitySkipped === 0;
    const now = clock();
    const { findings } = timings.sync('engine', () =>
      engine.scan({
        requirements,
        workItems,
        packs: config.packs,
        watchedFields: config.watchedFields || [],
        ignoreOrphans: Boolean(config.ignoreOrphans),
        now,
        sourcesComplete,
      }),
    );
    const entries = await store.readLedger(pk);
    const newEntries = engine.applyScan(entries, findings, {
      by: by || (background ? 'drift-ledger:auto' : 'drift-ledger'),
      now,
      allowResolve,
      scopeWorkItemKeys: jiraTruncated ? workItems.map((w) => w.key) : null,
      skipNoopScan: background,
    });
    await store.appendLedger(pk, newEntries, entries);
    const latestLedger = [...entries, ...newEntries];
    const workMeta = buildWorkMeta(workItems.filter((w) => findings.some((f) => f.workItemKey === w.key)).slice(0, 200));
    const workItemsByKey = new Map(workItems.filter((w) => w && w.key).map((w) => [w.key, w]));
    const syncKeys = [
      ...new Set([
        ...findings.map((f) => f.workItemKey).filter(Boolean),
        ...newEntries.map((e) => e.finding && e.finding.workItemKey).filter(Boolean),
        ...workItems.filter((w) => w && w.requirementId).map((w) => w.key),
      ]),
    ];
    await syncIssueDriftStatuses(pk, syncKeys, latestLedger, config, { background, workItemsByKey });
    if (typeof store.setScanStatus === 'function') {
      await store
        .setScanStatus(pk, {
          ok: true,
          lastScanAt: now,
          at: now,
          mode: background ? 'background' : 'manual',
          warnings,
          findingCount: findings.length,
          workMeta,
        })
        .catch(() => {});
    }
    if (typeof store.setAutoScanCooldown === 'function') {
      await store.setAutoScanCooldown(pk, { until: nowMs() + AUTOSCAN_COOLDOWN_MS, at: nowMs() }).catch(() => {});
    }
    if (!background) {
      const hasSources = Boolean(configNotionDbIds(config).length || (config.confluencePageIds && config.confluencePageIds.length));
      if (config.autoScan === true && hasSources && typeof store.registerAutoScanProject === 'function') {
        await store.registerAutoScanProject(pk).catch(() => {});
      } else if ((config.autoScan !== true || !hasSources) && typeof store.unregisterAutoScanProject === 'function') {
        await store.unregisterAutoScanProject(pk).catch(() => {});
      }
    }
    if (background) {
      return { ok: true, projectKey: pk, scannedAt: now, findingCount: findings.length, warnings };
    }
    return getOverview({ projectKey: pk }, { warnings, workMeta });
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
    const normStatus = (s) => (String(s || 'active').toLowerCase() === 'deprecated' ? 'deprecated' : 'active');
    const histories = await mapLimit(ids, HISTORY_CONCURRENCY, async (reqId) => {
      const h = await store.getReqHistory(pk, reqId);
      if (!h || !Array.isArray(h.versions) || !h.versions.length) return null;
      const versions = h.versions.map((v, i) => {
        const prev = i > 0 ? h.versions[i - 1] : null;
        const changes = [];
        if (prev) {
          if (normalizeValueForCompare(prev.title || '') !== normalizeValueForCompare(v.title || '')) {
            changes.push({ field: 'title', from: prev.title || null, to: v.title || null });
          }
          const allFields = new Set([...Object.keys(prev.fields || {}), ...Object.keys(v.fields || {})]);
          for (const f of [...allFields].sort()) {
            const oldVal = (prev.fields || {})[f];
            const newVal = (v.fields || {})[f];
            if (!valuesEqual(oldVal, newVal)) {
              changes.push({ field: f, from: oldVal ?? null, to: newVal ?? null });
            }
          }
          if (hashAcceptance(prev.acceptance) !== hashAcceptance(v.acceptance)) {
            const prevLines = Array.isArray(prev.acceptance) ? prev.acceptance.map((x) => String(x).trim()).filter(Boolean) : [];
            const nextLines = Array.isArray(v.acceptance) ? v.acceptance.map((x) => String(x).trim()).filter(Boolean) : [];
            const prevSet = new Set(prevLines);
            const nextSet = new Set(nextLines);
            const added = nextLines.filter((l) => !prevSet.has(l));
            const removed = prevLines.filter((l) => !nextSet.has(l));
            changes.push({
              field: 'acceptance',
              from: removed.length ? removed.join(' | ') : `${prevLines.length} line(s)`,
              to: added.length ? added.join(' | ') : `${nextLines.length} line(s)`,
            });
          }
          const prevSt = normStatus(prev.status);
          const nextSt = normStatus(v.status);
          if (prevSt !== nextSt) {
            changes.push({ field: 'status', from: prevSt, to: nextSt });
          }
        }
        const effAt = effectiveEditTime(v);
        return {
          version: v.version,
          observedAt: v.observedAt || null,
          lastEditedTime: effAt || v.lastEditedTime || null,
          lastEditedBy: v.lastEditedBy || null,
          status: normStatus(v.status),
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
        lastObservedAt: latest.lastEditedTime || latest.observedAt || null,
        versions: versions.reverse(),
      };
    });
    const items = histories
      .filter(Boolean)
      .sort((a, b) => String(b.lastObservedAt || '').localeCompare(String(a.lastObservedAt || '')) || b.currentVersion - a.currentVersion);
    return { projectKey: pk, items };
  }

  /** Background hourly scheduled scan across registered opt-in projects (round-robin cursor prevents starvation). */
  async function runScheduledScans() {
    const startedAt = nowMs();
    const rawProjects = typeof store.getAutoScanProjects === 'function' ? await store.getAutoScanProjects() : [];
    let ordered = [...rawProjects];
    if (ordered.length > 1 && typeof store.getAutoScanCursor === 'function') {
      const cursor = await store.getAutoScanCursor();
      const idx = cursor ? ordered.indexOf(cursor) : -1;
      if (idx >= 0) ordered = [...ordered.slice(idx + 1), ...ordered.slice(0, idx + 1)];
    }
    const results = [];
    let timedOut = false;
    let lastProcessed = null;
    for (const pk of ordered) {
      if (nowMs() - startedAt > SCHEDULED_BUDGET_MS) {
        timedOut = true;
        break;
      }
      lastProcessed = pk;
      try {
        const cfg = await getConfig(pk);
        if (cfg.autoScan !== true || (!cfg.notionDatabaseId && !(cfg.confluencePageIds && cfg.confluencePageIds.length))) {
          if (typeof store.unregisterAutoScanProject === 'function') await store.unregisterAutoScanProject(pk).catch(() => {});
          continue;
        }
        const r = await runScan({ projectKey: pk }, { by: 'drift-ledger:scheduled', background: true });
        results.push(r);
      } catch (e) {
        const msg = sanitizeMessage(e);
        if (typeof store.setScanStatus === 'function') {
          await store.setScanStatus(pk, { ok: false, at: clock(), mode: 'scheduled', error: msg, warnings: [] }).catch(() => {});
        }
        results.push({ ok: false, projectKey: pk, error: msg });
      }
    }
    if (lastProcessed && typeof store.setAutoScanCursor === 'function') {
      await store.setAutoScanCursor(lastProcessed).catch(() => {});
    }
    if (typeof store.setAutoScanHealth === 'function') {
      const failed = results.filter((r) => r && r.ok === false).map((r) => ({ projectKey: r.projectKey, error: r.error || 'Unknown error' }));
      await store
        .setAutoScanHealth({
          lastRunAt: clock(),
          durationMs: Math.max(0, Math.round(nowMs() - startedAt)),
          registeredCount: rawProjects.length,
          scannedCount: results.length,
          timedOut,
          failed,
        })
        .catch(() => {});
    }
    return { scanned: results.length, timedOut, results };
  }

  /** Background Jira event trigger: changelog-filtered, self-event safe, lease-guarded per-project cooldown. */
  async function handleIssueUpdatedEvent(event) {
    const issueKey = event && event.issue && event.issue.key ? String(event.issue.key) : null;
    const pk = issueKey ? projectKeyOf(issueKey) : null;
    if (!pk) return { skipped: true, reason: 'no project key in event' };
    const labels = (event && event.issue && event.issue.fields && Array.isArray(event.issue.fields.labels) ? event.issue.fields.labels : []).map((l) =>
      String(l).toLowerCase(),
    );
    if (labels.includes('drift-ledger-demo') || labels.includes('drift-ledger-fix')) {
      return { skipped: true, reason: 'internal drift-ledger issue event ignored' };
    }
    const cfg = await getConfig(pk);
    if (cfg.autoScan !== true) return { skipped: true, reason: 'autoScan disabled' };
    if (!configNotionDbIds(cfg).length && !(cfg.confluencePageIds && cfg.confluencePageIds.length)) {
      return { skipped: true, reason: 'no requirement sources configured' };
    }
    const items = event && event.changelog && Array.isArray(event.changelog.items) ? event.changelog.items : null;
    if (items && items.length > 0) {
      const watchedSet = new Set((cfg.watchedFields || []).map((f) => String(f).toLowerCase()));
      const isManagedLabelOnly =
        items.every((it) => String((it && (it.fieldId || it.field)) || '').toLowerCase() === 'labels') &&
        items.every((it) => {
          const prev = new Set(String(it.fromString || '').toLowerCase().split(/[\s,]+/).filter(Boolean));
          const next = new Set(String(it.toString || '').toLowerCase().split(/[\s,]+/).filter(Boolean));
          const changed = [...prev, ...next].filter((x) => prev.has(x) !== next.has(x));
          return changed.length > 0 && changed.every((x) => x === 'drift-high' || x === 'drift-ledger-demo' || x === 'drift-ledger-fix');
        });
      if (isManagedLabelOnly) {
        return { skipped: true, reason: 'internal drift-ledger label update ignored' };
      }
      const hasRelevantChange = items.some((it) => {
        const fid = String((it && (it.fieldId || it.field)) || '').toLowerCase();
        return RELEVANT_CHANGELOG_FIELDS.has(fid) || watchedSet.has(fid);
      });
      if (!hasRelevantChange) {
        return { skipped: true, reason: 'unrelated field update ignored' };
      }
    }
    const now = nowMs();
    if (typeof store.getAutoScanCooldown === 'function') {
      const cd = await store.getAutoScanCooldown(pk);
      const lastAt = typeof cd === 'number' ? cd : cd && typeof cd.at === 'number' ? cd.at : null;
      const until = cd && typeof cd.until === 'number' ? cd.until : lastAt != null ? lastAt + AUTOSCAN_COOLDOWN_MS : null;
      if (until !== null && now < until) {
        return { skipped: true, reason: 'cooldown active' };
      }
      if (typeof store.setAutoScanCooldown === 'function') {
        const leaseId = `${now}-${Math.random().toString(36).slice(2, 8)}`;
        await store.setAutoScanCooldown(pk, { until: now + AUTOSCAN_COOLDOWN_MS, at: now, leaseId });
        const check = await store.getAutoScanCooldown(pk, { fresh: true });
        if (check && typeof check === 'object' && check.leaseId && check.leaseId !== leaseId) {
          return { skipped: true, reason: 'cooldown lease contended' };
        }
      }
    }
    try {
      return await runScan({ projectKey: pk }, { by: 'drift-ledger:issue-event', background: true });
    } catch (e) {
      if (typeof store.setAutoScanCooldown === 'function') {
        await store.setAutoScanCooldown(pk, { until: now + 5000, at: now }).catch(() => {});
      }
      throw e;
    }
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
    const permsP = currentPermissions(pk);
    const cancel = new AbortController();
    const kvsP = Promise.all([getConfig(pk), store.readLedger(pk, { signal: cancel.signal }), store.getReqCache(pk), store.getDemo(pk)]);
    // Speculative reads must never surface as unhandled rejections when authorization fails first.
    itemP.catch(() => {});
    permsP.catch(() => {});
    kvsP.catch(() => {});
    try {
      await authP;
    } catch (e) {
      cancel.abort(); // stop starting further ledger chunk reads; the error drops all speculative results
      throw e;
    }
    const [item, [config, entries, cache, demo], permissions] = await Promise.all([itemP, kvsP, permsP]);
    const { requirements, warnings } = cache ? requirementsFrom(cache, demo) : await loadRequirements(pk, config, { persist: false });
    const result = timings.sync('engine', () => {
      const scanFn = (input) =>
        engine.scan({
          ...input,
          watchedFields: config.watchedFields || [],
          ignoreOrphans: Boolean(config.ignoreOrphans),
          sourcesComplete: warnings.length === 0,
        });
      const t = engine.trace(key, {
        workItems: [item],
        requirements,
        packs: config.packs,
        watchedFields: config.watchedFields || [],
        ignoreOrphans: Boolean(config.ignoreOrphans),
        now: clock(),
        scanFn,
      });
      const state = engine.replay(entries);
      const reqTitles = {};
      const availableMap = new Map();
      for (const r of requirements || []) {
        if (!r || !r.id) continue;
        const normId = String(r.id).trim().toUpperCase();
        if (r.title) reqTitles[normId] = r.title;
        if (!availableMap.has(normId) || (Number(r.version) || 1) >= (availableMap.get(normId).version || 1)) {
          availableMap.set(normId, { id: normId, title: r.title || normId, pack: r.pack || 'core', version: r.version || 1, status: r.status || 'active', pageId: r.pageId || null });
        }
      }
      const availableRequirements = [...availableMap.values()].sort((a, b) => a.id.localeCompare(b.id));
      const rawFindings = t.findings
        .filter((f) => f.ruleId !== 'UNCOVERED_REQUIREMENT')
        .map((f) => {
          const st = state.get(f.id);
          return st ? withState({ ...st, finding: f }) : f;
        });
      const findings = enrichFindings(rawFindings, buildWorkMeta([t.item]), reqTitles);
      const raw = t.requirement
        ? requirements
            .filter((r) => r && r.id === t.requirement.id && r.source === 'notion' && typeof r.url === 'string' && NOTION_URL_RE.test(r.url))
            .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0))[0]
        : null;
      const requirement = t.requirement && raw ? { ...t.requirement, url: raw.url } : t.requirement;
      const isNoReq = Array.isArray(t.item && t.item.labels) && t.item.labels.some((l) => String(l).toLowerCase() === 'no-req');
      const linkStatus = !t.item?.requirementId ? (isNoReq ? 'exempt_no_req' : 'unlinked') : requirement ? 'linked' : 'dangling';
      let suggestedRequirement = null;
      if (!t.item?.requirementId && !isNoReq) {
        const hay = `${t.item?.summary || ''} ${t.item?.descriptionText || ''}`;
        const hayUpper = hay.toUpperCase();
        const hayCompact = hay.toLowerCase().replace(/-/g, '');
        for (const r of availableRequirements) {
          const escId = r.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`(^|[^A-Z0-9])${escId}([^A-Z0-9]|$)`).test(hayUpper)) {
            suggestedRequirement = { id: r.id, title: r.title, matchedBy: 'id' };
            break;
          }
          if (r.pageId && hayCompact.includes(String(r.pageId).toLowerCase())) {
            suggestedRequirement = { id: r.id, title: r.title, matchedBy: 'notion_url' };
            break;
          }
        }
      }
      const cleanAvailable = availableRequirements.map(({ pageId: _p, ...rest }) => rest);
      const shipGate = computeShipGate(findings);
      const ledgerIntegrity = engine.verifyLedgerIntegrity(entries);
      return {
        item: t.item,
        requirement,
        versionsBehind: t.versionsBehind,
        findings,
        linkStatus,
        availableRequirements: cleanAvailable,
        ...(suggestedRequirement ? { suggestedRequirement } : {}),
        shipGate,
        ledgerIntegrity,
      };
    });
    return { ...result, ...(permissions ? { permissions } : {}), proofMode: 'deterministic', timings: timings.snapshot() };
  }

  async function ensureFindingInLedger(pk, fid, workItemKey, { by } = {}) {
    const entries = await store.readLedger(pk, { fresh: true });
    let state = engine.replay(entries).get(fid);
    if (state && state.finding) return { entries, state };
    if (!workItemKey) return { entries, state: null };
    const key = assertIssueKey(workItemKey);
    if (projectKeyOf(key) !== pk) return { entries, state: null };
    const traceRes = await getIssueTrace({ issueKey: key });
    const matched = (traceRes.findings || []).find((f) => f.id === fid);
    if (!matched) return { entries, state: null };
    const openBatch = engine.openSingleFinding(entries, matched, { by: by || 'drift-ledger', note: 'opened from issue trace', now: clock() });
    const updated = await store.appendLedger(pk, openBatch, entries);
    state = engine.replay(updated).get(fid);
    return { entries: updated, state: state && state.finding ? state : null };
  }

  async function acknowledgeFinding({ projectKey, findingId, workItemKey, note, expiresAt, reasonCode }, { by } = {}) {
    const pk = await authorizeEditIssues(projectKey);
    const fid = assertFindingId(findingId);
    if (expiresAt !== undefined && expiresAt !== null && String(expiresAt).trim() !== '' && Number.isNaN(Date.parse(expiresAt))) {
      throw new Error('Invalid expiry date (expected YYYY-MM-DD or ISO date)');
    }
    const { entries, state } = await ensureFindingInLedger(pk, fid, workItemKey, { by });
    if (!state) return { ok: false, error: 'Finding not found or already resolved' };
    const cleanNote = note === undefined ? undefined : note === null ? null : String(note).slice(0, 500);
    const add = engine.acknowledge(entries, fid, { by, note: cleanNote, now: clock(), expiresAt, reasonCode });
    if (!add.length) return { ok: false, error: 'Finding not found or already resolved' };
    const updated = await store.appendLedger(pk, add, entries);
    const targetItemKey = state.finding && state.finding.workItemKey;
    if (targetItemKey) {
      const config = await getConfig(pk);
      await syncIssueDriftStatuses(pk, [targetItemKey], updated, config, { background: false });
    }
    return { ok: true };
  }

  async function saveConfig({ projectKey, confluencePageIds, notionDatabaseId, notionDatabaseIds, packs, watchedFields, reqIdPrefixes, syncLabels, ignoreOrphans, autoScan }, { by } = {}) {
    const pk = await authorizeProjectAdmin(projectKey);
    const prev = await store.getConfig(pk);
    const parsed = normalizeConfig({ confluencePageIds, notionDatabaseId, notionDatabaseIds, packs, watchedFields, reqIdPrefixes, syncLabels, ignoreOrphans, autoScan });
    const now = clock();
    const policyChanged =
      !prev ||
      JSON.stringify(prev.confluencePageIds || []) !== JSON.stringify(parsed.confluencePageIds || []) ||
      (prev.notionDatabaseId || null) !== (parsed.notionDatabaseId || null) ||
      JSON.stringify(configNotionDbIds(prev)) !== JSON.stringify(configNotionDbIds(parsed)) ||
      JSON.stringify(normalizeReqIdPrefixes(prev.reqIdPrefixes)) !== JSON.stringify(normalizeReqIdPrefixes(parsed.reqIdPrefixes)) ||
      JSON.stringify(prev.packs || []) !== JSON.stringify(parsed.packs || []) ||
      JSON.stringify(prev.watchedFields || []) !== JSON.stringify(parsed.watchedFields || []);
    const config = {
      ...parsed,
      updatedBy: by || null,
      updatedAt: now,
      ...(policyChanged ? { configChangedAt: now } : prev && prev.configChangedAt ? { configChangedAt: prev.configChangedAt } : {}),
    };
    await store.setConfig(pk, config);
    const hasSources = Boolean(configNotionDbIds(config).length || (config.confluencePageIds && config.confluencePageIds.length));
    if (config.autoScan === true && hasSources && typeof store.registerAutoScanProject === 'function') {
      await store.registerAutoScanProject(pk).catch(() => {});
    } else if ((config.autoScan !== true || !hasSources) && typeof store.unregisterAutoScanProject === 'function') {
      await store.unregisterAutoScanProject(pk).catch(() => {});
    }
    return { ok: true, config };
  }

  function normalizeValueForCompare(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  async function loadDemo({ projectKey, scenario = 'all', phase = 1, dryRun = true, confirm }, { by } = {}) {
    const pk = dryRun !== false ? assertProjectKey(projectKey) : await authorizeProjectAdmin(projectKey);
    const { buildDemoDataset, loadDemoIntoJira, resolveScenarios, normalizePhase } = demoLoader();
    resolveScenarios(scenario);
    const ph = normalizePhase(phase);
    if (dryRun !== false) {
      const data = buildDemoDataset({ scenario, phase: ph, keyPrefix: 'DEMO' });
      const { findings, summary } = engine.scan({ ...data, now: DEMO_DRY_RUN_NOW });
      return { created: [], skipped: [], dryRun: true, findingsPreview: { summary, findings: enrichFindings(findings), score: scoreFindings(findings) } };
    }
    if (confirm !== NOTION_DEMO_CONFIRM) {
      throw new Error(`Type ${NOTION_DEMO_CONFIRM} to confirm: this creates demo Jira work items in the project.`);
    }
    const startedAt = nowMs();
    const { created, skipped, changed, partial, progress } = await timings.track(
      'jira',
      loadDemoIntoJira({ jira: jira(), store, projectKey: pk, scenario, phase: ph, now: clock(), deadline: startedAt + demoBudgetMs, nowMs }),
    );
    if (partial) {
      return { created, skipped, dryRun: false, noop: false, partial: true, next: 'call again', progress, findingsPreview: null };
    }
    let overview = changed ? null : await getOverview({ projectKey: pk });
    const noop = Boolean(overview && overview.lastScanAt);
    if (!noop) overview = await runScan({ projectKey: pk }, { by });
    return { created, skipped, dryRun: false, noop, partial: false, progress, findingsPreview: { summary: overview.summary, findings: overview.findings, score: overview.score } };
  }

  async function createNotionDemoItems({ projectKey, confirm, dryRun = true }, { by } = {}) {
    const isDry = dryRun !== false;
    const pk = isDry ? await authorize(projectKey) : await authorizeProjectAdmin(projectKey);
    if (!isDry && confirm !== NOTION_DEMO_CONFIRM) {
      throw new Error(`Type ${NOTION_DEMO_CONFIRM} to confirm: this creates Jira work items in the project.`);
    }
    const startedAt = nowMs();
    const { buildNotionDemoPlan, createNotionItemsInJira, NOTION_DEMO_PLAN } = notionDemo();
    const [config, demo] = await Promise.all([getConfig(pk), store.getDemo(pk)]);
    if (!config.notionDatabaseId) throw new Error('No Notion database is configured for this project: add its id in the project configuration first.');
    const { allowlist, allowed: notionAllowed } = await getNotionAllowlistPolicy(pk);
    if (!notionAllowed) {
      const err = new Error(`Notion access is restricted to administrator allowlisted projects (${allowlist.join(', ')}).`);
      err.code = 'FORBIDDEN';
      throw err;
    }
    const now = clock();
    const base = { ok: true, dryRun: isDry, created: [], skipped: [], noop: false, partial: false, warnings: [], plan: [], overview: null };

    const recorded = (id) => Boolean(demo && demo.items && demo.items[id] && demo.linked && demo.linked[id]);
    if (!isDry && NOTION_DEMO_PLAN.every((p) => recorded(p.id))) {
      let overview = await getOverview({ projectKey: pk });
      if (!overview.lastScanAt) overview = await runScan({ projectKey: pk }, { by });
      const plan = NOTION_DEMO_PLAN.map((p) => ({ id: p.id, requirementId: p.requirementId, summary: p.summary, issueKey: demo.items[p.id], action: 'exists' }));
      return { ...base, skipped: plan.map((p) => p.issueKey), noop: true, plan, overview };
    }

    const token = await notionAuth.resolveToken();
    if (!token) throw new Error('No Notion token is set (Jira settings → Apps → Drift Ledger settings).');
    const meta = await timings.track('sources', fetchNotion(config.notionDatabaseId, token)).catch((e) => ({ failed: notionErrorMessage(e, token) }));
    if (meta.failed) throw new Error(`Notion database: ${meta.failed}`);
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

  async function previewLinkRequirement({ issueKey, requirementId }) {
    const key = assertIssueKey(issueKey);
    const pk = await authorizeEditIssues(projectKeyOf(key));
    const config = await getConfig(pk);
    const reqId = String(requirementId || '').trim().toUpperCase();
    if (!buildReqIdRegex(config.reqIdPrefixes).test(reqId)) throw new Error('Invalid requirement id format for configured project prefixes');
    const req = (await cachedRequirements(pk)).requirements.filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    if (!req) throw new Error(`Requirement ${reqId} not found in configured sources`);
    return { issueKey: key, projectKey: pk, requirementId: reqId, requirementTitle: req.title || reqId, observedVersion: req.version, source: req.source || null };
  }

  async function linkRequirement({ issueKey, requirementId }, { by } = {}) {
    const key = assertIssueKey(issueKey);
    const pk = await authorizeEditIssues(projectKeyOf(key));
    const config = await getConfig(pk);
    const reqId = String(requirementId || '').trim().toUpperCase();
    if (!buildReqIdRegex(config.reqIdPrefixes).test(reqId)) throw new Error('Invalid requirement id format for configured project prefixes');
    let req = (await cachedRequirements(pk)).requirements.filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    if (!req) {
      const fresh = await loadRequirements(pk, config);
      req = fresh.requirements.filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    }
    if (!req) throw new Error(`Requirement ${reqId} not found in configured sources`);
    const now = clock();
    await jira().setLink(key, {
      requirementId: reqId,
      snapshot: buildSnapshot(req, now),
      requirementSource: req.source || null,
      observedVersion: req.version,
      linkedAt: now,
      linkedBy: by || null,
    });
    if (typeof jira().setDriftStatus === 'function') {
      await jira()
        .setDriftStatus(key, { status: 'ready', blocked: false, openHigh: 0, openMedium: 0, openLow: 0, acknowledged: 0, total: 0, topRule: null, updatedAt: now })
        .catch(() => {});
    }
    return { ok: true, requirementId: reqId, requirementTitle: req.title || reqId, observedVersion: req.version, source: req.source || null };
  }

  async function findFinding(projectKey, findingId) {
    const pk = await authorize(projectKey);
    const fid = assertFindingId(findingId);
    const entries = await store.readLedger(pk);
    const s = engine.replay(entries).get(fid);
    return { pk, fid, entries, state: s && s.finding ? s : null };
  }

  async function previewFixTask({ projectKey, findingId, workItemKey }) {
    const pk = await authorizeCreateIssues(projectKey);
    const fid = assertFindingId(findingId);
    const { state } = await ensureFindingInLedger(pk, fid, workItemKey);
    if (!state) throw new Error(`Finding ${fid} not found in project ${pk}`);
    if (state.status === 'resolved') throw new Error(`Finding ${fid} is already resolved.`);
    const existingKey =
      state.fixIssueKey ||
      (typeof state.note === 'string' && (/^Fix task ([A-Z][A-Z0-9_]+-\d+) created/.exec(state.note) || [])[1]) ||
      null;
    if (existingKey) {
      return { findingId: fid, projectKey: pk, alreadyExisted: true, existingFixIssueKey: existingKey, workItemKey: state.finding.workItemKey || null };
    }
    return {
      findingId: fid,
      projectKey: pk,
      alreadyExisted: false,
      workItemKey: state.finding.workItemKey || null,
      requirementId: state.finding.requirementId || null,
      proposedSummary: `Fix drift: ${state.finding.title}`,
    };
  }

  async function createFixTask({ projectKey, findingId, workItemKey }, { by } = {}) {
    const pk = await authorizeCreateIssues(projectKey);
    const fid = assertFindingId(findingId);
    const { state } = await ensureFindingInLedger(pk, fid, workItemKey, { by });
    if (!state) throw new Error(`Finding ${fid} not found in project ${pk}`);
    if (state.status === 'resolved') throw new Error(`Finding ${fid} is already resolved.`);
    const legacyExisting = typeof state.note === 'string' ? /^Fix task ([A-Z][A-Z0-9_]+-\d+) created/.exec(state.note) : null;
    const existingKey = state.fixIssueKey || (legacyExisting && legacyExisting[1]) || null;
    if (existingKey) {
      return { issueKey: existingKey, linkedTo: state.finding.workItemKey || null, alreadyExisted: true, linked: true };
    }
    const f = state.finding;
    const notionUrls = [...new Set((f.evidence || []).map((e) => (e && typeof e.url === 'string' && NOTION_URL_RE.test(e.url) ? e.url : null)).filter(Boolean))];
    const linkFooter = notionUrls.length ? `\n\nSource brief: ${notionUrls.join(' ')}` : '';
    const issueKey = await jira().createIssue({
      projectKey: pk,
      summary: `Fix drift: ${f.title}`,
      descriptionText: `${engine.explain(f)}${linkFooter}\n\nDrift Ledger finding ${f.id}.`,
      labels: ['drift-ledger-fix'],
    });
    let linkedTo = null;
    let linked = true;
    let linkWarning = null;
    if (f.workItemKey && typeof jira().linkIssues === 'function') {
      try {
        linked = Boolean(await jira().linkIssues({ inwardKey: issueKey, outwardKey: f.workItemKey, linkType: 'Relates' }));
      } catch {
        linked = false;
      }
      if (linked) linkedTo = f.workItemKey;
      else linkWarning = `Fix task ${issueKey} was created, but Jira Relates link to ${f.workItemKey} failed (check Link Issues permission).`;
    }
    // Bypass per-invocation memo and re-read fresh ledger AFTER Jira writes so concurrent scans are preserved.
    const latestEntries = await store.readLedger(pk, { fresh: true });
    const latestState = engine.replay(latestEntries).get(fid);
    if (latestState && latestState.status !== 'resolved') {
      const add = engine.recordFixTask(latestEntries, f.id, { fixIssueKey: issueKey, by, note: `Fix task ${issueKey} created`, now: clock() });
      if (add.length) {
        const updatedLedger = await store.appendLedger(pk, add, latestEntries);
        if (f.workItemKey) {
          const config = await getConfig(pk);
          await syncIssueDriftStatuses(pk, [f.workItemKey], updatedLedger, config, { background: false });
        }
      }
    }
    return { issueKey, linkedTo, linked, ...(linkWarning ? { linkWarning } : {}) };
  }

  /**
   * Rovo/MCP (GET): list current drift with pagination, filters and warnings.
   * Strictly read-only: never writes KVS when unscanned (`preview: true`).
   */
  async function listDrift({ projectKey, severity, status, pack, limit = 50, offset = 0 }) {
    const pk = await authorize(projectKey);
    const sev = severity ? String(severity).toLowerCase() : null;
    if (sev && !SEVERITIES.includes(sev)) throw new Error(`severity must be one of ${SEVERITIES.join(', ')}`);
    const st = status ? String(status).toLowerCase() : null;
    if (st && !['open', 'acknowledged'].includes(st)) throw new Error('status must be one of open, acknowledged');
    const pkFilter = pack ? String(pack).toLowerCase() : null;
    const lim = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || 50));
    const off = Math.max(0, Number.parseInt(offset, 10) || 0);
    let ov = await getOverview({ projectKey: pk, skipPermissions: true });
    let preview = false;
    if (!ov.lastScanAt) {
      const config = await getConfig(pk);
      const { requirements, warnings } = await cachedRequirements(pk);
      const workItems = await timings.track('jira', jira().searchProjectIssues(pk));
      const { findings, summary } = engine.scan({
        requirements,
        workItems,
        packs: config.packs,
        watchedFields: config.watchedFields || [],
        ignoreOrphans: Boolean(config.ignoreOrphans),
        now: clock(),
        sourcesComplete: warnings.length === 0 && !(workItems && workItems.hasMore),
      });
      const reqTitles = {};
      for (const r of requirements || []) if (r && r.id && r.title) reqTitles[r.id] = r.title;
      ov = { ...ov, findings: enrichFindings(findings, buildWorkMeta(workItems), reqTitles), summary, warnings };
      preview = true;
    }
    const filtered = ov.findings.filter((f) => (!sev || f.severity === sev) && (!st || f.status === st) && (!pkFilter || f.pack === pkFilter));
    const page = filtered.slice(off, off + lim);
    const hasMore = off + page.length < filtered.length;
    return {
      projectKey: pk,
      proofMode: 'deterministic',
      lastScanAt: ov.lastScanAt,
      preview,
      configStale: Boolean(ov.configStale),
      ...(ov.ledgerIntegrity ? { ledgerIntegrity: ov.ledgerIntegrity } : {}),
      ...(preview ? { message: 'No scan recorded yet: these findings were computed in memory and not saved. Run a scan from the Drift Ledger project page to record them.' } : {}),
      summary: ov.summary,
      total: filtered.length,
      count: page.length,
      offset: off,
      limit: lim,
      hasMore,
      nextOffset: hasMore ? off + page.length : null,
      truncated: filtered.length > off + page.length,
      warnings: ov.warnings || [],
      findings: page.map((f) => ({
        id: f.id,
        ruleId: f.ruleId,
        severity: f.severity,
        status: f.status,
        pack: f.pack || 'core',
        requirementId: f.requirementId,
        ...(f.requirementTitle ? { requirementTitle: f.requirementTitle } : {}),
        workItemKey: f.workItemKey,
        ...(f.workItemSummary ? { workItemSummary: f.workItemSummary } : {}),
        ...(f.workItemStatus ? { workItemStatus: f.workItemStatus } : {}),
        ...(f.workItemAssignee ? { workItemAssignee: f.workItemAssignee } : {}),
        ...(f.fixIssueKey ? { fixIssueKey: f.fixIssueKey } : {}),
        title: f.title,
        evidence: (f.evidence || []).map((e) => ({
          ...e,
          builtAgainst: e.actual,
          nowRequired: e.expected,
        })),
      })),
    };
  }

  async function explainDrift({ projectKey, findingId }) {
    const { pk, fid, state } = await findFinding(projectKey, findingId);
    if (!state) return { findingId: fid, found: false, ok: false, errorCode: 'NOT_FOUND', proofMode: 'deterministic', explanation: `No finding ${fid} exists in the ledger of ${pk}.` };
    return {
      findingId: fid,
      found: true,
      proofMode: 'deterministic',
      status: state.status,
      ...(state.fixIssueKey ? { fixIssueKey: state.fixIssueKey } : {}),
      explanation: engine.explain(state.finding),
      suggestedFix: engine.suggestFix(state.finding),
      proofChain: engine.proofChain(state.finding),
    };
  }

  // ---- Admin (Jira administrators only) -------------------------------------------------------------
  let adminCheck = null;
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

  function normalizeAllowedProjects(list) {
    const raw = Array.isArray(list) ? list : String(list || '').split(/[\s,]+/).filter(Boolean);
    const out = [];
    for (const item of raw) {
      const pk = assertProjectKey(String(item).trim().toUpperCase());
      if (!out.includes(pk)) out.push(pk);
    }
    return out.slice(0, 50);
  }

  async function getAdminSettings() {
    await assertAdmin();
    const [st, defaults, autoscanHealth, registeredProjects] = await Promise.all([
      notionAuth.status(),
      store.getAdminDefaults(),
      typeof store.getAutoScanHealth === 'function' ? store.getAutoScanHealth() : Promise.resolve(null),
      typeof store.getAutoScanProjects === 'function' ? store.getAutoScanProjects() : Promise.resolve([]),
    ]);
    return {
      notion: publicNotionStatus(st),
      defaults: {
        notionDatabaseId: (defaults && defaults.notionDatabaseId) || null,
        allowedProjects: (defaults && Array.isArray(defaults.allowedProjects) && defaults.allowedProjects) || [],
      },
      autoscanHealth: autoscanHealth ? { ...autoscanHealth, registeredCount: registeredProjects.length } : { registeredCount: registeredProjects.length, lastRunAt: null, failed: [] },
    };
  }

  async function saveNotionToken({ token, verify = false, allowedProjects }, { by } = {}) {
    await assertAdmin();
    if (verify && typeof notion().verifyToken === 'function') {
      await notion().verifyToken(token);
    }
    const saved = await notionAuth.save(token, { by: by || null });
    if (allowedProjects !== undefined) {
      const defaults = (await store.getAdminDefaults()) || {};
      await store.setAdminDefaults({ ...defaults, allowedProjects: normalizeAllowedProjects(allowedProjects) });
    }
    return { ok: true, notion: { configured: true, last4: saved.last4, savedAt: saved.savedAt, savedBy: by || null, source: 'secret' } };
  }

  async function saveAdminPolicy({ allowedProjects }) {
    await assertAdmin();
    const defaults = (await store.getAdminDefaults()) || {};
    const next = { ...defaults, allowedProjects: normalizeAllowedProjects(allowedProjects) };
    await store.setAdminDefaults(next);
    return { ok: true, defaults: { notionDatabaseId: next.notionDatabaseId || null, allowedProjects: next.allowedProjects } };
  }

  async function clearNotionToken() {
    await assertAdmin();
    await notionAuth.clear();
    return { ok: true };
  }

  /** Read-only Notion query (page_size <= 10). Updates default database id only when unset or explicitly requested. */
  async function testNotionConnection({ databaseId, setAsDefault = false }) {
    await assertAdmin();
    const defaults = (await store.getAdminDefaults()) || {};
    const dbId = compactId(databaseId || defaults.notionDatabaseId || '');
    if (!dbId) throw new Error(INVALID_NOTION_ID);
    const token = await notionAuth.resolveToken();
    if (!token) return { ok: false, error: 'No Notion token configured. Save an internal integration token first.', databaseTitle: null, rowCount: 0, sampleRequirementIds: [], warnings: [] };
    try {
      const r = await timings.track('notion', notion().testNotionConnection(dbId, { token }));
      if (!defaults.notionDatabaseId || setAsDefault) {
        await store.setAdminDefaults({ ...defaults, notionDatabaseId: dbId });
      }
      return { ok: true, databaseTitle: r.databaseTitle, rowCount: r.rowCount, hasMore: Boolean(r.hasMore), sampleRequirementIds: r.sampleRequirementIds, warnings: r.warnings || [] };
    } catch (e) {
      return { ok: false, error: notionErrorMessage(e, token), databaseTitle: null, rowCount: 0, sampleRequirementIds: [], warnings: [] };
    }
  }

  async function canDeleteIssues(pk) {
    const client = jira();
    if (typeof client.canDeleteIssues !== 'function') return false;
    try {
      return (await timings.track('authorize', Promise.resolve().then(() => client.canDeleteIssues(pk)))) === true;
    } catch {
      return false;
    }
  }

  async function resetDemo({ projectKey, confirm }) {
    const pk = await authorize(projectKey);
    if (confirm !== RESET_CONFIRM) throw new Error(`Type ${RESET_CONFIRM} to confirm: this deletes the demo issues and clears the Drift Ledger data of the project.`);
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
    const startedAt = nowMs();
    const deadline = startedAt + demoBudgetMs;
    const client = jira();
    const outcomes = [];
    for (let i = 0; i < recorded.length; i += RESET_CONCURRENCY) {
      if (i > 0 && nowMs() >= deadline) {
        for (const rem of recorded.slice(i)) outcomes.push({ key: rem, kind: 'pending', reason: 'time budget reached; run Reset demo again' });
        break;
      }
      const batch = recorded.slice(i, i + RESET_CONCURRENCY);
      const batchRes = await timings.track(
        'jira',
        Promise.all(
          batch.map(async (key) => {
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
        ),
      );
      outcomes.push(...batchRes);
    }
    const of = (kind) => outcomes.filter((o) => o.kind === kind).map((o) => o.key);
    const deleted = of('deleted');
    const missing = of('missing');
    const failed = outcomes.filter((o) => o.kind === 'failed' || o.kind === 'pending').map((o) => o.key);
    const partial = outcomes.some((o) => o.kind === 'pending');
    const kept = outcomes.filter((o) => o.kind === 'kept' || o.kind === 'failed' || o.kind === 'pending').map((o) => o.key);
    const reasons = Object.fromEntries(outcomes.filter((o) => o.reason).map((o) => [o.key, o.reason]));
    let kvsCleared = [];
    if (!failed.length) {
      kvsCleared = await store.clearProjectData(pk);
    } else {
      const keep = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([id]) => failed.includes(String((demo.items || {})[id]))));
      await store.setDemo(pk, { ...demo, items: keep(demo.items), linked: keep(demo.linked), resetPending: true });
    }
    const result = { ok: failed.length === 0, partial, deleted, kept, missing, reasons, kvsCleared };
    if (failed.length) {
      result.error = sanitizeMessage(
        partial
          ? `Deleted ${deleted.length} items before time limit; run Reset demo again to remove the remaining ${failed.length} item(s).`
          : `Could not delete ${failed.map((k) => `${k} (${reasons[k]})`).join(', ')}; they stay recorded and the Drift Ledger history was kept, so Reset demo can be retried.`,
      );
    }
    return result;
  }

  /** Clear all Drift Ledger KVS data and settings for a project (project admin only). */
  async function clearProjectData({ projectKey, confirm, clearLinks = false }) {
    const pk = await authorizeProjectAdmin(projectKey);
    if (confirm !== CLEAR_DATA_CONFIRM && confirm !== `DELETE ${pk}`) {
      throw new Error(`Type DELETE ${pk} (or ${CLEAR_DATA_CONFIRM}) to confirm clearing all Drift Ledger data and settings for this project.`);
    }
    const demo = await store.getDemo(pk);
    const demoKeys = [...new Set(Object.values((demo && demo.items) || {}).map(String))];
    const linksCleared = [];
    if (clearLinks && typeof jira().searchProjectIssues === 'function' && typeof jira().deleteLinkProperty === 'function') {
      const workItems = await jira().searchProjectIssues(pk).catch(() => []);
      const linkedKeys = workItems.filter((w) => w && w.requirementId).map((w) => w.key);
      await mapLimit(linkedKeys, RESET_CONCURRENCY, async (k) => {
        if (await jira().deleteLinkProperty(k).catch(() => false)) linksCleared.push(k);
        if (typeof jira().deleteDriftStatus === 'function') await jira().deleteDriftStatus(k).catch(() => false);
      });
    }
    const kvsCleared =
      typeof store.clearAllProjectData === 'function' ? await store.clearAllProjectData(pk) : await store.clearProjectData(pk);
    return {
      ok: true,
      projectKey: pk,
      kvsCleared,
      linksCleared,
      ...(demoKeys.length ? { demoWarning: `${demoKeys.length} previously created demo issue(s) (${demoKeys.slice(0, 5).join(', ')}) remain in Jira.` } : {}),
    };
  }

  return {
    getAdminSettings,
    saveNotionToken,
    saveAdminPolicy,
    clearNotionToken,
    testNotionConnection,
    resetDemo,
    clearProjectData,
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
    previewLinkRequirement,
    createFixTask,
    previewFixTask,
    listDrift,
    explainDrift,
    store,
    timings: () => timings.snapshot(),
  };
}

module.exports = { createService, normalizeConfig, assertFindingId, ProjectAccessError, AdminRequiredError, FINDING_ID_RE, DEFAULT_CONFIG, ALL_PACK_KEYS, RESET_CONFIRM, CLEAR_DATA_CONFIRM, NOTION_DEMO_CONFIRM, redact, fitReqCache, MAX_TRACKED_REQS, DEMO_TIME_BUDGET_MS };
