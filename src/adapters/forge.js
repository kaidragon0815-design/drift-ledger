/**
 * Drift Ledger — lazy access to @forge/api so pure parsers stay testable without the Forge runtime.
 * Created 2026-12-06.
 */
'use strict';

let cached = null;

function forgeApi() {
  if (!cached) {
    const mod = require('@forge/api');
    cached = { api: mod.default || mod, route: mod.route, fetch: mod.fetch };
  }
  return cached;
}

/** Throw a readable error for non-2xx responses. */
async function ensureOk(res, what) {
  if (res && res.ok) return res;
  let body;
  try {
    body = await res.text();
  } catch {
    body = '';
  }
  const err = new Error(`${what} failed: HTTP ${res ? res.status : '?'} ${body.slice(0, 300)}`);
  err.status = res ? res.status : 0;
  throw err;
}

module.exports = { forgeApi, ensureOk };
