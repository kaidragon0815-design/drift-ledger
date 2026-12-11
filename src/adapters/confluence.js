/**
 * Drift Ledger — Confluence adapter: parse a requirement table from a page (storage XHTML or ADF).
 * Created 2026-12-06.
 *
 * Expected table header: REQ-ID | Title | Pack | Version | Status | <field columns...> [| Acceptance]
 */
'use strict';

const { decodeEntities, rowsToRequirements, toFieldKey } = require('./text');
const { forgeApi, ensureOk, fetchWithRetry } = require('./forge');

function stripTags(html) {
  return decodeEntities(String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

/** A cell becomes a string array if it contains <li> items, else a string. */
function cellValue(cellHtml) {
  const items = [...String(cellHtml).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => stripTags(m[1])).filter(Boolean);
  if (items.length) return items;
  return stripTags(cellHtml);
}

function isHeaderRow(cells) {
  const headerIdKeys = new Set(['reqId', 'requirementId', 'controlId', 'ecoId', 'sowId', 'specId', '需求編號', '規格編號']);
  return cells.length >= 2 && headerIdKeys.has(toFieldKey(Array.isArray(cells[0]) ? cells[0].join(' ') : cells[0]));
}

const MAX_XHTML_BYTES = 2 * 1024 * 1024;

/** Extract tables from storage-format XHTML as arrays of rows of cell values. */
function storageTables(xhtml) {
  const src = String(xhtml);
  if (src.length > MAX_XHTML_BYTES) throw new Error('Confluence page body exceeds 2 MB limit');
  const tables = [];
  for (const t of src.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = [];
    for (const tr of t[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...tr[1].matchAll(/<t([hd])\b[^>]*>([\s\S]*?)<\/t\1>/gi)].map((c) => cellValue(c[2]));
      if (cells.length) rows.push(cells);
    }
    tables.push(rows);
  }
  return tables;
}

function adfText(node) {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content || []).map(adfText).join(node.type === 'paragraph' ? '' : '\n');
  return inner;
}

function adfCell(cell) {
  const items = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'listItem') {
      items.push(adfText(n).replace(/\s+/g, ' ').trim());
      return;
    }
    (n.content || []).forEach(walk);
  };
  walk(cell);
  if (items.length) return items.filter(Boolean);
  return adfText(cell).replace(/[ \t]+/g, ' ').trim();
}

/** Extract tables from an ADF document. */
function adfTables(doc) {
  const tables = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'table') {
      tables.push((n.content || []).filter((r) => r.type === 'tableRow').map((r) => (r.content || []).map(adfCell)));
      return;
    }
    (n.content || []).forEach(walk);
  };
  walk(doc);
  return tables;
}

/**
 * Pure parser. Returns Requirement[] from the first table whose header starts with REQ-ID.
 * @param {string|object} body storage XHTML string, or ADF document (object or JSON string)
 * @param {{pageId?:string, version?:number, lastUpdated?:string, lastUpdatedBy?:string, title?:string}} pageMeta
 */
