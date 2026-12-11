/**
 * Drift Ledger — "Notion live demo": Jira work items built against the requirements of the project's
 * configured Notion database (pure plan builder + injected-Jira creator). Created 2026-12-06.
 *
 * Every item is linked to a Notion requirement with a snapshot of the CURRENTLY observed version (the
 * version it is "built against"), labelled drift-ledger-demo + drift-ledger-notion, and recorded in the
 * same demo record (demo:<pk>) as the built-in demo, so Reset demo deletes it. Ids are prefixed `notion-`
 * and never collide with the fixture ids of the built-in demo.
 */
'use strict';

const { buildSnapshot, toTime } = require('../engine/model');
const { mapLimit } = require('../concurrency');
const { createDemoWriter, DEMO_CONCURRENCY } = require('./loader');
const { DEMO_LABEL } = require('./fixtures');

const NOTION_DEMO_LABEL = 'drift-ledger-notion';

/**
 * Static plan. statusCategory: 'indeterminate' = In Progress, 'done' = Done.
 * The banner carries a `creative` label and "banner" in its summary, so isCreativeItem() treats it as a
 * creative asset: once Done it is what CAMPAIGN_CREATIVE_STALE reports after an offer edit in Notion.
 * The copy item is creative too, but In Progress, so it only gets the core findings.
 */
const NOTION_DEMO_PLAN = Object.freeze([
  { id: 'notion-n01-banner', requirementId: 'REQ-N01', summary: 'Design hero banner for the 12.12 serum launch', statusCategory: 'done', labels: ['creative'] },
  { id: 'notion-n01-copy', requirementId: 'REQ-N01', summary: 'Write product page copy for the 12.12 serum launch', statusCategory: 'indeterminate', labels: ['copy'] },
  { id: 'notion-n02-artwork', requirementId: 'REQ-N02', summary: 'Produce free-sample sachet artwork', statusCategory: 'indeterminate', labels: ['creative'] },
  { id: 'notion-n03-cnc', requirementId: 'REQ-N03', summary: 'CNC machining KM-HC-220 housing cavity', statusCategory: 'indeterminate', labels: [] },
  { id: 'notion-n04-plate', requirementId: 'REQ-N04', summary: 'Plate making for gift box IP-GB-08', statusCategory: 'done', labels: [] },
  { id: 'notion-n05-quote', requirementId: 'REQ-N05', summary: 'Prepare SME property quote document', statusCategory: 'done', labels: [], dueDateFrom: 'effectiveDate' },
]);

const STATUS_NAME = { new: 'To Do', indeterminate: 'In Progress', done: 'Done' };

