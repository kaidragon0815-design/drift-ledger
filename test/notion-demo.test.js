/**
 * Drift Ledger tests — Notion live demo (createNotionDemoItems): plan, links + built-against version,
 * idempotency, resume, Reset demo scope, clean start and the documented drift edit. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('../src/service');
const { createMemoryKvs } = require('../src/storage');
const { buildHandlers } = require('../src/resolvers');
const notionReal = require('../src/adapters/notion');
const { hashAcceptance } = require('../src/engine/model');
const { buildNotionDemoPlan, NOTION_DEMO_PLAN } = require('../src/demo/notionDemo');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');
const seed = require('../scripts/notion-seed.json');

const TOKEN = 'ntn_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';
const DB_ID = '42ed941b6cd7815bbb80c8b92f4e3ef2';
const DS_ID = 'fedcba98-7654-3210-fedc-ba9876543210';
const pageId = (i) => `1a2b3c4d-0000-4000-8000-00000000c00${i}`;
const pageUrl = (i) => `https://www.notion.so/${pageId(i).replace(/-/g, '')}`;

// ------------------------------------------------------------------------------- fake Notion (seed rows)

function toProp(type, v) {
  if (type === 'title') return { type, title: [{ plain_text: String(v) }] };
  if (type === 'rich_text') return { type, rich_text: [{ plain_text: Array.isArray(v) ? v.join('\n') : String(v) }] };
  if (type === 'number') return { type, number: v };
  if (type === 'select') return { type, select: { name: v } };
  if (type === 'multi_select') return { type, multi_select: v.map((name) => ({ name })) };
  if (type === 'date') return { type, date: { start: v } };
  throw new Error(type);
}

/** Mutable Notion state: rows = seed rows (deep copy) each with `at` = last_edited_time. */
function notionState(only) {
  const rows = structuredClone(seed.rows)
    .filter((r) => !only || only.includes(r['REQ-ID']))
    .map((r) => ({ ...r, _at: '2026-11-10T02:00:00.000Z' }));
  return { rows };
}

function apiRow(r) {
  const schema = seed.database.properties;
  const i = Number(r['REQ-ID'].slice(-1));
  return {
    object: 'page',
    id: pageId(i),
    last_edited_time: r._at,
    last_edited_by: { object: 'user', id: 'user-mei' },
    properties: Object.fromEntries(
      Object.entries(schema).map(([name, def]) => {
        const type = Object.keys(def)[0];
        return [name, name in r ? toProp(type, r[name]) : { type, [type]: type === 'multi_select' || type === 'rich_text' ? [] : null }];
      }),
    ),
  };
}

function fakeNotion(state) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
    if (init.headers.Authorization !== `Bearer ${TOKEN}`) return json({ object: 'error' }, 401);
    if (url === `https://api.notion.com/v1/databases/${DB_ID}`) return json({ object: 'database', id: DB_ID, title: [{ plain_text: 'Demo' }], data_sources: [{ id: DS_ID }] });
    if (url === `https://api.notion.com/v1/data_sources/${DS_ID.replace(/-/g, '')}/query`) {
      return json({ object: 'list', results: state.rows.map(apiRow), has_more: false, next_cursor: null });
    }
    return json({ object: 'error' }, 404);
  };
  return {
    calls,
    adapter: {
      ...notionReal,
      fetchNotionRequirements: (db, o) => notionReal.fetchNotionRequirements(db, { ...o, fetchImpl }),
      fetchNotionRequirementsWithMeta: (db, o) => notionReal.fetchNotionRequirementsWithMeta(db, { ...o, fetchImpl }),
    },
  };
}

/** Apply the documented driftEdits of scripts/notion-seed.json to the fake Notion rows. */
function applyDriftEdits(state, at, ids) {
  for (const e of seed.driftEdits) {
    if (ids && !ids.includes(e['REQ-ID'])) continue;
    const row = state.rows.find((r) => r['REQ-ID'] === e['REQ-ID']);
    if (!row) continue;
    Object.assign(row, e.set);
    if (e.appendAcceptance) row.Acceptance = [...row.Acceptance, e.appendAcceptance];
    row._at = at;
  }
}

