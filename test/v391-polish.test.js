/**
 * Drift Ledger v3.9.1 UI polish & CAS confirmation ticket concurrency tests. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createService } = require('../src/service');
const { createMemoryKvs, createMemoKvs } = require('../src/storage');
const { createFakeJira, makeClock } = require('./helpers/fakeJira');

const ROOT = path.join(__dirname, '..');
const HELPERS_SRC = fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'helpers.jsx'), 'utf8');
let helpersMod;
async function helpers() {
  if (!helpersMod) helpersMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(HELPERS_SRC));
  return helpersMod;
}

test('v3.9.1 versionsBehindView prevents up-to-date vs Ship gate: Blocked contradiction', async () => {
  const { versionsBehindView } = await helpers();
  assert.deepEqual(versionsBehindView(0, 'REQ-1'), { appearance: 'success', text: '0 versions behind (up to date)' });
  assert.deepEqual(versionsBehindView(0, 'REQ-1', 0), { appearance: 'success', text: '0 versions behind (up to date)' });
  assert.deepEqual(versionsBehindView(0, 'REQ-1', 4), { appearance: 'moved', text: 'Same version · Field drift active' });

  const panelSrc = fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'issuePanel.jsx'), 'utf8');
  assert.match(panelSrc, /versionsBehindView\(versionsBehind,\s*item\?\.requirementId,\s*openFindingsCount\)/);
  const ctxSrc = fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'issueContext.jsx'), 'utf8');
  assert.match(ctxSrc, /versionsBehindView\(versionsBehind,\s*requirementId,\s*openFindingsCount\)/);
});

test('v3.9.1 SpotlightBanner deduplicates exposure lines and excludes topExposure repeat', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'SpotlightBanner.jsx'), 'utf8');
  assert.match(src, /new Set\(topExposure \? \[topExposure\] : \[\]\)/);
  assert.match(src, /Additional exposure:/);
  assert.doesNotMatch(src, /Portfolio exposure preview:/);
});

test('v3.9.1 redeemConfirmationTicket enforces CAS single-use under concurrent parallel calls', async () => {
  const baseKvs = createMemoryKvs();
  const delayedKvs = {
    async get(k) {
      await new Promise((r) => setTimeout(r, 2));
      return baseKvs.get(k);
    },
    async set(k, v) {
      await new Promise((r) => setTimeout(r, 2));
      return baseKvs.set(k, v);
    },
    async delete(k) {
      return baseKvs.delete(k);
    },
  };

  for (const kvsImpl of [createMemoryKvs(), delayedKvs]) {
    const kvs = createMemoKvs(kvsImpl);
    const jira = createFakeJira(makeClock());
    const svc = createService({
      kvs,
      jira,
      confluence: { fetchRequirementsFromPage: async () => [] },
      notion: { isEnabled: () => false },
      clock: makeClock(),
    });
    const issued = await svc.issueConfirmationTicket({
      action: 'acknowledge-drift',
      args: { projectKey: 'DL', findingId: 'F-1' },
      by: 'user-cas-1',
    });

    const [r1, r2] = await Promise.all([
      svc.redeemConfirmationTicket({
        action: 'acknowledge-drift',
        args: { projectKey: 'DL', findingId: 'F-1' },
        by: 'user-cas-1',
        ticket: issued.confirmationTicket,
      }),
      svc.redeemConfirmationTicket({
        action: 'acknowledge-drift',
        args: { projectKey: 'DL', findingId: 'F-1' },
        by: 'user-cas-1',
        ticket: issued.confirmationTicket,
      }),
    ]);

    const okCount = [r1, r2].filter((r) => r.ok).length;
    const failReasons = [r1, r2].filter((r) => !r.ok).map((r) => r.reason);
    assert.equal(okCount, 1, `expected strictly 1 concurrent redemption to succeed, got ${JSON.stringify([r1, r2])}`);
    assert.deepEqual(failReasons, ['NO_PENDING_CONFIRMATION']);
  }
});
