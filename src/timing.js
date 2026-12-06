/**
 * Drift Ledger — lightweight per-invocation timing instrumentation.
 * Each resolver / action call logs exactly ONE JSON line (no PII, no issue text), e.g.
 *   {"tag":"drift-ledger.timing","fn":"getIssueTrace","ok":true,"totalMs":412,"steps":{"authorize":180,"workItem":210,"kvs":95,"engine":4}}
 * so `forge logs -e development` shows where the time goes.
 * Created 2026-12-06.
 */
'use strict';

const defaultNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/**
 * Collects wall-clock spans per step category. A category's value is the span from the first start to
 * the last end, so parallel calls in the same category are not double counted.
 */
function createTimings(now = defaultNow) {
  const t0 = now();
  const spans = new Map();

  function mark(category, start, end) {
    const s = spans.get(category);
    if (!s) spans.set(category, { start, end });
    else {
      s.start = Math.min(s.start, start);
      s.end = Math.max(s.end, end);
    }
  }

  /** Track an async step; returns a promise settling like `promise`. */
  function track(category, promise) {
    const start = now();
    return Promise.resolve(promise).finally(() => mark(category, start, now()));
  }

  /** Track a synchronous step. */
  function sync(category, fn) {
    const start = now();
    try {
      return fn();
    } finally {
      mark(category, start, now());
    }
  }

  function snapshot() {
    const steps = {};
    for (const [k, s] of spans) steps[k] = Math.round(s.end - s.start);
    return { totalMs: Math.round(now() - t0), steps };
  }

  return { track, sync, snapshot, mark };
}

/** Only whitelisted, non-identifying fields are logged. */
function timingLine(fn, { ok = true, totalMs = 0, steps = {} } = {}) {
  const safeSteps = {};
  for (const [k, v] of Object.entries(steps || {})) if (/^[a-zA-Z]{1,20}$/.test(k) && Number.isFinite(v)) safeSteps[k] = Math.round(v);
  return JSON.stringify({ tag: 'drift-ledger.timing', fn: String(fn).replace(/[^A-Za-z-]/g, '').slice(0, 40), ok: Boolean(ok), totalMs: Math.round(totalMs) || 0, steps: safeSteps });
}

/** Logger used by resolvers / actions; replaceable in tests. */
let sink = (line) => console.log(line);
function setTimingSink(fn) {
  sink = fn || ((line) => console.log(line));
}
function logTiming(fn, data) {
  try {
    sink(timingLine(fn, data));
  } catch {
    // instrumentation must never break a call
  }
}

/**
 * Run `body(service)` with a fresh service and log one timing line when it settles.
 * The service's own step timings are used when it exposes `timings()`.
 */
async function withTiming(fn, serviceFactory, body, now = defaultNow) {
  const start = now();
  let svc = null;
  let ok = true;
  const getSvc = () => svc || (svc = serviceFactory());
  try {
    const result = await body(getSvc);
    if (result && typeof result === 'object' && result.error) ok = false;
    return result;
  } catch (e) {
    ok = false;
    throw e;
  } finally {
    const steps = svc && typeof svc.timings === 'function' ? svc.timings().steps : {};
    logTiming(fn, { ok, totalMs: now() - start, steps });
  }
}

module.exports = { createTimings, timingLine, logTiming, setTimingSink, withTiming };
