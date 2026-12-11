/**
 * Drift Ledger — Notion adapter (database rows → requirements).
 * Created 2026-12-06.
 *
 * API: Notion-Version 2025-09-03 (databases contain data sources). A database id is resolved with
 * GET /v1/databases/{id} → data_sources[].id, then each data source is read with
 * POST /v1/data_sources/{id}/query. 2022-06-28's POST /v1/databases/{id}/query is deprecated and fails on
 * multi-source databases, so it is not used. If the id is itself a data source id (database lookup 404),
 * the data source is queried directly. The token is passed in by the caller (see src/notionAuth.js) and is
 * only ever placed in the Authorization header, never in errors or logs.
 */
'use strict';

const { rowsToRequirements } = require('./text');
const { forgeApi, ensureOk, fetchWithRetry } = require('./forge');
const { compactId } = require('../notionId');
const { mapLimit } = require('../concurrency');
const { PACK_KEYS, stableHash } = require('../engine/model');

const NOTION_VERSION = '2025-09-03';
const NOTION_API = 'https://api.notion.com/v1';
const SPECIAL_ORDER = ['REQ-ID', 'Title', 'Pack', 'Version', 'Status'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_NAME_CACHE = new Map(); // id -> { name, expiresAt }
const USER_CACHE_TTL_MS = 5 * 60 * 1000;

function resolveEditorLabel(editor, userNames) {
  if (!editor || typeof editor !== 'object') return null;
  if (typeof editor.name === 'string' && editor.name.trim()) return editor.name.trim();
  const id = typeof editor.id === 'string' ? editor.id.trim() : '';
  if (!id) return null;
  if (userNames && typeof userNames[id] === 'string' && userNames[id].trim()) return userNames[id].trim();
  return UUID_RE.test(id) ? 'Notion editor' : id;
}

function richText(arr) {
  return (arr || []).map((t) => t.plain_text || (t.text && t.text.content) || '').join('');
}

/** Extract a stable fingerprint for a Notion `files` entry (strip ephemeral S3 query signatures). */
function normalizeFileRef(f) {
  if (!f || typeof f !== 'object') return '';
  if (typeof f.name === 'string' && f.name.trim()) return f.name.trim();
  const rawUrl = (f.file && f.file.url) || (f.external && f.external.url) || '';
  if (!rawUrl) return '';
  const cleanUrl = String(rawUrl).split('?')[0];
  const tail = cleanUrl.split('/').filter(Boolean).pop();
  return tail || cleanUrl;
}

/** Extract a plain JS value from a Notion property object. */
function propertyValue(p) {
  if (!p || typeof p !== 'object') return '';
  switch (p.type) {
    case 'title':
      return richText(p.title);
    case 'rich_text': {
      const s = richText(p.rich_text);
      return s.includes('\n') ? s.split('\n').map((x) => x.trim()).filter(Boolean) : s;
    }
    case 'number':
      return p.number == null ? '' : p.number;
    case 'select':
      return p.select ? p.select.name : '';
    case 'status':
      return p.status ? p.status.name : '';
    case 'multi_select':
      return (p.multi_select || []).map((o) => o.name);
    case 'date':
      return p.date ? p.date.start : '';
    case 'checkbox':
      return p.checkbox ? 'true' : 'false';
    case 'url':
    case 'email':
    case 'phone_number':
      return p[p.type] || '';
    case 'people':
      return (p.people || []).map((u) => u.name || u.id);
    case 'files':
      return (p.files || []).map(normalizeFileRef).filter(Boolean);
    case 'relation':
      return (p.relation || []).map((r) => compactId(r && r.id) || (r && r.id)).filter(Boolean);
    case 'rollup': {
      if (!p.rollup) return '';
      if (p.rollup.type === 'number') return p.rollup.number == null ? '' : p.rollup.number;
      if (p.rollup.type === 'date') return p.rollup.date ? p.rollup.date.start : '';
      if (p.rollup.type === 'array' && Array.isArray(p.rollup.array)) {
        const vals = p.rollup.array.flatMap((el) => {
          const v = propertyValue(el);
          return Array.isArray(v) ? v : v !== '' && v != null ? [v] : [];
        });
        return vals.length ? vals : '';
      }
      return '';
    }
    case 'formula': {
      if (!p.formula) return '';
      const fval = p.formula[p.formula.type];
      if (p.formula.type === 'date' && fval && typeof fval === 'object') return fval.start || '';
      return fval ?? '';
    }
    case 'unique_id':
      return p.unique_id ? `${p.unique_id.prefix ? p.unique_id.prefix + '-' : ''}${p.unique_id.number}` : '';
    default:
      return '';
  }
}

/**
 * Pure parser: Notion database query results → Requirement[].
 * Property names follow the Confluence table header (REQ-ID, Title, Pack, Version, Status, fields..., Acceptance).
 */
function parseNotionRows(rows, { userNames, reqIdPrefixes, fieldAliases } = {}) {
  const out = [];
  for (const row of rows || []) {
    const props = row.properties || {};
    const names = Object.keys(props);
    const baseHeader = [...SPECIAL_ORDER.filter((n) => names.some((x) => x.toLowerCase() === n.toLowerCase())), ...names.filter((n) => !SPECIAL_ORDER.some((s) => s.toLowerCase() === n.toLowerCase()))];
    const realName = (h) => names.find((x) => x.toLowerCase() === h.toLowerCase()) || h;
    const header = [...baseHeader];
    const cells = baseHeader.map((h) => propertyValue(props[realName(h)]));
    // Synthesize `<date>End` column when a Notion date property also sets an end date distinct from start.
    for (const h of baseHeader) {
      const p = props[realName(h)];
      if (p && p.type === 'date' && p.date && p.date.end && p.date.end !== p.date.start) {
        header.push(`${h} End`);
        cells.push(p.date.end);
      }
    }
    const editorLabel = resolveEditorLabel(row.last_edited_by, userNames);
    const reqs = rowsToRequirements(
      header,
      [cells],
      {
        source: 'notion',
        sourceRef: row.id ? `notion:${row.id}` : null,
        version: 1,
        updatedAt: row.last_edited_time || null,
        updatedBy: editorLabel,
      },
      { reqIdPrefixes, fieldAliases },
    );
    const pageId = row.id ? compactId(row.id) : null;
    for (const r of reqs) {
      out.push({
        ...r,
        sourceRef: row.id ? `notion:${row.id}` : r.sourceRef,
        declaredVersion: r.version,
        pageId,
        url: pageId ? pageUrl(pageId) : null,
        lastEditedTime: row.last_edited_time || null,
        lastEditedBy: editorLabel,
      });
    }
  }
  return out;
}

function assertNotionId(id, what = 'Notion database id') {
  const c = compactId(id);
  if (!c) throw new Error(`Invalid ${what} (expected 32 hex characters)`);
  return c;
}

/** Public link to a Notion page: https://www.notion.so/<pageId without dashes>. */
function pageUrl(pageId) {
  const c = compactId(pageId);
  return c ? `https://www.notion.so/${c}` : null;
}

/** Legacy env check (NOTION_TOKEN). The service now resolves the token via notionAuth (secret first). */
function isEnabled(env = process.env) {
  return Boolean(env.NOTION_TOKEN);
}

function createNotionClient({ token, fetchImpl } = {}) {
  if (!token) throw new Error('Notion is not configured (no integration token)');
  const rawFetch = fetchImpl || ((...a) => forgeApi().fetch(...a));
  const doFetch = (...a) => fetchWithRetry(() => rawFetch(...a));
  const headers = { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json', Accept: 'application/json' };

  /** GET /v1/databases/{id} → {title, dataSourceIds} or null when the id is not a database (404). */
  async function retrieveDatabase(databaseId) {
    const id = assertNotionId(databaseId);
    const res = await doFetch(`${NOTION_API}/databases/${id}`, { method: 'GET', headers });
    if (res && res.status === 404) return null;
    await ensureOk(res, 'Notion database lookup');
    const json = await res.json();
    return {
      title: richText(json && json.title) || null,
      dataSourceIds: ((json && json.data_sources) || []).map((d) => d && d.id).filter(Boolean),
    };
  }

  /** POST /v1/data_sources/{id}/query, following next_cursor up to maxPages (guarded against repeat cursors). */
  async function queryDataSource(dataSourceId, { pageSize = 100, maxPages = 10 } = {}) {
    const id = assertNotionId(dataSourceId, 'Notion data source id');
    const rows = [];
    let cursor;
    const seenCursors = new Set();
    let hasMore = false;
    for (let page = 0; page < maxPages; page++) {
      const body = { page_size: Math.max(1, Math.min(100, pageSize)) };
      if (cursor) body.start_cursor = cursor;
      const res = await doFetch(`${NOTION_API}/data_sources/${id}/query`, { method: 'POST', headers, body: JSON.stringify(body) });
      await ensureOk(res, 'Notion data source query');
      const json = await res.json();
      rows.push(...((json && json.results) || []).filter((r) => r && r.object !== 'data_source'));
      const next = json && json.has_more && json.next_cursor ? String(json.next_cursor) : null;
      if (!next) {
        hasMore = false;
        break;
      }
      if (seenCursors.has(next)) {
        hasMore = true;
        break;
      }
      seenCursors.add(next);
      cursor = next;
      hasMore = true;
    }
    return { rows, hasMore };
  }

  /**
   * Rows of a database (all of its data sources, max 5) or of a data source id given directly.
   * @returns {{title:string|null, rows:object[], hasMore:boolean, warnings:string[]}}
   */
  async function fetchRows(databaseId, { pageSize = 100, maxPages = 10 } = {}) {
    const db = await retrieveDatabase(databaseId);
    const warnings = [];
    let ids = db ? db.dataSourceIds : [assertNotionId(databaseId)];
    if (db && !ids.length) throw new Error('Notion database has no data sources (is the integration connected to it?)');
    if (ids.length > 5) {
      warnings.push(`Notion database has ${ids.length} data sources; only the first 5 are read.`);
      ids = ids.slice(0, 5);
    }
    const perSource = await mapLimit(ids, 3, (id) => queryDataSource(id, { pageSize, maxPages }));
    const rows = [];
    let hasMore = false;
    for (const r of perSource) {
      rows.push(...r.rows);
      hasMore = hasMore || r.hasMore;
    }
    return { title: db ? db.title : null, rows, hasMore, warnings };
  }

  const tokenScope = stableHash(token || '', 8);

  /** Best-effort lookup for a Notion user's display name (5-minute cache scoped by token hash). */
  async function resolveUserNames(rows, { limit = 10 } = {}) {
    const map = {};
    const now = Date.now();
    const toFetch = [];
    const allIds = [...new Set((rows || [])
      .map((r) => (r && r.last_edited_by && !r.last_edited_by.name ? r.last_edited_by.id : null))
      .filter((id) => typeof id === 'string' && UUID_RE.test(id)))];
    for (const id of allIds) {
      const cacheKey = `${tokenScope}:${id}`;
      const cached = USER_NAME_CACHE.get(cacheKey);
      if (cached && cached.expiresAt > now) map[id] = cached.name;
      else if (toFetch.length < limit) toFetch.push(id);
    }
    if (!toFetch.length) return map;
    await mapLimit(toFetch, 5, async (id) => {
      try {
        const res = await doFetch(`${NOTION_API}/users/${id}`, { method: 'GET', headers });
        if (!res || !res.ok) return;
        const json = await res.json();
        if (json && typeof json.name === 'string' && json.name.trim()) {
          const name = json.name.trim();
          map[id] = name;
          if (USER_NAME_CACHE.size > 200) USER_NAME_CACHE.clear();
          USER_NAME_CACHE.set(`${tokenScope}:${id}`, { name, expiresAt: now + USER_CACHE_TTL_MS });
        }
      } catch {
        // Integration may be read-content-only; gracefully fall back to 'Notion editor'.
      }
    });
    return map;
  }

  async function verifyMe() {
    const res = await doFetch(`${NOTION_API}/users/me`, { method: 'GET', headers });
    await ensureOk(res, 'Notion token verification');
    const json = await res.json().catch(() => null);
    return { ok: true, botName: (json && json.name) || null };
  }

  async function retrievePage(pageId) {
    const id = assertNotionId(pageId, 'Notion page id');
    const res = await doFetch(`${NOTION_API}/pages/${id}`, { method: 'GET', headers });
    if (res && res.status === 404) return null;
    await ensureOk(res, 'Notion page lookup');
    return res.json();
  }

  return { retrieveDatabase, queryDataSource, fetchRows, retrievePage, resolveUserNames, verifyMe };
}

/**
 * Query a Notion database (all pages up to maxPages) and parse rows, keeping completeness metadata:
 * `hasMore` (rows beyond maxPages were not read) and `warnings` (e.g. more than 5 data sources). The
 * service turns either into a warning so the scan runs with sourcesComplete=false (no false DANGLING_LINK).
 * @returns {Promise<{requirements:object[], hasMore:boolean, warnings:string[]}>}
 */
async function fetchNotionRequirementsWithMeta(databaseId, { token, env = process.env, fetchImpl, maxPages = 10, reqIdPrefixes, fieldAliases } = {}) {
  const t = token || (env && env.NOTION_TOKEN) || null;
  if (!t || !databaseId) return { requirements: [], hasMore: false, warnings: [] };
  const client = createNotionClient({ token: t, fetchImpl });
  const { rows, hasMore, warnings } = await client.fetchRows(databaseId, { maxPages });
  const userNames = await client.resolveUserNames(rows);
  const out = [...(warnings || [])];
  if (hasMore) out.push(`Notion database has more rows than Drift Ledger reads (${maxPages} pages of 100); some requirements were not read.`);
  return { requirements: parseNotionRows(rows, { userNames, reqIdPrefixes, fieldAliases }), hasMore: Boolean(hasMore), warnings: out };
}

/** Query a Notion database (all pages) and parse rows. Returns [] without a token. */
async function fetchNotionRequirements(databaseId, opts = {}) {
  return (await fetchNotionRequirementsWithMeta(databaseId, opts)).requirements;
}

/**
 * Read-only connection test: one query page of at most 10 rows.
 * @returns {{ok:true, databaseTitle, rowCount, hasMore, sampleRequirementIds:string[], warnings:string[]}}
 */
async function testNotionConnection(databaseId, { token, fetchImpl } = {}) {
  const client = createNotionClient({ token, fetchImpl });
  const { title, rows, hasMore, warnings } = await client.fetchRows(databaseId, { pageSize: 10, maxPages: 1 });
  const reqs = parseNotionRows(rows);
  const out = [...warnings];
  if (!rows.length) out.push('The database returned no rows. Is the integration connected to it (… menu → Connections)?');
  else if (!reqs.length) out.push('No row has a REQ-ID like REQ-N01; check the property names (see docs/notion-demo-database.md).');
  const unknownPack = reqs.filter((r) => !PACK_KEYS.includes(r.pack)).map((r) => r.id);
  if (unknownPack.length) out.push(`Unknown Pack value on ${unknownPack.slice(0, 5).join(', ')}; core rules are used for them.`);
  return { ok: true, databaseTitle: title, rowCount: rows.length, hasMore, sampleRequirementIds: reqs.map((r) => r.id).slice(0, 10), warnings: out };
}

async function verifyToken(token, { fetchImpl } = {}) {
  const client = createNotionClient({ token, fetchImpl });
  return client.verifyMe();
}

async function fetchNotionPageRequirement(pageId, { token, env = process.env, fetchImpl, reqIdPrefixes, fieldAliases } = {}) {
  const t = token || (env && env.NOTION_TOKEN) || null;
  if (!t || !pageId) return null;
  const client = createNotionClient({ token: t, fetchImpl });
  const page = await client.retrievePage(pageId);
  if (!page) return null;
  const userNames = await client.resolveUserNames([page]);
  return parseNotionRows([page], { userNames, reqIdPrefixes, fieldAliases })[0] || null;
}

module.exports = {
  NOTION_VERSION,
  parseNotionRows,
  propertyValue,
  normalizeFileRef,
  isEnabled,
  compactId,
  pageUrl,
  createNotionClient,
  fetchNotionRequirements,
  fetchNotionRequirementsWithMeta,
  fetchNotionPageRequirement,
  testNotionConnection,
  verifyToken,
};
