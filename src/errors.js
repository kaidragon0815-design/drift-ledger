/**
 * Drift Ledger — error sanitising for anything that is persisted (KVS warnings) or returned to UI / Rovo.
 * Upstream HTTP bodies are never included; messages are reduced to printable ASCII and bounded.
 * Created 2026-12-06.
 */
'use strict';

const MAX_LEN = 200;

/** Token-shaped substrings (Notion ntn_/secret_ tokens, Bearer/Basic credentials) are masked before anything else. */
const SECRET_PATTERNS = [/(?:ntn|secret)(?:_|%5f)[A-Za-z0-9_%-]{6,}/gi, /Bearer\s+[^\s"',;]+/gi, /Basic\s+[A-Za-z0-9+/=]{8,}/gi];

function maskSecrets(s) {
  return SECRET_PATTERNS.reduce((acc, re) => acc.replace(re, '***'), String(s));
}

/** Message text of an error or value (untruncated). */
function rawMessage(input) {
  const raw = input && typeof input === 'object' && 'message' in input ? input.message : input;
  return raw == null ? 'Unknown error' : String(raw);
}

/**
 * Reduce any error/value to a short, single-line, printable message. Token-shaped substrings are masked
 * on the FULL message before truncation, so a token crossing the length limit cannot leak half-masked.
 */
function sanitizeMessage(input) {
  const s = maskSecrets(rawMessage(input))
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

module.exports = { sanitizeMessage, maskSecrets, rawMessage, httpError, MAX_LEN };
