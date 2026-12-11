/**
 * Drift Ledger tests — upgrade round "win": Notion secret token, admin check, Notion version history and
 * evidence URLs, score/trend math, resetDemo safety, loadDemo idempotency. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createService, AdminRequiredError, redact } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');
const { buildHandlers } = require('../src/resolvers');
const { setTimingSink } = require('../src/timing');
const notionReal = require('../src/adapters/notion');
const { createJiraClient } = require('../src/adapters/jira');
const { assertTokenFormat } = require('../src/notionAuth');
const { scoreFindings, scoreValue, trend } = require('../src/engine/health');
const { observeVersion, withObservedVersion, contentHash, MAX_VERSIONS } = require('../src/engine/history');
const { applyScan, acknowledge } = require('../src/engine/ledger');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');

const TOKEN = 'ntn_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';
const DB_ID = '0123456789abcdef0123456789abcdef';
const DS_ID = 'fedcba98-7654-3210-fedc-ba9876543210';
const PAGE_ID = '1a2b3c4d-0000-4000-8000-00000000c001';
const PAGE_URL = 'https://www.notion.so/1a2b3c4d00004000800000000000c001';

// ---------------------------------------------------------------------------------------------- helpers

function notionRow(state) {
  return {
    object: 'page',
    id: PAGE_ID,
    last_edited_time: state.at,
    last_edited_by: { object: 'user', id: 'user-mei' },
    properties: {
      'REQ-ID': { type: 'title', title: [{ plain_text: 'REQ-N01' }] },
      Title: { type: 'rich_text', rich_text: [{ plain_text: '12.12 serum launch brief' }] },
      Pack: { type: 'select', select: { name: 'campaign' } },
      Version: { type: 'number', number: 1 },
      Status: { type: 'select', select: { name: state.status || 'Active' } },
      offerPrice: { type: 'number', number: state.offerPrice },
      discountPct: { type: 'number', number: 20 },
      Acceptance: { type: 'rich_text', rich_text: [{ plain_text: 'Banner shows the offer price' }] },
    },
  };
}

/** Fake Notion HTTP API (2025-09-03): database → data source → query. Records every call. */
function fakeNotionFetch(state, { failWith } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (failWith) throw failWith;
    const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
    if (init.headers.Authorization !== `Bearer ${state.token || TOKEN}`) return json({ object: 'error' }, 401);
    if (url === `https://api.notion.com/v1/databases/${DB_ID}` && init.method === 'GET') {
      return json({ object: 'database', id: DB_ID, title: [{ plain_text: 'Drift Ledger demo requirements' }], data_sources: [{ id: DS_ID, name: 'Requirements' }] });
    }
    if (url === `https://api.notion.com/v1/data_sources/${DS_ID.replace(/-/g, '')}/query` && init.method === 'POST') {
      return json({ object: 'list', results: [notionRow(state)], has_more: false, next_cursor: null });
    }
    return json({ object: 'error' }, 404);
  };
  return { calls, fetchImpl };
}

function notionAdapterWith(fetchImpl) {
  return {
    ...notionReal,
    fetchNotionRequirements: (db, o) => notionReal.fetchNotionRequirements(db, { ...o, fetchImpl }),
    fetchNotionRequirementsWithMeta: (db, o) => notionReal.fetchNotionRequirementsWithMeta(db, { ...o, fetchImpl }),
    testNotionConnection: (db, o) => notionReal.testNotionConnection(db, { ...o, fetchImpl }),
  };
}

function setup({ admin = true, env = {}, notionState, cannotDelete } = {}) {
  const clock = makeClock();
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock, { admin, cannotDelete });
  const state = notionState || { offerPrice: 1280, at: '2026-11-10T02:00:00.000Z' };
  const nf = fakeNotionFetch(state);
  const factory = () => createService({ kvs, jira, confluence: { fetchRequirementsFromPage: async () => [] }, notion: notionAdapterWith(nf.fetchImpl), clock, env });
  return { clock, kvs, jira, state, nf, factory, svc: factory() };
}

/** Capture timing-sink lines and console output during fn. */
async function captureLogs(fn) {
  const lines = [];
  setTimingSink((l) => lines.push(l));
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map(String).join(' '));
  try {
    await fn();
  } finally {
    Object.assign(console, orig);
    setTimingSink(null);
  }
  return lines.join('\n');
}

