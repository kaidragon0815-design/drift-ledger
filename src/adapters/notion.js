/**
 * Drift Ledger — optional Notion adapter (database rows → requirements). Disabled unless NOTION_TOKEN is set
 * (forge variables set --encrypt NOTION_TOKEN <token>).
 * Created 2026-12-06.
 */
'use strict';

const { rowsToRequirements } = require('./text');
const { forgeApi, ensureOk } = require('./forge');

const NOTION_VERSION = '2022-06-28';
const SPECIAL_ORDER = ['REQ-ID', 'Title', 'Pack', 'Version', 'Status'];

function richText(arr) {
  return (arr || []).map((t) => t.plain_text || (t.text && t.text.content) || '').join('');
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
    case 'formula':
      return p.formula ? p.formula[p.formula.type] ?? '' : '';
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
function parseNotionRows(rows) {
  const out = [];
  for (const row of rows || []) {
    const props = row.properties || {};
    const names = Object.keys(props);
    const header = [...SPECIAL_ORDER.filter((n) => names.some((x) => x.toLowerCase() === n.toLowerCase())), ...names.filter((n) => !SPECIAL_ORDER.some((s) => s.toLowerCase() === n.toLowerCase()))];
    const realName = (h) => names.find((x) => x.toLowerCase() === h.toLowerCase()) || h;
    const cells = header.map((h) => propertyValue(props[realName(h)]));
    const reqs = rowsToRequirements(header, [cells], {
      source: 'notion',
      sourceRef: row.id ? `notion:${row.id}` : null,
      version: 1,
      updatedAt: row.last_edited_time || null,
      updatedBy: (row.last_edited_by && row.last_edited_by.id) || null,
    });
    for (const r of reqs) out.push({ ...r, sourceRef: row.id ? `notion:${row.id}` : r.sourceRef });
  }
  return out;
}

function isEnabled(env = process.env) {
  return Boolean(env.NOTION_TOKEN);
}

/** Query a Notion database (all pages) and parse rows. Returns [] if NOTION_TOKEN is not configured. */
async function fetchNotionRequirements(databaseId, { env = process.env, maxPages = 10 } = {}) {
  if (!isEnabled(env) || !databaseId) return [];
  if (!/^[0-9a-f-]{32,36}$/i.test(String(databaseId))) throw new Error(`Invalid Notion database id "${databaseId}"`);
  const { fetch } = forgeApi();
  const rows = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const res = await fetch(`https://api.notion.com/v1/databases/${databaseId}/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.NOTION_TOKEN}`,
        'Notion-Version': NOTION_VERSION,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(cursor ? { page_size: 100, start_cursor: cursor } : { page_size: 100 }),
    });
    await ensureOk(res, 'Notion database query');
    const json = await res.json();
    rows.push(...(json.results || []));
    if (!json.has_more || !json.next_cursor) break;
    cursor = json.next_cursor;
  }
  return parseNotionRows(rows);
}

module.exports = { parseNotionRows, propertyValue, isEnabled, fetchNotionRequirements };
