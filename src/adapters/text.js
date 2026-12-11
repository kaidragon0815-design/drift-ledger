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

/** "Offer Price" -> offerPrice, "discount_pct" -> discountPct, "Discount %" -> discountPct. */
function toFieldKey(header) {
  const cleaned = String(header).replace(/%/g, ' pct ').replace(/[^A-Za-z0-9]+/g, ' ').trim();
  if (!cleaned) return '';
  const words = cleaned.split(/\s+/);
  if (words.length === 1) return words[0][0].toLowerCase() + words[0].slice(1);
  return words
    .map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .join('');
}

const LIST_FIELDS = new Set(['skuList', 'channels']);
const SPECIAL = {
  reqId: 'id', requirementId: 'id', id: 'id',
  title: 'title', name: 'title',
  pack: 'pack',
  version: 'version', ver: 'version',
  status: 'status',
  acceptance: 'acceptance', acceptanceCriteria: 'acceptance',
};

/** Fields that hold versions / revisions / identifiers: always kept as strings. */
const STRING_FIELDS = new Set(['termsVersion', 'approvedProofVersion', 'drawingRev', 'dieline', 'ecoNumber']);
function isStringField(fieldKey) {
  return STRING_FIELDS.has(fieldKey) || /(Version|Rev|Revision|Number|Code|Id)$/.test(fieldKey);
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
function rowsToRequirements(header, rows, base) {
  const keys = header.map((h) => {
    const k = toFieldKey(Array.isArray(h) ? h.join(' ') : h);
    const mapped = SPECIAL[k] || k;
    return FORBIDDEN_FIELD_KEYS.has(mapped) ? '' : mapped;
  });
  const out = [];
  for (const row of (rows || []).slice(0, 500)) {
    const rec = { fields: {}, acceptance: [] };
    keys.forEach((k, i) => {
      const cell = row[i] === undefined ? '' : row[i];
      if (!k || FORBIDDEN_FIELD_KEYS.has(k)) return;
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
    if (!rec.id || !/^REQ-[A-Za-z0-9_-]+$/i.test(rec.id)) continue;
    rec.id = rec.id.toUpperCase();
    const status = String(rec.status || '').toLowerCase();
    out.push({
      id: rec.id,
      source: base.source,
      sourceRef: base.sourceRef ? `${base.sourceRef}#${rec.id}` : rec.id,
      title: rec.title || rec.id,
      version: rec.version || base.version || 1,
      status: /deprecat|retired|superseded|withdrawn/.test(status) ? 'deprecated' : 'active',
      updatedAt: base.updatedAt || null,
      updatedBy: base.updatedBy || null,
      pack: String(rec.pack || base.defaultPack || 'core').toLowerCase().trim(),
      fields: rec.fields,
      acceptance: rec.acceptance,
    });
  }
  return out;
}

module.exports = { decodeEntities, toFieldKey, coerceCell, rowsToRequirements, LIST_FIELDS, STRING_FIELDS, FORBIDDEN_FIELD_KEYS };