// --------------------------------------------------------------------------------- secret handling

test('token format validation never echoes the token', () => {
  assert.equal(assertTokenFormat(TOKEN), TOKEN);
  assert.equal(assertTokenFormat('secret_' + 'x'.repeat(30)), 'secret_' + 'x'.repeat(30));
  for (const bad of ['ntn_short', 'bearer_' + 'a'.repeat(30), 'ntn_' + 'a'.repeat(30) + '!', 'ntn_' + 'a'.repeat(220), 42, null]) {
    assert.throws(
      () => assertTokenFormat(bad),
      (e) => /Invalid Notion token format|required/.test(e.message) && !String(e.message).includes(String(bad)),
    );
  }
});

test('saveNotionToken stores the token only as a secret and never returns or logs it', async () => {
  const { kvs, factory } = setup();
  const h = buildHandlers(factory);
  const ctx = { accountId: 'acc-admin' };
  let saved;
  let settings;
  const logs = await captureLogs(async () => {
    saved = await h.saveNotionToken({ payload: { token: TOKEN }, context: ctx });
    settings = await h.getAdminSettings({ payload: {}, context: ctx });
    await assert.rejects(() => h.saveNotionToken({ payload: { token: TOKEN + '$' }, context: ctx }), (e) => !e.message.includes(TOKEN));
  });
  assert.deepEqual(Object.keys(saved).sort(), ['notion', 'ok']);
  assert.equal(saved.notion.last4, TOKEN.slice(-4));
  assert.equal(saved.notion.configured, true);
  assert.deepEqual(settings.notion, { configured: true, last4: TOKEN.slice(-4), savedAt: saved.notion.savedAt, savedBy: 'acc-admin', source: 'secret' });
  assert.deepEqual(settings.defaults, { notionDatabaseId: null, allowedProjects: [] });
  for (const out of [saved, settings]) assert.ok(!JSON.stringify(out).includes(TOKEN), 'token never returned');
  assert.ok(!logs.includes(TOKEN), 'token never logged');
  assert.ok(logs.includes('saveNotionToken'), 'timing line still emitted');
  // Encrypted secret store only; no plain KVS value contains it.
  assert.equal(kvs.secrets.get('notion:token'), TOKEN);
  for (const [k, v] of kvs.map) assert.ok(!JSON.stringify(v).includes(TOKEN), `plain key ${k} must not hold the token`);
});

test('clearNotionToken removes secret + metadata; env NOTION_TOKEN is the fallback', async () => {
  const { kvs, svc } = setup({ env: { NOTION_TOKEN: 'secret_' + 'e'.repeat(28) + 'wxyz' } });
  await svc.saveNotionToken({ token: TOKEN }, { by: 'a' });
  assert.equal((await svc.getAdminSettings()).notion.source, 'secret');
  assert.deepEqual(await svc.clearNotionToken(), { ok: true });
  assert.equal(kvs.secrets.has('notion:token'), false);
  assert.equal(kvs.map.has('notionmeta'), false);
  const st = (await svc.getAdminSettings()).notion;
  assert.equal(st.source, 'env');
  assert.equal(st.last4, 'wxyz');
  const none = setup().svc;
  assert.deepEqual((await none.getAdminSettings()).notion, { configured: false, last4: null, savedAt: null, savedBy: null, source: null });
});

test('Notion calls carry the token only in the Authorization header; failures are redacted', async () => {
  const { svc, nf, kvs } = setup();
  await svc.saveNotionToken({ token: TOKEN });
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: DB_ID, packs: ['campaign'] });
  await svc.runScan({ projectKey: 'DL' });
  assert.ok(nf.calls.length >= 2);
  for (const c of nf.calls) {
    assert.ok(!c.url.includes(TOKEN));
    assert.ok(!(c.init.body || '').includes(TOKEN));
    assert.equal(c.init.headers['Notion-Version'], '2025-09-03');
  }
  // A transport error that (hypothetically) contains the token is redacted before it reaches KVS / UI.
  const leaky = fakeNotionFetch({ offerPrice: 1 }, { failWith: new Error(`connect failed for Bearer ${TOKEN}`) });
  const svc2 = createService({ kvs, jira: createFakeJira(makeClock()), confluence: { fetchRequirementsFromPage: async () => [] }, notion: notionAdapterWith(leaky.fetchImpl), env: {} });
  const ov = await svc2.runScan({ projectKey: 'DL' });
  assert.equal(ov.warnings.length, 1);
  assert.ok(!ov.warnings[0].includes(TOKEN));
  assert.ok(!JSON.stringify(await kvs.get('reqcache:DL')).includes(TOKEN));
  assert.equal(redact(`x ${TOKEN} y`, TOKEN), 'x *** y');
});

