/**
 * Drift Ledger — shared text helpers for adapters (pure).
 * Created 2026-12-06.
 */
'use strict';

const { isCanonicalNumber } = require('../engine/model');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', plusmn: '±', deg: '°' };

function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isInteger(n) && n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
    }
    const v = ENTITIES[code.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** "Offer Price" -> offerPrice, "discount_pct" -> discountPct, "攤位 限高" -> 攤位限高. */
function toFieldKey(header) {
  const cleaned = String(header || '')
    .normalize('NFC')
    .replace(/%/g, ' pct ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!cleaned) return '';
  const words = cleaned.split(/\s+/);
  if (words.every((w) => /^[A-Za-z0-9]+$/.test(w))) {
    if (words.length === 1) return words[0][0].toLowerCase() + words[0].slice(1);
    return words
      .map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
      .join('');
  }
  return words
    .map((w, i) =>
      /^[A-Za-z]/.test(w) ? (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()) : w,
    )
    .join('');
}

const SAFE_PREFIX_RE = /^[A-Z0-9][A-Z0-9_-]{0,15}$/;
function normalizeReqIdPrefixes(prefixes) {
  if (!Array.isArray(prefixes) || !prefixes.length) return ['REQ'];
  const clean = [...new Set(prefixes.map((p) => String(p || '').trim().toUpperCase()).filter((p) => SAFE_PREFIX_RE.test(p)))];
  return clean.length ? clean : ['REQ'];
}

function buildReqIdRegex(prefixes) {
  const list = normalizeReqIdPrefixes(prefixes);
  const esc = list.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return new RegExp(`^(?:${esc})-[A-Za-z0-9_-]+$`, 'i');
}

const LIST_FIELDS = new Set(['skuList', 'channels']);
const SPECIAL = Object.assign(Object.create(null), {
  reqId: 'id', requirementId: 'id', controlId: 'id', ecoId: 'id', sowId: 'id', specId: 'id', id: 'id', iD: 'id',
  需求編號: 'id', 規格編號: 'id', 需求代號: 'id',
  title: 'title', name: 'title', 標題: 'title', 需求名稱: 'title',
  pack: 'pack', 套件: 'pack', 領域包: 'pack',
  version: 'version', ver: 'version', 版本: 'version',
  status: 'status', 狀態: 'status',
  acceptance: 'acceptance', acceptanceCriteria: 'acceptance', 驗收條件: 'acceptance', 驗收標準: 'acceptance',
  // Traditional & Simplified Chinese domain synonyms mapped to canonical pack fields
  // campaign
  促銷價: 'offerPrice', 特價: 'offerPrice', 活動價: 'offerPrice', 優惠價: 'offerPrice', 促销价: 'offerPrice', 活动价: 'offerPrice',
  折扣: 'discountPct', 折數: 'discountPct', 優惠折扣: 'discountPct', 折扣率: 'discountPct',
  上市日: 'launchDate', 開賣日: 'launchDate', 活動開始日: 'launchDate', 上市日期: 'launchDate',
  活動結束日: 'launchDateEnd', 下檔日: 'launchDateEnd', 結束日: 'launchDateEnd',
  銷售通路: 'channels', 通路: 'channels', 管道: 'channels', 销售渠道: 'channels', 渠道: 'channels',
  品號: 'skuList', 品項: 'skuList', 商品列表: 'skuList', 貨號: 'skuList',
  文案聲明: 'claimCopy', 法務聲明: 'claimCopy', 標語文案: 'claimCopy', 主訴求文案: 'claimCopy',
  // mold-eco
  公差: 'tolerance', 尺寸公差: 'tolerance',
  材質: 'material', 材料: 'material',
  圖面版次: 'drawingRev', 版次: 'drawingRev', 圖版: 'drawingRev',
  圖檔: 'drawingFile', 工程圖檔: 'drawingFile',
  eco編號: 'ecoNumber', 設變編號: 'ecoNumber', 變更單號: 'ecoNumber',
  生效日: 'effectiveDate', 版次生效日: 'revEffectiveDate',
  // print-proof
  核准打樣: 'approvedProofVersion', 核准打樣版次: 'approvedProofVersion', 打樣版次: 'approvedProofVersion', 確認打樣: 'approvedProofVersion',
  特別色: 'spotColor', 專色: 'spotColor', 潘通色號: 'spotColor',
  刀模: 'dieline', 刀模編號: 'dieline', 刀模圖: 'dieline',
  印量: 'quantity', 數量: 'quantity', 数量: 'quantity',
  校稿檔: 'proofFile', 印前檔: 'proofFile', 打樣檔: 'proofFile',
  // insurance
  條款版次: 'termsVersion', 保單條款: 'termsVersion', 條款版本: 'termsVersion',
  保額: 'coverageLimit', 承保限額: 'coverageLimit', 保障額度: 'coverageLimit',
  自負額: 'deductible', 免賠額: 'deductible',
  保單生效日: 'effectiveDate',
});

const FORBIDDEN_FIELD_KEYS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
]);
const FORBIDDEN_FIELD_KEYS_LOWER = new Set([...FORBIDDEN_FIELD_KEYS].map((k) => k.toLowerCase()));

