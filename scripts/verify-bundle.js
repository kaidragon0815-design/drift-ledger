// Drift Ledger — zero-dependency offline SOC 2 / ledger JSON bundle verifier. Created 2026-12-06.
// Usage: node scripts/verify-bundle.js <bundle.json> [--expected-head <hash>] [--hmac-key <hex>] [--prev-seq <n> --prev-head <hash>] [--prev-size <n> --prev-root <hex>]
'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { verifyLedgerIntegrity, computeMerkleRoot, verifyConsistencyPrefix, buildConsistencyProof, verifyConsistencyProof } = require('../src/engine/ledger');

function timingSafeStrEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

function parseCliArgs(argv) {
  const out = { file: null, expectedHead: null, hmacKey: null, prevSeq: null, prevHead: null, prevSize: null, prevRoot: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--expected-head' && argv[i + 1]) {
      out.expectedHead = argv[++i];
    } else if (a === '--hmac-key' && argv[i + 1]) {
      out.hmacKey = argv[++i];
    } else if (a === '--prev-seq' && argv[i + 1]) {
      out.prevSeq = Number(argv[++i]);
    } else if (a === '--prev-head' && argv[i + 1]) {
      out.prevHead = argv[++i];
    } else if (a === '--prev-size' && argv[i + 1]) {
      out.prevSize = Number(argv[++i]);
    } else if (a === '--prev-root' && argv[i + 1]) {
      out.prevRoot = argv[++i];
    } else if (!a.startsWith('-') && !out.file) {
      out.file = a;
    }
  }
  return out;
}

function verifyBundleObject(bundle, { expectedHead = null, hmacKey = null, prevSeq = null, prevHead = null, prevSize = null, prevRoot = null } = {}) {
  if (!bundle || !Array.isArray(bundle.entries)) {
    return { ok: false, error: 'Invalid audit bundle: missing entries array' };
  }
  const integrity = verifyLedgerIntegrity(bundle.entries, hmacKey ? { hmacKey } : {});
  const last = bundle.entries.length ? [...bundle.entries].sort((a, b) => (a.seq || 0) - (b.seq || 0)).at(-1) : null;
  const declaredHead = bundle.summary && bundle.summary.headHash ? bundle.summary.headHash : null;
  const headMatches = bundle.entries.length === 0 ? !declaredHead : Boolean(declaredHead && last && timingSafeStrEqual(last.hash, declaredHead));
  const checkpointMatches = !expectedHead || Boolean(last && timingSafeStrEqual(last.hash, expectedHead));
  const actualHmacCount = bundle.entries.filter((e) => Boolean(e && e.hmac)).length;
  const declaredHmacCount =
    bundle.summary && typeof bundle.summary.hmacProtectedCount === 'number' ? bundle.summary.hmacProtectedCount : null;
  const hmacCountMatches = declaredHmacCount === null || actualHmacCount >= declaredHmacCount;
  const merkleRoot = computeMerkleRoot(bundle.entries);
  const declaredMerkleRoot = bundle.summary && Object.prototype.hasOwnProperty.call(bundle.summary, 'merkleRoot') ? bundle.summary.merkleRoot : undefined;
  const merkleMatches =
    declaredMerkleRoot === undefined || (merkleRoot === null ? declaredMerkleRoot === null : timingSafeStrEqual(declaredMerkleRoot, merkleRoot));
  const consistency = prevSeq != null && prevHead ? verifyConsistencyPrefix(bundle.entries, { seq: Number(prevSeq), headHash: prevHead }) : null;
  const consistencyMatches = !consistency || Boolean(consistency.consistent);
  let rfc6962ConsistencyMatches = true;
  let rfc6962ProofLength = null;
  if (prevSize != null && prevRoot) {
    const cp = merkleRoot ? buildConsistencyProof(bundle.entries, Number(prevSize)) : null;
    rfc6962ProofLength = cp ? cp.proof.length : null;
    rfc6962ConsistencyMatches = Boolean(cp && merkleRoot && verifyConsistencyProof(cp, prevRoot, merkleRoot));
  }
  return {
    ok: integrity.verified && headMatches && checkpointMatches && hmacCountMatches && merkleMatches && consistencyMatches && rfc6962ConsistencyMatches,
    projectKey: bundle.projectKey || null,
    schema: bundle.schema || null,
    partialExport: Boolean(bundle.partialExport),
    checkpointIssueKey: bundle.checkpointIssueKey || null,
    headHash: (last && last.hash) || null,
    merkleRoot,
    headMatches,
    checkpointMatches,
    hmacCountMatches,
    merkleMatches,
    consistencyMatches,
    consistency,
    rfc6962ConsistencyMatches,
    rfc6962ProofLength,
    integrity,
  };
}

if (require.main === module) {
  const { file, expectedHead, hmacKey, prevSeq, prevHead, prevSize, prevRoot } = parseCliArgs(process.argv.slice(2));
  if (!file) {
    console.error('Usage: node scripts/verify-bundle.js <bundle.json> [--expected-head <hash>] [--hmac-key <hex>] [--prev-seq <n> --prev-head <hash>] [--prev-size <n> --prev-root <hex>]');
    process.exit(2);
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const result = verifyBundleObject(raw, { expectedHead, hmacKey, prevSeq, prevHead, prevSize, prevRoot });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

module.exports = { verifyBundleObject, parseCliArgs };