async function setup({ only, budget, nowMs } = {}) {
  const clock = makeClock('2026-12-06T00:00:00.000Z');
  const kvs = createMemoryKvs();
  const jira = createFakeJira(clock);
  const state = notionState(only);
  const nf = fakeNotion(state);
  const factory = () =>
    createService({
      kvs,
      jira,
      confluence: { fetchRequirementsFromPage: async () => [] },
      notion: nf.adapter,
      clock,
      env: { NOTION_TOKEN: TOKEN },
      ...(budget !== undefined ? { demoBudgetMs: budget } : {}),
      ...(nowMs ? { nowMs } : {}),
    });
  await factory().saveConfig({ projectKey: 'DL', notionDatabaseId: DB_ID });
  return { clock, kvs, jira, state, nf, factory };
}

const real = (svc, extra = {}) => svc.createNotionDemoItems({ projectKey: 'DL', dryRun: false, confirm: 'CONFIRM', ...extra }, { by: 'acc-1' });
const linkedFindings = (ov, keys) => ov.findings.filter((f) => keys.includes(f.workItemKey));

// ------------------------------------------------------------------------------------------- tests

test('dry run returns the plan without any write; real run needs CONFIRM', async () => {
  const { factory, kvs, jira } = await setup();
  const svc = factory();
  const kvsBefore = JSON.stringify([...kvs.map]);
  const dry = await svc.createNotionDemoItems({ projectKey: 'DL' });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.created, []);
  assert.deepEqual(
    dry.plan.map((p) => [p.requirementId, p.summary, p.status, p.action, p.builtAgainstVersion]),
    [
      ['REQ-N01', 'Design hero banner for the 12.12 serum launch', 'Done', 'create', 1],
      ['REQ-N01', 'Write product page copy for the 12.12 serum launch', 'In Progress', 'create', 1],
      ['REQ-N02', 'Produce free-sample sachet artwork', 'In Progress', 'create', 1],
      ['REQ-N03', 'CNC machining KM-HC-220 housing cavity', 'In Progress', 'create', 1],
      ['REQ-N04', 'Plate making for gift box IP-GB-08', 'Done', 'create', 1],
      ['REQ-N05', 'Prepare SME property quote document', 'Done', 'create', 1],
    ],
  );
  assert.equal(dry.plan[0].url, pageUrl(1));
  assert.ok(dry.plan.every((p) => p.labels.includes('drift-ledger-demo') && p.labels.includes('drift-ledger-notion')));
  assert.equal(JSON.stringify([...kvs.map]), kvsBefore, 'dry run writes nothing (no reqhist either)');
  assert.equal(jira.calls.filter((c) => c[0] === 'create').length, 0);
  for (const confirm of [undefined, 'confirm', 'CONFIRM ', 'RESET']) {
    await assert.rejects(() => svc.createNotionDemoItems({ projectKey: 'DL', dryRun: false, confirm }), /Type CONFIRM/);
  }
  assert.equal(jira.issues.size, 0);
});

test('real run: items linked to Notion with the observed version, labels, reqhist persisted, scan run, zero findings', async () => {
  const { factory, kvs, jira } = await setup();
  const r = await real(factory());
  assert.equal(r.ok, true);
  assert.equal(r.partial, false);
  assert.equal(r.noop, false);
  assert.equal(r.created.length, 6);
  assert.deepEqual(r.warnings, []);
  // reqhist recorded exactly like a scan (v1 for every row)
  for (const id of ['REQ-N01', 'REQ-N02', 'REQ-N03', 'REQ-N04', 'REQ-N05']) {
    assert.deepEqual((await kvs.get(`reqhist:DL:${id}`)).versions.map((v) => v.version), [1]);
  }
  const issues = r.created.map((k) => jira.issues.get(k));
  const banner = issues[0];
  assert.match(banner.summary, /banner/);
  assert.deepEqual(banner.labels, ['drift-ledger-demo', 'drift-ledger-notion', 'creative']);
  assert.equal(banner.statusCategory, 'done');
  assert.equal(banner.requirementId, 'REQ-N01');
  assert.equal(banner.snapshot.requirementVersion, 1, 'built against observed v1');
  assert.equal(banner.snapshot.fields.offerPrice, 1280);
  assert.equal(banner.snapshot.acceptanceHash, hashAcceptance(seed.rows[0].Acceptance));
  assert.deepEqual(issues.map((w) => [w.requirementId, w.statusCategory]), [
    ['REQ-N01', 'done'],
    ['REQ-N01', 'indeterminate'],
    ['REQ-N02', 'indeterminate'],
    ['REQ-N03', 'indeterminate'],
    ['REQ-N04', 'done'],
    ['REQ-N05', 'done'],
  ]);
  // Insurance quote: due date on/after effectiveDate (a due date BEFORE it would fire TERMS_NOT_EFFECTIVE "premature")
  assert.equal(issues[5].dueDate, '2026-12-06');
  // recorded in the demo record
  const demo = await kvs.get('demo:DL');
  assert.deepEqual(Object.keys(demo.items).sort(), NOTION_DEMO_PLAN.map((p) => p.id).sort());
  assert.ok(Object.values(demo.linked).every(Boolean));
  // scan ran: zero findings on these items, no UNCOVERED for the five Notion rows
  assert.ok(r.overview && r.overview.lastScanAt);
  assert.deepEqual(r.overview.findings, [], JSON.stringify(r.overview.findings.map((f) => f.title)));
  assert.equal(r.overview.score.value, 100);
});