function isForbiddenFieldKey(key) {
  return FORBIDDEN_FIELD_KEYS_LOWER.has(String(key || '').trim().toLowerCase());
}

const PACK_DISAMBIGUATION = {
  生效日: { 'mold-eco': 'revEffectiveDate' },
};

function stripTrailingUnitParens(header) {
  const raw = String(Array.isArray(header) ? header.join(' ') : header || '').trim();
  const stripped = raw.replace(/(?:\s*[（(][^()（）]{1,20}[)）])+$/g, '').trim();
  return stripped || raw;
}

function buildAliasMap(fieldAliases) {
  const map = new Map();
  if (!fieldAliases || typeof fieldAliases !== 'object' || Array.isArray(fieldAliases)) return map;
  for (const [k, v] of Object.entries(fieldAliases)) {
    const src = String(k || '').trim();
    const dst = String(v || '').trim();
    if (!src || !dst) continue;
    const canonDst = SPECIAL[toFieldKey(dst)] || (isForbiddenFieldKey(dst) ? '' : dst);
    if (!canonDst || isForbiddenFieldKey(canonDst)) continue;
    map.set(src.toLowerCase(), canonDst);
    const stripped = stripTrailingUnitParens(src);
    if (stripped) map.set(stripped.toLowerCase(), canonDst);
    const fk = toFieldKey(stripped || src);
    if (fk) map.set(fk.toLowerCase(), canonDst);
  }
  return map;
}

function canonicalFieldKey(rawHeaderOrKey, pack, fieldAliases = null) {
  const rawStr = String(Array.isArray(rawHeaderOrKey) ? rawHeaderOrKey.join(' ') : rawHeaderOrKey || '').trim();
  if (!rawStr || isForbiddenFieldKey(rawStr)) return '';
  const stripped = stripTrailingUnitParens(rawStr);
  if (isForbiddenFieldKey(stripped)) return '';
  if (fieldAliases) {
    const aliasMap = fieldAliases instanceof Map ? fieldAliases : buildAliasMap(fieldAliases);
    const hit =
      aliasMap.get(rawStr.toLowerCase()) ||
      aliasMap.get(stripped.toLowerCase()) ||
      aliasMap.get(toFieldKey(stripped).toLowerCase());
    if (hit) return isForbiddenFieldKey(hit) ? '' : hit;
  }
  const k = SPECIAL[rawStr] ? rawStr : SPECIAL[stripped] ? stripped : toFieldKey(stripped);
  if (!k || isForbiddenFieldKey(k)) return '';
  const cleanPack = String(pack || '').trim().toLowerCase();
  if (cleanPack && PACK_DISAMBIGUATION[k] && PACK_DISAMBIGUATION[k][cleanPack]) {
    return PACK_DISAMBIGUATION[k][cleanPack];
  }
  const mapped = SPECIAL[k] || k;
  return isForbiddenFieldKey(mapped) ? '' : mapped;
}

/** Fields that hold versions / revisions / identifiers: always kept as strings. */
const STRING_FIELDS = new Set(['termsVersion', 'approvedProofVersion', 'drawingRev', 'dieline', 'ecoNumber']);
function isStringField(fieldKey) {
  return STRING_FIELDS.has(fieldKey) || /(Version|Rev|Revision|Number|Code|Id|料號|圖號|版次|編號|代碼)$/.test(fieldKey);
}

/**
 * Coerce a cell to number / list / string. A cell becomes a Number only when it is not a
 * version-like field and its text round-trips exactly (so "2026.10", "1.0" and "007" stay strings).
 */
function coerceCell(fieldKey, value) {
  if (Array.isArray(value)) {
    const list = value.map((v) => String(v).trim()).filter(Boolean);
    return LIST_FIELDS.has(fieldKey) || list.length > 1 ? list : list[0] || '';
  }
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (LIST_FIELDS.has(fieldKey) || /List$/.test(fieldKey)) {
    return s ? s.split(/\s*[,;]\s*/).filter(Boolean) : [];
  }
  if (isStringField(fieldKey)) return s;
  const plain = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s;
  if (isCanonicalNumber(plain)) return Number(plain);
  return s;
}

const MAX_FIELD_STRING_LEN = 4000;

