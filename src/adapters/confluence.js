/**
 * Drift Ledger — Confluence adapter: parse a requirement table from a page (storage XHTML or ADF).
 * Created 2026-12-06.
 *
 * Expected table header: REQ-ID | Title | Pack | Version | Status | <field columns...> [| Acceptance]
 */
'use strict';

const { decodeEntities, rowsToRequirements, toFieldKey, canonicalFieldKey, normalizeReqIdPrefixes } = require('./text');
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

const STRONG_ID_KEYS = new Set(['reqId', 'requirementId', 'controlId', 'ecoId', 'sowId', 'specId', '需求編號', '規格編號', '需求代號']);
const ALL_ID_KEYS = new Set([...STRONG_ID_KEYS, 'id', 'iD']);

function cellTextKey(cell) {
  return toFieldKey(Array.isArray(cell) ? cell.join(' ') : cell);
}

function findHeaderCol(cells, fieldAliases = null) {
  if (!Array.isArray(cells) || cells.length < 2) return -1;
  const maxCol = Math.min(2, cells.length - 1);
  for (let c = 0; c <= maxCol; c++) {
    if (fieldAliases && canonicalFieldKey(cells[c], 'core', fieldAliases) === 'id') return c;
    const k = cellTextKey(cells[c]);
    if (STRONG_ID_KEYS.has(k)) return c;
    if (ALL_ID_KEYS.has(k) && cells.length >= 3) return c;
  }
  return -1;
}

/** Expand cells with `{ value, colspan, rowspan }` into a dense 2D array of values. */
function expandGridRows(rawRows) {
  const grid = [];
  const occupied = [];
  for (let r = 0; r < rawRows.length; r++) {
    if (!grid[r]) grid[r] = [];
    if (!occupied[r]) occupied[r] = [];
    let c = 0;
    for (const cell of rawRows[r] || []) {
      while (occupied[r][c]) c += 1;
      const val = cell && typeof cell === 'object' && Object.prototype.hasOwnProperty.call(cell, 'value') ? cell.value : cell;
      const cs = Math.max(1, Math.min(20, Number.parseInt(cell && cell.colspan, 10) || 1));
      const rs = Math.max(1, Math.min(20, Number.parseInt(cell && cell.rowspan, 10) || 1));
      for (let dr = 0; dr < rs; dr++) {
        if (!grid[r + dr]) grid[r + dr] = [];
        if (!occupied[r + dr]) occupied[r + dr] = [];
        for (let dc = 0; dc < cs; dc++) {
          grid[r + dr][c + dc] = val;
          occupied[r + dr][c + dc] = true;
        }
      }
      c += cs;
    }
  }
  return grid.map((row) => Array.from({ length: row.length }, (_, idx) => (row[idx] === undefined ? '' : row[idx]))).filter((r) => r.length > 0);
}

const MAX_XHTML_BYTES = 2 * 1024 * 1024;

/** Parse attribute integer (`colspan="2"` / `colspan='2'`) safely. */
function spanAttr(attrs, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, 'i').exec(String(attrs || ''));
  return m ? Math.max(1, Math.min(20, Number.parseInt(m[1], 10) || 1)) : 1;
}

