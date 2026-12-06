// Drift Ledger — offline full manifest validation using the Forge CLI's bundled @forge/manifest (no login needed). Created 2026-12-06.
// Usage: source env.sh && node scripts/validate-manifest-offline.js
'use strict';
const path = require('node:path');
const { execSync } = require('node:child_process');
const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
const m = require(path.join(root, '@forge/cli/node_modules/@forge/manifest'));
(async () => {
  const r = await m.validate(m.ValidationTypes.FULL, 'manifest.yml');
  console.log(JSON.stringify({ success: r.success, errors: (r.errors || []).map((e) => e.message || e) }, null, 1));
  process.exit(r.success ? 0 : 1);
})();
