/**
 * Drift Ledger — demo dataset builder (pure) and Jira demo loader (injected Jira client).
 * Created 2026-12-06.
 */
'use strict';

const { fixtures, SCENARIOS, DEMO_LABEL } = require('./fixtures');
const { buildSnapshot } = require('../engine/model');
const { mapLimit } = require('../concurrency');

function resolveScenarios(scenario) {
  if (scenario === 'all' || !scenario) return [...SCENARIOS];
  if (!SCENARIOS.includes(scenario)) throw new Error(`Unknown demo scenario "${scenario}"`);
  return [scenario];
}

function normalizePhase(phase) {
  const p = Number(phase);
  return p === 2 ? 2 : 1;
}

/**
 * Build requirement objects for a scenario list and phase.
 * @param {{scenarios:string[], phase:1|2, phase2At?:string}} opts phase2At overrides v2 timestamps (live Jira mode).
 */
function buildRequirements({ scenarios, phase, phase2At }) {
  const out = [];
  for (const s of scenarios) {
    for (const r of fixtures[s].requirements) {
      const v1 = { version: 1, at: r.v1.at, by: r.v1.by, fields: r.v1.fields };
      const changed = JSON.stringify(r.v1) !== JSON.stringify(r.v2);
      const useV2 = phase === 2 && changed;
      const state = useV2 ? r.v2 : r.v1;
      const at = useV2 ? phase2At || r.v2.at : r.v1.at;
      const history = useV2 ? [v1, { version: 2, at, by: r.v2.by, fields: r.v2.fields }] : [v1];
      out.push({
        id: r.id,
        source: 'demo',
        sourceRef: `demo:${s}`,
        title: r.title,
        version: useV2 ? 2 : 1,
        status: state.status,
        updatedAt: at,
        updatedBy: state.by,
        pack: r.pack,
        fields: { ...state.fields },
        acceptance: [...state.acceptance],
        history,
      });
    }
  }
  return out;
}

/** v1 requirement used to snapshot a fixture item. */
function v1Requirement(scenario, requirementId) {
  return buildRequirements({ scenarios: [scenario], phase: 1 }).find((r) => r.id === requirementId) || null;
}

/** Linear list of fixture items with their scenario, in deterministic order. */
function fixtureItems(scenarios) {
  const out = [];
  for (const s of scenarios) for (const it of fixtures[s].items) out.push({ scenario: s, ...it });
  return out;
}

/**
 * Pure, in-memory demo dataset (used by dryRun and tests).
 * @returns {{requirements:object[], workItems:object[], keyMap:Object<string,string>}}
 */
function buildDemoDataset({ scenario = 'all', phase = 1, keyPrefix = 'DEMO' } = {}) {
  const scenarios = resolveScenarios(scenario);
  const ph = normalizePhase(phase);
  const requirements = buildRequirements({ scenarios, phase: ph });
  const keyMap = {};
  const workItems = fixtureItems(scenarios).map((it, i) => {
    const key = `${keyPrefix}-${i + 1}`;
    keyMap[it.id] = key;
    return toWorkItem(it, key);
  });
  return { requirements, workItems, keyMap };
}

function toWorkItem(it, key) {
  const req = it.requirementId ? v1Requirement(it.scenario, it.requirementId) : null;
  return {
    key,
    summary: it.summary,
    status: it.status,
    statusCategory: it.statusCategory,
    statusChangedAt: it.statusChangedAt,
    assignee: it.assignee || null,
    dueDate: it.dueDate || null,
    requirementId: it.requirementId || null,
    snapshot: req ? buildSnapshot(req, req.updatedAt) : null,
    labels: [DEMO_LABEL, ...(it.labels || [])],
  };
}

/**
 * Serialized, coalescing writer for the demo record: writes never overlap (so a slower, older write can
 * never land after a newer one and drop a recorded issue key), and calls made while a write is queued
 * share it. Each write stores the record as it is when the write starts, so it includes every mutation
 * made before the caller awaited.
 */
function createDemoWriter(store, projectKey, demo) {
  let tail = Promise.resolve();
  let queued = null;
  return function persist() {
    if (queued) return queued;
    const p = tail.then(() => {
      queued = null;
      return store.setDemo(projectKey, demo);
    });
    queued = p;
    tail = p.catch(() => {});
    return p;
  };
}

/** Default demo concurrency (Jira requests in flight). */
const DEMO_CONCURRENCY = 4;

/**
 * Live demo loader: creates Jira issues for fixture items and stores demo requirements in KVS.
 * Idempotent and resumable per scenario/phase:
 *  - every created issue is recorded in demo.items right after creation, and marked in demo.linked once
 *    its link + transition are done, so an interrupted (or time-boxed) run continues on the next call and
 *    never duplicates an issue;
 *  - re-running phase 1 after phase 2 creates nothing and keeps phase 2 (phases never go backwards);
 *  - re-running an already-loaded scenario/phase is a no-op (`changed: false`, nothing written).
 * Performance: items are processed `concurrency` at a time; per item the link property write and the
 * status transition run in parallel. `deadline` (epoch ms, with `nowMs`) stops starting new items once
 * reached: the call then returns `partial: true` (items not yet done stay pending, scenarios are not
 * marked loaded) and the caller invokes it again. On an error no new items are started, in-flight ones
 * finish and are recorded, then the error is rethrown.
 * Requires an injected `jira` client and `store`.
 * @returns {Promise<{created:string[], skipped:string[], repaired:string[], requirements:object[], changed:boolean, partial:boolean, progress:{done:number,total:number}}>}
 */
