/**
 * Drift Ledger — core deterministic drift rules R1–R6 (pure JS, no Forge imports).
 * Created 2026-12-06.
 *
 * Each rule is a pure function (ctx) => Finding[] where ctx comes from context.buildContext().
 */
'use strict';

const { RULE_IDS, makeFinding, valuesEqual, hashAcceptance, toTime, displayValue } = require('./model');
const { linkedPairs, packFor, severityFor, fieldChange } = require('./context');

/** R1 REQ_CHANGED_AFTER_START: requirement re-versioned after work started/finished. */
function reqChangedAfterStart(ctx) {
  const ruleId = RULE_IDS.R1;
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (item.statusCategory !== 'indeterminate' && item.statusCategory !== 'done') continue;
    const snapVersion = item.snapshot ? item.snapshot.requirementVersion : 0;
    if (!(req.version > snapVersion)) continue;
    const reqT = toTime(req.updatedAt);
    const itemT = toTime(item.statusChangedAt);
    if (!(reqT > itemT)) continue;
    const fallback = item.statusCategory === 'done' ? 'high' : 'medium';
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(pack, ruleId, null, fallback),
        requirementId: req.id,
        workItemKey: item.key,
        pack: req.pack,
        title: `${req.id} changed to v${req.version} after ${item.key} was ${item.statusCategory === 'done' ? 'completed' : 'started'} against v${snapVersion}`,
        evidenceKey: `v${req.version}`,
        detectedAt: ctx.now,
        evidence: [
          {
            field: 'requirementVersion',
            expected: req.version,
            actual: snapVersion,
            changedAt: req.updatedAt,
            changedBy: req.updatedBy,
            source: req.source,
          },
          {
            field: 'statusChangedAt',
            expected: `before ${req.updatedAt}`,
            actual: item.statusChangedAt,
            changedAt: item.statusChangedAt,
            changedBy: item.assignee,
            source: 'jira',
          },
        ],
      }),
    );
  }
  return out;
}

function isSet(v) {
  return !(v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0));
}

/** R2 KEY_FIELD_MISMATCH: a pack key field (or dueDate / owner) differs from what the item was built against. */
function keyFieldMismatch(ctx) {
  const ruleId = RULE_IDS.R2;
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    const snapFields = (item.snapshot && item.snapshot.fields) || {};
    const watched = Array.isArray(ctx.watchedFields) ? ctx.watchedFields : [];
    const watchedSet = new Set(watched);
    // Core pack: every field on either side; named packs: pack keyFields + project custom watchedFields.
    const keyFields = Array.isArray(pack.keyFields)
      ? [...new Set([...pack.keyFields, ...watched])]
      : [...new Set([...Object.keys(req.fields), ...Object.keys(snapFields), ...watched])];
    const checks = [];
    for (const field of keyFields) {
      if (field === 'dueDate' || field === (pack.ownerField || '')) continue;
      // Skip only when the field is absent on BOTH sides; a missing side compares as null (added/removed field).
      if (!(field in req.fields) && !(field in snapFields)) continue;
      const expected = field in req.fields ? req.fields[field] : null;
      const actual = field in snapFields ? snapFields[field] : null;
      if (!valuesEqual(expected, actual)) {
        checks.push({ field, expected, actual, source: req.source, ...fieldChange(req, field) });
      }
    }
    // A requirement-mandated due date / owner must be set on the Jira item; an empty Jira field is a mismatch.
    if (isSet(req.fields.dueDate) && !valuesEqual(req.fields.dueDate, item.dueDate)) {
      checks.push({ field: 'dueDate', expected: req.fields.dueDate, actual: item.dueDate || null, source: 'jira', ...fieldChange(req, 'dueDate') });
    }
    if (pack.ownerField && isSet(req.fields[pack.ownerField]) && !valuesEqual(req.fields[pack.ownerField], item.assignee)) {
      checks.push({ field: 'assignee', expected: req.fields[pack.ownerField], actual: item.assignee || null, source: 'jira', ...fieldChange(req, pack.ownerField) });
    }
    for (const c of checks) {
      const sev = watchedSet.has(c.field) ? 'high' : severityFor(pack, ruleId, c.field, 'medium');
      out.push(
        makeFinding({
          ruleId,
          severity: sev,
          requirementId: req.id,
          workItemKey: item.key,
          pack: req.pack,
          title: `${item.key} ${c.field} is ${displayValue(c.actual)} but ${req.id} now says ${displayValue(c.expected)}`,
          evidenceKey: `${c.field}=${JSON.stringify(c.expected)}`,
          detectedAt: ctx.now,
          evidence: [c],
        }),
      );
    }
  }
  return out;
}

/** R3 DONE_BUT_DEPRECATED: item completed against a requirement that is now deprecated. */
function doneButDeprecated(ctx) {
  const ruleId = RULE_IDS.R3;
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (item.statusCategory !== 'done' || req.status !== 'deprecated') continue;
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(pack, ruleId, null, 'medium'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: req.pack,
        title: `${item.key} is done but ${req.id} is deprecated`,
        evidenceKey: 'deprecated',
        detectedAt: ctx.now,
        evidence: [
          { field: 'requirementStatus', expected: 'active', actual: 'deprecated', changedAt: req.updatedAt, changedBy: req.updatedBy, source: req.source },
        ],
      }),
    );
  }
  return out;
}