test('re-running creates nothing (noop) and does not even read Notion', async () => {
  const { factory, jira, nf } = await setup();
  await real(factory());
  const creates = jira.calls.filter((c) => c[0] === 'create').length;
  const notionCalls = nf.calls.length;
  const again = await real(factory());
  assert.equal(again.noop, true);
  assert.deepEqual(again.created, []);
  assert.equal(again.skipped.length, 6);
  assert.equal(jira.calls.filter((c) => c[0] === 'create').length, creates);
  assert.equal(nf.calls.length, notionCalls, 'no Notion read on a no-op');
  assert.ok(again.overview);
  // resolver wiring: trusted project, dryRun default true
  const h = buildHandlers(factory);
  const dry = await h.createNotionDemoItems({ payload: {}, context: { extension: { project: { key: 'DL' } } } });
  assert.equal(dry.dryRun, true);
  assert.ok(dry.plan.every((p) => p.action === 'exists'));
  await assert.rejects(() => h.createNotionDemoItems({ payload: { projectKey: 'XX' }, context: { extension: { project: { key: 'DL' } } } }), /does not match/);
});

test('missing / deprecated Notion rows are skipped with a warning', async () => {
  const { factory, jira, state } = await setup({ only: ['REQ-N01', 'REQ-N02', 'REQ-N03'] });
  state.rows.find((r) => r['REQ-ID'] === 'REQ-N03').Status = 'Deprecated';
  const r = await real(factory());
  assert.equal(r.created.length, 3);
  assert.equal(r.warnings.length, 3);
  assert.ok(r.warnings.some((w) => /REQ-N04 is not in the Notion database/.test(w)));
  assert.ok(r.warnings.some((w) => /REQ-N03 is deprecated/.test(w)));
  assert.deepEqual([...jira.issues.values()].map((w) => w.requirementId), ['REQ-N01', 'REQ-N01', 'REQ-N02']);
  // Adding the missing row later: the next run only creates what is missing.
  const more = notionState(['REQ-N04']).rows[0];
  state.rows.push(more);
  const r2 = await real(factory());
  assert.equal(r2.noop, false);
  assert.equal(r2.created.length, 1);
  assert.equal(jira.issues.get(r2.created[0]).requirementId, 'REQ-N04');
});

test('time budget → partial; an interrupted run resumes without duplicates', async () => {
  let t = 0;
  const { factory, jira, kvs } = await setup({ budget: 0, nowMs: () => (t += 1000) });
  // concurrency 4: the first wave always starts, then the budget stops new items
  const r1 = await real(factory());
  assert.equal(r1.partial, true);
  assert.equal(r1.overview, null);
  assert.equal(r1.progress.done, 4);
  assert.equal(r1.next, 'call again');
  // Simulate an interruption: an issue was created and recorded but never linked.
  const demo = await kvs.get('demo:DL');
  const orphanKey = await jira.createIssue({ projectKey: 'DL', summary: '[Demo] Plate making for gift box IP-GB-08', labels: ['drift-ledger-demo', 'drift-ledger-notion'] });
  demo.items['notion-n04-plate'] = orphanKey;
  demo.linked['notion-n04-plate'] = false;
  await kvs.set('demo:DL', demo);
  let rounds = 1;
  let last = r1;
  while (last.partial && rounds < 5) {
    last = await real(factory());
    rounds++;
  }
  assert.equal(last.partial, false);
  const issues = [...jira.issues.values()];
  assert.equal(issues.length, 6, 'no duplicates');
  assert.equal(jira.issues.get(orphanKey).requirementId, 'REQ-N04', 'repaired');
  assert.equal(jira.issues.get(orphanKey).statusCategory, 'done');
  assert.ok(issues.every((w) => w.requirementId && w.snapshot.requirementVersion === 1));
  assert.deepEqual(linkedFindings(last.overview, issues.map((w) => w.key)), []);
});