function isoDate(v) {
  const t = toTime(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
}

/**
 * Due date for the insurance quote. TERMS_NOT_EFFECTIVE fires "premature" when the item uses the current
 * termsVersion but its case date (due date) is BEFORE effectiveDate, so a due date before effectiveDate
 * would make the demo start dirty. The due date is therefore the later of effectiveDate and today: clean
 * at v1, and after the documented Notion edit (termsVersion 2026.2 effective 2026-12-01) the quote is a
 * "superseded" case, which is the story we want.
 */
function dueDateFor(entry, req, today) {
  if (entry.dueDateFrom !== 'effectiveDate') return null;
  const eff = isoDate(req && req.fields && req.fields.effectiveDate);
  if (!eff) return null;
  return eff > today ? eff : today;
}

/**
 * Pure: resolve the static plan against the observed Notion requirements.
 * @param {object[]} requirements Notion requirements with observed versions (withObservedVersion output)
 * @param {{demo?:object, now:string}} opts
 * @returns {{plan:object[], warnings:string[]}} plan entries have `action` 'create' | 'repair' | 'exists' | 'skip'
 */
function buildNotionDemoPlan(requirements, { demo, now }) {
  const byId = new Map();
  for (const r of requirements || []) {
    if (!r || r.source !== 'notion') continue;
    const prev = byId.get(r.id);
    if (!prev || (Number(r.version) || 0) >= (Number(prev.version) || 0)) byId.set(r.id, r);
  }
  const items = (demo && demo.items) || {};
  const linked = (demo && demo.linked) || {};
  const today = String(now).slice(0, 10);
  const warnings = [];
  const plan = NOTION_DEMO_PLAN.map((entry) => {
    const req = byId.get(entry.requirementId) || null;
    const base = {
      id: entry.id,
      requirementId: entry.requirementId,
      summary: entry.summary,
      status: STATUS_NAME[entry.statusCategory],
      statusCategory: entry.statusCategory,
      labels: [DEMO_LABEL, NOTION_DEMO_LABEL, ...entry.labels],
      issueKey: items[entry.id] || null,
      requirementTitle: req ? req.title || null : null,
      builtAgainstVersion: req ? Number(req.version) || 1 : null,
      url: req && req.url ? req.url : null,
      dueDate: req ? dueDateFor(entry, req, today) : null,
    };
    if (items[entry.id] && linked[entry.id]) return { ...base, action: 'exists' };
    if (!req) {
      warnings.push(`${entry.requirementId} is not in the Notion database: "${entry.summary}" was skipped.`);
      return { ...base, action: 'skip', reason: 'requirement not found in Notion' };
    }
    if (req.status === 'deprecated') {
      warnings.push(`${entry.requirementId} is deprecated in Notion: "${entry.summary}" was skipped (a Done item on a deprecated requirement would start with a finding).`);
      return { ...base, action: 'skip', reason: 'requirement is deprecated' };
    }
    return { ...base, action: items[entry.id] ? 'repair' : 'create' };
  });
  return { plan, warnings };
}

/**
 * Create / repair the planned items in Jira. Same guarantees as loadDemoIntoJira:
 *  - each created issue is recorded in demo:<pk> right after creation (never duplicated on retry) and
 *    marked linked once its link property + transition are done;
 *  - `concurrency` items at a time; once `deadline` passes no new item is started (`partial: true`);
 *  - on an error, in-flight items finish and are recorded, then the error is rethrown.
 * `reqById` must hold the observed Notion requirements; the snapshot captures their current version.
 * @returns {Promise<{created:string[], repaired:string[], skipped:string[], partial:boolean, progress:{done:number,total:number}}>}
 */
async function createNotionItemsInJira({ jira, store, projectKey, plan, reqById, now, by = null, assigneeAccountId = null, deadline = Infinity, nowMs = Date.now, concurrency = DEMO_CONCURRENCY }) {
  const demo = (await store.getDemo(projectKey)) || { items: {}, scenarios: {}, requirements: [] };
  demo.items = demo.items || {};
  if (!demo.linked) demo.linked = Object.fromEntries(Object.keys(demo.items).map((id) => [id, true]));
  const persist = createDemoWriter(store, projectKey, demo);
  const wanted = plan.filter((p) => p.action !== 'skip');
  const pending = wanted.filter((p) => !(demo.items[p.id] && demo.linked[p.id]));
  const skipped = wanted.filter((p) => demo.items[p.id] && demo.linked[p.id]).map((p) => demo.items[p.id]);
  const created = [];
  const repaired = [];

  async function processItem(p) {
    const req = reqById.get(p.requirementId);
    let issueKey = demo.items[p.id];
    if (!issueKey) {
      const spec = {
        projectKey,
        summary: `[Demo] ${p.summary}`,
        descriptionText: `Drift Ledger Notion live demo item, built against ${p.requirementId} v${req.version} in Notion${req.url ? ` (${req.url})` : ''}. Fictional data.`,
        labels: p.labels,
        ...(assigneeAccountId && p.assignToCaller !== false ? { assigneeAccountId } : {}),
      };
      try {
        issueKey = await jira.createIssue({ ...spec, dueDate: p.dueDate || null });
      } catch (e) {
        if (!p.dueDate) throw e;
        issueKey = await jira.createIssue(spec); // create screen without "Due date"
      }
      demo.items[p.id] = issueKey;
      created.push(issueKey);
      await persist();
    } else {
      repaired.push(issueKey);
    }
    // Same link shape as linkRequirement (observed version = the version the item is built against).
    await Promise.all([
      jira.setLink(issueKey, {
        requirementId: req.id,
        snapshot: buildSnapshot(req, now),
        requirementSource: req.source || null,
        observedVersion: req.version,
        linkedAt: now,
        linkedBy: by,
        demoId: p.id,
      }),
      p.statusCategory !== 'new' && typeof jira.transitionToCategory === 'function' ? jira.transitionToCategory(issueKey, p.statusCategory) : null,
    ]);
    demo.linked[p.id] = true;
    await persist();
  }

  let error = null;
  try {
    await mapLimit(pending, concurrency, processItem, { shouldStart: (i) => i < concurrency || nowMs() < deadline });
  } catch (e) {
    error = e;
  }
  const order = new Map(wanted.map((p, i) => [demo.items[p.id], i]));
  created.sort((a, b) => order.get(a) - order.get(b));
  repaired.sort((a, b) => order.get(a) - order.get(b));
  if (error) {
    await persist().catch(() => {});
    throw error;
  }
  const done = wanted.filter((p) => demo.items[p.id] && demo.linked[p.id]).length;
  return { created, repaired, skipped, partial: done < wanted.length, progress: { done, total: wanted.length } };
}

module.exports = { NOTION_DEMO_PLAN, NOTION_DEMO_LABEL, buildNotionDemoPlan, createNotionItemsInJira, dueDateFor };