/** R4 ORPHAN_WORK_ITEM: item with no requirement link (label `no-req` opts out). */
function orphanWorkItem(ctx) {
  const ruleId = RULE_IDS.R4;
  const out = [];
  for (const item of ctx.workItems) {
    if (item.requirementId) continue;
    if (item.labels.some((l) => l.toLowerCase() === 'no-req')) continue;
    // Our own fix tasks are intentionally unlinked.
    if (item.labels.includes('drift-ledger-fix')) continue;
    const core = packFor(ctx, null);
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(core, ruleId, null, 'low'),
        requirementId: null,
        workItemKey: item.key,
        pack: 'core',
        title: `${item.key} is not linked to any requirement`,
        evidenceKey: 'orphan',
        detectedAt: ctx.now,
        evidence: [
          { field: 'requirementId', expected: 'a linked requirement (or label no-req)', actual: null, changedAt: item.statusChangedAt, changedBy: item.assignee, source: 'jira' },
        ],
      }),
    );
  }
  return out;
}

/** R5 UNCOVERED_REQUIREMENT: active requirement with zero linked work items. */
function uncoveredRequirement(ctx) {
  const ruleId = RULE_IDS.R5;
  const out = [];
  for (const req of ctx.requirements) {
    if (req.status !== 'active') continue;
    if ((ctx.itemsByReq.get(req.id) || []).length > 0) continue;
    const pack = packFor(ctx, req);
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(pack, ruleId, null, 'medium'),
        requirementId: req.id,
        workItemKey: null,
        pack: req.pack,
        title: `${req.id} "${req.title}" has no linked work items`,
        evidenceKey: 'uncovered',
        detectedAt: ctx.now,
        evidence: [
          { field: 'linkedWorkItems', expected: '>= 1', actual: 0, changedAt: req.updatedAt, changedBy: req.updatedBy, source: req.source },
        ],
      }),
    );
  }
  return out;
}

/** R6 ACCEPTANCE_CHANGED: acceptance criteria differ from the snapshot the item was built against. */
function acceptanceChanged(ctx) {
  const ruleId = RULE_IDS.R6;
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (!item.snapshot || !item.snapshot.acceptanceHash) continue;
    const current = hashAcceptance(req.acceptance);
    if (current === item.snapshot.acceptanceHash) continue;
    const fallback = item.statusCategory === 'done' ? 'high' : 'medium';
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(pack, ruleId, null, fallback),
        requirementId: req.id,
        workItemKey: item.key,
        pack: req.pack,
        title: `Acceptance criteria of ${req.id} changed since ${item.key} was linked`,
        evidenceKey: current,
        detectedAt: ctx.now,
        evidence: [
          {
            field: 'acceptance',
            expected: req.acceptance.join(' | '),
            actual: item.snapshot.acceptance ? item.snapshot.acceptance.join(' | ') : `hash ${item.snapshot.acceptanceHash}`,
            changedAt: req.updatedAt,
            changedBy: req.updatedBy,
            source: req.source,
          },
        ],
      }),
    );
  }
  return out;
}

/**
 * R7 DANGLING_LINK: item links to a requirementId that no configured source returns any more
 * (deleted row/page, or wrong id). Skipped when sources were only partially loaded (ctx.sourcesComplete
 * === false), so a transient Confluence/Notion outage does not flag every linked item.
 */
function danglingLink(ctx) {
  const ruleId = RULE_IDS.R7;
  if (ctx.sourcesComplete === false) return [];
  const out = [];
  for (const item of ctx.workItems) {
    if (!item.requirementId || ctx.reqById.has(item.requirementId)) continue;
    const core = packFor(ctx, null);
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(core, ruleId, null, 'medium'),
        requirementId: item.requirementId,
        workItemKey: item.key,
        pack: 'core',
        title: `${item.key} links to ${item.requirementId}, which no configured source contains`,
        evidenceKey: 'dangling',
        detectedAt: ctx.now,
        evidence: [
          {
            field: 'requirementId',
            expected: 'a requirement present in a configured source',
            actual: item.requirementId,
            changedAt: item.snapshot ? item.snapshot.capturedAt : null,
            changedBy: null,
            source: 'jira',
          },
        ],
      }),
    );
  }
  return out;
}

const CORE_RULES = Object.freeze([
  reqChangedAfterStart,
  keyFieldMismatch,
  doneButDeprecated,
  orphanWorkItem,
  uncoveredRequirement,
  acceptanceChanged,
  danglingLink,
]);

module.exports = {
  CORE_RULES,
  reqChangedAfterStart,
  keyFieldMismatch,
  doneButDeprecated,
  orphanWorkItem,
  uncoveredRequirement,
  acceptanceChanged,
  danglingLink,
};
