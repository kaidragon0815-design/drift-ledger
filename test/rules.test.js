/**
 * Drift Ledger tests — core rules R1–R7 (positive + negative). Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scan } = require('../src/engine');
const rules = require('../src/engine/rules');
const { buildContext } = require('../src/engine/context');
const { resolvePacks } = require('../src/engine/packs');
const { NOW, req, item } = require('./helpers/build');

function run(rule, requirements, workItems, packs) {
  return rule(buildContext({ requirements, workItems, packs: resolvePacks(packs), now: NOW }));
}

test('R1 REQ_CHANGED_AFTER_START fires when requirement re-versioned after work started', () => {
  const v1 = req();
  const v2 = req({ version: 2, updatedAt: '2026-11-20T00:00:00.000Z', updatedBy: 'pm2' });
  const out = run(rules.reqChangedAfterStart, [v2], [item({}, v1)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].ruleId, 'REQ_CHANGED_AFTER_START');
  assert.equal(out[0].severity, 'medium');
  assert.equal(out[0].evidence[0].expected, 2);
  assert.equal(out[0].evidence[0].actual, 1);
  assert.equal(out[0].evidence[0].changedBy, 'pm2');
  const done = run(rules.reqChangedAfterStart, [v2], [item({ statusCategory: 'done' }, v1)]);
  assert.equal(done[0].severity, 'high');
});

test('R1 negative: not started, same version, or change before start', () => {
  const v1 = req();
  const v2 = req({ version: 2, updatedAt: '2026-11-20T00:00:00.000Z' });
  assert.equal(run(rules.reqChangedAfterStart, [v2], [item({ statusCategory: 'new' }, v1)]).length, 0);
  assert.equal(run(rules.reqChangedAfterStart, [v1], [item({}, v1)]).length, 0);
  const early = req({ version: 2, updatedAt: '2026-11-05T00:00:00.000Z' });
  assert.equal(run(rules.reqChangedAfterStart, [early], [item({}, v1)]).length, 0);
});

test('R2 KEY_FIELD_MISMATCH flags differing key fields, dueDate and owner', () => {
  const v1 = req({ fields: { color: 'red', size: 'L', dueDate: '2026-12-01', owner: 'alice' } });
  const v2 = req({ version: 2, fields: { color: 'blue', size: 'L', dueDate: '2026-12-05', owner: 'alice' } });
  const out = run(rules.keyFieldMismatch, [v2], [item({ dueDate: '2026-12-01' }, v1)]);
  const fields = out.map((f) => f.evidence[0].field).sort();
  assert.deepEqual(fields, ['color', 'dueDate']);
  const color = out.find((f) => f.evidence[0].field === 'color');
  assert.equal(color.evidence[0].expected, 'blue');
  assert.equal(color.evidence[0].actual, 'red');

  const ownerPack = { key: 'core', keyFields: null, ownerField: 'owner', severityOverrides: {}, extraRules: [] };
  const own = run(rules.keyFieldMismatch, [v1], [item({ assignee: 'bob', dueDate: '2026-12-01' }, v1)], [ownerPack]);
  assert.equal(own.length, 1);
  assert.equal(own[0].evidence[0].field, 'assignee');
  assert.equal(own[0].evidence[0].expected, 'alice');
});

test('R2 negative: equal values (cosmetic differences ignored)', () => {
  const v1 = req({ fields: { price: '1,280'.replace(',', ''), list: ['b', 'a'], copy: ' Hello  world ' } });
  const v2 = req({ version: 2, fields: { price: 1280, list: ['a', 'b'], copy: 'Hello world' } });
  assert.equal(run(rules.keyFieldMismatch, [v2], [item({}, v1)]).length, 0);
});

test('R3 DONE_BUT_DEPRECATED positive and negative', () => {
  const v1 = req();
  const dep = req({ version: 2, status: 'deprecated' });
  assert.equal(run(rules.doneButDeprecated, [dep], [item({ statusCategory: 'done' }, v1)]).length, 1);
  assert.equal(run(rules.doneButDeprecated, [dep], [item({ statusCategory: 'indeterminate' }, v1)]).length, 0);
  assert.equal(run(rules.doneButDeprecated, [v1], [item({ statusCategory: 'done' }, v1)]).length, 0);
});

test('R4 ORPHAN_WORK_ITEM positive and negative (no-req label, linked item)', () => {
  const orphan = item({ key: 'DL-9', requirementId: null, snapshot: null }, null);
  const out = run(rules.orphanWorkItem, [], [orphan]);
  assert.equal(out.length, 1);
  assert.equal(out[0].workItemKey, 'DL-9');
  assert.equal(out[0].severity, 'low');
  assert.equal(run(rules.orphanWorkItem, [], [{ ...orphan, labels: ['No-Req'] }]).length, 0);
  assert.equal(run(rules.orphanWorkItem, [req()], [item()]).length, 0);
});

test('R5 UNCOVERED_REQUIREMENT positive and negative', () => {
  assert.equal(run(rules.uncoveredRequirement, [req()], []).length, 1);
  assert.equal(run(rules.uncoveredRequirement, [req()], [item()]).length, 0);
  assert.equal(run(rules.uncoveredRequirement, [req({ status: 'deprecated' })], []).length, 0);
});

test('R6 ACCEPTANCE_CHANGED positive and negative', () => {
  const v1 = req({ acceptance: ['a', 'b'] });
  const v2 = req({ version: 2, acceptance: ['a', 'b', 'c'] });
  const out = run(rules.acceptanceChanged, [v2], [item({}, v1)]);
  assert.equal(out.length, 1);
  assert.match(out[0].evidence[0].expected, /c/);
  // order/case/whitespace-insensitive
  const same = req({ version: 2, acceptance: ['B ', 'a'] });
  assert.equal(run(rules.acceptanceChanged, [same], [item({}, v1)]).length, 0);
  // no snapshot hash → nothing to compare
  assert.equal(run(rules.acceptanceChanged, [v2], [item({ snapshot: null }, v1)]).length, 0);
});

test('scan: stable ids, sorted, summary counts, duplicates removed', () => {
  const v1 = req();
  const v2 = req({ version: 2, updatedAt: '2026-11-20T00:00:00.000Z', fields: { color: 'blue' }, acceptance: ['x'] });
  const input = { requirements: [v2, req({ id: 'REQ-2' })], workItems: [item({}, v1), item({ key: 'DL-2', requirementId: null, snapshot: null }, null)], now: NOW };
  const a = scan(input);
  const b = scan(input);
  assert.deepEqual(a.findings.map((f) => f.id), b.findings.map((f) => f.id));
  assert.equal(a.summary.total, a.findings.length);
  assert.equal(a.summary.byRule.REQ_CHANGED_AFTER_START, 1);
  assert.equal(a.summary.byRule.ORPHAN_WORK_ITEM, 1);
  assert.equal(a.summary.byRule.UNCOVERED_REQUIREMENT, 1);
  assert.equal(new Set(a.findings.map((f) => f.id)).size, a.findings.length);
  for (const f of a.findings) {
    assert.match(f.id, /^F-[0-9a-f]{12}$/);
    assert.ok(f.evidence.length >= 1, 'every finding carries evidence');
  }
  const ranks = { high: 0, medium: 1, low: 2 };
  for (let i = 1; i < a.findings.length; i++) assert.ok(ranks[a.findings[i - 1].severity] <= ranks[a.findings[i].severity]);
});

test('R7 DANGLING_LINK positive and negative', () => {
  const dangling = item({ key: 'DL-404', requirementId: 'REQ-MISSING', snapshot: null }, null);
  const out = run(rules.danglingLink, [req()], [dangling]);
  assert.equal(out.length, 1);
  assert.equal(out[0].ruleId, 'DANGLING_LINK');
  assert.equal(out[0].workItemKey, 'DL-404');
  assert.equal(out[0].requirementId, 'REQ-MISSING');
  assert.equal(out[0].severity, 'medium');

  assert.equal(run(rules.danglingLink, [req()], [item()]).length, 0);
  assert.equal(run(rules.danglingLink, [req()], [item({ key: 'DL-0', requirementId: null, snapshot: null }, null)]).length, 0);
});
