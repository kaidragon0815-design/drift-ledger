/**
 * Drift Ledger — application service shared by UI resolvers and Rovo actions.
 * All I/O dependencies are injectable so the orchestration is unit-testable without Forge.
 * Created 2026-12-06.
 */
'use strict';

const crypto = require('node:crypto');
const engine = require('./engine');
const { compareFindings, buildSnapshot, SEVERITIES, valuesEqual, hashAcceptance } = require('./engine/model');
const { PACKS_BY_KEY } = require('./engine/packs');
const { createStore, createMemoKvs } = require('./storage');
const { createTimings } = require('./timing');
const { createJiraClient, assertProjectKey, assertIssueKey, projectKeyOf } = require('./adapters/jira');
const { isForbiddenFieldKey, buildReqIdRegex, normalizeReqIdPrefixes } = require('./adapters/text');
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
const {
  ensureSiteHmacKey,
  readSiteHmacKey,
  writeJiraCheckpoint,
  recordSiteDeletionAudit,
  verifyDeletionAuditLog,
  getSiteDeletionAudit,
  buildOfflineAuditBundle,
  computeSnapshotHmac,
  verifySnapshotHmac,
} = require('./auditAnchor');
const { detectRequirementMatches } = require('./services/matching');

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
const CLEAR_DATA_CONFIRM = 'DELETE <PROJECT_KEY>';
const NOTION_DEMO_CONFIRM = 'CONFIRM';
const AUTOSCAN_COOLDOWN_MS = 60000;
const SCHEDULED_BUDGET_MS = 25000;
const SCHEDULED_SAFETY_MARGIN_MS = 5000;
const RELEVANT_CHANGELOG_FIELDS = new Set(['summary', 'status', 'assignee', 'duedate', 'labels', 'fixversions', 'attachment']);
const INVALID_NOTION_ID = 'Invalid Notion database id (expected 32 hex characters, dashes optional)';
const REJECTED_RESOLUTIONS = new Set(["won't do", 'wont do', 'duplicate', 'declined', 'cannot reproduce', 'invalid', "won't fix"]);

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
      if (!/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,49}$/u.test(f) || isForbiddenFieldKey(f)) {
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
  if (input.autoRebaselineOnFixDone !== undefined) {
    out.autoRebaselineOnFixDone = Boolean(input.autoRebaselineOnFixDone);
  }
  if (input.auditCheckpointIssueKey !== undefined) {
    const rawKey = input.auditCheckpointIssueKey ? String(input.auditCheckpointIssueKey).trim().toUpperCase() : '';
    out.auditCheckpointIssueKey = rawKey ? assertIssueKey(rawKey) : null;
  }
  if (input.fieldAliases !== undefined) {
    if (input.fieldAliases !== null && (typeof input.fieldAliases !== 'object' || Array.isArray(input.fieldAliases))) {
      throw new Error('fieldAliases must be a key-value map');
    }
    const cleanAliases = {};
    for (const [k, v] of Object.entries(input.fieldAliases || {})) {
      const src = String(k || '').trim();
      const dst = String(v || '').trim();
      if (!src || !dst) continue;
      if (src.length > 60 || dst.length > 60) throw new Error('Custom field alias name exceeds 60 characters');
      if (isForbiddenFieldKey(src) || isForbiddenFieldKey(dst)) {
        throw new Error('Invalid custom field alias key');
      }
      if (Object.keys(cleanAliases).length >= 30) throw new Error('At most 30 custom field aliases are supported');
      cleanAliases[src] = dst;
    }
    if (Object.keys(cleanAliases).length > 0) out.fieldAliases = cleanAliases;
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
  let earliestAckExpiresAt = null;
  let earliestHighAckExpiresMs = null;
  let earliestStrictAckExpiresMs = null;
  let topRule = null;
  for (const f of list) {
    if (!f || f.status === 'resolved') continue;
    if (f.status === 'acknowledged') {
      acknowledged += 1;
      if (f.expiresAt) {
        const ms = Date.parse(f.expiresAt);
        if (!Number.isNaN(ms)) {
          if (earliestAckExpiresAt === null || ms < earliestAckExpiresAt) {
            earliestAckExpiresAt = ms;
          }
          if (f.severity === 'high' && (earliestHighAckExpiresMs === null || ms < earliestHighAckExpiresMs)) {
            earliestHighAckExpiresMs = ms;
          }
          if ((f.severity === 'high' || f.severity === 'medium') && (earliestStrictAckExpiresMs === null || ms < earliestStrictAckExpiresMs)) {
            earliestStrictAckExpiresMs = ms;
          }
        }
      }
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
  const earliestHighAckExpiresAtIso = earliestHighAckExpiresMs !== null ? new Date(earliestHighAckExpiresMs).toISOString() : null;
  const earliestStrictAckExpiresAtIso = earliestStrictAckExpiresMs !== null ? new Date(earliestStrictAckExpiresMs).toISOString() : null;
  return {
    status: openHigh > 0 ? 'blocked' : openMedium > 0 ? 'strict_blocked' : 'ready',
    blocked: openHigh > 0,
    strictBlocked: openHigh > 0 || openMedium > 0,
    openHigh,
    openMedium,
    openLow,
    acknowledged,
    total: openHigh + openMedium + openLow + acknowledged,
    earliestAckExpiresAt,
    earliestHighAckExpiresAtIso,
    earliestStrictAckExpiresAtIso,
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
    const strictAllowlist = Boolean(defaults && defaults.strictAllowlist);
    const allowed = strictAllowlist ? allowlist.includes(projectKey) : (!allowlist.length || allowlist.includes(projectKey));
    return { allowlist, strictAllowlist, allowed };
  }

  async function getConfig(projectKey) {
    const saved = await store.getConfig(projectKey);
    return saved ? { ...DEFAULT_CONFIG, ...saved } : { ...DEFAULT_CONFIG, packs: [...DEFAULT_CONFIG.packs] };
  }

  async function demoRequirements(projectKey) {
    const demo = await store.getDemo(projectKey);
    return demo && Array.isArray(demo.requirements) ? demo.requirements : [];
  }

  const SOURCE_CACHE_TTL_MS = 5 * 60 * 1000;

  /**
   * Fetch requirements from all configured sources (errors are collected, not thrown).
   * persist=false keeps the call read-only (used by GET actions); warnings are sanitised either way.
   * When background=true, app-scoped sourcecache avoids redundant Notion/Confluence fan-out across projects.
   */
  async function loadRequirements(projectKey, config, { persist = true, background = false } = {}) {
    const rawRequirements = [];
    const warnings = [];
    const pageIds = config.confluencePageIds || [];
    const dbIds = configNotionDbIds(config);
    const reqIdPrefixes = normalizeReqIdPrefixes(config.reqIdPrefixes);
    const { allowlist, strictAllowlist, allowed: notionAllowed } = dbIds.length ? await getNotionAllowlistPolicy(projectKey) : { allowlist: [], strictAllowlist: false, allowed: true };
    const token = dbIds.length && notionAllowed ? await notionAuth.resolveToken() : null;
    const notionWanted = dbIds.length > 0 && notionAllowed && Boolean(token);
    const useSharedSourceCache = background && typeof store.getSourceCache === 'function' && typeof store.setSourceCache === 'function';
    const rawPrefixPart = reqIdPrefixes.join('-');
    const prefixPart =
      rawPrefixPart.length <= 48
        ? rawPrefixPart
        : `p${crypto.createHash('sha256').update(rawPrefixPart).digest('hex').slice(0, 12)}`;
    const fieldAliases = config.fieldAliases || null;
    const aliasSig = fieldAliases ? Object.entries(fieldAliases).map(([k, v]) => `${k}=${v}`).sort().join(';') : '';
    const aliasHash = aliasSig ? crypto.createHash('sha256').update(aliasSig).digest('hex').slice(0, 12) : '';
    const prefixSig = `${prefixPart}${aliasHash ? `:a${aliasHash}` : ''}`;
    const fetchConfluencePageCached = async (pageId) => {
      const ck = `conf:${pageId}:${prefixSig}`;
      if (useSharedSourceCache) {
        const hit = await store.getSourceCache(ck).catch(() => null);
        if (hit && Number.isFinite(hit.cachedAtMs) && nowMs() - hit.cachedAtMs < SOURCE_CACHE_TTL_MS) {
          return hit.data;
        }
      }
      const res = await confluence().fetchRequirementsFromPage(pageId, { asApp: Boolean(deps.asApp), reqIdPrefixes, ...(fieldAliases ? { fieldAliases } : {}) });
      if (useSharedSourceCache) {
        const serializable = Array.isArray(res)
          ? {
              requirements: [...res],
              truncated: Boolean(res.truncated),
              parseWarnings: Array.isArray(res.parseWarnings) ? res.parseWarnings : [],
            }
          : res;
        await store.setSourceCache(ck, { cachedAtMs: nowMs(), data: serializable }).catch(() => {});
      }
      return res;
    };
    const fetchNotionDbCached = async (dbId) => {
      const ck = `notion:${dbId}:${prefixSig}`;
      if (useSharedSourceCache) {
        const hit = await store.getSourceCache(ck).catch(() => null);
        if (hit && Number.isFinite(hit.cachedAtMs) && nowMs() - hit.cachedAtMs < SOURCE_CACHE_TTL_MS) {
          return hit.data;
        }
      }
      const res = await fetchNotion(dbId, token, { reqIdPrefixes, ...(fieldAliases ? { fieldAliases } : {}) });
      if (useSharedSourceCache) {
        await store.setSourceCache(ck, { cachedAtMs: nowMs(), data: res }).catch(() => {});
      }
      return res;
    };
    const settled = await timings.track(
      'sources',
      Promise.allSettled([
        ...pageIds.map((pageId) => Promise.resolve().then(() => fetchConfluencePageCached(pageId))),
        ...(notionWanted ? dbIds.map((dbId) => Promise.resolve().then(() => fetchNotionDbCached(dbId))) : []),
      ]),
    );
    let sourceFailed = false;
    pageIds.forEach((pageId, i) => {
      const r = settled[i];
      if (r.status === 'fulfilled') {
        const val = r.value;
        const reqList = Array.isArray(val) ? val : (val && val.requirements) || [];
        rawRequirements.push(...reqList);
        if (val && val.truncated) {
          warnings.push(`Confluence page ${pageId}: table exceeded 500-row cap; trailing rows were omitted.`);
        }
        if (val && Array.isArray(val.parseWarnings) && val.parseWarnings.length) {
          if (/^Detected \d+ table/i.test(val.parseWarnings[0])) {
            warnings.push(sanitizeMessage(val.parseWarnings[0]));
          } else {
            warnings.push(`Confluence page ${pageId}: skipped ${val.parseWarnings.length} invalid row(s) (${sanitizeMessage(val.parseWarnings[0])}).`);
          }
        }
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
        warnings.push(
          strictAllowlist && allowlist.length === 0
            ? 'Notion database: blocked by strict allowlist mode (no projects allowlisted in Drift Ledger admin settings).'
            : `Notion database: access is restricted to administrator allowlisted projects (${allowlist.join(', ')}).`,
        );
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
          const payload = { at: clock(), requirements, warnings };
          const fitsSingle = Buffer.byteLength(JSON.stringify(payload), 'utf8') <= REQCACHE_SOFT_LIMIT;
          let toStore = payload;
          if (!fitsSingle) {
            for (const keep of [2, 0]) {
              const shrunk = {
                ...payload,
                requirements: requirements.map((r) => (Array.isArray(r.history) ? { ...r, history: keep ? r.history.slice(-keep) : [] } : r)),
              };
              if (Buffer.byteLength(JSON.stringify(shrunk), 'utf8') <= REQCACHE_SOFT_LIMIT) {
                toStore = shrunk;
                break;
              }
            }
          }
          // When trimmed history still exceeds single-key limit, store.setReqCache shards all requirements without dropping >200 rows.
          await store.setReqCache(projectKey, toStore);
        } catch {
          warnings.push('Requirement cache exceeded storage size limit; running with live data only.');
        }
      }
    }
    return { requirements: [...requirements, ...(await demoRequirements(projectKey))], warnings };
  }

  /** Notion rows with completeness metadata (older injected adapters only expose fetchNotionRequirements). */
  async function fetchNotion(databaseId, token, { reqIdPrefixes, fieldAliases } = {}) {
    const n = notion();
    if (typeof n.fetchNotionRequirementsWithMeta === 'function') {
      const m = (await n.fetchNotionRequirementsWithMeta(databaseId, { token, reqIdPrefixes, fieldAliases })) || {};
      return { requirements: Array.isArray(m.requirements) ? m.requirements : [], warnings: Array.isArray(m.warnings) ? m.warnings : [] };
    }
    return { requirements: (await n.fetchNotionRequirements(databaseId, { token, reqIdPrefixes, fieldAliases })) || [], warnings: [] };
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
      if (typeof store.deleteReqHistoriesBatch === 'function') {
        await store.deleteReqHistoriesBatch(projectKey, stale);
      } else {
        await mapLimit(stale, HISTORY_CONCURRENCY, (id) => store.deleteReqHistory(projectKey, id));
      }
      const next = Object.assign(Object.create(null), index.seen);
      for (const id of stale) delete next[id];
      for (const id of current) next[id] = scan;
      await store.setReqHistIndex(projectKey, { v: 2, scan, seen: next });
    }
    let observed;
    if (typeof store.getReqHistoriesBatch === 'function' && typeof store.setReqHistoriesBatch === 'function') {
      const existingMap = await store.getReqHistoriesBatch(projectKey, tracked.map((r) => r.id));
      const changedMap = new Map();
      observed = tracked.map((r) => {
        const obs = observeVersion(existingMap.get(r.id) || null, r, now);
        if (obs.changed && persist) changedMap.set(r.id, obs.history);
        return withObservedVersion(r, obs.history);
      });
      if (persist && changedMap.size > 0) {
        await store.setReqHistoriesBatch(projectKey, changedMap);
      }
    } else {
      observed = await mapLimit(tracked, HISTORY_CONCURRENCY, async (r) => {
        const stored = await store.getReqHistory(projectKey, r.id);
        const obs = observeVersion(stored, r, now);
        if (obs.changed && persist) await store.setReqHistory(projectKey, r.id, obs.history);
        return withObservedVersion(r, obs.history);
      });
    }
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
   * Delta-sync per-issue drift summary to Jira Issue Property `drift-ledger.status` (no 100-item hard cap).
   * Writes only when an issue's gate signature changed vs `gatecache:<pk>` and surfaces failed keys as warnings.
   */
  async function syncIssueDriftStatuses(pk, targetKeys, ledgerEntries, config, { background = false, workItemsByKey, stateOverride = null } = {}) {
    const client = jira();
    const hasSetProp = typeof client.setDriftStatus === 'function';
    const hasSyncLabels = !background && Boolean(config && config.syncLabels) && typeof client.syncDriftLabels === 'function';
    if (!hasSetProp && !hasSyncLabels) return { syncedCount: 0, failedKeys: [] };
    const keys = [...new Set((targetKeys || []).filter((k) => k && projectKeyOf(k) === pk))];
    if (!keys.length) return { syncedCount: 0, failedKeys: [] };
    const now = clock();
    const replayed = stateOverride || engine.replay(ledgerEntries, { now });
    const byItem = new Map();
    for (const st of replayed.values()) {
      if (!st || st.status === 'resolved' || !st.finding || !st.finding.workItemKey) continue;
      const wk = st.finding.workItemKey;
      if (!byItem.has(wk)) byItem.set(wk, []);
      byItem.get(wk).push(withState(st));
    }
    const prevCache = typeof store.getGateCache === 'function' ? await store.getGateCache(pk).catch(() => ({})) : {};
    const nextCache = { ...prevCache };
    const failedKeys = [];
    let syncedCount = 0;
    const updatedAt = now;
    await mapLimit(keys, 5, async (k) => {
      const gate = computeShipGate(byItem.get(k) || []);
      const sig = `${gate.status}|${gate.openHigh}|${gate.openMedium}|${gate.openLow}|${gate.acknowledged}|${gate.earliestAckExpiresAt || ''}|${gate.earliestHighAckExpiresAtIso || ''}|${gate.earliestStrictAckExpiresAtIso || ''}|${gate.topRule || ''}`;
      if (hasSetProp && (keys.length === 1 || prevCache[k] !== sig)) {
        try {
          await client.setDriftStatus(k, {
            status: gate.status,
            blocked: gate.blocked,
            openHigh: gate.openHigh,
            openMedium: gate.openMedium,
            openLow: gate.openLow,
            acknowledged: gate.acknowledged,
            total: gate.total,
            earliestAckExpiresAt: gate.earliestAckExpiresAt,
            earliestHighAckExpiresAtIso: gate.earliestHighAckExpiresAtIso,
            earliestStrictAckExpiresAtIso: gate.earliestStrictAckExpiresAtIso,
            topRule: gate.topRule,
            updatedAt,
          });
          nextCache[k] = sig;
          syncedCount += 1;
        } catch (e) {
          failedKeys.push({ key: k, error: sanitizeMessage(e) });
        }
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
    if (hasSetProp && typeof store.setGateCache === 'function' && (syncedCount > 0 || Object.keys(prevCache).length === 0)) {
      await store.setGateCache(pk, nextCache).catch(() => {});
    }
    return { syncedCount, failedKeys };
  }

  async function buildAndSavePortfolioProject(pk, ledgerEntries, warnings, now, { stateOverride = null } = {}) {
    if (typeof store.upsertPortfolioProject !== 'function') return;
    const replayed = stateOverride || engine.replay(ledgerEntries, { now });
    let openHigh = 0;
    let openTotal = 0;
    let ackExpiringSoon = 0;
    let ageMsSum = 0;
    let ageCount = 0;
    const nowMsVal = Date.parse(now);
    const sevenDaysMs = 7 * 86400000;
    for (const s of replayed.values()) {
      if (!s || s.status === 'resolved' || !s.finding) continue;
      if (s.status === 'open') {
        openTotal += 1;
        if (s.finding.severity === 'high') openHigh += 1;
        const openedMs = s.openedAt ? Date.parse(s.openedAt) : NaN;
        if (!Number.isNaN(nowMsVal) && !Number.isNaN(openedMs) && nowMsVal >= openedMs) {
          ageMsSum += nowMsVal - openedMs;
          ageCount += 1;
        }
      } else if (s.status === 'acknowledged' && s.expiresAt) {
        const expMs = Date.parse(s.expiresAt);
        if (!Number.isNaN(nowMsVal) && !Number.isNaN(expMs) && expMs >= nowMsVal && expMs - nowMsVal <= sevenDaysMs) {
          ackExpiringSoon += 1;
        }
      }
    }
    const openFindings = [...replayed.values()].filter((s) => s && s.status !== 'resolved' && s.finding).map((s) => withState(s));
    const score = scoreFindings(openFindings);
    const avgOpenDays = ageCount > 0 ? Number((ageMsSum / ageCount / 86400000).toFixed(1)) : 0;
    try {
      await store.upsertPortfolioProject(pk, {
        projectKey: pk,
        lastScanAt: now,
        scoreValue: score && typeof score.value === 'number' ? score.value : 100,
        scoreLabel: (score && score.label) || 'Healthy',
        openHigh,
        openTotal,
        ackExpiringSoon,
        avgOpenDays,
        warningCount: Array.isArray(warnings) ? warnings.length : 0,
      });
    } catch (e) {
      if (Array.isArray(warnings)) {
        warnings.push(`Portfolio summary update skipped (${sanitizeMessage(e)}).`);
      }
    }
  }

  async function maybeWriteCheckpoint(pk, config, ledgerEntries, reason, by, warnings) {
    if (!config || !config.auditCheckpointIssueKey || !ledgerEntries.length) return null;
    if (projectKeyOf(config.auditCheckpointIssueKey) !== pk) {
      if (Array.isArray(warnings)) {
        warnings.push(`Audit checkpoint issue ${config.auditCheckpointIssueKey} does not belong to ${pk} and was skipped.`);
      }
      return null;
    }
    const last = [...ledgerEntries].sort((a, b) => (a.seq || 0) - (b.seq || 0)).at(-1);
    if (!last || !last.hash) return null;
    const cp = await writeJiraCheckpoint({
      jira: jira(),
      issueKey: config.auditCheckpointIssueKey,
      projectKey: pk,
      seq: last.seq || ledgerEntries.length,
      totalEntries: ledgerEntries.length,
      headHash: last.hash,
      hmac: last.hmac || null,
      by: by || 'drift-ledger',
      at: clock(),
      reason,
    });
    if (!cp.written && Array.isArray(warnings)) {
      warnings.push(`Audit checkpoint comment on ${config.auditCheckpointIssueKey} could not be written (${cp.reason || 'permission check'}).`);
    }
    return cp;
  }

  function hydrateSnapshotState(activeStates, now) {
    const map = new Map();
    const nowMsVal = Date.parse(now);
    for (const raw of activeStates || []) {
      if (!raw || !raw.findingId) continue;
      const s = { ...raw };
      if (
        s.status === 'acknowledged' &&
        s.expiresAt &&
        !Number.isNaN(Date.parse(s.expiresAt)) &&
        !Number.isNaN(nowMsVal) &&
        nowMsVal >= Date.parse(s.expiresAt)
      ) {
        s.status = 'open';
        s.expiredAcknowledgement = true;
      }
      map.set(s.findingId, s);
    }
    return map;
  }

  async function persistLedgerSnapshot(
    pk,
    entries,
    { hmacKey = null, lastScanAt = null, now = clock(), warnings = null, stateOverride = null, integrityOverride = null } = {},
  ) {
    if (typeof store.setLedgerSnapshot !== 'function') return;
    try {
      if (!entries || !entries.length) {
        await store.setLedgerSnapshot(pk, null);
        return;
      }
      const replayed = stateOverride || engine.replay(entries, { now });
      const activeStates = [...replayed.values()].filter((s) => s && s.status !== 'resolved' && s.finding);
      const snapLast = entries[entries.length - 1];
      const snapCore = {
        schemaVersion: 1,
        lastSeq: engine.lastSeq ? engine.lastSeq(entries) : entries.reduce((m, e) => Math.max(m, e.seq || 0), 0),
        totalEntries: entries.length,
        headHash: (snapLast && snapLast.hash) || null,
        hmacActive: Boolean(hmacKey),
        lastScanAt: lastScanAt || engine.lastScanAt(entries),
        trend: trend(entries),
        ledgerIntegrity: integrityOverride || engine.verifyLedgerIntegrity(entries, { hmacKey }),
        activeStates,
      };
      const snapHmac = hmacKey ? computeSnapshotHmac(hmacKey, snapCore) : null;
      await store.setLedgerSnapshot(pk, {
        ...snapCore,
        ...(snapHmac ? { snapHmac } : {}),
      });
    } catch (e) {
      if (Array.isArray(warnings)) {
        warnings.push(`Ledger snapshot persistence warning: ${sanitizeMessage(e)}`);
      }
    }
  }

  async function readLedgerViewFast(pk, { hmacKey = undefined, hmacKeyP = null, now = clock(), signal = null, fresh = false } = {}) {
    const resolveHmac = () => {
      if (hmacKey !== undefined) return Promise.resolve(hmacKey);
      if (hmacKeyP) return hmacKeyP;
      return readSiteHmacKey(store);
    };
    const canFast = typeof store.getLedgerHead === 'function' && typeof store.getLedgerSnapshot === 'function';
    let resolvedHmacKey;
    if (canFast) {
      const [hk, head, snap] = await Promise.all([resolveHmac(), store.getLedgerHead(pk, { fresh }), store.getLedgerSnapshot(pk)]);
      resolvedHmacKey = hk;
      const headMatch =
        head &&
        Number.isInteger(head.lastSeq) &&
        head.lastSeq > 0 &&
        snap &&
        snap.schemaVersion === 1 &&
        snap.lastSeq === head.lastSeq &&
        snap.headHash === head.lastHash &&
        snap.hmacActive === Boolean(resolvedHmacKey) &&
        Array.isArray(snap.activeStates) &&
        snap.ledgerIntegrity;
      const hmacValid =
        !resolvedHmacKey ||
        (headMatch &&
          verifySnapshotHmac(
            resolvedHmacKey,
            {
              schemaVersion: snap.schemaVersion,
              lastSeq: snap.lastSeq,
              totalEntries: snap.totalEntries,
              headHash: snap.headHash,
              hmacActive: snap.hmacActive,
              lastScanAt: snap.lastScanAt,
              trend: snap.trend,
              ledgerIntegrity: snap.ledgerIntegrity,
              activeStates: snap.activeStates,
            },
            snap.snapHmac,
          ));
      if (headMatch && hmacValid) {
        return {
          fromSnapshot: true,
          hmacKey: resolvedHmacKey,
          state: hydrateSnapshotState(snap.activeStates, now),
          lastScanAt: snap.lastScanAt || null,
          trend: snap.trend || null,
          ledgerIntegrity: snap.ledgerIntegrity,
          entries: null,
        };
      }
    } else {
      resolvedHmacKey = await resolveHmac();
    }
    const entries = await store.readLedger(pk, { signal, fresh });
    return {
      fromSnapshot: false,
      hmacKey: resolvedHmacKey,
      state: engine.replay(entries, { now }),
      lastScanAt: engine.lastScanAt(entries),
      trend: trend(entries),
      ledgerIntegrity: engine.verifyLedgerIntegrity(entries, { hmacKey: resolvedHmacKey }),
      entries,
    };
  }

  async function getOverview({ projectKey }, extra = {}) {
    const pk = await authorize(projectKey);
    const hmacKey = await readSiteHmacKey(store);
    const now = clock();
    const [config, ledgerView, demo, notionStatus, scanStatus, cache, permissions] = await Promise.all([
      getConfig(pk),
      readLedgerViewFast(pk, { hmacKey, now }),
      store.getDemo(pk),
      notionAuth.status(),
      typeof store.getScanStatus === 'function' ? store.getScanStatus(pk) : Promise.resolve(null),
      store.getReqCache(pk),
      extra.skipPermissions ? Promise.resolve(null) : currentPermissions(pk),
    ]);
    const state = ledgerView.state;
    const reqTitles = {};
    for (const r of [...((cache && cache.requirements) || []), ...((demo && demo.requirements) || [])]) {
      if (r && r.id && r.title) reqTitles[r.id] = r.title;
    }
    const workMeta = extra.workMeta || (scanStatus && scanStatus.workMeta) || {};
    const rawFindings = [...state.values()]
      .filter((s) => s.status !== 'resolved' && s.finding)
      .map((s) => withState(s))
      .sort(compareFindings);
    // Work item status changes after a scan (e.g. moved to Done), so refresh it live for the issues that carry
    // active findings. Fresh scan results (extra.workMeta) are already current; any failure falls back to the snapshot.
    let workStatusSource = extra.workMeta ? 'scan' : 'snapshot';
    let liveMeta = {};
    if (!extra.workMeta && typeof jira().getWorkItemsByKeys === 'function') {
      const activeKeys = [...new Set(rawFindings.map((f) => f.workItemKey).filter(Boolean))];
      if (activeKeys.length) {
        try {
          liveMeta = buildWorkMeta(await timings.track('jira', jira().getWorkItemsByKeys(activeKeys)));
          workStatusSource = 'live';
        } catch {
          workStatusSource = 'snapshot';
        }
      }
    }
    const findings = enrichFindings(rawFindings, { ...workMeta, ...liveMeta }, reqTitles);
    const lastScanAt = (scanStatus && scanStatus.lastScanAt) || ledgerView.lastScanAt;
    const demoLoaded = Boolean(demo && demo.items && Object.keys(demo.items).length);
    const persistedWarnings = scanStatus && Array.isArray(scanStatus.warnings) ? scanStatus.warnings : [];
    const warnings = extra.warnings !== undefined ? extra.warnings : persistedWarnings;
    const configStale = Boolean(config.configChangedAt && (!lastScanAt || config.configChangedAt > lastScanAt));
    const ledgerIntegrity = ledgerView.ledgerIntegrity;
    return {
      config,
      summary: engine.summarize(findings),
      findings,
      lastScanAt,
      demoLoaded,
      score: scoreFindings(findings),
      trend: ledgerView.trend,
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
      workStatusSource,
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
    const { requirements, warnings } = await loadRequirements(pk, config, { background });
    const workItems = await timings.track('jira', jira().searchProjectIssues(pk, { twoPhase: true }));
    const jiraTruncated = Boolean(workItems && workItems.hasMore);
    const securitySkipped = background ? Number(workItems && workItems.securitySkippedCount) || 0 : 0;
    if (jiraTruncated) {
      warnings.push(
        `Jira project has more than ${workItems.length} issues; scan truncated at ${workItems.length} items so uncovered/dangling checks stay guarded.`,
      );
    }
    if (securitySkipped > 0) {
      warnings.push(`Background scan skipped ${securitySkipped} security-restricted Jira issue(s); existing findings stay open until a manual scan.`);
    }
    const reqSourcesComplete = warnings.every(
      (w) =>
        w.startsWith('Jira project has more than ') ||
        w.startsWith('Background scan skipped ') ||
        w.startsWith('Audit checkpoint comment '),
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
        jiraTruncated,
      }),
    );
    const hmacKey = await ensureSiteHmacKey(store);
    const actorBy = by || (background ? 'drift-ledger:auto' : 'drift-ledger');
    const entries = await store.readLedger(pk);
    const buildEntries = (baseEntries) =>
      engine.applyScan(baseEntries, findings, {
        by: actorBy,
        now,
        allowResolve,
        scopeWorkItemKeys: jiraTruncated ? workItems.map((w) => w.key) : null,
        skipNoopScan: background,
        hmacKey,
      });
    const newEntries = buildEntries(entries);
    const latestLedger = await store.appendLedger(pk, newEntries, entries, { hmacKey, rebase: buildEntries });
    // Preserve full workMeta map for all issues carrying active findings so My items never truncates beyond 200 items.
    const workMeta = buildWorkMeta(workItems.filter((w) => findings.some((f) => f.workItemKey === w.key)));
    const workItemsByKey = new Map(workItems.filter((w) => w && w.key).map((w) => [w.key, w]));
    const gatePrev = typeof store.getGateCache === 'function' ? await store.getGateCache(pk).catch(() => ({})) : {};
    const blockedInCache = Object.entries(gatePrev)
      .filter(([, sig]) => typeof sig === 'string' && !sig.startsWith('ready|'))
      .map(([k]) => k);
    const syncKeys = [
      ...new Set([
        ...findings.map((f) => f.workItemKey).filter(Boolean),
        ...newEntries.map((e) => (e.finding && e.finding.workItemKey) || e.workItemKey).filter(Boolean),
        ...workItems.filter((w) => w && w.requirementId).map((w) => w.key),
        ...blockedInCache,
      ]),
    ];
    const latestReplay = engine.replay(latestLedger, { now });
    const latestIntegrity = engine.verifyLedgerIntegrity(latestLedger, { hmacKey });
    const gateSyncRes = await syncIssueDriftStatuses(pk, syncKeys, latestLedger, config, {
      background,
      workItemsByKey,
      stateOverride: latestReplay,
    });
    if (gateSyncRes && Array.isArray(gateSyncRes.failedKeys) && gateSyncRes.failedKeys.length > 0) {
      warnings.push(
        `Ship gate sync failed for ${gateSyncRes.failedKeys.length} issue(s): ${gateSyncRes.failedKeys
          .slice(0, 5)
          .map((x) => x.key)
          .join(', ')}.`,
      );
    }
    if (newEntries.some((e) => e.type !== engine.ENTRY_TYPES.SCAN)) {
      await maybeWriteCheckpoint(pk, config, latestLedger, background ? 'background-scan' : 'manual-scan', actorBy, warnings);
    }
    await persistLedgerSnapshot(pk, latestLedger, {
      hmacKey,
      lastScanAt: now,
      now,
      warnings,
      stateOverride: latestReplay,
      integrityOverride: latestIntegrity,
    });
    await buildAndSavePortfolioProject(pk, latestLedger, warnings, now, { stateOverride: latestReplay });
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
        .catch((e) => {
          warnings.push(`Scan status persistence warning: ${sanitizeMessage(e)}`);
        });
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
    if (ordered.length > 1 && typeof store.getScanStatus === 'function') {
      const statuses = await mapLimit(ordered, 6, async (pk, orderIdx) => {
        const st = await store.getScanStatus(pk).catch(() => null);
        const ms = st && st.at ? Date.parse(st.at) : NaN;
        return { pk, atMs: Number.isNaN(ms) ? -1 : ms, orderIdx };
      });
      statuses.sort((a, b) => a.atMs - b.atMs || a.orderIdx - b.orderIdx);
      ordered = statuses.map((s) => s.pk);
    }
    const results = [];
    let timedOut = false;
    let lastProcessed = null;
    const SCHEDULED_CONCURRENCY = 3;
    const minRemainingMs = Math.min(4000, SCHEDULED_SAFETY_MARGIN_MS);
    for (let i = 0; i < ordered.length; i += SCHEDULED_CONCURRENCY) {
      const elapsedMs = nowMs() - startedAt;
      const remainingMs = SCHEDULED_BUDGET_MS - elapsedMs;
      if (remainingMs < minRemainingMs || elapsedMs > Math.max(1000, SCHEDULED_BUDGET_MS - SCHEDULED_SAFETY_MARGIN_MS)) {
        timedOut = true;
        break;
      }
      const chunk = ordered.slice(i, i + SCHEDULED_CONCURRENCY);
      const chunkRes = await Promise.all(
        chunk.map(async (pk) => {
          lastProcessed = pk;
          try {
            const cfg = await getConfig(pk);
            if (cfg.autoScan !== true || (!configNotionDbIds(cfg).length && !(cfg.confluencePageIds && cfg.confluencePageIds.length))) {
              if (typeof store.unregisterAutoScanProject === 'function') await store.unregisterAutoScanProject(pk).catch(() => {});
              return null;
            }
            return await runScan({ projectKey: pk }, { by: 'drift-ledger:scheduled', background: true });
          } catch (e) {
            const msg = sanitizeMessage(e);
            if (typeof store.setScanStatus === 'function') {
              await store.setScanStatus(pk, { ok: false, at: clock(), mode: 'scheduled', error: msg, warnings: [] }).catch(() => {});
            }
            return { ok: false, projectKey: pk, error: msg };
          }
        }),
      );
      for (const r of chunkRes) if (r) results.push(r);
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
          pendingCount: Math.max(0, rawProjects.length - results.length),
          timedOut,
          failed,
        })
        .catch(() => {});
    }
    return { scanned: results.length, timedOut, results };
  }

  /** Internal O(1) single-issue incremental trace against reqcache (no external source HTTP). */
  async function evaluateSingleIssueIncremental(pk, issueKey, config, { by, background = true } = {}) {
    if (typeof jira().getWorkItem !== 'function') return null;
    const cache = await store.getReqCache(pk);
    if (!cache || !Array.isArray(cache.requirements)) return null;
    const cacheMs = cache.at ? Date.parse(cache.at) : NaN;
    if (!Number.isNaN(cacheMs) && nowMs() - cacheMs > 30 * 60 * 1000) return null;
    const item = await jira().getWorkItem(issueKey).catch(() => null);
    if (!item || !item.key) return null;
    const reqs = [...cache.requirements, ...(await demoRequirements(pk))];
    const now = clock();
    const scanFn = (input) =>
      engine.scan({
        ...input,
        watchedFields: config.watchedFields || [],
        ignoreOrphans: Boolean(config.ignoreOrphans),
        sourcesComplete: !(cache.warnings && cache.warnings.length),
      });
    const t = engine.trace(issueKey, {
      workItems: [item],
      requirements: reqs,
      packs: config.packs,
      watchedFields: config.watchedFields || [],
      ignoreOrphans: Boolean(config.ignoreOrphans),
      now,
      scanFn,
    });
    const hmacKey = await ensureSiteHmacKey(store);
    const fastView = await readLedgerViewFast(pk, { hmacKey, now, fresh: true });
    const nextMap = new Map(t.findings.filter((f) => f.ruleId !== 'UNCOVERED_REQUIREMENT').map((f) => [f.id, f]));
    const hasIncrementalDelta = (replayed) => {
      const existingForIssue = [...replayed.values()].filter(
        (s) => s && s.status !== 'resolved' && s.finding && s.finding.workItemKey === issueKey,
      );
      for (const [id] of nextMap) {
        const prev = replayed.get(id);
        const ackExpired = prev && prev.status === 'acknowledged' && prev.expiresAt && Date.parse(now) >= Date.parse(prev.expiresAt);
        if (!prev || prev.status === 'resolved' || ackExpired) return true;
      }
      for (const prev of existingForIssue) {
        if (!nextMap.has(prev.findingId)) return true;
      }
      return false;
    };
    if (!hasIncrementalDelta(fastView.state)) {
      await syncIssueDriftStatuses(pk, [issueKey], [], config, {
        background,
        workItemsByKey: new Map([[issueKey, item]]),
        stateOverride: fastView.state,
      });
      return { ok: true, mode: 'o1_incremental', issueKey, findingCount: nextMap.size, updatedEntries: 0 };
    }
    const entries = fastView.entries || (await store.readLedger(pk, { fresh: true }));
    const buildIncremental = (baseEntries) => {
      const replayed = engine.replay(baseEntries, { now });
      const existingForIssue = [...replayed.values()].filter(
        (s) => s && s.status !== 'resolved' && s.finding && s.finding.workItemKey === issueKey,
      );
      let seq = engine.lastSeq ? engine.lastSeq(baseEntries) : baseEntries.reduce((m, e) => Math.max(m, e.seq || 0), 0);
      const rawNew = [];
      for (const [id, f] of nextMap) {
        const prev = replayed.get(id);
        const ackExpired = prev && prev.status === 'acknowledged' && prev.expiresAt && Date.parse(now) >= Date.parse(prev.expiresAt);
        if (!prev || prev.status === 'resolved' || ackExpired) {
          rawNew.push({ seq: ++seq, at: now, type: engine.ENTRY_TYPES.OPENED, findingId: id, by, note: ackExpired ? 'acknowledgement expired' : 'incremental issue update', finding: f });
        }
      }
      for (const prev of existingForIssue) {
        if (!nextMap.has(prev.findingId)) {
          rawNew.push({ seq: ++seq, at: now, type: engine.ENTRY_TYPES.RESOLVED, findingId: prev.findingId, workItemKey: issueKey, by, note: 'resolved on issue update' });
        }
      }
      return rawNew.length ? engine.attachHashChain(rawNew, baseEntries, { hmacKey }) : [];
    };
    const sealed = buildIncremental(entries);
    const latestLedger = sealed.length ? await store.appendLedger(pk, sealed, entries, { hmacKey, rebase: buildIncremental }) : entries;
    if (sealed.length) {
      await persistLedgerSnapshot(pk, latestLedger, { hmacKey, now });
    }
    await syncIssueDriftStatuses(pk, [issueKey], latestLedger, config, { background, workItemsByKey: new Map([[issueKey, item]]) });
    if (sealed.length) {
      await maybeWriteCheckpoint(pk, config, latestLedger, 'incremental-update', by, null);
    }
    return { ok: true, mode: 'o1_incremental', issueKey, findingCount: nextMap.size, updatedEntries: sealed.length };
  }

  /** Background Jira event trigger: changelog-filtered, self-event safe, Fix-Done loop closure & O(1) incremental check. */
  async function handleIssueUpdatedEvent(event) {
    const issueKey = event && event.issue && event.issue.key ? String(event.issue.key) : null;
    const pk = issueKey ? projectKeyOf(issueKey) : null;
    if (!pk) return { skipped: true, reason: 'no project key in event' };
    const labels = (event && event.issue && event.issue.fields && Array.isArray(event.issue.fields.labels) ? event.issue.fields.labels : []).map((l) =>
      String(l).toLowerCase(),
    );
    if (labels.includes('drift-ledger-demo')) {
      return { skipped: true, reason: 'internal drift-ledger demo issue event ignored' };
    }
    const cfg = await getConfig(pk);
    const items = event && event.changelog && Array.isArray(event.changelog.items) ? event.changelog.items : null;

    // Closed-loop handling when a drift-ledger-fix task transitions to Done (non-rejected resolution).
    if (labels.includes('drift-ledger-fix')) {
      const statusChanged = !items || items.some((it) => String((it && (it.fieldId || it.field)) || '').toLowerCase() === 'status');
      if (statusChanged && cfg.autoRebaselineOnFixDone === true) {
        const fixItem = await jira().getWorkItem(issueKey).catch(() => null);
        const resName = String((fixItem && fixItem.resolution) || '').toLowerCase().trim();
        if (fixItem && fixItem.statusCategory === 'done' && !REJECTED_RESOLUTIONS.has(resName)) {
          const fastView = await readLedgerViewFast(pk, { now: clock(), fresh: true });
          const state = fastView.state;
          const matched = [...state.values()].find((s) => s && s.status !== 'resolved' && s.fixIssueKey === issueKey && s.finding && s.finding.workItemKey && s.finding.requirementId);
          if (matched) {
            const origKey = matched.finding.workItemKey;
            const reqId = matched.finding.requirementId;
            const [cache, demoReqs] = await Promise.all([store.getReqCache(pk), demoRequirements(pk)]);
            const pool = [...((cache && cache.requirements) || []), ...(demoReqs || [])];
            const req = pool.filter((r) => r && r.id === reqId).sort((a, b) => (b.version || 0) - (a.version || 0))[0];
            if (req) {
              const targetEv = (matched.finding.evidence || []).find((e) => e && e.field === 'requirementVersion');
              const expectedVer = targetEv && Number.isFinite(Number(targetEv.expected)) ? Number(targetEv.expected) : null;
              if (expectedVer === null || Number(req.version || 1) === expectedVer) {
                await applyLinkSnapshot(pk, origKey, req, { by: 'drift-ledger:fix-done', note: `Auto re-baselined after fix task ${issueKey} completed`, background: true });
                return { ok: true, mode: 'fix_done_rebaseline', fixIssueKey: issueKey, workItemKey: origKey, requirementId: reqId };
              }
            }
          }
        }
      }
      return { skipped: true, reason: 'internal drift-ledger issue event ignored' };
    }

    if (cfg.autoScan !== true) return { skipped: true, reason: 'autoScan disabled' };
    if (!configNotionDbIds(cfg).length && !(cfg.confluencePageIds && cfg.confluencePageIds.length)) {
      return { skipped: true, reason: 'no requirement sources configured' };
    }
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
    // Prefer O(1) single-issue incremental trace against warm reqcache (zero Notion/Confluence fan-out).
    const o1 = await evaluateSingleIssueIncremental(pk, issueKey, cfg, { by: 'drift-ledger:issue-event', background: true });
    if (o1) return o1;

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
    const hmacKeyP = readSiteHmacKey(store);
    const itemP = timings.track('workItem', Promise.resolve().then(() => jira().getWorkItem(key)));
    const permsP = currentPermissions(pk);
    const cancel = new AbortController();
    const kvsP = Promise.all([
      getConfig(pk),
      readLedgerViewFast(pk, { hmacKeyP, now: clock(), signal: cancel.signal }),
      store.getReqCache(pk),
      store.getDemo(pk),
    ]);
    // Speculative reads must never surface as unhandled rejections when authorization fails first.
    itemP.catch(() => {});
    permsP.catch(() => {});
    kvsP.catch(() => {});
    hmacKeyP.catch(() => {});
    try {
      await authP;
    } catch (e) {
      cancel.abort(); // stop starting further ledger chunk reads; the error drops all speculative results
      throw e;
    }
    const [item, [config, ledgerView, cache, demo], permissions] = await Promise.all([itemP, kvsP, permsP]);
    const { requirements, warnings } = cache ? requirementsFrom(cache, demo) : await loadRequirements(pk, config, { persist: false });
    const now = clock();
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
        now,
        scanFn,
      });
      const state = ledgerView.state;
      const reqTitles = {};
      const availableMap = new Map();
      for (const r of requirements || []) {
        if (!r || !r.id) continue;
        const normId = String(r.id).trim().toUpperCase();
        if (r.title) reqTitles[normId] = r.title;
        if (!availableMap.has(normId) || (Number(r.version) || 1) >= (availableMap.get(normId).version || 1)) {
          availableMap.set(normId, {
            id: normId,
            title: r.title || normId,
            pack: r.pack || 'core',
            version: r.version || 1,
            status: r.status || 'active',
            pageId: r.pageId || null,
            sourceRef: r.sourceRef || null,
            fields: r.fields || {},
          });
        }
      }
      const availableList = [...availableMap.values()].sort((a, b) => a.id.localeCompare(b.id));
      const availableRequirements = availableList.map(({ pageId: _p, sourceRef: _sr, fields: _f, ...rest }) => rest);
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
      let suggestedCandidates = [];
      if (!t.item?.requirementId && !isNoReq) {
        const matched = detectRequirementMatches(t.item, availableList);
        suggestedRequirement = matched.exactMatch ? { id: matched.exactMatch.id, title: matched.exactMatch.title, matchedBy: matched.exactMatch.matchedBy } : null;
        suggestedCandidates = matched.suggestedCandidates;
      }
      const shipGate = computeShipGate(findings);
      const ledgerIntegrity = ledgerView.ledgerIntegrity;
      return {
        item: t.item,
        requirement,
        versionsBehind: t.versionsBehind,
        findings,
        linkStatus,
        availableRequirements,
        ...(suggestedRequirement ? { suggestedRequirement } : {}),
        ...(suggestedCandidates.length ? { suggestedCandidates } : {}),
        cacheAt: (cache && cache.at) || null,
        shipGate,
        ledgerIntegrity,
      };
    });
    return { ...result, ...(permissions ? { permissions } : {}), proofMode: 'deterministic', timings: timings.snapshot() };
  }

  async function ensureFindingInLedger(pk, fid, workItemKey, { by, hmacKey } = {}) {
    const now = clock();
    const fastView = await readLedgerViewFast(pk, { hmacKey, now, fresh: true });
    let state = fastView.state.get(fid);
    if (state && state.finding) return { entries: fastView.entries, state };
    if (!workItemKey) return { entries: fastView.entries || [], state: null };
    const key = assertIssueKey(workItemKey);
    if (projectKeyOf(key) !== pk) return { entries: fastView.entries || [], state: null };
    const traceRes = await getIssueTrace({ issueKey: key });
    const matched = (traceRes.findings || []).find((f) => f.id === fid);
    if (!matched) return { entries: fastView.entries || [], state: null };
    const entries = fastView.entries || (await store.readLedger(pk, { fresh: true }));
    const buildOpen = (curEntries) => {
      const st = engine.replay(curEntries, { now }).get(fid);
      return st && st.finding
        ? []
        : engine.openSingleFinding(curEntries, matched, { by: by || 'drift-ledger', note: 'opened from issue trace', now, hmacKey });
    };
    const openBatch = buildOpen(entries);
    const updated = openBatch.length ? await store.appendLedger(pk, openBatch, entries, { hmacKey, rebase: buildOpen }) : entries;
    if (openBatch.length) await persistLedgerSnapshot(pk, updated, { hmacKey, now });
    state = engine.replay(updated, { now }).get(fid);
    return { entries: updated, state: state && state.finding ? state : null };
  }

  async function previewAcknowledgeFinding({ projectKey, findingId, workItemKey, note, expiresAt }) {
    const pk = await authorizeEditIssues(projectKey);
    const fid = assertFindingId(findingId);
    if (expiresAt !== undefined && expiresAt !== null && String(expiresAt).trim() !== '' && Number.isNaN(Date.parse(expiresAt))) {
      throw new Error('Invalid expiry date (expected YYYY-MM-DD or ISO date)');
    }
    const now = clock();
    const fastView = await readLedgerViewFast(pk, { now, fresh: true });
    let st = fastView.state.get(fid);
    if (!st && workItemKey) {
      const key = assertIssueKey(workItemKey);
      if (projectKeyOf(key) === pk) {
        const traceRes = await getIssueTrace({ issueKey: key });
        const matched = (traceRes.findings || []).find((f) => f.id === fid);
        if (matched) st = { findingId: fid, status: matched.status || 'open', finding: matched };
      }
    }
    if (!st || !st.finding || st.status === 'resolved') {
      throw new Error(`Finding ${fid} not found or already resolved in project ${pk}.`);
    }
    return {
      projectKey: pk,
      findingId: fid,
      workItemKey: st.finding.workItemKey || workItemKey || null,
      findingTitle: st.finding.title || fid,
      currentStatus: st.status,
      ...(note ? { note: String(note).slice(0, 500) } : {}),
      ...(expiresAt ? { expiresAt: String(expiresAt).slice(0, 40) } : {}),
    };
  }

  async function acknowledgeFinding({ projectKey, findingId, workItemKey, note, expiresAt, reasonCode }, { by } = {}) {
    const pk = await authorizeEditIssues(projectKey);
    const fid = assertFindingId(findingId);
    if (expiresAt !== undefined && expiresAt !== null && String(expiresAt).trim() !== '' && Number.isNaN(Date.parse(expiresAt))) {
      throw new Error('Invalid expiry date (expected YYYY-MM-DD or ISO date)');
    }
    const hmacKey = await ensureSiteHmacKey(store);
    const now = clock();
    const fastView = await readLedgerViewFast(pk, { hmacKey, now, fresh: true });
    const state = fastView.state.get(fid);
    let tracedFinding = null;
    if ((!state || !state.finding) && workItemKey) {
      const key = assertIssueKey(workItemKey);
      if (projectKeyOf(key) === pk) {
        const traceRes = await getIssueTrace({ issueKey: key });
        tracedFinding = (traceRes.findings || []).find((f) => f.id === fid) || null;
      }
    }
    if ((!state || !state.finding) && !tracedFinding) {
      return { ok: false, error: 'Finding not found or already resolved' };
    }
    if (state && state.status === 'resolved') {
      return { ok: false, error: 'Finding not found or already resolved' };
    }
    const entries = fastView.entries || (await store.readLedger(pk, { fresh: true }));
    const cleanNote = note === undefined ? undefined : note === null ? null : String(note).slice(0, 500);
    const ackNow = clock();
    // Single-append commit: if the finding was discovered on an unscanned project trace, chain OPENED + ACKNOWLEDGED atomically.
    const buildAck = (curEntries) => {
      let working = curEntries;
      const openBatch = [];
      let st = engine.replay(working, { now: ackNow }).get(fid);
      if ((!st || !st.finding) && tracedFinding) {
        const opened = engine.openSingleFinding(working, tracedFinding, { by: by || 'drift-ledger', note: 'opened from issue trace', now: ackNow, hmacKey });
        openBatch.push(...opened);
        working = [...working, ...opened];
        st = engine.replay(working, { now: ackNow }).get(fid);
      }
      if (!st || st.status === 'resolved') return [];
      const ackBatch = engine.acknowledge(working, fid, { by, note: cleanNote, now: ackNow, expiresAt, reasonCode, hmacKey });
      return [...openBatch, ...ackBatch];
    };
    const add = buildAck(entries);
    if (!add.length) return { ok: false, error: 'Finding not found or already resolved' };
    const updated = await store.appendLedger(pk, add, entries, { hmacKey, rebase: buildAck });
    await persistLedgerSnapshot(pk, updated, { hmacKey, now: ackNow });
    const targetItemKey = (state && state.finding && state.finding.workItemKey) || (tracedFinding && tracedFinding.workItemKey) || null;
    const config = await getConfig(pk);
    if (targetItemKey) {
      await syncIssueDriftStatuses(pk, [targetItemKey], updated, config, { background: false });
    }
    await maybeWriteCheckpoint(pk, config, updated, 'acknowledge', by, null);
    return { ok: true };
  }

  async function bulkAcknowledgeFindings({ projectKey, findingIds, note, expiresAt, reasonCode }, { by } = {}) {
    const pk = await authorizeEditIssues(projectKey);
    if (expiresAt !== undefined && expiresAt !== null && String(expiresAt).trim() !== '' && Number.isNaN(Date.parse(expiresAt))) {
      throw new Error('Invalid expiry date (expected YYYY-MM-DD or ISO date)');
    }
    const ids = [...new Set((Array.isArray(findingIds) ? findingIds : []).map((id) => assertFindingId(id)))].slice(0, 100);
    if (!ids.length) return { ok: true, count: 0 };
    const hmacKey = await ensureSiteHmacKey(store);
    let entries = await store.readLedger(pk, { fresh: true });
    const now = clock();
    const cleanNote = note === undefined ? undefined : note === null ? null : String(note).slice(0, 500);
    let touchedItems = new Set();
    let lastBuiltCount = 0;
    const buildBulkAck = (curEntries) => {
      const localTouched = new Set();
      const batch = [];
      for (const fid of ids) {
        const virtual = [...curEntries, ...batch];
        const st = engine.replay(virtual, { now }).get(fid);
        if (!st || st.status === 'resolved') continue;
        const add = engine.acknowledge(virtual, fid, { by, note: cleanNote, now, expiresAt, reasonCode, hmacKey });
        if (add.length) {
          batch.push(...add);
          if (st.finding && st.finding.workItemKey) localTouched.add(st.finding.workItemKey);
        }
      }
      touchedItems = localTouched;
      lastBuiltCount = batch.length;
      return batch;
    };
    const initialBatch = buildBulkAck(entries);
    if (initialBatch.length) {
      entries = await store.appendLedger(pk, initialBatch, entries, { hmacKey, rebase: buildBulkAck });
      await persistLedgerSnapshot(pk, entries, { hmacKey, now });
      const config = await getConfig(pk);
      await syncIssueDriftStatuses(pk, [...touchedItems], entries, config, { background: false });
      await maybeWriteCheckpoint(pk, config, entries, 'bulk-acknowledge', by, null);
    }
    return { ok: true, count: lastBuiltCount };
  }

  async function saveConfig({ projectKey, confluencePageIds, notionDatabaseId, notionDatabaseIds, packs, watchedFields, fieldAliases, reqIdPrefixes, syncLabels, ignoreOrphans, autoScan, auditCheckpointIssueKey, autoRebaselineOnFixDone }, { by } = {}) {
    const pk = await authorizeProjectAdmin(projectKey);
    const prev = await store.getConfig(pk);
    const parsed = normalizeConfig({ confluencePageIds, notionDatabaseId, notionDatabaseIds, packs, watchedFields, fieldAliases, reqIdPrefixes, syncLabels, ignoreOrphans, autoScan, auditCheckpointIssueKey, autoRebaselineOnFixDone });
    if (parsed.auditCheckpointIssueKey && projectKeyOf(parsed.auditCheckpointIssueKey) !== pk) {
      throw new Error(`Audit checkpoint issue ${parsed.auditCheckpointIssueKey} must belong to project ${pk}.`);
    }
    const now = clock();
    const policyChanged =
      !prev ||
      JSON.stringify(prev.confluencePageIds || []) !== JSON.stringify(parsed.confluencePageIds || []) ||
      (prev.notionDatabaseId || null) !== (parsed.notionDatabaseId || null) ||
      JSON.stringify(configNotionDbIds(prev)) !== JSON.stringify(configNotionDbIds(parsed)) ||
      JSON.stringify(normalizeReqIdPrefixes(prev.reqIdPrefixes)) !== JSON.stringify(normalizeReqIdPrefixes(parsed.reqIdPrefixes)) ||
      JSON.stringify(prev.packs || []) !== JSON.stringify(parsed.packs || []) ||
      JSON.stringify(prev.watchedFields || []) !== JSON.stringify(parsed.watchedFields || []) ||
      JSON.stringify(prev.fieldAliases || {}) !== JSON.stringify(parsed.fieldAliases || {}) ||
      Boolean(prev.ignoreOrphans) !== Boolean(parsed.ignoreOrphans) ||
      Boolean(prev.syncLabels) !== Boolean(parsed.syncLabels) ||
      Boolean(prev.autoScan) !== Boolean(parsed.autoScan) ||
      Boolean(prev.autoRebaselineOnFixDone) !== Boolean(parsed.autoRebaselineOnFixDone) ||
      (prev.auditCheckpointIssueKey || null) !== (parsed.auditCheckpointIssueKey || null);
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
    const meta = await timings
      .track(
        'sources',
        fetchNotion(config.notionDatabaseId, token, {
          reqIdPrefixes: normalizeReqIdPrefixes(config.reqIdPrefixes),
          fieldAliases: config.fieldAliases,
        }),
      )
      .catch((e) => ({ failed: notionErrorMessage(e, token) }));
    if (meta.failed) throw new Error(`Notion database: ${meta.failed}`);
    const h = await applyNotionHistory(pk, meta.requirements, {
      persist: !isDry,
      reqIdPrefixes: normalizeReqIdPrefixes(config.reqIdPrefixes),
    });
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
    const myself = typeof jira().getMyself === 'function' ? await jira().getMyself().catch(() => null) : null;
    const r = await timings.track(
      'jira',
      createNotionItemsInJira({
        jira: jira(),
        store,
        projectKey: pk,
        plan,
        reqById,
        now,
        by: by || null,
        assigneeAccountId: (myself && myself.accountId) || null,
        deadline: startedAt + demoBudgetMs,
        nowMs,
      }),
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

  /** Write link snapshot, append REBASELINED audit entry, re-evaluate rules & sync real Ship Gate status. */
  async function applyLinkSnapshot(pk, key, req, { by = null, note = null, background = false, allReqs = null, config: cfgArg = null } = {}) {
    const config = cfgArg || (await getConfig(pk));
    const prevLink = typeof jira().getLink === 'function' ? await jira().getLink(key).catch(() => null) : null;
    const now = clock();
    const snapshot = buildSnapshot(req, now);
    await jira().setLink(key, {
      requirementId: req.id,
      snapshot,
      requirementSource: req.source || null,
      observedVersion: req.version,
      linkedAt: now,
      linkedBy: by || null,
    });
    const hmacKey = await ensureSiteHmacKey(store);
    // Run real single-issue rule evaluation first so REBASELINED + OPENED/RESOLVED commit atomically in one appendLedger call.
    const fetchedItem = typeof jira().getWorkItem === 'function' ? await jira().getWorkItem(key).catch(() => null) : null;
    const evalItem = fetchedItem && fetchedItem.key ? { ...fetchedItem, requirementId: req.id, snapshot } : null;
    let activeForItem = null;
    if (evalItem) {
      const reqPool = Array.isArray(allReqs) && allReqs.length ? allReqs : [req];
      const traceRes = engine.trace(key, {
        workItems: [evalItem],
        requirements: reqPool,
        packs: config.packs,
        watchedFields: config.watchedFields || [],
        ignoreOrphans: Boolean(config.ignoreOrphans),
        now,
        scanFn: (input) => engine.scan({ ...input, watchedFields: config.watchedFields || [], ignoreOrphans: Boolean(config.ignoreOrphans) }),
      });
      activeForItem = new Map(traceRes.findings.filter((f) => f.ruleId !== 'UNCOVERED_REQUIREMENT').map((f) => [f.id, f]));
    }
    const baseEntries = await store.readLedger(pk, { fresh: true });
    const buildLinkLedger = (curEntries) => {
      const reb = engine.recordRebaseline(curEntries, {
        workItemKey: key,
        requirementId: req.id,
        fromVersion: prevLink && prevLink.observedVersion ? prevLink.observedVersion : null,
        toVersion: req.version,
        by: by || 'drift-ledger',
        note: note || (prevLink && prevLink.requirementId === req.id ? `Re-baselined ${req.id} to v${req.version}` : `Linked ${key} to ${req.id} v${req.version}`),
        now,
        hmacKey,
      });
      if (!activeForItem) return reb;
      const withReb = [...curEntries, ...reb];
      const state = engine.replay(withReb, { now });
      let seq = engine.lastSeq ? engine.lastSeq(withReb) : withReb.reduce((m, e) => Math.max(m, e.seq || 0), 0);
      const rawDelta = [];
      for (const [id, f] of activeForItem) {
        const s = state.get(id);
        if (!s || s.status === 'resolved') {
          rawDelta.push({ seq: ++seq, at: now, type: engine.ENTRY_TYPES.OPENED, findingId: id, by: by || 'drift-ledger', note: 'detected on link/re-baseline', finding: f });
        }
      }
      for (const s of state.values()) {
        if (s && s.status !== 'resolved' && s.finding && s.finding.workItemKey === key && !activeForItem.has(s.findingId)) {
          rawDelta.push({ seq: ++seq, at: now, type: engine.ENTRY_TYPES.RESOLVED, findingId: s.findingId, workItemKey: key, by: by || 'drift-ledger', note: 'resolved on link/re-baseline' });
        }
      }
      if (!rawDelta.length) return reb;
      return [...reb, ...engine.attachHashChain(rawDelta, withReb, { hmacKey })];
    };
    const entries = await store.appendLedger(pk, buildLinkLedger(baseEntries), baseEntries, { hmacKey, rebase: buildLinkLedger });
    await persistLedgerSnapshot(pk, entries, { hmacKey, now });
    let shipGate = null;
    if (evalItem) {
      const nextState = engine.replay(entries, { now });
      const currentFindings = [...nextState.values()]
        .filter((s) => s && s.status !== 'resolved' && s.finding && s.finding.workItemKey === key)
        .map((s) => withState(s));
      shipGate = computeShipGate(currentFindings);
      await syncIssueDriftStatuses(pk, [key], entries, config, { background, workItemsByKey: new Map([[key, evalItem]]) });
    } else {
      await syncIssueDriftStatuses(pk, [key], entries, config, { background });
    }
    await maybeWriteCheckpoint(pk, config, entries, 'rebaseline', by, null);
    return {
      ok: true,
      requirementId: req.id,
      requirementTitle: req.title || req.id,
      observedVersion: req.version,
      source: req.source || null,
      shipGate,
    };
  }

  async function linkRequirement({ issueKey, requirementId, note }, { by } = {}) {
    const key = assertIssueKey(issueKey);
    const pk = await authorizeEditIssues(projectKeyOf(key));
    const config = await getConfig(pk);
    const reqId = String(requirementId || '').trim().toUpperCase();
    if (!buildReqIdRegex(config.reqIdPrefixes).test(reqId)) throw new Error('Invalid requirement id format for configured project prefixes');
    const cached = await cachedRequirements(pk);
    let allReqs = cached.requirements || [];
    let req = allReqs.filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    if (!req) {
      const fresh = await loadRequirements(pk, config);
      allReqs = fresh.requirements || [];
      req = allReqs.filter((r) => r.id === reqId).sort((a, b) => b.version - a.version)[0];
    }
    if (!req) throw new Error(`Requirement ${reqId} not found in configured sources`);
    return applyLinkSnapshot(pk, key, req, { by, note, background: false, allReqs, config });
  }

  async function unlinkRequirement({ issueKey }, { by } = {}) {
    const key = assertIssueKey(issueKey);
    const pk = await authorizeEditIssues(projectKeyOf(key));
    if (typeof jira().deleteLinkProperty === 'function') await jira().deleteLinkProperty(key);
    const hmacKey = await ensureSiteHmacKey(store);
    const now = clock();
    let entries = await store.readLedger(pk, { fresh: true });
    const buildUnlinkResolves = (curEntries) => {
      const state = engine.replay(curEntries, { now });
      let seq = engine.lastSeq ? engine.lastSeq(curEntries) : curEntries.reduce((m, e) => Math.max(m, e.seq || 0), 0);
      const resolves = [];
      for (const s of state.values()) {
        if (s && s.status !== 'resolved' && s.finding && s.finding.workItemKey === key && s.finding.ruleId !== 'ORPHAN_WORK_ITEM') {
          resolves.push({ seq: ++seq, at: now, type: engine.ENTRY_TYPES.RESOLVED, findingId: s.findingId, workItemKey: key, by: by || 'drift-ledger', note: 'requirement link undone' });
        }
      }
      return resolves.length ? engine.attachHashChain(resolves, curEntries, { hmacKey }) : [];
    };
    const resolves = buildUnlinkResolves(entries);
    if (resolves.length) {
      entries = await store.appendLedger(pk, resolves, entries, { hmacKey, rebase: buildUnlinkResolves });
      await persistLedgerSnapshot(pk, entries, { hmacKey, now });
    }
    const config = await getConfig(pk);
    await syncIssueDriftStatuses(pk, [key], entries, config, { background: false });
    if (resolves.length) {
      await maybeWriteCheckpoint(pk, config, entries, 'unlink-requirement', by, null);
    }
    return { ok: true, issueKey: key };
  }

  async function markNoReq({ issueKey }, { by } = {}) {
    const key = assertIssueKey(issueKey);
    const pk = await authorizeEditIssues(projectKeyOf(key));
    return bulkMarkNoReq({ projectKey: pk, issueKeys: [key] }, { by });
  }

  async function bulkMarkNoReq({ projectKey, issueKeys }, { by } = {}) {
    const pk = await authorizeEditIssues(projectKey);
    const keys = [...new Set((Array.isArray(issueKeys) ? issueKeys : []).map((k) => assertIssueKey(k)).filter((k) => projectKeyOf(k) === pk))].slice(0, 100);
    if (!keys.length) return { ok: true, updated: [] };
    const updated = [];
    if (typeof jira().syncDriftLabels === 'function') {
      await mapLimit(keys, 5, async (k) => {
        if (await jira().syncDriftLabels(k, { add: ['no-req'] }).catch(() => false)) updated.push(k);
      });
    }
    const hmacKey = await ensureSiteHmacKey(store);
    const now = clock();
    let entries = await store.readLedger(pk, { fresh: true });
    const updatedSet = new Set(updated.length ? updated : keys);
    const buildNoReqResolves = (curEntries) => {
      const state = engine.replay(curEntries, { now });
      let seq = engine.lastSeq ? engine.lastSeq(curEntries) : curEntries.reduce((m, e) => Math.max(m, e.seq || 0), 0);
      const resolves = [];
      for (const s of state.values()) {
        if (s && s.status !== 'resolved' && s.finding && s.finding.workItemKey && updatedSet.has(s.finding.workItemKey) && s.finding.ruleId === 'ORPHAN_WORK_ITEM') {
          resolves.push({ seq: ++seq, at: now, type: engine.ENTRY_TYPES.RESOLVED, findingId: s.findingId, workItemKey: s.finding.workItemKey, by: by || 'drift-ledger', note: 'marked no-req' });
        }
      }
      return resolves.length ? engine.attachHashChain(resolves, curEntries, { hmacKey }) : [];
    };
    const resolves = buildNoReqResolves(entries);
    if (resolves.length) {
      entries = await store.appendLedger(pk, resolves, entries, { hmacKey, rebase: buildNoReqResolves });
      await persistLedgerSnapshot(pk, entries, { hmacKey, now });
      const config = await getConfig(pk);
      await syncIssueDriftStatuses(pk, [...updatedSet], entries, config, { background: false });
      await maybeWriteCheckpoint(pk, config, entries, 'bulk-no-req', by, null);
    }
    return { ok: true, updated: [...updatedSet] };
  }

  /** Shared helper to apply batch snapshot links/re-baselines with single-write ledger, single gate sync & single checkpoint. */
  async function applyBatchSnapshots(pk, pairRequests, { by = null, reason = 'batch-link', allReqs = [], config: cfgArg = null } = {}) {
    if (!pairRequests.length) return { updatedKeys: [], entries: await store.readLedger(pk, { fresh: true }) };
    const config = cfgArg || (await getConfig(pk));
    const now = clock();
    const hmacKey = await ensureSiteHmacKey(store);
    const prepared = [];
    const failedKeys = [];
    await mapLimit(pairRequests, 5, async ({ workItemKey, req, note }) => {
      try {
        const prevLink = typeof jira().getLink === 'function' ? await jira().getLink(workItemKey).catch(() => null) : null;
        const snapshot = buildSnapshot(req, now);
        await jira().setLink(workItemKey, {
          requirementId: req.id,
          snapshot,
          requirementSource: req.source || null,
          observedVersion: req.version,
          linkedAt: now,
          linkedBy: by || null,
        });
        const fetchedItem = typeof jira().getWorkItem === 'function' ? await jira().getWorkItem(workItemKey).catch(() => null) : null;
        prepared.push({ workItemKey, req, note, prevLink, snapshot, fetchedItem });
      } catch (e) {
        failedKeys.push({ key: workItemKey, error: sanitizeMessage(e) });
      }
    });
    if (!prepared.length) return { updatedKeys: [], entries: await store.readLedger(pk, { fresh: true }), failedKeys };
    const reqPool = Array.isArray(allReqs) && allReqs.length ? allReqs : prepared.map((p) => p.req);
    const baseEntries = await store.readLedger(pk, { fresh: true });
    const buildBatchLedger = (curEntries) => {
      const state = engine.replay(curEntries, { now });
      let seq = engine.lastSeq ? engine.lastSeq(curEntries) : curEntries.reduce((m, e) => Math.max(m, e.seq || 0), 0);
      const rawBatch = [];
      for (const p of prepared) {
        const defaultNote =
          p.prevLink && p.prevLink.requirementId === p.req.id
            ? `Re-baselined ${p.req.id} to v${p.req.version}`
            : `Linked ${p.workItemKey} to ${p.req.id} v${p.req.version}`;
        rawBatch.push({
          seq: ++seq,
          at: now,
          type: engine.ENTRY_TYPES.REBASELINED,
          findingId: null,
          workItemKey: p.workItemKey,
          requirementId: p.req.id,
          fromVersion: p.prevLink && p.prevLink.observedVersion ? p.prevLink.observedVersion : null,
          toVersion: p.req.version,
          by: by || 'drift-ledger',
          note: p.note || defaultNote,
        });
        if (p.fetchedItem && p.fetchedItem.key) {
          const evalItem = { ...p.fetchedItem, requirementId: p.req.id, snapshot: p.snapshot };
          const traceRes = engine.trace(p.workItemKey, {
            workItems: [evalItem],
            requirements: reqPool,
            packs: config.packs,
            watchedFields: config.watchedFields || [],
            ignoreOrphans: Boolean(config.ignoreOrphans),
            now,
            scanFn: (input) => engine.scan({ ...input, watchedFields: config.watchedFields || [], ignoreOrphans: Boolean(config.ignoreOrphans) }),
          });
          const activeForItem = new Map(traceRes.findings.filter((f) => f.ruleId !== 'UNCOVERED_REQUIREMENT').map((f) => [f.id, f]));
          for (const [id, f] of activeForItem) {
            const s = state.get(id);
            if (!s || s.status === 'resolved') {
              rawBatch.push({ seq: ++seq, at: now, type: engine.ENTRY_TYPES.OPENED, findingId: id, by: by || 'drift-ledger', note: 'detected on batch link/re-baseline', finding: f });
            }
          }
          for (const s of state.values()) {
            if (s && s.status !== 'resolved' && s.finding && s.finding.workItemKey === p.workItemKey && !activeForItem.has(s.findingId)) {
              rawBatch.push({ seq: ++seq, at: now, type: engine.ENTRY_TYPES.RESOLVED, findingId: s.findingId, workItemKey: p.workItemKey, by: by || 'drift-ledger', note: 'resolved on batch link/re-baseline' });
            }
          }
        }
      }
      return rawBatch.length ? engine.attachHashChain(rawBatch, curEntries, { hmacKey }) : [];
    };
    const sealed = buildBatchLedger(baseEntries);
    const updatedLedger = sealed.length ? await store.appendLedger(pk, sealed, baseEntries, { hmacKey, rebase: buildBatchLedger }) : baseEntries;
    if (sealed.length) await persistLedgerSnapshot(pk, updatedLedger, { hmacKey, now });
    const workItemsByKey = new Map(prepared.filter((p) => p.fetchedItem && p.fetchedItem.key).map((p) => [p.workItemKey, { ...p.fetchedItem, requirementId: p.req.id, snapshot: p.snapshot }]));
    const updatedKeys = prepared.map((p) => p.workItemKey);
    await syncIssueDriftStatuses(pk, updatedKeys, updatedLedger, config, { background: false, workItemsByKey });
    await maybeWriteCheckpoint(pk, config, updatedLedger, reason, by, null);
    await buildAndSavePortfolioProject(pk, updatedLedger, [], now);
    return { updatedKeys, entries: updatedLedger, ...(failedKeys.length ? { failedKeys } : {}) };
  }

  async function batchAutoLink({ projectKey, dryRun = true }, { by } = {}) {
    const isDry = dryRun !== false;
    const pk = isDry ? await authorize(projectKey) : await authorizeEditIssues(projectKey);
    const config = await getConfig(pk);
    const [{ requirements }, workItems] = await Promise.all([
      cachedRequirements(pk),
      jira().searchProjectIssues(pk, { twoPhase: true }),
    ]);
    const availableMap = new Map();
    for (const r of requirements || []) {
      if (!r || !r.id) continue;
      const id = String(r.id).trim().toUpperCase();
      if (!availableMap.has(id) || (Number(r.version) || 1) >= (availableMap.get(id).version || 1)) {
        availableMap.set(id, r);
      }
    }
    const availableList = [...availableMap.values()];
    const matches = [];
    for (const w of workItems || []) {
      if (!w || w.requirementId) continue;
      if (Array.isArray(w.labels) && w.labels.some((l) => ['no-req', 'drift-ledger-fix'].includes(String(l).toLowerCase()))) continue;
      const m = detectRequirementMatches(w, availableList);
      if (m.exactMatch) {
        const req = availableMap.get(m.exactMatch.id);
        if (req) {
          matches.push({ issueKey: w.key, summary: w.summary || '', requirementId: req.id, requirementTitle: req.title || req.id, matchedBy: m.exactMatch.matchedBy, version: req.version || 1 });
        }
      }
    }
    if (isDry || !matches.length) {
      return { ok: true, dryRun: true, count: matches.length, matches, linked: [] };
    }
    const batchSize = 50;
    const slice = matches.slice(0, batchSize);
    const pairRequests = slice
      .map((m) => ({ workItemKey: m.issueKey, req: availableMap.get(m.requirementId), note: `Batch auto-linked (${m.matchedBy})` }))
      .filter((p) => p.req);
    const { updatedKeys, failedKeys } = await applyBatchSnapshots(pk, pairRequests, { by, reason: 'batch-auto-link', allReqs: availableList, config });
    const remainingCount = Math.max(0, matches.length - slice.length);
    return {
      ok: true,
      dryRun: false,
      count: updatedKeys.length,
      totalMatched: matches.length,
      remainingCount,
      partial: remainingCount > 0,
      matches,
      linked: updatedKeys,
      ...(failedKeys && failedKeys.length ? { failedKeys } : {}),
    };
  }

  async function bulkRebaselineFindings({ projectKey, findingIds }, { by } = {}) {
    const pk = await authorizeEditIssues(projectKey);
    const ids = [...new Set((Array.isArray(findingIds) ? findingIds : []).map((id) => assertFindingId(id)))].slice(0, 50);
    if (!ids.length) return { ok: true, count: 0, updatedWorkItems: [] };
    const now = clock();
    const [config, ledgerView, { requirements }] = await Promise.all([
      getConfig(pk),
      readLedgerViewFast(pk, { now, fresh: true }),
      cachedRequirements(pk),
    ]);
    const latestReqMap = new Map();
    for (const r of requirements || []) {
      if (!r || !r.id) continue;
      const id = String(r.id).trim().toUpperCase();
      if (!latestReqMap.has(id) || (Number(r.version) || 1) >= (latestReqMap.get(id).version || 1)) {
        latestReqMap.set(id, r);
      }
    }
    const state = ledgerView.state;
    const pairByKey = new Map();
    for (const fid of ids) {
      const s = state.get(fid);
      if (!s || s.status === 'resolved' || !s.finding) continue;
      const wk = s.finding.workItemKey;
      const reqId = s.finding.requirementId ? String(s.finding.requirementId).trim().toUpperCase() : null;
      if (!wk || projectKeyOf(wk) !== pk || !reqId || pairByKey.has(wk)) continue;
      const req = latestReqMap.get(reqId);
      if (!req) continue;
      pairByKey.set(wk, { workItemKey: wk, req, note: `Bulk re-baselined (${s.finding.ruleId || 'drift'})` });
    }
    const pairs = [...pairByKey.values()];
    if (!pairs.length) return { ok: true, count: 0, updatedWorkItems: [] };
    const { updatedKeys, failedKeys } = await applyBatchSnapshots(pk, pairs, { by, reason: 'bulk-rebaseline', allReqs: [...latestReqMap.values()], config });
    return { ok: true, count: updatedKeys.length, updatedWorkItems: updatedKeys, ...(failedKeys && failedKeys.length ? { failedKeys } : {}) };
  }

  async function getOfflineAuditBundle({ projectKey, filtered = false }) {
    const pk = await authorize(projectKey);
    const hmacKey = await readSiteHmacKey(store);
    const [config, entries] = await Promise.all([getConfig(pk), store.readLedger(pk)]);
    const integrity = engine.verifyLedgerIntegrity(entries, { hmacKey });
    return buildOfflineAuditBundle({
      projectKey: pk,
      entries,
      integrity,
      checkpointIssueKey: config.auditCheckpointIssueKey || null,
      filtered: Boolean(filtered),
      generatedAt: clock(),
    });
  }

  async function getPortfolioSummary({ limit = 50, offset = 0 } = {}) {
    const lim = Math.max(1, Math.min(50, Number.parseInt(limit, 10) || 50));
    const off = Math.max(0, Number.parseInt(offset, 10) || 0);
    const allKeys =
      typeof store.getPortfolioProjectKeys === 'function'
        ? await store.getPortfolioProjectKeys()
        : Object.keys((typeof store.getPortfolioSummary === 'function' ? await store.getPortfolioSummary() : {}) || {});
    const pageKeys = allKeys.slice(off, off + lim);
    const raw =
      typeof store.getPortfolioSummary === 'function'
        ? await store.getPortfolioSummary(allKeys.length ? { projectKeys: pageKeys } : undefined)
        : {};
    const entries = Object.values(raw || {}).filter((x) => x && x.projectKey);
    const visible = [];
    await mapLimit(entries, 5, async (item) => {
      try {
        if (await jira().canBrowseProject(item.projectKey)) visible.push(item);
      } catch {
        // RBAC fail-closed: skip inaccessible project summary
      }
    });
    visible.sort((a, b) => (b.openHigh || 0) - (a.openHigh || 0) || (a.scoreValue || 100) - (b.scoreValue || 100));
    return {
      projects: visible,
      totalIndexed: allKeys.length,
      limit: lim,
      offset: off,
      hasMore: off + lim < allKeys.length,
      totalProjects: visible.length,
      totalOpenHigh: visible.reduce((s, p) => s + (p.openHigh || 0), 0),
      totalExpiringSoon: visible.reduce((s, p) => s + (p.ackExpiringSoon || 0), 0),
    };
  }

  async function getSiteAuditLog() {
    await assertAdmin();
    const [hmacKey, deletions] = await Promise.all([
      readSiteHmacKey(store),
      typeof store.getSiteDeletions === 'function' ? store.getSiteDeletions({ includeArchive: true }) : getSiteDeletionAudit(store),
    ]);
    const verification = verifyDeletionAuditLog(deletions, hmacKey);
    return { deletions: [...deletions].reverse(), verification };
  }

  async function refreshSingleRequirement({ issueKey }) {
    const key = assertIssueKey(issueKey);
    const pk = await authorize(projectKeyOf(key));
    const [config, item] = await Promise.all([getConfig(pk), jira().getWorkItem(key)]);
    if (item && item.requirementId) {
      const cache = (await store.getReqCache(pk)) || { at: clock(), requirements: [], warnings: [] };
      const existingReq = (cache.requirements || []).find((r) => r && r.id === item.requirementId);
      const hasNotionDbs = configNotionDbIds(config).length > 0;
      const { allowed: notionAllowed } = hasNotionDbs ? await getNotionAllowlistPolicy(pk) : { allowed: false };
      const token = hasNotionDbs && notionAllowed ? await notionAuth.resolveToken().catch(() => null) : null;
      let refreshed = null;
      if (existingReq && existingReq.source === 'notion' && existingReq.pageId && token && typeof notion().fetchNotionPageRequirement === 'function') {
        const prefix = normalizeReqIdPrefixes(config.reqIdPrefixes);
        const fetched = await notion().fetchNotionPageRequirement(existingReq.pageId, { token, reqIdPrefixes: prefix, fieldAliases: config.fieldAliases }).catch(() => null);
        if (fetched) {
          const hist = await applyNotionHistory(pk, [fetched], { persist: true, skipPrune: true, reqIdPrefixes: prefix });
          refreshed = hist.requirements[0] || fetched;
        }
      } else if (existingReq && existingReq.source === 'confluence') {
        const m = /^confluence:(\d{1,20})/.exec(String(existingReq.sourceRef || ''));
        if (m) {
          const pageReqs = await confluence().fetchRequirementsFromPage(m[1], { asApp: Boolean(deps.asApp), reqIdPrefixes: normalizeReqIdPrefixes(config.reqIdPrefixes), fieldAliases: config.fieldAliases }).catch(() => []);
          const found = (Array.isArray(pageReqs) ? pageReqs : []).find((r) => r && r.id === item.requirementId);
          if (found) refreshed = found;
        }
      }
      if (refreshed) {
        const nextReqs = [...(cache.requirements || []).filter((r) => r && r.id !== refreshed.id), refreshed];
        await store.setReqCache(pk, { ...cache, at: clock(), requirements: nextReqs }).catch(() => {});
      }
    }
    return getIssueTrace({ issueKey: key });
  }

  async function findFinding(projectKey, findingId) {
    const pk = await authorize(projectKey);
    const fid = assertFindingId(findingId);
    const ledgerView = await readLedgerViewFast(pk, { now: clock() });
    const s = ledgerView.state.get(fid);
    return { pk, fid, entries: ledgerView.entries, state: s && s.finding ? s : null };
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
    // Intent-first Jira dedup check before issue creation to stop double-click/concurrent duplicate fix tasks.
    if (typeof jira().findExistingFixTask === 'function') {
      const existingRemote = await jira().findExistingFixTask(pk, f.id).catch(() => null);
      if (existingRemote && existingRemote.key) {
        const hmacKey = await ensureSiteHmacKey(store);
        const fixNow = clock();
        const latestEntries = await store.readLedger(pk, { fresh: true });
        const buildFixRecord = (curEntries) => {
          const st = engine.replay(curEntries, { now: fixNow }).get(fid);
          if (!st || st.status === 'resolved' || st.fixIssueKey) return [];
          return engine.recordFixTask(curEntries, f.id, { fixIssueKey: existingRemote.key, by, note: `Fix task ${existingRemote.key} recorded`, now: fixNow, hmacKey });
        };
        const add = buildFixRecord(latestEntries);
        if (add.length) {
          const updatedLedger = await store.appendLedger(pk, add, latestEntries, { hmacKey, rebase: buildFixRecord });
          await persistLedgerSnapshot(pk, updatedLedger, { hmacKey, now: fixNow });
        }
        return { issueKey: existingRemote.key, linkedTo: f.workItemKey || null, alreadyExisted: true, linked: true };
      }
    }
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
    const hmacKey = await ensureSiteHmacKey(store);
    const fixNow = clock();
    const latestEntries = await store.readLedger(pk, { fresh: true });
    const buildFixRecord = (curEntries) => {
      const st = engine.replay(curEntries, { now: fixNow }).get(fid);
      if (!st || st.status === 'resolved') return [];
      return engine.recordFixTask(curEntries, f.id, { fixIssueKey: issueKey, by, note: `Fix task ${issueKey} created`, now: fixNow, hmacKey });
    };
    const add = buildFixRecord(latestEntries);
    if (add.length) {
      const updatedLedger = await store.appendLedger(pk, add, latestEntries, { hmacKey, rebase: buildFixRecord });
      await persistLedgerSnapshot(pk, updatedLedger, { hmacKey, now: fixNow });
      const config = await getConfig(pk);
      if (f.workItemKey) {
        await syncIssueDriftStatuses(pk, [f.workItemKey], updatedLedger, config, { background: false });
      }
      await maybeWriteCheckpoint(pk, config, updatedLedger, 'create-fix-task', by, null);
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
      const workItems = await timings.track('jira', jira().searchProjectIssues(pk, { twoPhase: true }));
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
    if (out.length > 500) {
      throw new Error('Allowed projects list supports at most 500 projects');
    }
    return out;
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
        ...(defaults && defaults.strictAllowlist !== undefined ? { strictAllowlist: Boolean(defaults.strictAllowlist) } : {}),
      },
      autoscanHealth: autoscanHealth ? { ...autoscanHealth, registeredCount: registeredProjects.length } : { registeredCount: registeredProjects.length, lastRunAt: null, failed: [] },
    };
  }

  async function saveNotionToken({ token, verify = false, allowedProjects, strictAllowlist }, { by } = {}) {
    await assertAdmin();
    if (verify && typeof notion().verifyToken === 'function') {
      await notion().verifyToken(token);
    }
    const saved = await notionAuth.save(token, { by: by || null });
    if (allowedProjects !== undefined || strictAllowlist !== undefined) {
      const defaults = (await store.getAdminDefaults()) || {};
      await store.setAdminDefaults({
        ...defaults,
        ...(allowedProjects !== undefined ? { allowedProjects: normalizeAllowedProjects(allowedProjects) } : {}),
        ...(strictAllowlist !== undefined ? { strictAllowlist: Boolean(strictAllowlist) } : {}),
      });
    }
    return { ok: true, notion: { configured: true, last4: saved.last4, savedAt: saved.savedAt, savedBy: by || null, source: 'secret' } };
  }

  async function saveAdminPolicy({ allowedProjects, strictAllowlist }) {
    await assertAdmin();
    const defaults = (await store.getAdminDefaults()) || {};
    const next = {
      ...defaults,
      allowedProjects: normalizeAllowedProjects(allowedProjects),
      ...(strictAllowlist !== undefined ? { strictAllowlist: Boolean(strictAllowlist) } : {}),
    };
    await store.setAdminDefaults(next);
    return {
      ok: true,
      defaults: {
        notionDatabaseId: next.notionDatabaseId || null,
        allowedProjects: next.allowedProjects,
        strictAllowlist: Boolean(next.strictAllowlist),
      },
    };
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
    const existingEntries = await store.readLedger(pk);
    const recordedSet = new Set(recorded);
    const hasProductionEntries = existingEntries.some((e) => {
      if (!e) return false;
      if (e.type === engine.ENTRY_TYPES.REBASELINED || e.type === engine.ENTRY_TYPES.ACKNOWLEDGED) {
        const wk = e.workItemKey || (e.finding && e.finding.workItemKey) || null;
        return Boolean(wk && !recordedSet.has(wk));
      }
      const f = e.finding;
      const wk = e.workItemKey || (f && f.workItemKey) || null;
      return Boolean(wk && !recordedSet.has(wk) && (!f || f.ruleId !== 'ORPHAN_WORK_ITEM'));
    });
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
    let ledgerPreserved = false;
    if (!failed.length) {
      const canClearFullProject =
        !hasProductionEntries &&
        (typeof client.canAdministerProject !== 'function' || (await client.canAdministerProject(pk).catch(() => false)) === true);
      if (!canClearFullProject) {
        // Protect real production audit history (or require project admin) before wiping project-wide KVS.
        await store.setDemo(pk, { items: {}, linked: {}, requirements: [] });
        kvsCleared = [`demo:${pk}`];
        ledgerPreserved = true;
      } else {
        kvsCleared = await store.clearProjectData(pk);
      }
    } else {
      const keep = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([id]) => failed.includes(String((demo.items || {})[id]))));
      await store.setDemo(pk, { ...demo, items: keep(demo.items), linked: keep(demo.linked), resetPending: true });
    }
    const result = { ok: failed.length === 0, partial, deleted, kept, missing, reasons, kvsCleared, ...(ledgerPreserved ? { ledgerPreserved: true } : {}) };
    if (failed.length) {
      result.error = sanitizeMessage(
        partial
          ? `Deleted ${deleted.length} items before time limit; run Reset demo again to remove the remaining ${failed.length} item(s).`
          : `Could not delete ${failed.map((k) => `${k} (${reasons[k]})`).join(', ')}; they stay recorded and the Drift Ledger history was kept, so Reset demo can be retried.`,
      );
    }
    return result;
  }

  /** Clear all Drift Ledger KVS data and settings for a project (project admin only; strict DELETE <PK> + immutable deletion log). */
  async function clearProjectData({ projectKey, confirm, clearLinks = false }, { by } = {}) {
    const pk = await authorizeProjectAdmin(projectKey);
    if (confirm !== `DELETE ${pk}`) {
      throw new Error(`Type DELETE ${pk} to confirm clearing all Drift Ledger data and settings for this project.`);
    }
    const [demo, entries, config, hmacKey] = await Promise.all([
      store.getDemo(pk),
      store.readLedger(pk),
      getConfig(pk),
      ensureSiteHmacKey(store),
    ]);
    const demoKeys = [...new Set(Object.values((demo && demo.items) || {}).map(String))];
    const linksCleared = [];
    if (clearLinks && typeof jira().searchProjectIssues === 'function' && typeof jira().deleteLinkProperty === 'function') {
      const workItems = await jira().searchProjectIssues(pk, { twoPhase: true, maxIssues: 5000, maxPages: 50 }).catch(() => []);
      const linkedKeys = workItems.filter((w) => w && w.requirementId).map((w) => w.key);
      await mapLimit(linkedKeys, RESET_CONCURRENCY, async (k) => {
        if (await jira().deleteLinkProperty(k).catch(() => false)) linksCleared.push(k);
        if (typeof jira().deleteDriftStatus === 'function') await jira().deleteDriftStatus(k).catch(() => false);
      });
    }
    const last = entries.length ? [...entries].sort((a, b) => (a.seq || 0) - (b.seq || 0)).at(-1) : null;
    await maybeWriteCheckpoint(pk, config, entries, 'clearProjectData', by, null);
    await recordSiteDeletionAudit(
      store,
      {
        projectKey: pk,
        by: by || null,
        at: clock(),
        deletedEntries: entries.length,
        lastSeq: (last && last.seq) || 0,
        deletedHeadHash: (last && last.hash) || null,
        clearLinks: Boolean(clearLinks),
      },
      hmacKey,
    );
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

  async function previewRunScan({ projectKey }) {
    const pk = await authorize(projectKey);
    const [config, ov] = await Promise.all([getConfig(pk), getOverview({ projectKey: pk, skipPermissions: true })]);
    return {
      projectKey: pk,
      confluencePageCount: Array.isArray(config.confluencePageIds) ? config.confluencePageIds.length : 0,
      notionConfigured: configNotionDbIds(config).length > 0,
      packs: config.packs || [],
      lastScanAt: ov.lastScanAt || null,
      currentOpenTotal: (ov.summary && ov.summary.total) || 0,
    };
  }

  // ---- Write confirmation tickets (Rovo / MCP writes) ----
  // A write needs two calls: the first returns a preview plus a single-use ticket bound to the caller, the action
  // and the exact arguments; the second must echo that ticket with confirmed=true. Supports up to 5 active tickets
  // per (caller, action) so parallel tabs never clobber each other, using recursive canonical JSON argument hashing.
  const CONFIRM_TTL_MS = 10 * 60 * 1000;
  const MAX_CONFIRM_SLOTS = 5;
  const confirmOwner = (by) => crypto.createHash('sha256').update(String(by || 'anonymous')).digest('hex').slice(0, 24);
  const stableConfirmJson = (val) => {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return `[${val.map((x) => (x === undefined ? 'null' : stableConfirmJson(x))).join(',')}]`;
    const keys = Object.keys(val)
      .filter((k) => val[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableConfirmJson(val[k])}`).join(',')}}`;
  };
  const confirmDigest = (action, args) => crypto.createHash('sha256').update(`${action}\n${stableConfirmJson(args)}`).digest('hex');
  const sameHex = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  };
  const normalizeTicketState = (rec) => {
    if (!rec || typeof rec !== 'object') return { rev: 0, lastClaimId: null, tickets: [], consumed: [] };
    if (Array.isArray(rec.tickets)) {
      return {
        rev: Number.isInteger(rec.rev) && rec.rev >= 0 ? rec.rev : 0,
        lastClaimId: typeof rec.lastClaimId === 'string' ? rec.lastClaimId : null,
        tickets: rec.tickets.filter((t) => t && typeof t.nonce === 'string'),
        consumed: Array.isArray(rec.consumed) ? rec.consumed.filter((c) => c && typeof c.hash === 'string') : [],
      };
    }
    if (typeof rec.nonce === 'string') return { rev: 0, lastClaimId: null, tickets: [rec], consumed: [] };
    return { rev: 0, lastClaimId: null, tickets: [], consumed: [] };
  };
  const nonceHash = (nonce) => crypto.createHash('sha256').update(String(nonce || '')).digest('hex');
  const MAX_CONFIRM_CAS = 3;
  const confirmQueues = new Map();
  const withConfirmLock = (owner, action, fn) => {
    const lockKey = `${owner}:${action}`;
    const prev = confirmQueues.get(lockKey) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.finally(() => {
      if (confirmQueues.get(lockKey) === tail) confirmQueues.delete(lockKey);
    });
    confirmQueues.set(lockKey, tail);
    return run;
  };

  function issueConfirmationTicket({ action, args, by }) {
    const owner = confirmOwner(by);
    return withConfirmLock(owner, action, async () => {
      const now = nowMs();
      const nonce = crypto.randomBytes(16).toString('hex');
      const expiresAtMs = now + CONFIRM_TTL_MS;
      const digest = confirmDigest(action, args);
      for (let attempt = 0; attempt < MAX_CONFIRM_CAS; attempt++) {
        const claimId = crypto.randomBytes(8).toString('hex');
        const state = normalizeTicketState(await store.getConfirmTicket(owner, action, { fresh: true }).catch(() => null));
        const existing = state.tickets.filter((t) => Number(t.expiresAtMs) > now && !sameHex(t.nonce, nonce));
        const consumed = state.consumed.filter((c) => Number(c.expiresAtMs) > now).slice(-10);
        const nextTickets = [...existing, { nonce, digest, expiresAtMs }].slice(-MAX_CONFIRM_SLOTS);
        const nextRev = state.rev + 1;
        await store.setConfirmTicket(owner, action, { rev: nextRev, lastClaimId: claimId, tickets: nextTickets, consumed });
        const verify = normalizeTicketState(await store.getConfirmTicket(owner, action, { fresh: true }).catch(() => null));
        if (verify.rev === nextRev && verify.lastClaimId === claimId) {
          return {
            confirmationTicket: nonce,
            confirmationExpiresAt: new Date(expiresAtMs).toISOString(),
            callerBound: Boolean(by),
          };
        }
      }
      return {
        confirmationTicket: nonce,
        confirmationExpiresAt: new Date(expiresAtMs).toISOString(),
        callerBound: Boolean(by),
      };
    });
  }

  function redeemConfirmationTicket({ action, args, by, ticket }) {
    const owner = confirmOwner(by);
    return withConfirmLock(owner, action, async () => {
      const now = nowMs();
      const ticketStr = String(ticket || '');
      const tHash = nonceHash(ticketStr);
      const expectedDigest = confirmDigest(action, args);

      for (let attempt = 0; attempt < MAX_CONFIRM_CAS; attempt++) {
        const state = normalizeTicketState(await store.getConfirmTicket(owner, action, { fresh: true }));
        const list = state.tickets;
        if (state.consumed.some((c) => sameHex(c.hash, tHash))) {
          return { ok: false, reason: 'NO_PENDING_CONFIRMATION' };
        }
        if (!list.length) return { ok: false, reason: 'NO_PENDING_CONFIRMATION' };
        const hit = list.find((t) => sameHex(t.nonce, ticketStr));
        if (hit) {
          if (!(Number(hit.expiresAtMs) > now)) {
            const active = list.filter((t) => !sameHex(t.nonce, ticketStr) && Number(t.expiresAtMs) > now);
            const consumed = state.consumed.filter((c) => Number(c.expiresAtMs) > now).slice(-10);
            if (active.length || consumed.length) {
              await store.setConfirmTicket(owner, action, { rev: state.rev + 1, lastClaimId: null, tickets: active, consumed }).catch(() => {});
            } else {
              await store.deleteConfirmTicket(owner, action).catch(() => {});
            }
            return { ok: false, reason: 'CONFIRMATION_EXPIRED' };
          }
          if (!sameHex(hit.digest, expectedDigest)) return { ok: false, reason: 'CONFIRMATION_ARGS_CHANGED' };
          const claimId = crypto.randomBytes(8).toString('hex');
          const nextRev = state.rev + 1;
          const remaining = list.filter((t) => !sameHex(t.nonce, ticketStr) && Number(t.expiresAtMs) > now);
          const consumed = [...state.consumed.filter((c) => Number(c.expiresAtMs) > now), { hash: tHash, expiresAtMs: Number(hit.expiresAtMs) }].slice(-10);
          await store.setConfirmTicket(owner, action, { rev: nextRev, lastClaimId: claimId, tickets: remaining, consumed });
          const verify = normalizeTicketState(await store.getConfirmTicket(owner, action, { fresh: true }).catch(() => null));
          if (verify.rev === nextRev && verify.lastClaimId === claimId) {
            return { ok: true };
          }
          continue;
        }
        const active = list.filter((t) => Number(t.expiresAtMs) > now);
        if (!active.length) {
          await store.deleteConfirmTicket(owner, action).catch(() => {});
          return { ok: false, reason: 'CONFIRMATION_EXPIRED' };
        }
        if (active.length < list.length) {
          await store.setConfirmTicket(owner, action, { rev: state.rev + 1, lastClaimId: null, tickets: active, consumed: state.consumed }).catch(() => {});
        }
        return { ok: false, reason: 'CONFIRMATION_TICKET_MISMATCH' };
      }
      return { ok: false, reason: 'NO_PENDING_CONFIRMATION' };
    });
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
    refreshSingleRequirement,
    acknowledgeFinding,
    bulkAcknowledgeFindings,
    saveConfig,
    loadDemo,
    createNotionDemoItems,
    linkRequirement,
    unlinkRequirement,
    markNoReq,
    bulkMarkNoReq,
    batchAutoLink,
    bulkRebaselineFindings,
    getOfflineAuditBundle,
    getPortfolioSummary,
    getSiteAuditLog,
    previewLinkRequirement,
    previewAcknowledgeFinding,
    previewRunScan,
    createFixTask,
    previewFixTask,
    listDrift,
    explainDrift,
    issueConfirmationTicket,
    redeemConfirmationTicket,
    store,
    timings: () => timings.snapshot(),
  };
}

module.exports = { createService, normalizeConfig, assertFindingId, ProjectAccessError, AdminRequiredError, FINDING_ID_RE, DEFAULT_CONFIG, ALL_PACK_KEYS, RESET_CONFIRM, CLEAR_DATA_CONFIRM, NOTION_DEMO_CONFIRM, redact, fitReqCache, MAX_TRACKED_REQS, DEMO_TIME_BUDGET_MS };
