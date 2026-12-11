/**
 * Drift Ledger tests — fixes for docs/review-backend-win-by-antigravity.md (High 1–3, Medium 1–5, Lows).
 * Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createService, normalizeConfig, redact, fitReqCache, MAX_TRACKED_REQS } = require('../src/service');
const { createMemoryKvs, createStore } = require('../src/storage');
const { createJiraClient } = require('../src/adapters/jira');
const notionReal = require('../src/adapters/notion');
const { effectiveEditTime, withObservedVersion, observeVersion } = require('../src/engine/history');
const { createNotionAuth, assertTokenFormat } = require('../src/notionAuth');
const { sanitizeMessage } = require('../src/errors');
const { mapLimit } = require('../src/concurrency');
const engine = require('../src/engine');
const { buildSnapshot } = require('../src/engine/model');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');

const TOKEN = 'ntn_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4';
const DB_ID = '0123456789abcdef0123456789abcdef';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(opts = {}) {
  const clock = makeClock();
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock, opts);
  const factory = (extra = {}) => createService({ kvs, jira, confluence: { fetchRequirementsFromPage: async () => [] }, clock, env: {}, ...extra });
  return { clock, kvs, jira, factory, svc: factory() };
}

const projectKeys = (kvs, pk) => [...kvs.map.keys()].filter((k) => k.endsWith(`:${pk}`) || k.includes(`:${pk}:`)).sort();

// ------------------------------------------------------------------------------------ High-1: moved

test('High-1 resetDemo never deletes a recorded issue that was moved to another project (live key differs)', async () => {
  const { svc, jira } = setup();
  await svc.loadDemo({ projectKey: 'DL', scenario: 'print-proof', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  // DL-1 was moved to PROD: Jira resolves the old key DL-1 to PROD-99, which still carries the demo label.
  const movedIssue = { ...jira.issues.get('DL-1'), key: 'PROD-99' };
  jira.issues.delete('DL-1');
  jira.issues.set('PROD-99', movedIssue);
  jira.moved.set('DL-1', 'PROD-99');

  const r = await svc.resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.kept, ['DL-1']);
  assert.equal(r.reasons['DL-1'], 'moved');
  assert.deepEqual(r.deleted, ['DL-2']);
  assert.ok(jira.issues.has('PROD-99'), 'moved issue survives');
  assert.ok(!jira.calls.some((c) => c[0] === 'delete' && c[1] === 'DL-1'), 'no DELETE on the old key');
});

// --------------------------------------------------------------------------- High-2: permission/no demo

test('High-2 resetDemo without Delete issues permission touches nothing (no GET/DELETE, KVS intact)', async () => {
  const { svc, jira, kvs } = setup({ noDeletePermission: ['DL'] });
  await svc.loadDemo({ projectKey: 'DL', scenario: 'print-proof', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  const before = structuredClone([...kvs.map.entries()]);
  const calls = jira.calls.length;
  const r = await svc.resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Delete issues permission/);
  assert.deepEqual(r.kvsCleared, []);
  assert.deepEqual(jira.calls.slice(calls).map((c) => c[0]), ['canDelete']);
  assert.deepEqual([...kvs.map.entries()], before);
  assert.equal(jira.issues.size, 2);
});

test('High-2 resetDemo with no demo record returns "No demo loaded" and never wipes the project ledger', async () => {
  const { svc, jira, kvs } = setup();
  await svc.saveConfig({ projectKey: 'DL', packs: ['campaign'] });
  await svc.runScan({ projectKey: 'DL' });
  await kvs.set('reqhist:DL:REQ-N01', { versions: [] });
  await kvs.set('reqhistindex:DL', ['REQ-N01']);
  const before = projectKeys(kvs, 'DL');
  assert.ok(before.includes('ledger:DL'));
  const r = await svc.resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(r.ok, false);
  assert.match(r.error, /No demo loaded/);
  assert.deepEqual(projectKeys(kvs, 'DL'), before);
  assert.ok(!jira.calls.some((c) => ['canDelete', 'get', 'delete'].includes(c[0])));
});

test('High-2 resetDemo keeps the ledger and history when a recorded, labelled issue fails to delete', async () => {
  const { svc, kvs } = setup({ cannotDelete: ['DL-1'] });
  await svc.loadDemo({ projectKey: 'DL', scenario: 'print-proof', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  await kvs.set('reqhist:DL:REQ-N01', { versions: [] });
  await kvs.set('reqhistindex:DL', ['REQ-N01']);
  const r = await svc.resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.kvsCleared, []);
  assert.ok(kvs.map.has('ledger:DL') && kvs.map.has('reqhist:DL:REQ-N01') && kvs.map.has('reqcache:DL'));
  const demo = await kvs.get('demo:DL');
  assert.deepEqual(Object.values(demo.items), ['DL-1']);
  assert.equal(demo.resetPending, true);
  assert.ok(Array.isArray(demo.requirements) && demo.requirements.length, 'demo requirements kept for the retry');
  assert.match(r.error, /history was kept/);
});

test('High-2 jira.canDeleteIssues asks mypermissions?projectKey=..&permissions=DELETE_ISSUES; fails closed', async () => {
  const make = (reply) => {
    const seen = [];
    const forge = () => ({
      api: { asUser: () => ({ requestJira: async (r, init) => (seen.push([r, init.method]), reply()) }) },
      route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), ''),
    });
    return { client: createJiraClient({ forge }), seen };
  };
  const ok = (body) => () => ({ ok: true, status: 200, json: async () => body });
  let m = make(ok({ permissions: { DELETE_ISSUES: { havePermission: true } } }));
  assert.equal(await m.client.canDeleteIssues('DL'), true);
  assert.deepEqual(m.seen, [['/rest/api/3/mypermissions?projectKey=DL&permissions=DELETE_ISSUES', 'GET']]);
  for (const reply of [
    ok({ permissions: { DELETE_ISSUES: { havePermission: false } } }),
    ok({}),
    () => ({ ok: false, status: 500, json: async () => ({}) }),
    () => {
      throw new Error('network');
    },
    () => ({ ok: true, status: 200, json: async () => Promise.reject(new Error('bad json')) }),
  ]) {
    m = make(reply);
    assert.equal(await m.client.canDeleteIssues('DL'), false);
  }
  await assert.rejects(() => m.client.canDeleteIssues('bad key'), /Invalid project key/);
});

// ------------------------------------------------------------------------------- High-3: performance

/** Fake Jira REST (enough for loadDemo + scan) behind a real createJiraClient, `latencyMs` per request. */
function fakeJiraRest(latencyMs) {
  const issues = new Map();
  let n = 0;
  let inFlight = 0;
  const stats = { requests: 0, createmeta: 0, maxInFlight: 0 };
  const reply = (status, body) => ({ ok: status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)), json: async () => body });
  async function requestJira(r, init = {}) {
    stats.requests++;
    inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
    try {
      await sleep(latencyMs);
      const url = new URL(String(r), 'https://jira.test');
      const p = url.pathname;
      const method = init.method || 'GET';
      let m;
      if (method === 'GET' && /^\/rest\/api\/3\/project\/[A-Z]+$/.test(p)) return reply(200, { key: p.split('/').pop() });
      if (method === 'GET' && p === '/rest/api/3/mypermissions') {
        return reply(200, {
          permissions: {
            BROWSE_PROJECTS: { havePermission: true },
            ADMINISTER_PROJECTS: { havePermission: true },
            EDIT_ISSUES: { havePermission: true },
            CREATE_ISSUES: { havePermission: true },
          },
        });
      }
      if (method === 'GET' && /\/issue\/createmeta\/[A-Z]+\/issuetypes$/.test(p)) {
        stats.createmeta++;
        return reply(200, { issueTypes: [{ id: '10001', name: 'Task', subtask: false }] });
      }
      if (method === 'POST' && p === '/rest/api/3/issue') {
        const body = JSON.parse(init.body);
        const key = `${body.fields.project.key}-${++n}`;
        issues.set(key, { key, fields: { summary: body.fields.summary, labels: body.fields.labels, status: { name: 'To Do', statusCategory: { key: 'new' } }, statuscategorychangedate: new Date().toISOString() }, properties: {} });
        return reply(201, { key });
      }
      if (method === 'PUT' && (m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/properties\/drift-ledger\.link$/.exec(p))) {
        issues.get(m[1]).properties['drift-ledger.link'] = JSON.parse(init.body);
        return reply(204);
      }
      if ((m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/transitions$/.exec(p))) {
        if (method === 'GET') {
          return reply(200, {
            transitions: [
              { id: '21', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
              { id: '31', to: { name: 'Done', statusCategory: { key: 'done' } } },
            ],
          });
        }
        const id = JSON.parse(init.body).transition.id;
        issues.get(m[1]).fields.status = id === '31' ? { name: 'Done', statusCategory: { key: 'done' } } : { name: 'In Progress', statusCategory: { key: 'indeterminate' } };
        issues.get(m[1]).fields.statuscategorychangedate = new Date().toISOString();
        return reply(204);
      }
      if (method === 'POST' && p === '/rest/api/3/search/jql') return reply(200, { issues: [...issues.values()], isLast: true });
      return reply(404, {});
    } finally {
      inFlight--;
    }
  }
  const forge = () => ({
    api: { asUser: () => ({ requestJira }) },
    route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), ''),
  });
  return { forge, issues, stats };
}

