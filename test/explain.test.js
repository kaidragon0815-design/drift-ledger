/**
 * Drift Ledger tests — deterministic explanations and trace. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scan, explain, suggestFix, trace } = require('../src/engine');
const { TEMPLATES } = require('../src/engine/explain');
const { buildDemoDataset } = require('../src/demo/loader');
const { NOW, req, item } = require('./helpers/build');

test('explain produces deterministic text with evidence and a suggested fix for every rule', () => {
  const data = buildDemoDataset({ scenario: 'all', phase: 2 });
  // The demo never links to a missing requirement, so add one dangling link to exercise DANGLING_LINK.
  const dangling = { key: 'DEMO-99', summary: 'Linked to a deleted requirement', statusCategory: 'new', requirementId: 'REQ-GONE', labels: [] };
  const { findings } = scan({ ...data, workItems: [...data.workItems, dangling], now: NOW });
  const seen = new Set();
  for (const f of findings) {
    const text = explain(f);
    assert.equal(text, explain(f), 'deterministic');
    assert.match(text, new RegExp(f.ruleId));
    assert.match(text, /Evidence:/);
    assert.match(text, /Suggested fix: /);
    assert.ok(text.includes(suggestFix(f)));
    seen.add(f.ruleId);
  }
  for (const ruleId of Object.keys(TEMPLATES)) assert.ok(seen.has(ruleId), `template ${ruleId} exercised`);
});

test('explain handles missing/unknown findings', () => {
  assert.equal(explain(null), 'No finding supplied.');
  assert.match(explain({ ruleId: 'X', title: 't', evidence: [] }), /Rule X detected drift/);
});

test('trace returns item, requirement, versionsBehind and item findings', () => {
  const v1 = req();
  const v3 = req({ version: 3, updatedAt: '2026-11-20T00:00:00.000Z', fields: { color: 'blue' } });
  const t = trace('DL-1', { requirements: [v3], workItems: [item({}, v1), item({ key: 'DL-2', requirementId: null, snapshot: null }, null)], now: NOW });
  assert.equal(t.item.key, 'DL-1');
  assert.equal(t.requirement.id, 'REQ-1');
  assert.equal(t.versionsBehind, 2);
  assert.ok(t.findings.length >= 2);
  assert.ok(t.findings.every((f) => f.workItemKey === 'DL-1'));
  const orphan = trace('DL-2', { requirements: [v3], workItems: [item({ key: 'DL-2', requirementId: null, snapshot: null }, null)], now: NOW });
  assert.equal(orphan.requirement, null);
  assert.equal(orphan.versionsBehind, null);
  assert.equal(orphan.findings[0].ruleId, 'ORPHAN_WORK_ITEM');
  assert.equal(trace('NOPE-1', { requirements: [], workItems: [] }).item, null);
});
