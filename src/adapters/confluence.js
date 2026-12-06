/**
 * Drift Ledger — Confluence adapter: parse a requirement table from a page (storage XHTML or ADF).
 * Created 2026-12-06.
 *
 * Expected table header: REQ-ID | Title | Pack | Version | Status | <field columns...> [| Acceptance]
 */
'use strict';

const { decodeEntities, rowsToRequirements, toFieldKey } = require('./text');
const { forgeApi, ensureOk } = require('./forge');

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
  return cells.length >= 2 && ['reqId', 'requirementId'].includes(toFieldKey(Array.isArray(cells[0]) ? cells[0].join(' ') : cells[0]));
}

/** Extract tables from storage-format XHTML as arrays of rows of cell values. */
function storageTables(xhtml) {
  const tables = [];
  for (const t of String(xhtml).matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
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
function parseRequirementTable(body, pageMeta = {}) {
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
  for (const rows of tables) {
    const idx = rows.findIndex(isHeaderRow);
    if (idx === -1) continue;
    out.push(...rowsToRequirements(rows[idx], rows.slice(idx + 1), base));
  }
  return out;
}

/** Fetch a page as the current user and parse its requirement table. */
async function fetchRequirementsFromPage(pageId) {
  if (!/^\d{1,20}$/.test(String(pageId))) throw new Error(`Invalid Confluence page id "${pageId}"`);
  const { api, route } = forgeApi();
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, {
    headers: { Accept: 'application/json' },
  });
  await ensureOk(res, `Confluence page ${pageId}`);
  const page = await res.json();
  const meta = {
    pageId: String(page.id || pageId),
    title: page.title,
    version: page.version && page.version.number,
    lastUpdated: (page.version && page.version.createdAt) || null,
    lastUpdatedBy: (page.version && page.version.authorId) || null,
  };
  const storage = page.body && page.body.storage ? page.body.storage.value : '';
  return parseRequirementTable(storage, meta);
}

module.exports = { parseRequirementTable, fetchRequirementsFromPage, storageTables, adfTables };