/** Extract top-level tables from storage XHTML using depth tracking (immune to nested <table> truncation) + colspan/rowspan expansion. */
function storageTables(xhtml) {
  const src = String(xhtml);
  if (src.length > MAX_XHTML_BYTES) throw new Error('Confluence page body exceeds 2 MB limit');
  const tables = [];
  const tableTagRe = /<table\b[^>]*>|<\/table>/gi;
  const openStack = [];
  let m;
  while ((m = tableTagRe.exec(src))) {
    if (m[0][1] !== '/') {
      openStack.push(m.index + m[0].length);
    } else if (openStack.length) {
      const innerStart = openStack.pop();
      if (openStack.length === 0) {
        tables.push(src.slice(innerStart, m.index));
      }
    }
  }
  return tables.map((tableInner) => {
    // Strip nested sub-tables only when scanning outer rows' cell markup? Keep nested text but parse tr/td with depth awareness.
    const rawRows = [];
    const tokenRe = /<table\b[^>]*>|<\/table>|<tr\b[^>]*>|<\/tr>|<t([hd])\b([^>]*)>|<\/t[hd]>/gi;
    let tableDepth = 0;
    let inTr = false;
    let curRow = null;
    let curCell = null;
    let tok;
    while ((tok = tokenRe.exec(tableInner))) {
      const tag = tok[0];
      const lower = tag.toLowerCase();
      if (lower.startsWith('<table')) {
        tableDepth += 1;
        continue;
      }
      if (lower.startsWith('</table')) {
        tableDepth = Math.max(0, tableDepth - 1);
        continue;
      }
      if (tableDepth > 0) continue;
      if (lower.startsWith('<tr')) {
        inTr = true;
        curRow = [];
      } else if (lower.startsWith('</tr')) {
        if (inTr && curRow && curRow.length) rawRows.push(curRow);
        inTr = false;
        curRow = null;
        curCell = null;
      } else if ((lower.startsWith('<td') || lower.startsWith('<th')) && inTr) {
        curCell = {
          start: tok.index + tag.length,
          colspan: spanAttr(tok[2], 'colspan'),
          rowspan: spanAttr(tok[2], 'rowspan'),
        };
      } else if ((lower.startsWith('</td') || lower.startsWith('</th')) && inTr && curCell) {
        const innerHtml = tableInner.slice(curCell.start, tok.index);
        curRow.push({ value: cellValue(innerHtml), colspan: curCell.colspan, rowspan: curCell.rowspan });
        curCell = null;
      }
    }
    return expandGridRows(rawRows);
  });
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

/** Extract tables from an ADF document with colspan/rowspan expansion. */
function adfTables(doc) {
  const tables = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'table') {
      const rawRows = (n.content || [])
        .filter((r) => r.type === 'tableRow')
        .map((r) =>
          (r.content || []).map((c) => ({
            value: adfCell(c),
            colspan: (c && c.attrs && c.attrs.colspan) || 1,
            rowspan: (c && c.attrs && c.attrs.rowspan) || 1,
          })),
        );
      tables.push(expandGridRows(rawRows));
      return;
    }
    (n.content || []).forEach(walk);
  };
  walk(doc);
  return tables;
}

/** Extract deterministic inline spec key/value pairs from prose sentences without LLMs. */
function extractInlineSpecPairs(text, packHint = '') {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const pairs = [];
  const seen = new Set();
  const add = (key, val) => {
    const clean = String(val || '').replace(/[,，]+$/, '').trim();
    if (!key || !clean || seen.has(key)) return;
    seen.add(key);
    pairs.push([key, clean]);
  };
  const specs = [
    ['discountPct', /(?:折扣率|優惠折扣|折扣|discount)\s*(?:為|改為|調整為|調為|is|to|:|：)?\s*([０-９0-9]+(?:\.[０-９0-9]+)?\s*[%％])/i],
    ['offerPrice', /(?:促銷價|特價|優惠價|售價|活動價|offer\s*price|promo\s*price)\s*(?:為|改為|調整為|is|to|:|：)?\s*((?:NT\$|NTD|TWD|US\$|USD|HK\$|HKD|S\$|SGD|A\$|AUD|CA\$|CAD|JP¥|JPY|€|EUR|£|GBP)\s*(?:[０-９0-9]+(?:[,，][０-９0-9]{3})+|[０-９0-9]+)(?:\.[０-９0-9]+)?)/i],
    ['tolerance', /(?:尺寸公差|公差|tolerance)\s*(?:為|改為|控制於|控制在|is|to|:|：)?\s*((?:±|\+\/-|[+-])?\s*[０-９0-9]+(?:\.[０-９0-9]+)?\s*(?:mm|μm|um|cm|mil|in)(?:\s*\/\s*[+-]?\s*[０-９0-9]+(?:\.[０-９0-9]+)?\s*(?:mm|μm|um|cm|mil|in))?)/i],
    ['drawingRev', /(?:圖面版次|圖版|版次|drawing\s*rev(?:ision)?)\s*(?:為|改為|升版至|is|to|:|：)?\s*(Rev\s*[A-Za-z0-9.]+|[A-Z]\d+(?:\.\d+)?)/i],
    ['approvedProofVersion', /(?:核准打樣版次|核准打樣|打樣版次|確認打樣|approved\s*proof(?:\s*version)?)\s*(?:為|改為|is|to|:|：)?\s*(v\d+(?:\.\d+)?|[A-Za-z0-9._-]+\.(?:ai|pdf|eps|psd|step|stp|dwg|dxf))/i],
    ['termsVersion', /(?:保單條款|條款版次|條款版本|terms\s*version)\s*(?:為|改為|is|to|:|：)?\s*(\d{4}(?:[.-]Q?[1-4]|\.\d+)?)/i],
    ['coverageLimit', /(?:承保限額|保障額度|保額|coverage\s*limit)\s*(?:為|改為|調整為|is|to|:|：)?\s*((?:NT\$|NTD|TWD|US\$|USD|HK\$|HKD|€|EUR|£|GBP)\s*(?:[０-９0-9]+(?:[,，][０-９0-9]{3})+|[０-９0-9]+)(?:\.[０-９0-9]+)?)/i],
    [packHint === 'mold-eco' ? 'revEffectiveDate' : 'effectiveDate', /(?:保單生效日|版次生效日|生效日|effective\s*date)\s*(?:為|改為|is|to|:|：)?\s*(\d{4}[-/]\d{2}[-/]\d{2})/i],
    ['launchDate', /(?:開賣日|上市日|活動開始日|launch\s*date)\s*(?:為|改為|is|to|:|：)?\s*(\d{4}[-/]\d{2}[-/]\d{2})/i],
  ];
  for (const [key, re] of specs) {
    const m = re.exec(s);
    if (m && m[1]) add(key, m[1]);
  }
  return pairs;
}

