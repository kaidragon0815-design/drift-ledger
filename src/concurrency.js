/**
 * Drift Ledger — bounded-concurrency helpers (pure JS). Created 2026-12-06.
 */
'use strict';

/**
 * Map `items` with at most `limit` calls of `fn` in flight. Results keep the input order.
 * `shouldStart(i)` (optional) is asked before each new item; once it returns false no further items are
 * started (in-flight ones finish) and the slot stays `undefined`. The first rejection stops scheduling
 * new items; it is rethrown after every in-flight call has settled.
 */
async function mapLimit(items, limit, fn, { shouldStart } = {}) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  const n = Math.max(1, Math.min(Number(limit) || 1, list.length || 1));
  let next = 0;
  let stopped = false;
  let error = null;
  async function worker() {
    while (!stopped && next < list.length) {
      const i = next;
      if (shouldStart && !shouldStart(i)) {
        stopped = true;
        break;
      }
      next++;
      try {
        results[i] = await fn(list[i], i);
      } catch (e) {
        if (!error) error = e;
        stopped = true;
      }
    }
  }
  await Promise.all(Array.from({ length: n }, worker));
  if (error) throw error;
  return results;
}

module.exports = { mapLimit };