// ------------------------------------------------------------------------------------ admin check

test('admin resolvers require Jira ADMINISTER before any read or write', async () => {
  const { svc, kvs, jira } = setup({ admin: false });
  await assert.rejects(() => svc.getAdminSettings(), AdminRequiredError);
  await assert.rejects(() => svc.saveNotionToken({ token: TOKEN }), AdminRequiredError);
  await assert.rejects(() => svc.clearNotionToken(), AdminRequiredError);
  await assert.rejects(() => svc.testNotionConnection({ databaseId: DB_ID }), AdminRequiredError);
  assert.equal(kvs.secrets.size, 0);
  assert.equal(kvs.map.size, 0);
  assert.ok(jira.calls.every((c) => c[0] === 'admin'));
});

test('jira.isJiraAdmin reads mypermissions?permissions=ADMINISTER as the user; failures mean "no"', async () => {
  const make = (reply) => {
    const seen = [];
    const forge = () => ({
      api: { asUser: () => ({ requestJira: async (r, init) => (seen.push([r, init.method]), reply()) }) },
      route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), ''),
    });
    return { client: createJiraClient({ forge }), seen };
  };
  const ok = (body) => () => ({ ok: true, status: 200, json: async () => body });
  let m = make(ok({ permissions: { ADMINISTER: { key: 'ADMINISTER', havePermission: true } } }));
  assert.equal(await m.client.isJiraAdmin(), true);
  assert.deepEqual(m.seen, [['/rest/api/3/mypermissions?permissions=ADMINISTER', 'GET']]);
  m = make(ok({ permissions: { ADMINISTER: { havePermission: false } } }));
  assert.equal(await m.client.isJiraAdmin(), false);
  m = make(ok({}));
  assert.equal(await m.client.isJiraAdmin(), false);
  m = make(() => ({ ok: false, status: 403, json: async () => ({}) }));
  assert.equal(await m.client.isJiraAdmin(), false);
  m = make(() => {
    throw new Error('network');
  });
  assert.equal(await m.client.isJiraAdmin(), false);
});

test('testNotionConnection: read-only, page_size <= 10, stores the default database id', async () => {
  const { svc, nf, kvs } = setup();
  const noToken = await svc.testNotionConnection({ databaseId: DB_ID });
  assert.equal(noToken.ok, false);
  await svc.saveNotionToken({ token: TOKEN });
  const r = await svc.testNotionConnection({ databaseId: DB_ID });
  assert.deepEqual(
    { ok: r.ok, title: r.databaseTitle, rows: r.rowCount, ids: r.sampleRequirementIds },
    { ok: true, title: 'Drift Ledger demo requirements', rows: 1, ids: ['REQ-N01'] },
  );
  const query = nf.calls.find((c) => c.init.method === 'POST');
  assert.ok(JSON.parse(query.init.body).page_size <= 10);
  assert.ok(nf.calls.every((c) => ['GET', 'POST'].includes(c.init.method) && !/pages|blocks/.test(c.url)), 'no write endpoints');
  assert.deepEqual(await kvs.get('admindefaults'), { notionDatabaseId: DB_ID });
  assert.equal((await svc.getAdminSettings()).defaults.notionDatabaseId, DB_ID);
  await assert.rejects(() => svc.testNotionConnection({ databaseId: 'nope' }), /Invalid Notion database id/);
  const bad = await setup().svc;
  await bad.saveNotionToken({ token: 'ntn_' + 'Z'.repeat(30) });
  const unauthorized = await bad.testNotionConnection({ databaseId: DB_ID });
  assert.equal(unauthorized.ok, false);
  assert.match(unauthorized.error, /HTTP 401/);
});