/** Shared structured prose/heading block collector for both ADF and storage XHTML fallback. */
function collectStructuredBlocks(blocks, base, opts = {}) {
  const prefixes = normalizeReqIdPrefixes(opts.reqIdPrefixes);
  const esc = prefixes.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const headingIdRe = new RegExp(`^\\[?((?:${esc})-[A-Za-z0-9_-]+)\\]?(?:\\s*[:\\-–—]\\s*|\\s+)?(.*)$`, 'i');
  const paraStartRe = new RegExp(`^(?:\\[((?:${esc})-[A-Za-z0-9_-]+)\\](?:\\s*[:\\-–—]\\s*|\\s*)?(.*)|((?:${esc})-[A-Za-z0-9_-]+)\\s*(?::|：|—|–)\\s*(.*))$`, 'i');
  const out = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    const headers = ['REQ-ID', 'Title', ...current.kv.map(([k]) => k)];
    const values = [current.id, current.title || current.id, ...current.kv.map(([, v]) => v)];
    if (current.acceptance.length && !current.kv.some(([k]) => /^(acceptance|acceptancecriteria|驗收條件|驗收標準)$/i.test(k))) {
      headers.push('Acceptance');
      values.push(current.acceptance);
    }
    const parsed = rowsToRequirements(headers, [values], base, opts);
    if (parsed.length) out.push(...parsed);
    current = null;
  };
  for (const blk of blocks) {
    const text = String(blk.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (blk.kind === 'heading') {
      const m = headingIdRe.exec(text);
      if (m) {
        flush();
        current = { id: m[1].toUpperCase(), title: (m[2] || '').trim(), kv: [], acceptance: [], packHint: '', inAcceptance: false };
      } else if (current) {
        flush();
      }
      continue;
    }
    if (blk.kind === 'para') {
      const pm = paraStartRe.exec(text);
      if (pm) {
        flush();
        const rawId = pm[1] || pm[3];
        const rawRest = (pm[2] || pm[4] || '').trim();
        current = { id: rawId.toUpperCase(), title: rawRest.slice(0, 120), kv: [], acceptance: [], packHint: '', inAcceptance: false };
        if (rawRest) {
          for (const [ik, iv] of extractInlineSpecPairs(rawRest, current.packHint)) {
            current.kv.push([ik, iv]);
          }
        }
        continue;
      }
    }
    if (!current) continue;
    if (/^(?:acceptance(?:\s*criteria)?|驗收條件|驗收標準)\s*[:：]?$/i.test(text)) {
      current.inAcceptance = true;
      continue;
    }
    const kv = /^([^:：]{1,60})[:：]\s*(.+)$/.exec(text);
    if (kv) {
      const rawKey = kv[1].trim();
      const rawVal = kv[2].trim();
      if (/^(?:acceptance(?:\s*criteria)?|驗收條件|驗收標準)$/i.test(rawKey)) {
        current.acceptance.push(rawVal);
        current.inAcceptance = true;
      } else {
        current.inAcceptance = false;
        current.kv.push([rawKey, rawVal]);
        if (/^(?:pack|套件|領域包)$/i.test(rawKey)) current.packHint = rawVal.toLowerCase();
      }
      continue;
    }
    if (blk.kind === 'listItem' && current.inAcceptance) {
      current.acceptance.push(text);
      continue;
    }
    current.inAcceptance = false;
    const inlinePairs = extractInlineSpecPairs(text, current.packHint);
    for (const [ik, iv] of inlinePairs) {
      if (!current.kv.some(([existing]) => existing === ik)) current.kv.push([ik, iv]);
    }
  }
  flush();
  return out;
}

