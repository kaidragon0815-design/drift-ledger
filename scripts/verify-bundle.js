// Drift Ledger — zero-dependency offline SOC 2 / ledger JSON bundle verifier. Created 2026-12-06.
// Usage: node scripts/verify-bundle.js <bundle.json>
'use strict';

const fs = require('node:fs');
const { verifyLedgerIntegrity } = require('../src/engine/ledger');

function verifyBundleObject(bundle) {
  if (!bundle || !Array.isArray(bundle.entries)) {
    return { ok: false, error: 'Invalid audit bundle: missing entries array' };
  }
  const integrity = verifyLedgerIntegrity(bundle.entries);
  const last = bundle.entries.length ? [...bundle.entries].sort((a, b) => (a.seq || 0) - (b.seq || 0)).at(-1) : null;
  const declaredHead = bundle.summary && bundle.summary.headHash ? bundle.summary.headHash : null;
  const headMatches = !declaredHead || (last && last.hash === declaredHead);
  return {
    ok: integrity.verified && headMatches,
    projectKey: bundle.projectKey || null,
    schema: bundle.schema || null,
    partialExport: Boolean(bundle.partialExport),
    checkpointIssueKey: bundle.checkpointIssueKey || null,
    headHash: (last && last.hash) || null,
    headMatches,
    integrity,
  };
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/verify-bundle.js <bundle.json>');
    process.exit(2);
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const result = verifyBundleObject(raw);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

module.exports = { verifyBundleObject };