test('notion client: 2025-09-03 database → data source query, pagination, data-source id fallback', async () => {
  const calls = [];
  const pages = [
    { results: [{ object: 'page', id: PAGE_ID, properties: {} }], has_more: true, next_cursor: 'c2' },
    { results: [{ object: 'page', id: PAGE_ID, properties: {} }], has_more: false, next_cursor: null },
  ];
  const fetchImpl = async (url, init) => {
    calls.push([init.method, url, init.body ? JSON.parse(init.body) : null]);
    if (url.includes('/databases/')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => pages.shift() };
  };
  const c = notionReal.createNotionClient({ token: TOKEN, fetchImpl });
  const r = await c.fetchRows(DS_ID);
  assert.equal(r.rows.length, 2);
  assert.equal(r.title, null);
  assert.deepEqual(calls, [
    ['GET', `https://api.notion.com/v1/databases/${DS_ID.replace(/-/g, '')}`, null],
    ['POST', `https://api.notion.com/v1/data_sources/${DS_ID.replace(/-/g, '')}/query`, { page_size: 100 }],
    ['POST', `https://api.notion.com/v1/data_sources/${DS_ID.replace(/-/g, '')}/query`, { page_size: 100, start_cursor: 'c2' }],
  ]);
  assert.throws(() => notionReal.createNotionClient({}), /not configured/);
  assert.equal(notionReal.pageUrl(PAGE_ID), PAGE_URL);
  assert.equal(notionReal.pageUrl('../evil'), null);
});

// ------------------------------------------------------------------- Notion version history + evidence

test('observeVersion: same content keeps the version, changes append, history capped at 50', () => {
  const base = { id: 'REQ-N01', fields: { offerPrice: 1280, skuList: ['A', 'B'] }, acceptance: ['x'], status: 'active', lastEditedTime: 't1', lastEditedBy: 'u1' };
  const o = observeVersion(null, base, 'o1');
  assert.equal(o.changed, true);
  assert.equal(o.version.version, 1);
  const same = observeVersion(o.history, { ...base, fields: { skuList: ['B', 'A'], offerPrice: 1280 }, lastEditedTime: 't2' }, 'o2');
  assert.equal(same.changed, false, 'cosmetic order change is not a new version');
  assert.equal(contentHash({ ...base, status: 'Deprecated' }) === contentHash(base), false, 'status is part of the hash');
  let h = o.history;
  for (let i = 0; i < 60; i++) h = observeVersion(h, { ...base, fields: { offerPrice: 2000 + i } }, `o${i}`).history;
  assert.equal(h.versions.length, MAX_VERSIONS);
  assert.equal(h.versions.at(-1).version, 61);
  const req = withObservedVersion({ ...base, version: 7, updatedAt: 'x' }, o.history);
  assert.equal(req.version, 1, 'Notion "Version" column is replaced by our observed version');
  assert.equal(req.updatedAt, 't1');
  assert.deepEqual(req.history, [{ version: 1, at: 't1', by: 'u1', fields: base.fields }]);
});

test('Notion scans record observed versions; drift evidence carries the Notion page URL', async () => {
  const { svc, jira, kvs, state, clock } = setup();
  await svc.saveNotionToken({ token: TOKEN });
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: DB_ID, packs: ['campaign'] });
  let ov = await svc.runScan({ projectKey: 'DL' });
  const hist1 = await kvs.get('reqhist:DL:REQ-N01');
  assert.equal(hist1.versions.length, 1);
  assert.equal(hist1.versions[0].lastEditedTime, '2026-11-10T02:00:00.000Z');
  assert.deepEqual(await kvs.get('reqhistindex:DL'), { v: 2, scan: 1, seen: { 'REQ-N01': 1 } }, 'index written with scan counter');
  assert.ok(ov.findings.some((f) => f.ruleId === 'UNCOVERED_REQUIREMENT' && f.evidence[0].url === PAGE_URL));

  const key = await jira.createIssue({ projectKey: 'DL', summary: 'Hero banner', labels: ['creative'] });
  const linked = await svc.linkRequirement({ issueKey: key, requirementId: 'REQ-N01' }, { by: 'acc' });
  assert.equal(linked.observedVersion, 1);
  assert.equal(jira.issues.get(key).snapshot.requirementVersion, 1);
  await jira.transitionToCategory(key, 'done');

  // Unchanged row → same version, no new history write.
  await svc.runScan({ projectKey: 'DL' });
  assert.equal((await kvs.get('reqhist:DL:REQ-N01')).versions.length, 1);

  // Edit the price in Notion after the item was done.
  state.offerPrice = 1200;
  state.at = clock();
  ov = await svc.runScan({ projectKey: 'DL' });
  const hist2 = await kvs.get('reqhist:DL:REQ-N01');
  assert.deepEqual(hist2.versions.map((v) => v.version), [1, 2]);
  const r1 = ov.findings.find((f) => f.ruleId === 'REQ_CHANGED_AFTER_START');
  const r2 = ov.findings.find((f) => f.ruleId === 'KEY_FIELD_MISMATCH');
  assert.ok(r1 && r2);
  const ev = r2.evidence[0];
  assert.deepEqual(
    { field: ev.field, expected: ev.expected, actual: ev.actual, changedAt: ev.changedAt, changedBy: ev.changedBy, source: ev.source, url: ev.url },
    // state.at is minute-aligned (like Notion's rounded last_edited_time), so the effective edit time is the
    // latest instant of that minute that is not after our observation.
    { field: 'offerPrice', expected: 1200, actual: 1280, changedAt: new Date(Date.parse(state.at) + 59999).toISOString(), changedBy: 'user-mei', source: 'notion', url: PAGE_URL },
  );
  assert.equal(r1.evidence[0].url, PAGE_URL);
  assert.equal(r1.evidence[1].url, undefined, 'Jira evidence gets no Notion link');

  const trace = await svc.getIssueTrace({ issueKey: key });
  assert.equal(trace.requirement.version, 2);
  assert.equal(trace.requirement.url, PAGE_URL);
  assert.equal(trace.versionsBehind, 1);
});