function parseRequirementTable(body, pageMeta = {}, opts = {}) {
  let tables;
  if (body && typeof body === 'object') tables = adfTables(body);
  else {
    const s = String(body || '').trim();
    if (s.startsWith('{')) {
      try {
        tables = adfTables(JSON.parse(s));
      } catch {
        tables = [];
      }
    } else tables = storageTables(s);
  }
  const base = {
    source: 'confluence',
    sourceRef: pageMeta.pageId ? `confluence:${pageMeta.pageId}` : null,
    version: Number(pageMeta.version) || 1,
    updatedAt: pageMeta.lastUpdated || null,
    updatedBy: pageMeta.lastUpdatedBy || null,
  };
  const out = [];
  const parseWarnings = [];
  let truncated = false;
  for (const rows of tables) {
    const idx = rows.findIndex(isHeaderRow);
    let horizWarnings = [];
    if (idx !== -1) {
      const parsed = rowsToRequirements(rows[idx], rows.slice(idx + 1), base, { reqIdPrefixes: opts.reqIdPrefixes });
      if (parsed.truncated) truncated = true;
      if (parsed.length > 0) {
        if (Array.isArray(parsed.parseWarnings)) parseWarnings.push(...parsed.parseWarnings);
        out.push(...parsed);
        continue;
      }
      if (Array.isArray(parsed.parseWarnings)) horizWarnings = parsed.parseWarnings;
    }
    // Support Confluence Page Properties 2-column vertical Key | Value tables (e.g. hardware/ECO specs).
    const twoCol = rows.length >= 2 && rows.every((r) => Array.isArray(r) && r.length === 2);
    if (twoCol) {
      const cleanRows = rows.filter((r, rIdx) => {
        if (rIdx > 0) return true;
        const kTxt = String(Array.isArray(r[0]) ? r[0].join(' ') : r[0] || '').trim();
        const vTxt = String(Array.isArray(r[1]) ? r[1].join(' ') : r[1] || '').trim();
        return !(/^(property|field|key|attribute|項目|欄位|屬性|名稱)$/i.test(kTxt) && /^(value|content|details|val|值|內容|數值)$/i.test(vTxt));
      });
      const hasIdKey = cleanRows.some(
        (r) => isHeaderRow([r[0], r[1]]) || ['id', 'iD'].includes(toFieldKey(Array.isArray(r[0]) ? r[0].join(' ') : r[0])),
      );
      if (hasIdKey && cleanRows.length >= 1) {
        const kvHeader = cleanRows.map((r) => (Array.isArray(r[0]) ? r[0].join(' ') : String(r[0] || '')));
        const kvRow = cleanRows.map((r) => r[1]);
        const parsed = rowsToRequirements(kvHeader, [kvRow], base, { reqIdPrefixes: opts.reqIdPrefixes });
        if (parsed.length > 0) {
          if (Array.isArray(parsed.parseWarnings)) parseWarnings.push(...parsed.parseWarnings);
          out.push(...parsed);
          continue;
        }
      }
    }
    if (horizWarnings.length) parseWarnings.push(...horizWarnings);
  }
  if (truncated) Object.defineProperty(out, 'truncated', { value: true, enumerable: false });
  if (parseWarnings.length) Object.defineProperty(out, 'parseWarnings', { value: parseWarnings.slice(0, 20), enumerable: false });
  return out;
}

/** Fetch a page (as the current user or app in background triggers) and parse its requirement table. */
async function fetchRequirementsFromPage(pageId, { asApp = false, reqIdPrefixes } = {}) {
  if (!/^\d{1,20}$/.test(String(pageId))) throw new Error(`Invalid Confluence page id "${pageId}"`);
  const { api, route } = forgeApi();
  const actor = asApp ? api.asApp() : api.asUser();
  // Prefer atlas_doc_format (structured JSON immune to nested XHTML regex issues), falling back to storage if needed.
  let res = await fetchWithRetry(() =>
    actor.requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`, {
      headers: { Accept: 'application/json' },
    }),
  );
  await ensureOk(res, `Confluence page ${pageId}`);
  let page = await res.json();
  let body = (page.body && page.body.atlas_doc_format && page.body.atlas_doc_format.value) || null;
  if (!body) {
    res = await fetchWithRetry(() =>
      actor.requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, {
        headers: { Accept: 'application/json' },
      }),
    );
    await ensureOk(res, `Confluence page ${pageId}`);
    page = await res.json();
    body = page.body && page.body.storage ? page.body.storage.value : '';
  }
  const meta = {
    pageId: String(page.id || pageId),
    title: page.title,
    version: page.version && page.version.number,
    lastUpdated: (page.version && page.version.createdAt) || null,
    lastUpdatedBy: (page.version && page.version.authorId) || null,
  };
  return parseRequirementTable(body, meta, { reqIdPrefixes });
}

module.exports = { parseRequirementTable, fetchRequirementsFromPage, storageTables, adfTables };
