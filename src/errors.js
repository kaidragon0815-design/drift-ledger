/**
 * Drift Ledger — error sanitising for anything that is persisted (KVS warnings) or returned to UI / Rovo.
 * Upstream HTTP bodies are never included; messages are reduced to printable ASCII and bounded.
 * Created 2026-12-06.
 */
'use strict';

const MAX_LEN = 200;

/** Reduce any error/value to a short, single-line, printable message. */
function sanitizeMessage(input) {
  const raw = input && typeof input === 'object' && 'message' in input ? input.message : input;
  const s = String(raw == null ? 'Unknown error' : raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return (s || 'Unknown error').slice(0, MAX_LEN);
}

/** Upstream HTTP failure without the response body: "<what> failed: HTTP <status>". */
function httpError(what, status) {
  const err = new Error(`${sanitizeMessage(what)} failed: HTTP ${Number.isInteger(status) ? status : '?'}`);
  err.status = Number.isInteger(status) ? status : 0;
  return err;
}

module.exports = { sanitizeMessage, httpError, MAX_LEN };