/** Memory KVS with a fixed latency per call. */
function slowKvs(ms) {
  const base = createMemoryKvs();
  const wrap = (fn) => async (...a) => (await sleep(ms), fn(...a));
  return { ...base, get: wrap(base.get), set: wrap(base.set), delete: wrap(base.delete) };
}

test('High-3 loadDemo: 12 issues with 300 ms per Jira request finish well under the 18 s budget', async () => {
  const rest = fakeJiraRest(300);
  const svc = createService({ kvs: slowKvs(30), jira: createJiraClient({ forge: rest.forge }), confluence: { fetchRequirementsFromPage: async () => [] }, env: {} });
  const t0 = Date.now();
  const res = await svc.loadDemo({ projectKey: 'DL', scenario: 'all', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  const elapsed = Date.now() - t0;
  assert.equal(res.partial, false);
  assert.equal(res.created.length, 12);
  assert.equal(rest.issues.size, 12);
  assert.equal(rest.stats.createmeta, 1, 'createmeta issue types fetched once per invocation');
  assert.ok(rest.stats.maxInFlight <= 8, `bounded concurrency (4 items x link||transition): ${rest.stats.maxInFlight}`);
  // Serial before the fix: ~52 requests x 300 ms = 15.6 s of Jira latency alone (plus KVS). Now ~3 waves.
  assert.ok(elapsed < 8000, `took ${elapsed} ms`);
  assert.deepEqual(res.created, Array.from({ length: 12 }, (_, i) => `DL-${i + 1}`), 'created keys reported in fixture order');
  assert.ok(res.findingsPreview && res.findingsPreview.score, 'live result carries the backend score');
});

test('High-3 loadDemo is time-boxed: partial results resume on the next call without duplicates', async () => {
  const { jira, kvs, factory } = setup();
  let now = 0;
  // Each call: the budget is already spent after the first wave (4 items always start, so progress is guaranteed).
  const calls = [];
  for (let round = 0; round < 5; round++) {
    const svc = factory({ demoBudgetMs: 0, nowMs: () => (now += 1) });
    const r = await svc.loadDemo({ projectKey: 'DL', scenario: 'all', phase: 1, dryRun: false, confirm: 'CONFIRM' });
    calls.push(r);
    if (!r.partial) break;
    assert.equal(r.next, 'call again');
    assert.equal(r.findingsPreview, null);
    assert.equal(r.progress.total, 12);
  }
  assert.deepEqual(calls.map((c) => c.partial), [true, true, false]);
  assert.deepEqual(calls.map((c) => c.progress.done), [4, 8, 12]);
  assert.equal(jira.issues.size, 12, 'no duplicates');
  assert.equal(calls.flatMap((c) => c.created).length, 12);
  const demo = await kvs.get('demo:DL');
  assert.equal(Object.keys(demo.scenarios).length, 4, 'scenarios marked loaded only once complete');
  assert.ok(calls[2].findingsPreview.summary.total >= 0);
});

test('mapLimit: bounded, ordered, stops scheduling on error and rethrows after in-flight settle', async () => {
  let inFlight = 0;
  let max = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
    inFlight++;
    max = Math.max(max, inFlight);
    await sleep(5 * (8 - x));
    inFlight--;
    return x * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.equal(max, 3);
  const started = [];
  let finished = 0;
  await assert.rejects(
    mapLimit([1, 2, 3, 4, 5, 6], 2, async (x) => {
      started.push(x);
      if (x === 2) throw new Error('boom');
      await sleep(10);
      finished++;
    }),
    /boom/,
  );
  assert.ok(started.length <= 3, String(started));
  assert.equal(finished, started.length - 1, 'in-flight work finished before the rejection');
});

// ------------------------------------------------------------------------------- Medium-1: redaction

test('Medium-1 redact removes the full token before truncation; generic ntn_/secret_/Bearer masking', () => {
  const long = 'x'.repeat(190) + ' token ' + TOKEN + ' tail';
  const r = redact(new Error(long), TOKEN);
  assert.ok(!r.includes('ntn_'), r);
  assert.ok(!r.includes(TOKEN.slice(0, 8)), r);
  assert.ok(r.length <= 200);
  // No secret passed: token-shaped text is masked anyway, also when it crosses the 200 character limit.
  const s = sanitizeMessage('y'.repeat(195) + 'secret_' + 'abcdefghijklmnopqrstuvwxyz');
  assert.ok(!/secret_a/.test(s), s);
  assert.equal(sanitizeMessage('Authorization: Bearer abc.def-123 failed'), 'Authorization: *** failed');
  assert.equal(sanitizeMessage(`bad ${TOKEN}!`), 'bad ***!');
  assert.equal(sanitizeMessage('plain HTTP 500'), 'plain HTTP 500');
});

// ---------------------------------------------------------------------------- Medium-2: normalizeConfig

test('Medium-2 normalizeConfig: fixed error text (never echoes input), shared Notion id rule, compact id', () => {
  for (const bad of [TOKEN, '-'.repeat(32), 'a'.repeat(33), '0123456789abcdef0123456789abcdeg']) {
    assert.throws(
      () => normalizeConfig({ notionDatabaseId: bad }),
      (e) => e.message === 'Invalid Notion database id (expected 32 hex characters, dashes optional)',
    );
  }
  assert.throws(() => normalizeConfig({ confluencePageIds: [TOKEN] }), (e) => !e.message.includes('ntn_'));
  assert.throws(() => normalizeConfig({ packs: [TOKEN] }), (e) => !e.message.includes('ntn_'));
  assert.equal(normalizeConfig({ notionDatabaseId: '01234567-89AB-cdef-0123-456789abcdef' }).notionDatabaseId, DB_ID);
  assert.equal(normalizeConfig({ notionDatabaseId: '  ' }).notionDatabaseId, null);
});

// ------------------------------------------------------------------------ Medium-3: minute precision

test('Medium-3 Notion minute-rounded edit time: same-minute edit after Done is still REQ_CHANGED_AFTER_START', () => {
  // Item moved to Done at 10:05:30.250; Notion edit made at ~10:05:40 shows last_edited_time 10:05:00.000.
  const base = { id: 'REQ-N01', source: 'notion', title: 'Offer', status: 'active', pack: 'core', fields: { offerPrice: 1280 }, acceptance: ['a'], lastEditedTime: '2026-12-06T10:00:00.000Z', lastEditedBy: 'u1', version: 1 };
  let h = observeVersion(null, base, '2026-12-06T10:00:30.000Z').history;
  const v1 = withObservedVersion(base, h);
  assert.equal(v1.updatedAt, '2026-12-06T10:00:00.000Z', 'version 1 (baseline) is never adjusted');
  const edited = { ...base, fields: { offerPrice: 1200 }, lastEditedTime: '2026-12-06T10:05:00.000Z' };
  h = observeVersion(h, edited, '2026-12-06T10:05:45.000Z').history;
  const v2 = withObservedVersion(edited, h);
  assert.equal(v2.version, 2);
  assert.equal(v2.updatedAt, '2026-12-06T10:05:45.000Z', 'observedAt (inside the rounded minute) is used');
  const item = {
    key: 'DL-1',
    summary: 'Hero banner',
    status: 'Done',
    statusCategory: 'done',
    statusChangedAt: '2026-12-06T10:05:30.250Z',
    assignee: null,
    dueDate: null,
    requirementId: 'REQ-N01',
    snapshot: buildSnapshot(v1, '2026-12-06T10:01:00.000Z'),
    labels: [],
  };
  const { findings } = engine.scan({ requirements: [v2], workItems: [item], packs: ['core'], now: '2026-12-06T10:06:00.000Z' });
  assert.ok(findings.some((f) => f.ruleId === 'REQ_CHANGED_AFTER_START'), 'same-minute edit is reported');

  // Observed much later: capped at the end of the rounded minute. Precise (non-rounded) times are untouched.
  assert.equal(effectiveEditTime({ version: 2, lastEditedTime: '2026-12-06T10:05:00.000Z', observedAt: '2026-12-06T11:00:00.000Z' }), '2026-12-06T10:05:59.999Z');
  assert.equal(effectiveEditTime({ version: 2, lastEditedTime: '2026-12-06T10:05:12.345Z', observedAt: '2026-12-06T11:00:00.000Z' }), '2026-12-06T10:05:12.345Z');
});

// --------------------------------------------------------------------------- Medium-4: reqhist bounds

function notionStub(rowsRef, { hasMore = false, warnings = [] } = {}) {
  return {
    fetchNotionRequirementsWithMeta: async () => ({ requirements: rowsRef.rows.map((r) => ({ ...r })), hasMore, warnings: [...warnings, ...(hasMore ? ['more rows'] : [])] }),
    fetchNotionRequirements: async () => {
      throw new Error('not used');
    },
  };
}
const notionReq = (id, price = 1) => ({ id, source: 'notion', title: id, status: 'active', pack: 'core', fields: { p: price }, acceptance: [], version: 1, lastEditedTime: '2026-12-01T00:00:00.000Z' });

/** KVS that records operation order and the max number of concurrent calls. */
function tracingKvs() {
  const base = createMemoryKvs();
  const ops = [];
  let inFlight = 0;
  const stat = { max: 0 };
  const wrap = (name, fn) => async (k, v) => {
    ops.push([name, k]);
    inFlight++;
    stat.max = Math.max(stat.max, inFlight);
    await sleep(1);
    try {
      return await fn(k, v);
    } finally {
      inFlight--;
    }
  };
  return { ...base, ops, stat, get: wrap('get', base.get), set: wrap('set', base.set), delete: wrap('delete', base.delete) };
}

test('Medium-4 reqhist: bounded concurrency, index written before values, cap with warning, pruning', async () => {
  const kvs = tracingKvs();
  const rowsRef = { rows: Array.from({ length: 40 }, (_, i) => notionReq(`REQ-A${i}`)) };
  const mk = () => createService({ kvs, jira: createFakeJira(makeClock()), notion: notionStub(rowsRef), clock: makeClock(), env: { NOTION_TOKEN: TOKEN } });
  await mk().saveConfig({ projectKey: 'DL', notionDatabaseId: DB_ID, packs: ['campaign'] });
  kvs.ops.length = 0;
  kvs.stat.max = 0;
  await mk().runScan({ projectKey: 'DL' });
  assert.ok(kvs.stat.max <= 12, `KVS concurrency bounded: ${kvs.stat.max}`);
  const idxWrite = kvs.ops.findIndex((o) => o[0] === 'set' && o[1] === 'reqhistindex:DL');
  const firstHist = kvs.ops.findIndex((o) => o[0] === 'set' && o[1].startsWith('reqhist:DL:'));
  assert.ok(idxWrite >= 0 && idxWrite < firstHist, 'reqhistindex written before any reqhist value');
  const idx = await kvs.get('reqhistindex:DL');
  assert.equal(Object.keys(idx.seen).length, 40);

  // REQ-A0 disappears from Notion: pruned (value + index entry) once unseen for more than 20 scans.
  rowsRef.rows = rowsRef.rows.slice(1);
  for (let i = 0; i < 20; i++) await mk().runScan({ projectKey: 'DL' });
  assert.ok(kvs.map.has('reqhist:DL:REQ-A0'), 'kept while recent');
  await mk().runScan({ projectKey: 'DL' });
  assert.equal(kvs.map.has('reqhist:DL:REQ-A0'), false, 'pruned');
  assert.equal('REQ-A0' in (await kvs.get('reqhistindex:DL')).seen, false);
  // Every reqhist key is reachable from the index (nothing orphaned for clearProjectData).
  const indexed = new Set(Object.keys((await kvs.get('reqhistindex:DL')).seen));
  for (const k of kvs.map.keys()) if (k.startsWith('reqhist:DL:')) assert.ok(indexed.has(k.slice('reqhist:DL:'.length)), k);
});

test('Medium-4 reqhist: more than MAX_TRACKED_REQS rows → only the cap is tracked, warning marks sources incomplete', async () => {
  const kvs = createMemoryKvs();
  const rowsRef = { rows: Array.from({ length: MAX_TRACKED_REQS + 3 }, (_, i) => notionReq(`REQ-B${i}`)) };
  const svc = createService({ kvs, jira: createFakeJira(makeClock()), notion: notionStub(rowsRef), clock: makeClock(), env: { NOTION_TOKEN: TOKEN } });
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: DB_ID, packs: ['campaign'] });
  const ov = await svc.runScan({ projectKey: 'DL' });
  assert.ok(ov.warnings.some((w) => /tracked for the first 500/.test(w)), ov.warnings.join('|'));
  assert.equal([...kvs.map.keys()].filter((k) => k.startsWith('reqhist:DL:')).length, MAX_TRACKED_REQS);
  assert.equal((await kvs.get('reqcache:DL')).requirements.length, MAX_TRACKED_REQS + 3, 'untracked rows are still requirements');
});