test('Reset demo deletes only the Notion demo items (and built-in demo), nothing else; reqhist cleared', async () => {
  const { factory, jira, kvs } = await setup();
  const own = await jira.createIssue({ projectKey: 'DL', summary: 'Real team work', labels: ['drift-ledger-demo'] });
  const r = await real(factory());
  const res = await factory().resetDemo({ projectKey: 'DL', confirm: 'RESET' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.deleted.sort(), [...r.created].sort());
  assert.ok(jira.issues.has(own), 'unrecorded issue untouched even with the demo label');
  assert.equal(jira.issues.size, 1);
  assert.equal(await kvs.get('reqhist:DL:REQ-N01'), undefined, 'Reset clears reqhist → re-create / scan before editing Notion');
  assert.ok(await kvs.get('config:DL'), 'config kept');
});

test('documented Notion drift edit → REQ_CHANGED_AFTER_START, KEY_FIELD_MISMATCH, ACCEPTANCE_CHANGED, CAMPAIGN_CREATIVE_STALE with Notion URL', async () => {
  const { factory, state, clock, kvs } = await setup();
  const r = await real(factory());
  assert.deepEqual(r.overview.findings, []);
  const [banner, copy, , cnc, plate, quote] = r.created;
  // Edit Notion after the work started / finished (the user edits, then clicks Run scan).
  applyDriftEdits(state, clock());
  const ov = await factory().runScan({ projectKey: 'DL' });
  assert.deepEqual((await kvs.get('reqhist:DL:REQ-N01')).versions.map((v) => v.version), [1, 2]);
  const of = (rule, key) => ov.findings.filter((f) => f.ruleId === rule && f.workItemKey === key);
  assert.equal(of('REQ_CHANGED_AFTER_START', banner).length, 1);
  assert.equal(of('REQ_CHANGED_AFTER_START', banner)[0].severity, 'high');
  assert.equal(of('REQ_CHANGED_AFTER_START', copy).length, 1);
  assert.equal(of('ACCEPTANCE_CHANGED', banner).length, 1);
  assert.equal(of('CAMPAIGN_CREATIVE_STALE', banner).length, 1);
  assert.equal(of('CAMPAIGN_CREATIVE_STALE', copy).length, 0, 'copy item is not done');
  const kfm = of('KEY_FIELD_MISMATCH', banner);
  assert.ok(kfm.length >= 1);
  const fields = kfm.flatMap((f) => f.evidence.map((e) => e.field));
  for (const f of ['offerPrice', 'discountPct', 'launchDate', 'claimCopy']) assert.ok(fields.includes(f), `${f} mismatch`);
  const price = kfm.flatMap((f) => f.evidence).find((e) => e.field === 'offerPrice');
  assert.deepEqual([price.expected, price.actual, price.source, price.url], [1200, 1280, 'notion', pageUrl(1)]);
  const stale = of('CAMPAIGN_CREATIVE_STALE', banner)[0];
  assert.ok(stale.evidence.every((e) => e.url === pageUrl(1)));
  // Other packs react to their edits too
  assert.equal(of('SUPERSEDED_REVISION', cnc).length, 1);
  assert.equal(of('UNAPPROVED_PROOF_IN_PRODUCTION', plate).length, 1);
  assert.equal(of('TERMS_NOT_EFFECTIVE', quote).length, 1, 'quote due 2026-12-06 ≥ new effectiveDate 2026-12-01 → superseded');
  assert.ok(ov.score.value <= 79);
});

test('buildNotionDemoPlan: highest observed version wins and non-Notion rows are ignored', () => {
  const reqs = [
    { id: 'REQ-N01', source: 'notion', version: 1, status: 'active', fields: {}, url: 'u1' },
    { id: 'REQ-N01', source: 'notion', version: 3, status: 'active', fields: {}, url: 'u3' },
    { id: 'REQ-N02', source: 'confluence', version: 1, status: 'active', fields: {} },
  ];
  const { plan, warnings } = buildNotionDemoPlan(reqs, { demo: null, now: '2026-12-06T00:00:00.000Z' });
  assert.equal(plan[0].builtAgainstVersion, 3);
  assert.equal(plan[0].url, 'u3');
  assert.equal(plan[2].action, 'skip');
  assert.equal(warnings.length, 4);
});
