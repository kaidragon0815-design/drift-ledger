/**
 * Drift Ledger tests — pure frontend view helpers. src/frontend/helpers.jsx is plain ESM without JSX or
 * imports (so the Forge bundler and Node can both load it); it is imported here via a data: URL so the
 * shipped file itself is tested. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'helpers.jsx'), 'utf8');
let mod;
async function helpers() {
  if (!mod) mod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(SRC));
  return mod;
}

const ev = (field, expected, actual) => ({ field, expected, actual, changedAt: '2026-12-01T10:00:00.000Z', changedBy: 'pm' });

test('helpers.jsx stays import-free and JSX-free (loadable by Node and the Forge bundler)', () => {
  assert.ok(!/^\s*import\s/m.test(SRC), 'no imports');
  assert.ok(!/<[A-Z][A-Za-z]*[\s/>]/.test(SRC), 'no JSX');
});

test('truncateText: ~90 chars with ellipsis, code-point safe', async () => {
  const { truncateText, EVIDENCE_MAX_CHARS } = await helpers();
  assert.equal(EVIDENCE_MAX_CHARS, 90);
  assert.equal(truncateText('short'), 'short');
  const exact = 'x'.repeat(90);
  assert.equal(truncateText(exact), exact);
  const long = truncateText('y'.repeat(200));
  assert.equal(Array.from(long).length, 90);
  assert.ok(long.endsWith('…'));
  const cjk = truncateText('需求'.repeat(60) + '😀'.repeat(40));
  assert.ok(Array.from(cjk).length <= 90);
  assert.ok(!/[\uD800-\uDBFF]…$/.test(cjk), 'never splits a surrogate pair');
  assert.equal(truncateText(null), '');
  assert.equal(truncateText('a   b      c', 5), 'a…', 'trailing spaces trimmed before the ellipsis');
});

test('evidenceView: collapsed shows max 2 truncated lines + hidden count; expanded shows all', async () => {
  const { evidenceView } = await helpers();
  const evidence = [ev('headline', 'A'.repeat(150), 'B'), ev('price', 100, 120), ev('color', 'red', 'blue'), ev('size', 'S', 'M')];
  const c = evidenceView(evidence);
  assert.equal(c.lines.length, 2);
  assert.ok(c.lines.every((l) => Array.from(l).length <= 90));
  assert.ok(c.lines[0].endsWith('…'));
  assert.equal(c.hiddenCount, 2);
  assert.equal(c.canToggle, true);
  const e = evidenceView(evidence, { expanded: true });
  assert.equal(e.lines.length, 4);
  assert.equal(e.hiddenCount, 0);
  assert.ok(e.lines[0].length > 150, 'full text when expanded');
  const short = evidenceView([ev('price', 1, 2)]);
  assert.deepEqual(short.hiddenCount, 0);
  assert.equal(short.canToggle, false, 'no toggle when nothing is hidden');
  const longOne = evidenceView([ev('headline', 'Z'.repeat(120), 'Q')]);
  assert.equal(longOne.canToggle, true, 'one long line can still be expanded');
  assert.deepEqual(evidenceView([]).lines, ['No evidence recorded']);
});

test('toggleExpanded is per finding id and immutable', async () => {
  const { toggleExpanded } = await helpers();
  const a = {};
  const b = toggleExpanded(a, 'F-1');
  assert.deepEqual(a, {});
  assert.deepEqual(b, { 'F-1': true });
  assert.deepEqual(toggleExpanded(b, 'F-2'), { 'F-1': true, 'F-2': true });
  assert.deepEqual(toggleExpanded(b, 'F-1'), {});
});

test('severityCounts and versionsBehindView', async () => {
  const { severityCounts, versionsBehindView } = await helpers();
  assert.deepEqual(severityCounts([{ severity: 'high' }, { severity: 'medium' }, { severity: 'low' }, { severity: 'high' }, {}]), {
    high: 2,
    medium: 1,
    low: 2,
    openHigh: 2,
    openMedium: 1,
    openLow: 2,
    open: 5,
    acknowledged: 0,
    total: 5,
  });
  assert.deepEqual(severityCounts([{ severity: 'high', status: 'acknowledged' }, { severity: 'medium', status: 'resolved' }, { severity: 'low' }]), {
    high: 1,
    medium: 1,
    low: 1,
    openHigh: 0,
    openMedium: 0,
    openLow: 1,
    open: 1,
    acknowledged: 1,
    total: 3,
  });
  assert.deepEqual(severityCounts(null), {
    high: 0,
    medium: 0,
    low: 0,
    openHigh: 0,
    openMedium: 0,
    openLow: 0,
    open: 0,
    acknowledged: 0,
    total: 0,
  });
  assert.deepEqual(versionsBehindView(null, null), { appearance: 'default', text: 'Not linked' });
  assert.deepEqual(versionsBehindView(null, 'REQ-1'), { appearance: 'moved', text: 'Requirement not found' });
  assert.equal(versionsBehindView(0, 'REQ-1').appearance, 'success');
  assert.deepEqual(versionsBehindView(1, 'REQ-1'), { appearance: 'removed', text: '1 version behind' });
  assert.equal(versionsBehindView(3, 'REQ-1').text, '3 versions behind');
});

test('frontend uses only Lozenge appearances / Spinner sizes / Button appearances that UI Kit accepts', () => {
  const dir = path.join(__dirname, '..', 'src', 'frontend');
  const LOZENGE = new Set(['default', 'inprogress', 'moved', 'new', 'removed', 'success']);
  const BUTTON = new Set(['default', 'danger', 'primary', 'subtle', 'warning', 'discovery']);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsx'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/<Lozenge appearance="([^"]+)"/g)) assert.ok(LOZENGE.has(m[1]), `${f}: Lozenge ${m[1]}`);
    for (const m of src.matchAll(/<Spinner size="([^"]+)"/g)) assert.ok(['xsmall', 'small', 'medium', 'large', 'xlarge'].includes(m[1]), `${f}: Spinner ${m[1]}`);
    for (const m of src.matchAll(/<Button[^>]*?appearance="([^"]+)"/g)) assert.ok(BUTTON.has(m[1]), `${f}: Button ${m[1]}`);
    for (const m of src.matchAll(/appearance: '([^']+)'/g)) assert.ok(LOZENGE.has(m[1]) || ['error', 'success', 'warning', 'information'].includes(m[1]), `${f}: ${m[1]}`);
  }
  const helperSrc = SRC;
  for (const m of helperSrc.matchAll(/return '([a-z]+)';/g)) if (!['core'].includes(m[1])) assert.ok(LOZENGE.has(m[1]) || /^(HIGH|MEDIUM|LOW)$/.test(m[1]), m[1]);
});

test('issue panel and issue context: one getIssueTrace call on load, no other resolver on load', () => {
  const dir = path.join(__dirname, '..', 'src', 'frontend');
  const shared = fs.readFileSync(path.join(dir, 'issueTrace.jsx'), 'utf8');
  assert.equal([...shared.matchAll(/invoke\(/g)].length, 1);
  assert.match(shared, /inflight/);
  const ctx = fs.readFileSync(path.join(dir, 'issueContext.jsx'), 'utf8');
  assert.match(ctx, /useIssueTrace\(issueKey\)/);
  assert.ok(!/useEffect\(/.test(ctx), 'issue context must not trigger extra effects on load');
  assert.deepEqual(
    [...ctx.matchAll(/invoke\('([A-Za-z]+)'/g)].map((m) => m[1]).sort(),
    ['linkRequirement'],
    'issue context only invokes user-triggered quick link (getIssueTrace comes from useIssueTrace)',
  );
  const panel = fs.readFileSync(path.join(dir, 'issuePanel.jsx'), 'utf8');
  assert.deepEqual(
    [...panel.matchAll(/invoke\('([A-Za-z]+)'/g)].map((m) => m[1]).sort(),
    ['acknowledgeFinding', 'createFixTask', 'linkRequirement', 'markNoReq', 'refreshSingleRequirement', 'unlinkRequirement'],
    'panel only invokes user-action resolvers (getIssueTrace comes from useIssueTrace)',
  );
  assert.match(panel, /useIssueTrace\(issueKey\)/);
});

test('evidence helpers ignore invalid elements instead of throwing or printing "undefined"', async () => {
  const { formatEvidenceLines, evidenceView, isEvidenceItem } = await helpers();
  const mixed = [null, undefined, 'oops', 42, [], {}, { foo: 1 }, ev('price', 100, 120), { expected: 'a', actual: 'b' }];
  const lines = formatEvidenceLines(mixed);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'Price: built against 120 → now required 100 (changed 2026-12-01 10:00 UTC by pm)');
  assert.equal(lines[1], 'built against b → now required a');
  for (const l of lines) assert.ok(!l.includes('undefined'), l);
  assert.deepEqual(formatEvidenceLines([null, 'x', {}]), ['No evidence recorded']);
  assert.deepEqual(formatEvidenceLines('not an array'), ['No evidence recorded']);
  const v = evidenceView([null, 'x', ev('color', 'red', 'blue')]);
  assert.equal(v.lines.length, 1);
  assert.equal(v.hiddenCount, 0);
  assert.equal(v.canToggle, false);
  assert.equal(isEvidenceItem({ field: 'f' }), true);
  assert.equal(formatEvidenceLines([{ field: 7, expected: 1, actual: 2, changedBy: {} }])[0], 'built against 2 → now required 1', 'non-string field/author ignored');
});

test('truncateText: max < 2 returns just the ellipsis; short text is untouched', async () => {
  const { truncateText } = await helpers();
  assert.equal(truncateText('abcdef', 1), '…');
  assert.equal(truncateText('abcdef', 0), '…');
  assert.equal(truncateText('abcdef', -5), '…');
  assert.equal(truncateText('abcdef', 2), 'a…');
  assert.equal(truncateText('a', 1), 'a', 'fits, so not truncated');
  assert.equal(truncateText('', 0), '');
});

test('truncateText: grapheme-safe for ZWJ family emoji and flags (when Intl.Segmenter exists)', { skip: typeof Intl.Segmenter !== 'function' }, async () => {
  const { truncateText, textUnits } = await helpers();
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'; // 👨‍👩‍👧‍👦 = 7 code points, 1 grapheme
  assert.equal(textUnits(family).length, 1);
  assert.equal(truncateText(family, 1), family, 'one grapheme fits in max=1');
  const s = family.repeat(5) + '🇹🇼'.repeat(5);
  const t = truncateText(s, 4);
  assert.equal(t, family.repeat(3) + '…');
  assert.equal(textUnits(t).length, 4);
  assert.equal(truncateText('🇹🇼🇹🇼🇹🇼', 2), '🇹🇼…', 'flag not split into regional indicators');
});

test('scoreView: maps Healthy/Watch/At risk to success/moved/removed and tolerates missing fields', async () => {
  const { scoreView, computeFallbackScore, DEFAULT_SCORE_FORMULA } = await helpers();

  const healthy = scoreView({ value: 92, label: 'Healthy', formula: 'Custom formula' });
  assert.deepEqual(healthy, {
    available: true,
    value: 92,
    displayValue: '92',
    label: 'Healthy',
    appearance: 'success',
    formula: 'Custom formula',
  });

  const watch = scoreView({ value: 65, label: 'Watch' });
  assert.equal(watch.appearance, 'moved');
  assert.equal(watch.label, 'Watch');
  assert.equal(watch.formula, DEFAULT_SCORE_FORMULA);

  const atRisk = scoreView({ value: 20, label: 'At risk' });
  assert.equal(atRisk.appearance, 'removed');
  assert.equal(atRisk.label, 'At risk');

  // Clamping and derived label when label is omitted or invalid
  const clampedHigh = scoreView({ value: 145 });
  assert.equal(clampedHigh.value, 100);
  assert.equal(clampedHigh.label, 'Healthy');
  assert.equal(clampedHigh.appearance, 'success');

  const clampedLow = scoreView({ value: -12, label: 'Unknown' });
  assert.equal(clampedLow.value, 0);
  assert.equal(clampedLow.label, 'At risk');
  assert.equal(clampedLow.appearance, 'removed');

  // Missing or invalid score payloads
  for (const bad of [null, undefined, {}, { value: '80' }, { value: Number.NaN }]) {
    const res = scoreView(bad);
    assert.equal(res.available, false);
    assert.equal(res.value, null);
    assert.equal(res.displayValue, '—');
    assert.equal(res.appearance, 'default');
  }

  // Fallback score matches the backend formula (weights 4/1.5/0.5, acknowledged half, exp decay, caps)
  const fb = computeFallbackScore([
    { severity: 'high', status: 'open' }, // 4
    { severity: 'medium', status: 'acknowledged' }, // 0.75
    { severity: 'low', status: 'open' }, // 0.5
    { severity: 'high', status: 'resolved' }, // 0
  ]);
  assert.equal(fb.value, 79); // round(100·e^-0.0525) = 95, open high caps at 79
  assert.equal(fb.label, 'Watch');
  const { scoreFindings } = require('../src/engine/health');
  const mix = (h, m, l) => [
    ...Array.from({ length: h }, () => ({ severity: 'high', status: 'open' })),
    ...Array.from({ length: m }, () => ({ severity: 'medium', status: 'open' })),
    ...Array.from({ length: l }, () => ({ severity: 'low', status: 'acknowledged' })),
  ];
  for (const [h, m, l] of [[0, 0, 0], [1, 0, 0], [0, 5, 0], [26, 26, 1], [3, 7, 9], [0, 0, 4], [60, 0, 0]]) {
    assert.equal(computeFallbackScore(mix(h, m, l)).value, scoreFindings(mix(h, m, l)).value, `fallback == backend for ${h}/${m}/${l}`);
  }
  assert.ok(DEFAULT_SCORE_FORMULA.includes('79'));
});

test('trendText: formats new/resolved counts, timestamp, and optional score delta', async () => {
  const { trendText } = await helpers();

  assert.equal(trendText(null), null);
  assert.equal(trendText(undefined), null);
  assert.equal(trendText({ previousScanAt: null, openedSinceLast: 2, resolvedSinceLast: 1, scoreDelta: -15 }), null);

  assert.equal(
    trendText({
      previousScanAt: '2026-12-06T08:30:00.000Z',
      openedSinceLast: 3,
      resolvedSinceLast: 1,
      scoreDelta: -15,
    }),
    '+3 new, -1 resolved since 2026-12-06 08:30 UTC (score -15)',
  );

  assert.equal(
    trendText({
      previousScanAt: '2026-12-06T08:30:00.000Z',
      openedSinceLast: 0,
      resolvedSinceLast: 2,
      scoreDelta: 20,
    }),
    '+0 new, -2 resolved since 2026-12-06 08:30 UTC (score +20)',
  );

  assert.equal(
    trendText({
      previousScanAt: '2026-12-06T08:30:00.000Z',
      openedSinceLast: 0,
      resolvedSinceLast: 0,
      scoreDelta: 0,
    }),
    '+0 new, -0 resolved since 2026-12-06 08:30 UTC (score 0)',
  );

  assert.equal(
    trendText({
      previousScanAt: '2026-12-06T08:30:00.000Z',
      openedSinceLast: 1,
      resolvedSinceLast: 0,
      scoreDelta: null,
    }),
    '+1 new, -0 resolved since 2026-12-06 08:30 UTC',
  );
});

test('evidenceLink and evidenceView: link only https://www.notion.so/ page URLs', async () => {
  const { evidenceLink, evidenceView } = await helpers();

  const notionEv = {
    field: 'offerPrice',
    expected: 99,
    actual: 89,
    changedAt: '2026-12-06T09:00:00.000Z',
    changedBy: 'alice',
    source: 'notion',
    url: 'https://www.notion.so/abcdef0123456789abcdef0123456789',
  };
  assert.deepEqual(evidenceLink(notionEv), {
    url: 'https://www.notion.so/abcdef0123456789abcdef0123456789',
    label: 'Open in Notion',
  });

  // Only https://www.notion.so/<page id> is linked (the only URL shape the backend produces).
  for (const url of [
    'https://notion.so/page123',
    'http://www.notion.so/abc',
    'https://evil.notion.site/abc',
    'https://www.notion.so.evil.com/abc',
    'https://www.notion.so/abc?x=1',
    'https://www.notion.so/abc def',
    'https://example.com/abc',
    'javascript:alert(1)',
  ]) {
    assert.equal(evidenceLink({ field: 'x', expected: 1, actual: 2, source: 'notion', url }), null, url);
  }
  assert.equal(evidenceLink({ field: 'x', expected: 1, actual: 2, source: 'confluence', url: 'https://x.atlassian.net/wiki/1' }), null);
  assert.equal(evidenceLink({ field: 'x', expected: 1, actual: 2 }), null);

  const view = evidenceView([notionEv, ev('discountPct', '10%', '15%')]);
  assert.equal(view.items.length, 2);
  assert.equal(view.items[0].url, notionEv.url);
  assert.equal(view.items[0].linkLabel, 'Open in Notion');
  assert.equal(view.items[1].url, null);
  assert.equal(view.items[1].linkLabel, null);
});

test('evidence orientation: expected = now required, actual = built against (old → new reading)', async () => {
  const { formatEvidenceItem, EVIDENCE_COLUMN_LABEL } = await helpers();
  assert.equal(EVIDENCE_COLUMN_LABEL, 'Evidence (built against → now required)');
  const line = formatEvidenceItem({ field: 'offerPrice', expected: 899, actual: 999, changedAt: '2026-12-06T09:00:00.000Z', changedBy: 'alice' });
  assert.equal(line, 'Offer price: built against 999 → now required 899 (changed 2026-12-06 09:00 UTC by alice)');
  assert.equal(formatEvidenceItem({ field: 'f', expected: 'new', actual: 'old', changedBy: 'bob' }), 'F: built against old → now required new (changed by bob)');
});

test('notionPageUrl: trims and accepts only backend Notion page URLs', async () => {
  const { notionPageUrl } = await helpers();
  assert.equal(notionPageUrl(' https://www.notion.so/abcdef0123456789abcdef0123456789 '), 'https://www.notion.so/abcdef0123456789abcdef0123456789');
  assert.equal(notionPageUrl('https://www.notion.so/'), null);
  assert.equal(notionPageUrl(null), null);
  assert.equal(notionPageUrl('https://notion.so/x'), null);
});

test('findingStatusLabel: business-readable status text', async () => {
  const { findingStatusLabel } = await helpers();
  assert.equal(findingStatusLabel('open'), 'Open');
  assert.equal(findingStatusLabel(undefined), 'Open');
  assert.equal(findingStatusLabel('acknowledged'), 'Acknowledged');
  assert.equal(findingStatusLabel('resolved'), 'Resolved');
});

test('resetResultView: full success, partial reset (ok:false with missing/reasons/error) and junk input', async () => {
  const { resetResultView } = await helpers();
  const ok = resetResultView({ ok: true, deleted: ['DL-1', 'DL-2'], kept: [], missing: ['DL-3'], reasons: {}, kvsCleared: 5 }, 'DL');
  assert.equal(ok.appearance, 'success');
  assert.match(ok.title, /DL/);
  assert.match(ok.body, /Deleted 2 demo work item\(s\): DL-1, DL-2\./);
  assert.match(ok.body, /Already gone: DL-3\./);
  assert.match(ok.body, /settings were kept/);

  const partial = resetResultView(
    {
      ok: false,
      deleted: ['DL-1'],
      kept: ['DL-4', 'DL-5'],
      missing: [],
      reasons: { 'DL-4': 'no permission to delete issues', 'DL-5': 'label drift-ledger-demo was removed' },
      error: 'Could not delete DL-4 (no permission to delete issues); they stay recorded so Reset demo can be retried.',
    },
    'DL',
  );
  assert.equal(partial.appearance, 'warning');
  assert.match(partial.title, /partly reset/);
  assert.match(partial.body, /DL-4 \(no permission to delete issues\)/);
  assert.match(partial.body, /DL-5 \(label drift-ledger-demo was removed\)/);
  assert.match(partial.body, /Could not delete DL-4/);
  assert.match(partial.body, /run Reset demo again/);

  for (const junk of [null, undefined, 'x', { deleted: 'nope', kept: [null, 3] }]) {
    const v = resetResultView(junk, 'DL');
    assert.equal(v.appearance, 'success');
    assert.ok(!/undefined|null/.test(v.body), v.body);
  }
  const noErr = resetResultView({ ok: false, deleted: [], kept: ['DL-9'], reasons: {} }, 'DL');
  assert.match(noErr.body, /Kept: DL-9\./);
  assert.match(noErr.body, /Some work items could not be deleted/);
});

test('notionTestSummary: shows hasMore and tolerates missing fields', async () => {
  const { notionTestSummary } = await helpers();
  assert.equal(notionTestSummary({ ok: true, databaseTitle: 'Requirements', rowCount: 10, hasMore: true }), 'Database "Requirements": read a sample of 10 row(s); the database has more.');
  assert.equal(notionTestSummary({ ok: true, databaseTitle: 'R', rowCount: 3, hasMore: false }), 'Database "R": read 3 row(s).');
  assert.equal(notionTestSummary({}), 'Database "(untitled database)": read 0 row(s).');
});

test('frontend wiring: every invoke() name exists in the resolver, with the expected payload keys', () => {
  const { buildHandlers } = require('../src/resolvers/index.js');
  const names = new Set(Object.keys(buildHandlers(() => ({}))));
  const dir = path.join(__dirname, '..', 'src', 'frontend');
  const used = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsx'))) {
    for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/invoke\('([A-Za-z]+)'/g)) used.add(m[1]);
  }
  for (const n of used) assert.ok(names.has(n), `resolver ${n} is defined`);
  for (const n of ['getOverview', 'runScan', 'loadDemo', 'resetDemo', 'acknowledgeFinding', 'createFixTask', 'saveConfig', 'getAdminSettings', 'saveNotionToken', 'clearNotionToken', 'testNotionConnection', 'getIssueTrace', 'linkRequirement']) {
    assert.ok(used.has(n), `frontend calls ${n}`);
  }
  const page = fs.readFileSync(path.join(dir, 'projectPage.jsx'), 'utf8');
  assert.match(page, /invoke\('resetDemo', \{\s*projectKey,\s*confirm: RESET_DEMO_CONFIRM_PHRASE,?\s*\}\)/);
  assert.match(page, /isDisabled=\{resetSubmitting \|\| resetConfirmBlocked\}/, 'Reset button disabled until RESET is typed');
  assert.match(page, /resetResultView\(res, projectKey\)/, 'ok:false partial reset is reported, not swallowed');
  assert.match(page, /res\?\.noop/, 'loadDemo noop is reported');
  const admin = fs.readFileSync(path.join(dir, 'adminPage.jsx'), 'utf8');
  assert.match(admin, /invoke\('saveNotionToken', \{ token: trimmed \}\)/);
  assert.match(admin, /invoke\('testNotionConnection', \{ databaseId: dbId \}\)/);
  assert.match(admin, /notionTestSummary\(testResult\)/, 'hasMore is shown');
  const resolverSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'resolvers', 'index.js'), 'utf8');
  assert.match(resolverSrc, /fieldAliases:\s*payload\s*&&\s*payload\.fieldAliases/, 'saveConfig forwards fieldAliases');
  assert.match(resolverSrc, /strictAllowlist:\s*payload\s*&&\s*payload\.strictAllowlist/, 'admin resolvers forward strictAllowlist');
});

test('admin page: the password Textfield is never prefilled from the server and is cleared after save', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'adminPage.jsx'), 'utf8');
  const field = admin.match(/<Textfield\s+name="notionToken"[\s\S]*?\/>/);
  assert.ok(field, 'token field exists');
  assert.match(field[0], /type="password"/);
  assert.match(field[0], /value=\{tokenInput\}/);
  assert.ok(!/defaultValue/.test(field[0]));
  assert.match(admin, /useState\(''\);\n\s*const \[savingToken/, 'tokenInput starts empty');
  const setters = [...admin.matchAll(/setTokenInput\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(setters)].sort(), ["''", 'e.target.value'].sort(), 'only cleared or set from user typing');
});

test('UI copy: product name is always "Drift Ledger" and engineer-only jargon is gone', () => {
  const dir = path.join(__dirname, '..', 'src', 'frontend');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsx'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/Drift ?ledger|DriftLedger|drift Ledger/.test(src.replace(/Drift Ledger|drift-ledger/g, '')), `${f}: product name spelled "Drift Ledger"`);
    for (const bad of ['expected -> actual', 'deterministic rule engine', 'append-only ledger', 'Forge KVS']) {
      assert.ok(!src.includes(bad), `${f}: no "${bad}" in UI copy`);
    }
  }
});

test('formatAuthor: replaces raw Notion UUIDs with "Notion editor" while keeping human names', async () => {
  const { formatAuthor, formatEvidenceItem } = await helpers();
  assert.equal(formatAuthor('96afb87c-909e-4d7a-a1a4-05337e207534'), 'Notion editor');
  assert.equal(formatAuthor('Mei Chen'), 'Mei Chen');
  assert.equal(formatAuthor('  '), null);
  assert.equal(formatAuthor(null), null);
  const line = formatEvidenceItem({
    field: 'discountPct',
    actual: 20,
    expected: 25,
    changedAt: '2026-12-07T15:06:00Z',
    changedBy: '96afb87c-909e-4d7a-a1a4-05337e207534',
  });
  assert.ok(line.includes('by Notion editor'), line);
  assert.ok(!line.includes('96afb87c'), line);
});

test('buildPackSeverityChartData and groupFindingsByRequirement: chart and impact radar aggregation', async () => {
  const { buildPackSeverityChartData, groupFindingsByRequirement, structuredEvidenceRows, reworkRiskHint } = await helpers();
  const sample = [
    {
      id: 'F-1',
      severity: 'high',
      status: 'open',
      pack: 'campaign',
      requirementId: 'REQ-N01',
      workItemKey: 'DL-14',
      evidence: [{ field: 'discountPct', actual: 20, expected: 25, url: 'https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614', changedBy: '96afb87c-909e-4d7a-a1a4-05337e207534' }],
    },
    { id: 'F-2', severity: 'medium', status: 'open', pack: 'campaign', requirementId: 'REQ-N01', workItemKey: 'DL-16', evidence: [] },
    { id: 'F-3', severity: 'low', status: 'resolved', pack: 'core', requirementId: 'REQ-X', workItemKey: 'DL-99', evidence: [] },
  ];
  const chart = buildPackSeverityChartData(sample);
  assert.deepEqual(chart, [
    { pack: 'Campaign', severity: 'High', count: 1 },
    { pack: 'Campaign', severity: 'Medium', count: 1 },
  ]);

  const groups = groupFindingsByRequirement(sample);
  assert.equal(groups[0].requirementId, 'REQ-N01');
  assert.deepEqual(groups[0].workItems, ['DL-14', 'DL-16']);
  assert.equal(groups[0].high, 1);
  assert.equal(groups[0].medium, 1);
  assert.equal(groups[0].notionUrl, 'https://www.notion.so/42ed941b6cd7816ca05ac81b7ccc9614');

  const diffRows = structuredEvidenceRows(sample[0].evidence);
  assert.equal(diffRows.length, 1);
  assert.equal(diffRows[0].fieldLabel, 'Discount (%)');
  assert.equal(diffRows[0].builtAgainst, '20');
  assert.equal(diffRows[0].nowRequired, '25');
  assert.equal(diffRows[0].changedBy, 'Notion editor');
  const risk = reworkRiskHint('campaign', 'high');
  assert.equal(risk.appearance, 'error');
  assert.match(risk.text, /promotion/i);
});

test('v3.0 frontend helpers: formatRuleLabel, parseWatchedFields, strict 32-hex Notion URL, trendText updated & mdCell escaping', async () => {
  const { formatRuleLabel, parseWatchedFields, notionPageUrl, trendText, formatAuditMarkdown, formatAuditCsv } = await helpers();

  assert.equal(formatRuleLabel('REQ_CHANGED_AFTER_START'), 'Brief updated after start');
  assert.equal(formatRuleLabel('CAMPAIGN_CREATIVE_STALE'), 'Stale finished creative');
  assert.equal(formatRuleLabel('CUSTOM_NEW_CHECK'), 'Custom new check');

  assert.deepEqual(
    parseWatchedFields('Steel Grade, budgetCap\nDiscount (%), __proto__, constructor, prototype, steel grade'),
    ['steelGrade', 'budgetCap', 'discountPct'],
  );

  assert.equal(notionPageUrl('https://www.notion.so/shortid'), null);
  assert.equal(notionPageUrl('https://www.notion.so/abcdef0123456789abcdef0123456789'), 'https://www.notion.so/abcdef0123456789abcdef0123456789');

  assert.equal(
    trendText({ previousScanAt: '2026-12-07T00:00:00Z', openedSinceLast: 1, resolvedSinceLast: 2, updatedSinceLast: 3, scoreDelta: -5 }),
    '+1 new, -2 resolved, 3 updated since 2026-12-07 00:00 UTC (score -5)',
  );

  const md = formatAuditMarkdown({
    projectKey: 'DL`|<test>',
    score: { value: 79, label: 'Watch' },
    lastScanAt: '2026-12-07T00:00:00Z',
    findings: [
      {
        id: 'F-1',
        severity: 'high',
        status: 'open',
        pack: 'campaign',
        ruleId: 'KEY_FIELD_MISMATCH',
        requirementId: 'REQ-N01',
        workItemKey: 'DL-14',
        workItemSummary: 'Hero banner `v1`',
        workItemStatus: 'Done',
        workItemAssignee: 'Mei Chen',
        evidence: [{ field: 'offerPrice', actual: 1280, expected: 1200 }],
      },
    ],
  });
  assert.ok(md.includes('DL\\`\\|\\<test\\>'), md);
  assert.ok(md.includes('Mei Chen') && md.includes('Hero banner \\`v1\\` (Done)'), md);

  const csv = formatAuditCsv([
    {
      id: 'F-1',
      severity: 'high',
      status: 'open',
      pack: 'campaign',
      ruleId: 'KEY_FIELD_MISMATCH',
      requirementId: 'REQ-N01',
      workItemKey: 'DL-14',
      workItemSummary: 'Hero banner',
      workItemStatus: 'Done',
      workItemAssignee: 'Mei Chen',
      evidence: [{ field: 'offerPrice', actual: 1280, expected: 1200 }],
    },
  ]);
  assert.ok(csv.includes('WorkItemSummary,WorkItemStatus,WorkItemAssignee') && csv.includes('RecommendedAction'), csv);
  assert.ok(csv.includes('Mei Chen') && csv.includes('Offer price'), csv);
});

test('v3.0.1 filterFindings matches workItemSummary, workItemAssignee, requirementTitle & rule label', async () => {
  const { filterFindings } = await helpers();
  const list = [
    {
      id: 'F-1',
      severity: 'high',
      status: 'open',
      pack: 'campaign',
      ruleId: 'REQ_CHANGED_AFTER_START',
      requirementId: 'REQ-N01',
      requirementTitle: 'Double 12 Serum Bundle',
      workItemKey: 'DL-14',
      workItemSummary: 'Hero Banner Refresh',
      workItemAssignee: 'Mei Chen',
      evidence: [{ field: 'offerPrice', actual: 1280, expected: 1200 }],
    },
    {
      id: 'F-2',
      severity: 'low',
      status: 'open',
      pack: 'core',
      ruleId: 'ORPHAN_WORK_ITEM',
      requirementId: null,
      requirementTitle: '',
      workItemKey: 'DL-22',
      workItemSummary: 'Unlinked Spike',
      workItemAssignee: 'Alex Wu',
      evidence: [],
    },
  ];
  assert.deepEqual(filterFindings(list, { query: 'Hero Banner' }).map((f) => f.id), ['F-1']);
  assert.deepEqual(filterFindings(list, { query: 'mei chen' }).map((f) => f.id), ['F-1']);
  assert.deepEqual(filterFindings(list, { query: 'Serum Bundle' }).map((f) => f.id), ['F-1']);
  assert.deepEqual(filterFindings(list, { query: 'Brief updated after start' }).map((f) => f.id), ['F-1']);
});