test('read-only paths compute Notion versions without writing history', async () => {
  const { svc, kvs } = setup();
  await svc.saveNotionToken({ token: TOKEN });
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: DB_ID, packs: ['campaign'] });
  const listed = await svc.listDrift({ projectKey: 'DL' });
  assert.equal(listed.preview, true);
  assert.equal(await kvs.get('reqhist:DL:REQ-N01'), undefined);
  assert.equal(await kvs.get('reqcache:DL'), undefined);
});

test('Notion configured without a token → warning, no Notion call', async () => {
  const { svc, nf } = setup();
  await svc.saveConfig({ projectKey: 'DL', notionDatabaseId: DB_ID });
  const ov = await svc.runScan({ projectKey: 'DL' });
  assert.match(ov.warnings[0], /no Notion token/);
  assert.equal(nf.calls.length, 0);
  assert.equal(ov.onboarding.notionConfigured, false);
  assert.equal(ov.onboarding.sourcesConfigured, true);
});

// ----------------------------------------------------------------------------------- score / trend

test('scoreFindings: diminishing-returns weights 4/1.5/0.5, acknowledged half, caps 79/94, labels', () => {
  const f = (severity, status = 'open') => ({ severity, status });
  const many = (n, sev, status) => Array.from({ length: n }, () => f(sev, status));
  assert.equal(scoreFindings([]).value, 100);
  assert.equal(scoreFindings([]).label, 'Healthy');
  // 1 high: raw round(100·e^-0.04) = 96, capped at 79 → never Healthy
  assert.equal(scoreValue(4), 96);
  assert.equal(scoreFindings([f('high')]).value, 79);
  assert.equal(scoreFindings([f('high')]).label, 'Watch');
  assert.equal(scoreFindings([f('high'), f('medium'), f('medium')]).value, 79, '1H+2M: raw 93, capped 79');
  assert.equal(scoreFindings(many(5, 'medium')).value, 93, '5M: W=7.5 → 92.8 → 93 (under the 94 cap)');
  assert.equal(scoreFindings([f('medium')]).value, 94, '1M: raw 99, capped 94');
  assert.equal(scoreFindings([f('low')]).value, 99, '1L: W=0.5 → raw 100, capped at 99 so only zero open drift reads 100');
  assert.equal(scoreValue(100), 37, 'W = 100 → 36.8 → 37');
  // Live dev-site state: 26 high + 26 medium + 1 low → W = 104 + 39 + 0.5 = 143.5 → 23.8 → 24
  const live = [...many(26, 'high'), ...many(26, 'medium'), f('low')];
  assert.equal(scoreFindings(live).value, 24);
  assert.equal(scoreFindings(live).label, 'At risk');
  // Acknowledged: half weight and does not trigger the caps
  assert.equal(scoreFindings([f('high', 'acknowledged')]).value, 98, 'W=2 → 98, no cap');
  assert.equal(scoreFindings([f('high', 'acknowledged'), f('medium')]).value, 94, 'W=3.5 → 97, medium cap 94');
  assert.equal(scoreFindings([f('high', 'resolved')]).value, 100);
  // Diminishing returns: monotonic, never negative, each extra high costs less
  let prev = 101;
  let prevDrop = Infinity;
  for (let n = 1; n <= 200; n++) {
    const raw = scoreValue(4 * n);
    assert.ok(raw <= prev && raw >= 0);
    if (n > 30) assert.ok(prev - raw <= prevDrop + 1);
    prevDrop = prev - raw;
    prev = raw;
  }
  assert.equal(scoreFindings(many(25, 'high')).value, 37);
  assert.equal(scoreFindings(many(25, 'high')).label, 'At risk');
  assert.match(scoreFindings([]).formula, /High-risk drift.*79 or below.*94 or below.*99 or below.*half.*Healthy >= 80/);
});

