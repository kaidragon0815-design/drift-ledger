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

/** Retry HTTP 429 rate-limit responses honoring Retry-After (bounded <= 3000ms). */
async function fetchWithRetry(fn, { maxRetries = 2, baseDelayMs = 400 } = {}) {
  let attempt = 0;
  while (true) {
    const res = await fn();
    if (!res || res.status !== 429 || attempt >= maxRetries) return res;
    attempt += 1;
    const hdr = res.headers && typeof res.headers.get === 'function' ? Number(res.headers.get('retry-after')) : NaN;
    const delayMs = Number.isFinite(hdr) && hdr > 0 ? Math.min(hdr * 1000, 3000) : Math.min(baseDelayMs * attempt, 3000);
    await new Promise((r) => setTimeout(r, delayMs));
  }
}

module.exports = { forgeApi, ensureOk, fetchWithRetry };
