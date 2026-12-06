/**
 * Drift Ledger — lazy access to @forge/api so pure parsers stay testable without the Forge runtime.
 * Created 2026-12-06.
 */
'use strict';

const { httpError } = require('../errors');

let cached = null;

function forgeApi() {
  if (!cached) {
    const mod = require('@forge/api');
    cached = { api: mod.default || mod, route: mod.route, fetch: mod.fetch };
  }
  return cached;
}

/**
 * Throw a readable error for non-2xx responses. The response body is deliberately NOT included:
 * it may carry internal API details or attacker-controlled text that would end up in KVS / Rovo.
 */
async function ensureOk(res, what) {
  if (res && res.ok) return res;
  throw httpError(what, res ? res.status : undefined);
}

module.exports = { forgeApi, ensureOk };