function boundFieldValue(val) {
  if (typeof val === 'string') return val.length > MAX_FIELD_STRING_LEN ? val.slice(0, MAX_FIELD_STRING_LEN) : val;
  if (Array.isArray(val)) return val.slice(0, 100).map((x) => (typeof x === 'string' && x.length > 500 ? x.slice(0, 500) : x));
  return val;
}

/**
 * Convert table rows ({header:[string], rows:[[cell]]}) into requirement objects.
 * Cells may be strings or string arrays (list items).
 */
function rowsToRequirements(header, rows, base, opts = {}) {
  const reqIdRe = buildReqIdRegex(opts && opts.reqIdPrefixes);
  const aliasMap = buildAliasMap(opts && opts.fieldAliases);
  const rawHeaders = header.map((h) => (Array.isArray(h) ? h.join(' ') : String(h || '')));
  const baseKeys = rawHeaders.map((h) => canonicalFieldKey(h, base && base.defaultPack, aliasMap));
  const packColIdx = baseKeys.indexOf('pack');
  const allRows = Array.isArray(rows) ? rows : [];
  const truncated = allRows.length > 500;
  const parseWarnings = [];
  const out = [];
  allRows.slice(0, 500).forEach((row, idx) => {
    const rawRowPack = packColIdx !== -1 && row[packColIdx] !== undefined ? String(Array.isArray(row[packColIdx]) ? row[packColIdx].join(' ') : row[packColIdx]).trim().toLowerCase() : '';
    const rowPack = rawRowPack || (base && base.defaultPack) || 'core';
    const keys = rawHeaders.map((h) => canonicalFieldKey(h, rowPack, aliasMap));
    const rec = { fields: {}, acceptance: [] };
    keys.forEach((k, i) => {
      const cell = row[i] === undefined ? '' : row[i];
      if (!k || isForbiddenFieldKey(k)) return;
      if (k === 'id' || k === 'title' || k === 'pack' || k === 'status') {
        rec[k] = (Array.isArray(cell) ? cell.join(' ') : String(cell)).replace(/\s+/g, ' ').trim().slice(0, 500);
      } else if (k === 'version') {
        const v = parseInt(String(Array.isArray(cell) ? cell[0] : cell).replace(/^v/i, ''), 10);
        if (Number.isFinite(v)) rec.version = v;
      } else if (k === 'acceptance') {
        const list = Array.isArray(cell) ? cell : String(cell).split(/\s*(?:\n|;)\s*/);
        rec.acceptance = list.map((a) => String(a).trim().slice(0, 1000)).filter(Boolean).slice(0, 100);
      } else {
        const val = boundFieldValue(coerceCell(k, cell));
        if (val !== '' && !(Array.isArray(val) && val.length === 0)) {
          Object.defineProperty(rec.fields, k, { value: val, enumerable: true, writable: true, configurable: true });
        }
      }
    });
    if (!rec.id) {
      parseWarnings.push(`Row ${idx + 1} skipped: missing requirement ID`);
      return;
    }
    if (!reqIdRe.test(rec.id)) {
      parseWarnings.push(`Row ${idx + 1} (${rec.id}) skipped: does not match configured prefix`);
      return;
    }
    rec.id = rec.id.toUpperCase();
    const status = String(rec.status || '').toLowerCase();
    out.push({
      id: rec.id,
      source: base.source,
      sourceRef: base.sourceRef ? `${base.sourceRef}#${rec.id}` : rec.id,
      title: rec.title || rec.id,
      version: rec.version || base.version || 1,
      status: /deprecat|retired|superseded|withdrawn|已作廢|作廢|廢止|停用|已下架|已取消/.test(status) ? 'deprecated' : 'active',
      updatedAt: base.updatedAt || null,
      updatedBy: base.updatedBy || null,
      pack: String(rec.pack || base.defaultPack || 'core').toLowerCase().trim(),
      fields: rec.fields,
      acceptance: rec.acceptance,
    });
  });
  if (truncated) {
    Object.defineProperty(out, 'truncated', { value: true, enumerable: false });
    Object.defineProperty(out, 'droppedRows', { value: allRows.length - 500, enumerable: false });
  }
  if (parseWarnings.length) {
    Object.defineProperty(out, 'parseWarnings', { value: parseWarnings.slice(0, 20), enumerable: false });
  }
  return out;
}

module.exports = { decodeEntities, toFieldKey, canonicalFieldKey, coerceCell, rowsToRequirements, normalizeReqIdPrefixes, buildReqIdRegex, LIST_FIELDS, STRING_FIELDS, FORBIDDEN_FIELD_KEYS, isForbiddenFieldKey, SPECIAL };