/** Extract heading + panel/prose/list specification sections from ADF when tables yield no requirements. */
function parseAdfHeadingSections(doc, base, opts = {}) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.content)) return [];
  const blocks = [];
  const walkNodes = (nodes) => {
    for (const node of nodes || []) {
      if (!node || typeof node !== 'object' || node.type === 'table') continue;
      if (node.type === 'heading') {
        blocks.push({ kind: 'heading', text: adfText(node) });
      } else if (node.type === 'paragraph') {
        blocks.push({ kind: 'para', text: adfText(node) });
      } else if (node.type === 'bulletList' || node.type === 'orderedList') {
        for (const li of node.content || []) {
          blocks.push({ kind: 'listItem', text: adfText(li) });
        }
      } else if (Array.isArray(node.content)) {
        walkNodes(node.content);
      }
    }
  };
  walkNodes(doc.content);
  return collectStructuredBlocks(blocks, base, opts);
}

/** Strip top-level <table>...</table> blocks so non-table XHTML prose sections are parsed cleanly without duplicates. */
function stripTopLevelTables(xhtml) {
  const src = String(xhtml || '');
  const tableTagRe = /<table\b[^>]*>|<\/table>/gi;
  let depth = 0;
  let cutStart = -1;
  let out = '';
  let last = 0;
  let m;
  while ((m = tableTagRe.exec(src))) {
    if (m[0][1] !== '/') {
      if (depth === 0) {
        out += src.slice(last, m.index);
        cutStart = m.index;
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && cutStart !== -1) {
        last = m.index + m[0].length;
        cutStart = -1;
      }
    }
  }
  return out + src.slice(last);
}

/** Extract heading + paragraph/list specification blocks from Storage XHTML when tables yield no requirements. */
function parseStorageStructuredSections(xhtml, base, opts = {}) {
  const cleanXhtml = stripTopLevelTables(xhtml);
  if (!cleanXhtml.trim()) return [];
  const blocks = [];
  const blockRe = /<(h[1-6]|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = blockRe.exec(cleanXhtml))) {
    const tag = m[1].toLowerCase();
    const text = stripTags(m[2]);
    if (!text) continue;
    blocks.push({ kind: tag.startsWith('h') ? 'heading' : tag === 'li' ? 'listItem' : 'para', text });
  }
  return collectStructuredBlocks(blocks, base, opts);
}

/** Move `idCol` to index 0 so rowsToRequirements treats it cleanly as the REQ-ID column. */
function alignIdColumn(row, idCol) {
  if (idCol <= 0 || idCol >= row.length) return row;
  return [row[idCol], ...row.slice(0, idCol), ...row.slice(idCol + 1)];
}

/**
 * Pure parser. Returns Requirement[] from tables whose header identifies a REQ-ID (within first 3 columns),
 * 2-column Page Properties tables, or ADF heading+bullet requirement blocks.
 * @param {string|object} body storage XHTML string, or ADF document (object or JSON string)
 * @param {{pageId?:string, version?:number, lastUpdated?:string, lastUpdatedBy?:string, title?:string}} pageMeta
 */
