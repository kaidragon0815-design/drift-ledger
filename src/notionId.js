/**
 * Drift Ledger — Notion id validation shared by the service (config) and the Notion adapter.
 * Kept separate so config validation does not load the adapter. Created 2026-12-06.
 */
'use strict';

/** 32 hex characters, optionally in the 8-4-4-4-12 dashed form. */
const NOTION_ID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

/** Page / database id without dashes (lower-case hex), or null if it is not a Notion id. */
function compactId(id) {
  const s = String(id == null ? '' : id).trim();
  return NOTION_ID_RE.test(s) ? s.replace(/-/g, '').toLowerCase() : null;
}

module.exports = { NOTION_ID_RE, compactId };
