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
  assert.deepEqual(severityCounts([{ severity: 'high' }, { severity: 'medium' }, { severity: 'low' }, { severity: 'high' }, {}]), { high: 2, medium: 1, low: 2, total: 5 });
  assert.deepEqual(severityCounts(null), { high: 0, medium: 0, low: 0, total: 0 });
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
  assert.ok(!/invoke\(/.test(ctx), 'issue context only uses the shared hook');
  const panel = fs.readFileSync(path.join(dir, 'issuePanel.jsx'), 'utf8');
  assert.deepEqual([...panel.matchAll(/invoke\('([A-Za-z]+)'/g)].map((m) => m[1]), ['linkRequirement'], 'panel only invokes linkRequirement (on user action)');
  assert.match(panel, /useIssueTrace\(issueKey\)/);
});

test('evidence helpers ignore invalid elements instead of throwing or printing "undefined"', async () => {
  const { formatEvidenceLines, evidenceView, isEvidenceItem } = await helpers();
  const mixed = [null, undefined, 'oops', 42, [], {}, { foo: 1 }, ev('price', 100, 120), { expected: 'a', actual: 'b' }];
  const lines = formatEvidenceLines(mixed);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('price: 100 -> 120'));
  assert.equal(lines[1], 'a -> b (unknown time, unknown author)');
  for (const l of lines) assert.ok(!l.includes('undefined'), l);
  assert.deepEqual(formatEvidenceLines([null, 'x', {}]), ['No evidence recorded']);
  assert.deepEqual(formatEvidenceLines('not an array'), ['No evidence recorded']);
  const v = evidenceView([null, 'x', ev('color', 'red', 'blue')]);
  assert.equal(v.lines.length, 1);
  assert.equal(v.hiddenCount, 0);
  assert.equal(v.canToggle, false);
  assert.equal(isEvidenceItem({ field: 'f' }), true);
  assert.equal(formatEvidenceLines([{ field: 7, expected: 1, actual: 2, changedBy: {} }])[0], '1 -> 2 (unknown time, unknown author)', 'non-string field/author ignored');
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