test('trend: last two SCAN entries → opened/resolved counts and score delta', () => {
  const F = (id, severity) => ({ id, severity, ruleId: 'R', title: id, evidence: [] });
  assert.deepEqual(trend([]), { previousScanAt: null, openedSinceLast: 0, resolvedSinceLast: 0, updatedSinceLast: 0, scoreDelta: null });
  let entries = applyScan([], [F('a', 'high'), F('b', 'low')], { now: 't1' });
  assert.deepEqual(trend(entries), { previousScanAt: null, openedSinceLast: 2, resolvedSinceLast: 0, updatedSinceLast: 0, scoreDelta: null });
  entries = [...entries, ...acknowledge(entries, 'a', { now: 't1b' })];
  entries = [...entries, ...applyScan(entries, [F('a', 'high'), F('c', 'medium')], { now: 't2' })];
  // scan 1: a high open (4) + b low (0.5) → 96, high cap → 79; scan 2 (ack in between): a ack (2) + c medium (1.5) → 97, medium cap → 94
  assert.deepEqual(trend(entries), { previousScanAt: 't1', openedSinceLast: 1, resolvedSinceLast: 1, updatedSinceLast: 0, scoreDelta: 15 });
  entries = [...entries, ...applyScan(entries, [], { now: 't3' })];
  assert.deepEqual(trend(entries), { previousScanAt: 't2', openedSinceLast: 0, resolvedSinceLast: 2, updatedSinceLast: 0, scoreDelta: 6 });
});