test('Medium-4 fitReqCache shrinks embedded history under the KVS value limit', () => {
  const big = 'z'.repeat(2000);
  const reqs = Array.from({ length: 30 }, (_, i) => ({ id: `REQ-${i}`, fields: { a: 1 }, history: Array.from({ length: 5 }, (_, v) => ({ version: v + 1, fields: { big } })) }));
  const out = fitReqCache({ at: 'x', requirements: reqs, warnings: [] });
  assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 180 * 1024);
  assert.ok(out.requirements.every((r) => r.history.length <= 2));
  const small = { at: 'x', requirements: [{ id: 'REQ-1', history: [{}, {}, {}] }], warnings: [] };
  assert.equal(fitReqCache(small), small, 'small caches are untouched');
});

// ------------------------------------------------------------------------- Medium-5: hasMore/warnings

test('Medium-5 Notion truncation (hasMore / data-source warnings) makes the scan source-incomplete', async () => {
  const { jira } = setup();
  const kvs = createMemoryKvs();
  const rowsRef = { rows: [notionReq('REQ-C1')] };
  const svc = createService({ kvs, jira, notion: notionStub(rowsRef, { hasMore: true }), clock: makeClock(), env: { NOTION_TOKEN: TOKEN } });
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: DB_ID, packs: ['campaign'] });
  // An issue linked to a requirement that lives beyond the truncation point: must NOT be DANGLING_LINK.
  const key = await jira.createIssue({ projectKey: 'DL', summary: 'x' });
  jira.issues.get(key).requirementId = 'REQ-C999';
  const ov = await svc.runScan({ projectKey: 'DL' });
  assert.ok(ov.warnings.some((w) => /Notion database: more rows/.test(w)));
  assert.ok(!ov.findings.some((f) => f.ruleId === 'DANGLING_LINK'));

  // Real adapter: has_more on the last allowed page becomes a warning.
  const fetchImpl = async (url) => {
    const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
    if (url.includes('/databases/')) return json({ title: [], data_sources: [{ id: DB_ID }] });
    return json({ results: [], has_more: true, next_cursor: 'c' });
  };
  const m = await notionReal.fetchNotionRequirementsWithMeta(DB_ID, { token: TOKEN, fetchImpl, maxPages: 2 });
  assert.equal(m.hasMore, true);
  assert.match(m.warnings[0], /more rows than Drift Ledger reads/);
});

// ----------------------------------------------------------------------------------------------- Lows

test('Low: notionAuth.save rolls the secret back if the metadata write fails; token charset allows _ and -', async () => {
  const kvs = createMemoryKvs();
  const store = createStore(kvs);
  store.setNotionMeta = async () => {
    throw new Error('KVS down');
  };
  const auth = createNotionAuth(store, { env: {} });
  await assert.rejects(() => auth.save(TOKEN), /KVS down/);
  assert.equal(kvs.secrets.size, 0, 'secret rolled back');
  assert.equal(await auth.resolveToken(), null);
  assert.equal(assertTokenFormat('ntn_abc_DEF-123456789012345678'), 'ntn_abc_DEF-123456789012345678');
  assert.throws(() => assertTokenFormat('ntn_abc def 123456789012345678'), /Invalid Notion token format/);
});

test('Low: loadDemo dry run returns the backend score with the preview', async () => {
  const { svc } = setup();
  const r = await svc.loadDemo({ projectKey: 'DL', phase: 2, dryRun: true });
  assert.equal(typeof r.findingsPreview.score.value, 'number');
  assert.ok(r.findingsPreview.score.label);
});
