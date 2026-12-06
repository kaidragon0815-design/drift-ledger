/**
 * Drift Ledger — demo dataset builder (pure) and Jira demo loader (injected Jira client).
 * Created 2026-12-06.
 */
'use strict';

const { fixtures, SCENARIOS, DEMO_LABEL } = require('./fixtures');
const { buildSnapshot } = require('../engine/model');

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
 * Live demo loader: creates Jira issues for fixture items and stores demo requirements in KVS.
 * Idempotent per scenario/phase:
 *  - every created issue is recorded in demo.items immediately after creation, and marked in demo.linked
 *    once its link + transition are done, so a run interrupted half-way repairs (never duplicates) on retry;
 *  - re-running phase 1 after phase 2 creates nothing and keeps phase 2 (phases never go backwards);
 *  - re-running an already-loaded scenario/phase is a no-op (`changed: false`, nothing written).
 * Requires an injected `jira` client and `store`.
 * @returns {Promise<{created:string[], skipped:string[], repaired:string[], requirements:object[], changed:boolean}>}
 */
async function loadDemoIntoJira({ jira, store, projectKey, scenario = 'all', phase = 1, now }) {
  const scenarios = resolveScenarios(scenario);
  const ph = normalizePhase(phase);
  const at = now || new Date().toISOString();
  const demo = (await store.getDemo(projectKey)) || { items: {}, scenarios: {}, requirements: [] };
  demo.items = demo.items || {};
  demo.scenarios = demo.scenarios || {};
  // Records written before `linked` existed were only saved after linking, so they count as linked.
  if (!demo.linked) demo.linked = Object.fromEntries(Object.keys(demo.items).map((id) => [id, true]));
  const before = JSON.stringify({ scenarios: demo.scenarios, items: demo.items, linked: demo.linked });
  const created = [];
  const skipped = [];
  const repaired = [];

  for (const it of fixtureItems(scenarios)) {
    let issueKey = demo.items[it.id];
    if (issueKey && demo.linked[it.id]) {
      skipped.push(issueKey);
      continue;
    }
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
      await store.setDemo(projectKey, demo);
    } else {
      repaired.push(issueKey);
    }
    if (req) {
      await jira.setLink(issueKey, { requirementId: req.id, snapshot: buildSnapshot(req, at), demoId: it.id });
    }
    if (it.statusCategory !== 'new' && typeof jira.transitionToCategory === 'function') {
      await jira.transitionToCategory(issueKey, it.statusCategory);
    }
    demo.linked[it.id] = true;
    await store.setDemo(projectKey, demo);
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
  return { created, skipped, repaired, requirements: reqs, changed };
}

module.exports = {
  resolveScenarios,
  normalizePhase,
  buildRequirements,
  buildDemoDataset,
  fixtureItems,
  loadDemoIntoJira,
  DEMO_LABEL,
};