test('getOverview exposes score, trend and onboarding', async () => {
  const { svc } = setup();
  let ov = await svc.getOverview({ projectKey: 'DL' });
  assert.deepEqual(ov.score.value, 100);
  assert.deepEqual(ov.trend, { previousScanAt: null, openedSinceLast: 0, resolvedSinceLast: 0, updatedSinceLast: 0, scoreDelta: null });
  assert.deepEqual(ov.onboarding, { demoLoaded: false, hasScan: false, sourcesConfigured: false, notionConfigured: false });
  await svc.loadDemo({ projectKey: 'DL', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  await svc.loadDemo({ projectKey: 'DL', phase: 2, dryRun: false, confirm: 'CONFIRM' });
  ov = await svc.getOverview({ projectKey: 'DL' });
  assert.equal(ov.onboarding.demoLoaded, true);
  assert.equal(ov.onboarding.hasScan, true);
  assert.equal(ov.score.value, scoreFindings(ov.findings).value);
  assert.ok(ov.score.value < 50 && ov.score.label === 'At risk');
  assert.ok(ov.trend.previousScanAt && ov.trend.openedSinceLast > 0 && ov.trend.scoreDelta < 0);
});

// -------------------------------------------------------------------------------------- resetDemo

test('resetDemo requires confirm RESET and does nothing without it', async () => {
  const { svc, jira } = setup();
  await svc.loadDemo({ projectKey: 'DL', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  const before = jira.calls.length;
  for (const confirm of [undefined, 'reset', 'yes', true]) {
    await assert.rejects(() => svc.resetDemo({ projectKey: 'DL', confirm }), /Type RESET/);
  }
  assert.equal(jira.calls.length, before);
  assert.equal(jira.issues.size, 12);
});

test('resetDemo deletes only recorded issues that still carry the demo label, then clears project KVS', async () => {
  const { svc, jira, kvs } = setup();
  await svc.saveConfig({ projectKey: 'DL', packs: ['campaign', 'insurance'] });
  await svc.loadDemo({ projectKey: 'DL', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  await svc.loadDemo({ projectKey: 'DL', phase: 2, dryRun: false, confirm: 'CONFIRM' });
  await kvs.set('reqhist:DL:REQ-N01', { versions: [] });
  await kvs.set('reqhistindex:DL', ['REQ-N01']);
  await kvs.set('reqhist:OTHER:REQ-N01', { versions: [] });
  // Unrecorded issue with the demo label (e.g. created by hand) must survive; so must a fix task.
  const manual = await jira.createIssue({ projectKey: 'DL', summary: 'mine', labels: ['drift-ledger-demo'] });
  const fix = await jira.createIssue({ projectKey: 'DL', summary: 'fix', labels: ['drift-ledger-fix'] });
  // A recorded issue whose label was removed by a user is no longer ours.
  const demo = await kvs.get('demo:DL');
  const relabelled = demo.items['campaign-banner'];
  jira.issues.get(relabelled).labels = ['creative'];
  // A recorded issue already deleted by hand.
  const gone = demo.items['mold-qa'];
  jira.issues.delete(gone);

  const r = await svc.resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(r.ok, true);
  assert.equal(r.deleted.length, 10);
  assert.deepEqual(r.kept, [relabelled]);
  assert.deepEqual(r.missing, [gone]);
  assert.deepEqual([...jira.issues.keys()].sort(), [manual, fix, relabelled].sort());
  for (const k of ['demo:DL', 'ledger:DL', 'ledgermeta:DL', 'reqcache:DL', 'reqhist:DL:REQ-N01', 'reqhistindex:DL']) {
    assert.ok(r.kvsCleared.includes(k), k);
    assert.equal(kvs.map.has(k), false, k);
  }
  assert.ok(kvs.map.has('config:DL'), 'config is kept');
  assert.ok(kvs.map.has('reqhist:OTHER:REQ-N01'), 'other projects untouched');
  assert.ok(jira.calls.filter((c) => c[0] === 'delete').every((c) => c[1] !== manual && c[1] !== fix && c[1] !== relabelled));
  const ov = await svc.getOverview({ projectKey: 'DL' });
  assert.deepEqual(ov.onboarding, { demoLoaded: false, hasScan: false, sourcesConfigured: false, notionConfigured: false });
});

test('resetDemo keeps issues it may not delete recorded for a retry; denied project is refused', async () => {
  const { svc, jira, kvs } = setup({ cannotDelete: ['DL-1'] });
  await svc.loadDemo({ projectKey: 'DL', scenario: 'print-proof', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  const r = await svc.resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.deleted, ['DL-2']);
  assert.deepEqual(r.kept, ['DL-1']);
  assert.match(r.reasons['DL-1'], /permission/);
  assert.match(r.error, /Could not delete DL-1/);
  assert.deepEqual(Object.values((await kvs.get('demo:DL')).items), ['DL-1']);
  jira.deniedSet.add('XX');
  await assert.rejects(() => svc.resetDemo({ projectKey: 'XX', confirm: 'RESET' }), /permission to browse/);
});

// -------------------------------------------------------------------------------- loadDemo idempotency

test('loadDemo: phase 1 after phase 2 creates nothing; phase 2 again is a no-op', async () => {
  const { svc, jira, kvs } = setup();
  await svc.loadDemo({ projectKey: 'DL', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  const p2 = await svc.loadDemo({ projectKey: 'DL', phase: 2, dryRun: false, confirm: 'CONFIRM' });
  assert.equal(p2.noop, false);
  const ledgerAfterP2 = (await svc.store.readLedger('DL')).length;
  const demoAfterP2 = await kvs.get('demo:DL');

  const again = await svc.loadDemo({ projectKey: 'DL', phase: 2, dryRun: false, confirm: 'CONFIRM' });
  assert.equal(again.noop, true);
  assert.equal(again.created.length, 0);
  assert.equal((await svc.store.readLedger('DL')).length, ledgerAfterP2, 'no scan, no ledger write');
  assert.deepEqual(await kvs.get('demo:DL'), demoAfterP2, 'demo record unchanged');
  assert.deepEqual(again.findingsPreview.summary, p2.findingsPreview.summary);

  const back = await svc.loadDemo({ projectKey: 'DL', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  assert.equal(back.created.length, 0);
  assert.equal(back.noop, true, 'phases never go backwards');
  assert.equal(jira.issues.size, 12);
  assert.ok(Object.values((await kvs.get('demo:DL')).scenarios).every((s) => s.phase === 2));
});

test('loadDemo: an interrupted run is repaired on retry without duplicate issues', async () => {
  const { svc, jira } = setup();
  const realSetLink = jira.setLink;
  let failures = 1;
  jira.setLink = async (...a) => {
    if (failures-- > 0) throw new Error('Write link failed: HTTP 500');
    return realSetLink(...a);
  };
  await assert.rejects(() => svc.loadDemo({ projectKey: 'DL', phase: 1, dryRun: false, confirm: 'CONFIRM' }), /HTTP 500/);
  // Items run 4 at a time: the first failure stops new items, in-flight ones finish and are recorded.
  const createdFirst = jira.issues.size;
  assert.ok(createdFirst >= 1 && createdFirst <= 4, String(createdFirst));
  const recorded = Object.values((await svc.store.getDemo('DL')).items);
  assert.deepEqual(recorded.sort(), [...jira.issues.keys()].sort(), 'every created issue is recorded');
  const retry = await svc.loadDemo({ projectKey: 'DL', phase: 1, dryRun: false, confirm: 'CONFIRM' });
  assert.equal(jira.issues.size, 12);
  assert.equal(retry.created.length, 12 - createdFirst);
  assert.equal(jira.issues.get('DL-1').requirementId, 'REQ-C01', 'first issue linked on retry');
  assert.equal(retry.noop, false);
});

// ------------------------------------------------------------------------------ Notion seed ↔ parser

test('scripts/notion-seed.json rows parse into the expected requirements (property names match the parser)', () => {
  const seed = require('../scripts/notion-seed.json');
  const toProp = (type, v) => {
    if (type === 'title') return { type, title: [{ plain_text: String(v) }] };
    if (type === 'rich_text') return { type, rich_text: [{ plain_text: Array.isArray(v) ? v.join('\n') : String(v) }] };
    if (type === 'number') return { type, number: v };
    if (type === 'select') return { type, select: { name: v } };
    if (type === 'multi_select') return { type, multi_select: v.map((name) => ({ name })) };
    if (type === 'date') return { type, date: { start: v } };
    throw new Error(type);
  };
  const schema = seed.database.properties;
  const rows = seed.rows.map((r, i) => ({
    id: `00000000-0000-4000-8000-00000000000${i}`,
    properties: Object.fromEntries(Object.entries(schema).map(([name, def]) => {
      const type = Object.keys(def)[0];
      return [name, name in r ? toProp(type, r[name]) : { type, [type]: type === 'multi_select' || type === 'rich_text' ? [] : null }];
    })),
  }));
  const reqs = notionReal.parseNotionRows(rows);
  assert.deepEqual(reqs.map((r) => [r.id, r.pack, r.status]), [
    ['REQ-N01', 'campaign', 'active'],
    ['REQ-N02', 'campaign', 'active'],
    ['REQ-N03', 'mold-eco', 'active'],
    ['REQ-N04', 'print-proof', 'active'],
    ['REQ-N05', 'insurance', 'active'],
  ]);
  assert.deepEqual(reqs[0].fields, {
    offerPrice: 1280,
    discountPct: 20,
    launchDate: '2026-12-12',
    skuList: ['LS-SER-30', 'LS-SER-50'],
    channels: ['web', 'app', 'Messaging app'],
    claimCopy: 'Visibly brighter skin in 14 days',
  });
  assert.deepEqual(reqs[0].acceptance, seed.rows[0].Acceptance);
  assert.deepEqual(reqs[2].fields, { drawingRev: 'C', ecoNumber: 'ECO-0388', material: 'pre-hardened mold steel', tolerance: '±0.01 mm' });
  assert.equal(reqs[4].fields.termsVersion, '2026.1');
  assert.equal(reqs[4].fields.effectiveDate, '2026-01-01');
  for (const e of seed.driftEdits) for (const k of Object.keys(e.set)) assert.ok(k in schema, `${e['REQ-ID']}.${k} is a schema property`);
});