async function loadDemoIntoJira({ jira, store, projectKey, scenario = 'all', phase = 1, now, deadline = Infinity, nowMs = Date.now, concurrency = DEMO_CONCURRENCY }) {
  const scenarios = resolveScenarios(scenario);
  const ph = normalizePhase(phase);
  const at = now || new Date().toISOString();
  const demo = (await store.getDemo(projectKey)) || { items: {}, scenarios: {}, requirements: [] };
  demo.items = demo.items || {};
  demo.scenarios = demo.scenarios || {};
  // Records written before `linked` existed were only saved after linking, so they count as linked.
  if (!demo.linked) demo.linked = Object.fromEntries(Object.keys(demo.items).map((id) => [id, true]));
  const before = JSON.stringify({ scenarios: demo.scenarios, items: demo.items, linked: demo.linked });
  const persist = createDemoWriter(store, projectKey, demo);
  const created = [];
  const skipped = [];
  const repaired = [];

  const all = fixtureItems(scenarios);
  const pending = [];
  for (const it of all) {
    if (demo.items[it.id] && demo.linked[it.id]) skipped.push(demo.items[it.id]);
    else pending.push(it);
  }

  async function processItem(it) {
    let issueKey = demo.items[it.id];
    const req = it.requirementId ? v1Requirement(it.scenario, it.requirementId) : null;
    if (!issueKey) {
      const issueSpec = {
        projectKey,
        summary: `[Demo] ${it.summary}`,
        descriptionText: `Drift Ledger demo item (${fixtures[it.scenario].title}). Fictional data.`,
        labels: [DEMO_LABEL, ...(it.labels || [])],
      };
      try {
        issueKey = await jira.createIssue({ ...issueSpec, dueDate: it.dueDate || null });
      } catch (e) {
        // Some project create screens do not include "Due date"; retry without it rather than failing the demo.
        if (!it.dueDate) throw e;
        issueKey = await jira.createIssue(issueSpec);
      }
      demo.items[it.id] = issueKey;
      created.push(issueKey);
      // Persist right after creation: a failure below must never lead to a second issue on retry.
      await persist();
    } else {
      repaired.push(issueKey);
    }
    // Link property and status transition are independent Jira writes: run them in parallel.
    await Promise.all([
      req ? jira.setLink(issueKey, { requirementId: req.id, snapshot: buildSnapshot(req, at), demoId: it.id }) : null,
      it.statusCategory !== 'new' && typeof jira.transitionToCategory === 'function' ? jira.transitionToCategory(issueKey, it.statusCategory) : null,
    ]);
    demo.linked[it.id] = true;
    await persist();
  }

  let error = null;
  try {
    // The first wave always starts, so every call makes progress even with an exhausted budget.
    await mapLimit(pending, concurrency, processItem, { shouldStart: (i) => i < concurrency || nowMs() < deadline });
  } catch (e) {
    error = e;
  }
  // Order of `created` follows fixture order regardless of completion order.
  const order = new Map(all.map((it, i) => [demo.items[it.id], i]));
  created.sort((a, b) => order.get(a) - order.get(b));
  repaired.sort((a, b) => order.get(a) - order.get(b));
  if (error) {
    await persist().catch(() => {});
    throw error;
  }
  const done = all.filter((it) => demo.items[it.id] && demo.linked[it.id]).length;
  const progress = { done, total: all.length };
  if (done < all.length) {
    // Time budget reached: everything done so far is recorded; the next call continues from here.
    return { created, skipped, repaired, requirements: Array.isArray(demo.requirements) ? demo.requirements : [], changed: true, partial: true, progress };
  }

  // Phase-2 change must be later than any status change made while creating issues above.
  const touched = created.length + repaired.length > 0;
  const changeAt = touched ? new Date(Math.max(Date.parse(at), Date.now()) + 1000).toISOString() : at;
  for (const s of scenarios) {
    const prev = demo.scenarios[s] || {};
    const nextPhase = Math.max(ph, prev.phase || 1);
    const phase2At = nextPhase === 2 ? prev.phase2At || changeAt : null;
    demo.scenarios[s] = { phase: nextPhase, loadedAt: prev.loadedAt || at, phase2At };
  }
  const changed = JSON.stringify({ scenarios: demo.scenarios, items: demo.items, linked: demo.linked }) !== before;
  // Rebuild requirement set across every loaded scenario at its own phase.
  const reqs = [];
  for (const s of SCENARIOS) {
    const st = demo.scenarios[s];
    if (!st) continue;
    reqs.push(...buildRequirements({ scenarios: [s], phase: st.phase, phase2At: st.phase2At || undefined }));
  }
  if (changed || !Array.isArray(demo.requirements) || !demo.requirements.length) {
    demo.requirements = reqs;
    demo.updatedAt = at;
    await store.setDemo(projectKey, demo);
  }
  return { created, skipped, repaired, requirements: reqs, changed, partial: false, progress };
}

module.exports = {
  resolveScenarios,
  normalizePhase,
  buildRequirements,
  buildDemoDataset,
  fixtureItems,
  loadDemoIntoJira,
  createDemoWriter,
  DEMO_CONCURRENCY,
  DEMO_LABEL,
};