function parseRequirementTable(body, pageMeta = {}, opts = {}) {
  let adfDoc = null;
  let tables;
  if (body && typeof body === 'object') {
    adfDoc = body;
    tables = adfTables(body);
  } else {
    const s = String(body || '').trim();
    if (s.startsWith('{')) {
      try {
        adfDoc = JSON.parse(s);
        tables = adfTables(adfDoc);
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
    let headerIdx = -1;
    let idCol = -1;
    for (let i = 0; i < rows.length; i++) {
      const c = findHeaderCol(rows[i], opts.fieldAliases);
      if (c !== -1) {
        headerIdx = i;
        idCol = c;
        break;
      }
    }
    let horizWarnings = [];
    const isTwoColCard = rows.length >= 2 && rows.every((r) => Array.isArray(r) && (r.length === 2 || r.length === 1)) && rows.some((r) => r.length === 2);
    if (headerIdx !== -1 && !(isTwoColCard && idCol === 0 && rows.length >= 3 && !ALL_ID_KEYS.has(cellTextKey(rows[0][0])) && canonicalFieldKey(rows[0][0], 'core', opts.fieldAliases) !== 'id')) {
      const hdr = alignIdColumn(rows[headerIdx], idCol);
      const dataRows = rows.slice(headerIdx + 1).map((r) => alignIdColumn(r, idCol));
      const parsed = rowsToRequirements(hdr, dataRows, base, { reqIdPrefixes: opts.reqIdPrefixes, fieldAliases: opts.fieldAliases });
      if (parsed.truncated) truncated = true;
      if (parsed.length > 0) {
        if (Array.isArray(parsed.parseWarnings)) parseWarnings.push(...parsed.parseWarnings);
        out.push(...parsed);
        continue;
      }
      if (Array.isArray(parsed.parseWarnings)) horizWarnings = parsed.parseWarnings;
    }
    // Support Confluence Page Properties 2-column vertical Key | Value tables (tolerant of 1-col section banners).
    const kvOnlyRows = rows.filter((r) => Array.isArray(r) && r.length === 2);
    const twoCol = kvOnlyRows.length >= 2 && rows.every((r) => Array.isArray(r) && (r.length === 2 || r.length === 1));
    if (twoCol) {
      const cleanRows = kvOnlyRows.filter((r, rIdx) => {
        if (rIdx > 0) return true;
        const kTxt = String(Array.isArray(r[0]) ? r[0].join(' ') : r[0] || '').trim();
        const vTxt = String(Array.isArray(r[1]) ? r[1].join(' ') : r[1] || '').trim();
        return !(/^(property|field|key|attribute|項目|欄位|屬性|名稱)$/i.test(kTxt) && /^(value|content|details|val|值|內容|數值)$/i.test(vTxt));
      });
      const hasIdKey = cleanRows.some(
        (r) => ALL_ID_KEYS.has(cellTextKey(r[0])) || canonicalFieldKey(r[0], 'core', opts.fieldAliases) === 'id',
      );
      if (hasIdKey && cleanRows.length >= 1) {
        const kvHeader = cleanRows.map((r) => (Array.isArray(r[0]) ? r[0].join(' ') : String(r[0] || '')));
        const kvRow = cleanRows.map((r) => r[1]);
        const parsed = rowsToRequirements(kvHeader, [kvRow], base, { reqIdPrefixes: opts.reqIdPrefixes, fieldAliases: opts.fieldAliases });
        if (parsed.length > 0) {
          if (Array.isArray(parsed.parseWarnings)) parseWarnings.push(...parsed.parseWarnings);
          out.push(...parsed);
          continue;
        }
      }
    }
    if (horizWarnings.length) parseWarnings.push(...horizWarnings);
  }
  if (out.length === 0) {
    const fromSections = adfDoc
      ? parseAdfHeadingSections(adfDoc, base, { reqIdPrefixes: opts.reqIdPrefixes, fieldAliases: opts.fieldAliases })
      : typeof body === 'string'
        ? parseStorageStructuredSections(body, base, { reqIdPrefixes: opts.reqIdPrefixes, fieldAliases: opts.fieldAliases })
        : [];
    if (fromSections.length > 0) {
      out.push(...fromSections);
      parseWarnings.push(`Parsed ${fromSections.length} requirement(s) from structured prose/heading blocks (non-table fallback).`);
    }
  }
  if (out.length === 0 && tables.length > 0 && parseWarnings.length === 0) {
    parseWarnings.push(
      `Detected ${tables.length} table(s) on Confluence page${pageMeta.pageId ? ` ${pageMeta.pageId}` : ''}, but none had a recognized REQ-ID header column.`,
    );
  }
  if (truncated) Object.defineProperty(out, 'truncated', { value: true, enumerable: false });
  if (parseWarnings.length) Object.defineProperty(out, 'parseWarnings', { value: parseWarnings.slice(0, 20), enumerable: false });
  return out;
}

/** Fetch a page (as the current user or app in background triggers) and parse its requirement table. */
async function fetchRequirementsFromPage(pageId, { asApp = false, reqIdPrefixes, fieldAliases } = {}) {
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
  return parseRequirementTable(body, meta, { reqIdPrefixes, fieldAliases });
}

module.exports = { parseRequirementTable, fetchRequirementsFromPage, storageTables, adfTables, extractInlineSpecPairs };
