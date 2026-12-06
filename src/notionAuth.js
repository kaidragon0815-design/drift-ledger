/**
 * Drift Ledger — Notion integration token handling.
 * Created 2026-12-06.
 *
 * The token is stored ONLY in the encrypted Forge secret store (kvs.setSecret('notion:token')).
 * Non-secret metadata ({last4, savedAt, savedBy}) is kept in the plain key `notionmeta` so the UI can show
 * "configured, ends in abcd" without the secret ever being read for display.
 * Rules: the token is never returned to a caller, never logged, never part of an error message.
 * Fallback: the NOTION_TOKEN environment variable (forge variables set --encrypt) still works when no
 * secret is stored.
 */
'use strict';

const TOKEN_SECRET_KEY = 'notion:token';
const TOKEN_RE = /^(secret_|ntn_)[A-Za-z0-9_-]{20,}$/;
const MAX_TOKEN_LEN = 200;

/** Validate a token without echoing it back in the error. */
function assertTokenFormat(token) {
  if (typeof token !== 'string') throw new Error('Notion token is required');
  const t = token.trim();
  if (t.length > MAX_TOKEN_LEN || !TOKEN_RE.test(t)) {
    throw new Error('Invalid Notion token format (expected an internal integration token starting with ntn_ or secret_)');
  }
  return t;
}

function last4(token) {
  return String(token).slice(-4);
}

/**
 * @param {ReturnType<import('./storage').createStore>} store  must expose getSecret/setSecret/deleteSecret
 *   and getNotionMeta/setNotionMeta/deleteNotionMeta.
 */
function createNotionAuth(store, { env = process.env, clock = () => new Date().toISOString() } = {}) {
  /** Public, non-secret status. Reads only metadata (+ env presence), never the secret value. */
  async function status() {
    const meta = await store.getNotionMeta();
    if (meta && meta.configured) {
      return { configured: true, last4: meta.last4 || null, savedAt: meta.savedAt || null, savedBy: meta.savedBy || null, source: 'secret' };
    }
    if (env && env.NOTION_TOKEN) return { configured: true, last4: last4(env.NOTION_TOKEN), savedAt: null, savedBy: null, source: 'env' };
    return { configured: false, last4: null, savedAt: null, savedBy: null, source: null };
  }

  /** Internal only: the token to call Notion with (secret first, then env), or null. */
  async function resolveToken() {
    const secret = await store.getSecret(TOKEN_SECRET_KEY);
    if (typeof secret === 'string' && secret) return secret;
    if (env && env.NOTION_TOKEN) return String(env.NOTION_TOKEN);
    return null;
  }

  async function save(token, { by = null } = {}) {
    const t = assertTokenFormat(token);
    await store.setSecret(TOKEN_SECRET_KEY, t);
    const meta = { configured: true, last4: last4(t), savedAt: clock(), savedBy: by };
    try {
      await store.setNotionMeta(meta);
    } catch (e) {
      // Keep secret and metadata consistent: roll the secret back (best effort) so status() never says
      // "not configured" while a token is actually in use.
      await Promise.resolve()
        .then(() => store.deleteSecret(TOKEN_SECRET_KEY))
        .catch(() => {});
      throw e;
    }
    return { configured: true, last4: meta.last4, savedAt: meta.savedAt };
  }

  async function clear() {
    await store.deleteSecret(TOKEN_SECRET_KEY);
    await store.deleteNotionMeta();
  }

  return { status, resolveToken, save, clear };
}

module.exports = { createNotionAuth, assertTokenFormat, TOKEN_SECRET_KEY, TOKEN_RE, MAX_TOKEN_LEN };
