/**
 * Drift Ledger — observed version history for sources without a property-history API (Notion).
 * Pure JS, no Forge imports. Created 2026-12-06.
 *
 * Notion has no property history API, so every scan observes each row and compares a content hash of
 * (fields, acceptance, status) with the last stored snapshot. A changed hash becomes a new version.
 * Stored value (KVS reqhist:<projectKey>:<reqId>):
 *   { reqId, versions: [{ version, hash, fields, acceptance, status, observedAt, lastEditedTime, lastEditedBy }] }
 * capped at MAX_VERSIONS (oldest dropped; version numbers keep increasing).
 */
'use strict';

const { stableHash, normalizeValue, valuesEqual, hashAcceptance } = require('./model');

const MAX_VERSIONS = 50;
/** How many versions are embedded in requirement.history (used for "when did this field change"). */
const EMBEDDED_HISTORY = 5;
const REQHIST_BYTE_LIMIT = 180 * 1024;

/** Content hash of the parts of a requirement that define a version: title, fields, acceptance and status. */
function contentHash(req) {
  const fields = (req && req.fields) || {};
  const normFields = Object.keys(fields)
    .sort()
    .map((k) => [k, normalizeValue(fields[k])])
    .filter(([, v]) => v !== '');
  const title = normalizeValue((req && req.title) || '');
  const status = String((req && req.status) || 'active').toLowerCase() === 'deprecated' ? 'deprecated' : 'active';
  return stableHash(JSON.stringify({ t: title, f: normFields, a: hashAcceptance(req && req.acceptance), s: status }), 16);
}

/**
 * Compare a freshly observed requirement with its stored history.
 * @returns {{history:object, changed:boolean, version:object}} `changed` = a new version was appended
 *   (the caller persists `history` only when changed).
 */
function observeVersion(stored, req, observedAt) {
  const versions = stored && Array.isArray(stored.versions) ? [...stored.versions] : [];
  const fieldMeta = stored && stored.fieldMeta && typeof stored.fieldMeta === 'object' ? { ...stored.fieldMeta } : {};
  const hash = contentHash(req);
  const last = versions[versions.length - 1];
  if (last && last.hash === hash) {
    return { history: { reqId: req.id, versions, ...(Object.keys(fieldMeta).length ? { fieldMeta } : {}) }, changed: false, version: last };
  }
  const v = {
    version: (last ? Number(last.version) || versions.length : 0) + 1,
    hash,
    title: req && req.title ? String(req.title) : '',
    fields: { ...(req.fields || {}) },
    acceptance: [...(req.acceptance || [])],
    status: req.status || 'active',
    observedAt: observedAt || null,
    lastEditedTime: req.lastEditedTime || req.updatedAt || null,
    lastEditedBy: req.lastEditedBy || req.updatedBy || null,
  };
  const at = effectiveEditTime(v) || observedAt || null;
  const by = v.lastEditedBy || null;
  const prevFields = (last && last.fields) || {};
  const curFields = v.fields || {};
  for (const k of new Set([...Object.keys(prevFields), ...Object.keys(curFields)])) {
    if (!last || !valuesEqual(prevFields[k], curFields[k])) {
      fieldMeta[k] = { at, by, version: v.version };
    }
  }
  versions.push(v);
  let trimmed = versions.slice(-MAX_VERSIONS);
  const packOut = () => ({ reqId: req.id, versions: trimmed, fieldMeta });
  let out = packOut();
  while (trimmed.length > 1 && Buffer.byteLength(JSON.stringify(out), 'utf8') > REQHIST_BYTE_LIMIT) {
    trimmed = trimmed.slice(1);
    out = packOut();
  }
  return { history: out, changed: true, version: v };
}

/**
 * Effective edit time of an observed version. Notion's last_edited_time is rounded DOWN to the minute
 * (…:00.000Z), so an edit made in the same minute as a Jira status change can look older than it. For a
 * re-observed version (version > 1) whose edit time has that minute-rounded shape, the real edit happened
 * somewhere in [T, T + 60 s) and before we observed it, so the latest possible instant
 * min(observedAt, T + 59.999 s) is used. This keeps REQ_CHANGED_AFTER_START from missing a same-minute
 * edit (when ambiguous we report rather than stay silent). Version 1 (the baseline) is never adjusted.
 */
function effectiveEditTime(v) {
  const edited = v && v.lastEditedTime ? Date.parse(v.lastEditedTime) : NaN;
  const observed = v && v.observedAt ? Date.parse(v.observedAt) : NaN;
  if (Number.isNaN(edited)) return (v && (v.lastEditedTime || v.observedAt)) || null;
  if (!(Number(v.version) > 1) || edited % 60000 !== 0 || Number.isNaN(observed) || observed <= edited) return v.lastEditedTime;
  return new Date(Math.min(observed, edited + 59999)).toISOString();
}

/**
 * Requirement as seen by the engine: version = our observed version (1-based), updatedAt / updatedBy =
 * when the current version was edited in Notion, history = recent versions in the engine's
 * [{version, at, by, fields}] shape (so evidence can say when a field took its current value).
 */
function withObservedVersion(req, history) {
  const versions = (history && history.versions) || [];
  const cur = versions[versions.length - 1];
  if (!cur) return req;
  return {
    ...req,
    version: cur.version,
    updatedAt: effectiveEditTime(cur) || req.updatedAt || null,
    updatedBy: cur.lastEditedBy || req.updatedBy || null,
    ...(history && history.fieldMeta ? { fieldMeta: history.fieldMeta } : {}),
    history: versions.slice(-EMBEDDED_HISTORY).map((v) => ({ version: v.version, at: effectiveEditTime(v), by: v.lastEditedBy || null, fields: v.fields || {} })),
  };
}

module.exports = { contentHash, observeVersion, withObservedVersion, effectiveEditTime, MAX_VERSIONS, EMBEDDED_HISTORY };
