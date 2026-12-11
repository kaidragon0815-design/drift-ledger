<!-- Drift Ledger — Verification & Status Ledger. Created 2026-12-11. Every metric below is directly observed from repository tests, linters, and Forge deployments. -->
# Drift Ledger — Verification & Status Ledger

This status ledger separates what has been **live-verified** on a Jira Cloud + Notion instance, what is **automated unit/integration verified**, and what remains **pending platform provisioning**. Numbers reflect observed results only.

## 1. Capability Verification Ledger

| Surface / Capability | Verification Status | Verified Evidence / Scope |
|---|---|---|
| **Core Rule Engine (`R1`–`R7`)** | ✅ Automated Verified + ✅ Live-Verified | Pure JS engine (`src/engine/rules.js`), zero `@forge/*` imports, zero LLM calls. Verified across `test/rules.test.js`, `test/packs.test.js`, `test/sprint-hardening.test.js`. |
| **4 Industry Packs (`campaign`, `mold-eco`, `print-proof`, `insurance`)** | ✅ Automated Verified + ✅ Live-Verified | Cosmetic normalization, future `revEffectiveDate` / `effectiveDate` handling, proof mismatch & creative stale detection (`test/packs.test.js`, `test/demo.test.js`). |
| **Append-Only SHA-256 Hash-Chained Ledger & Replay (`src/storage.js`, `src/engine/ledger.js`)** | ✅ Automated Verified + ✅ Live-Verified | 200-entry chunked KVS, bounded `mapLimit` reads, verifiable SHA-256 hash chain (`prevHash` → `hash`, verified via `verifyLedgerIntegrity`), `FINDING_OPENED` / `FINDING_UPDATED` / `FINDING_ACKNOWLEDGED` (with optional `expiresAt` auto-reopen & `reasonCode`) / `FINDING_RESOLVED`, `allowResolve` source-failure safety (`test/ledger.test.js`, `test/sprint-hardening.test.js`, `test/v31-champion.test.js`). |
| **Native Jira Workflow Ship Gates (`manifest.yml`, `src/service.js`)** | ✅ Automated Verified + ✅ Dual-Env Deployed (`dev 2.11.0 / prod 2.3.0`) | Zero-cold-start `jira:workflowValidator` expressions (`drift-ledger-ship-gate` blocking `openHigh > 0` & `drift-ledger-strict-gate` blocking `openHigh > 0 || openMedium > 0`) synced to `issue.properties['drift-ledger.status']` on interactive scans/updates (skipped on background runs), plus optional `drift-high` label sync with self-label loop guard (`test/manifest.test.js`, `test/v31-champion.test.js`). |
| **Jira UI Kit — Project Page (`jira:projectPage`)** | ✅ Automated Verified + ✅ Dual-Env Deployed (`dev 2.11.0 / prod 2.3.0`) | Three-tier semantic `xcss` Drift Score bar, **Hash chain verified** badge, semantic `#DE350B / #FF991F / #6B778C` pack chart, clickable 4-column `<Grid>` KPI cards, `<Grid>` Filter Toolbar (zero inline `style=`), 5-column table, `DiffDetailModal` (with **Blocks Ship Gate** callout), Impact Radar expand/collapse drill-down, Version Timeline, Audit Exports (`Executive Summary` Markdown with ledger hash verification + CWE-1236 CSV), Ack expiry dates, and Settings & Demo (up to 8 Notion DBs, custom ID prefixes, `syncLabels`, Workflow Gate guide, `DELETE <PROJECT_KEY>` + `drift-ledger.status` cleanup). |
| **Jira UI Kit — Issue Panel & Context (`jira:issuePanel`, `jira:issueContext`)** | ✅ Automated Verified + ✅ Dual-Env Deployed (`dev 2.11.0 / prod 2.3.0`) | Live **Ship gate: Ready / Blocked** lozenge, green `In sync` strictly on 0 findings & 0 versions behind, neutral `Not linked` / `Requirement not found` states, searchable requirement `<Select>` + bidirectional manual/list toggle + multi-prefix ID linker (`REQ`, `ECO`, `CTL`, `SOW`) + re-baseline flow, `Open in Notion`, 4-column table, inline `Inspect diff` / `Create fix` (`Relates` link) / `Acknowledge` (with expiry date) modals (`test/frontend-helpers.test.js`). |
| **Jira UI Kit — Admin Settings (`jira:adminPage`)** | ✅ Automated Verified + ✅ Dual-Env Deployed (`dev 2.11.0 / prod 2.3.0`) | Encrypted `kvs.setSecret` storage, last-4-char + `savedBy` display only, **Project access allowlist** (`saveAdminPolicy`), read-only `Test connection`, and **Background auto-scan health** diagnostics (`test/upgrade.test.js`). |
| **Confluence & Notion Adapters + Jira Attachments (`src/adapters/`)** | ✅ Automated Verified + ✅ Live-Verified (Notion) | Confluence XHTML & ADF parser with Unicode/CJK headers & custom prefixes (`test/adapters.test.js`, `test/v31-champion.test.js`); Notion API `2025-09-03` multi-DB loading (up to 8 DBs), `files`/`relation`/`rollup`/`date.end`, formula dates, `/v1/users/{id}` display name resolution, and normalized Jira attachment fingerprints (`test/notion-demo.test.js`, `test/v31-champion.test.js`). |
| **Background Auto-Scan Triggers (`scheduledTrigger`, `avi:jira:updated:issue`)** | ✅ Automated Verified (`forge lint` + Unit Tests) | Opt-in hourly scheduled scan (`autoScan: false` default, cursor rotation, 25s budget) & issue-update trigger (changelog filtering, self-label loop filtering, lease-guarded 60s cooldown, `asApp` security-level filtering) verified in `test/sprint-hardening.test.js`. |
| **Security & 3-Tier RBAC Hardening** | ✅ Automated Verified | Fail-closed `ADMINISTER`, `ADMINISTER_PROJECTS`, `EDIT_ISSUES`, `CREATE_ISSUES`, `BROWSE_PROJECTS` gates; `CONFIRM` / `RESET` / `DELETE <PROJECT_KEY>` confirmation checks; CWE-1236 CSV neutralization; prototype-key blacklists; Unicode entity bounds; secret redaction (`test/review-fixes.test.js`, `test/review-win.test.js`, `test/sprint-hardening.test.js`). |
| **Rovo Agent & Read-Only MCP (`rovo:agent`, `rovo:mcp`, 5 actions)** | ⏳ Ready — Pending Site Rovo Provisioning | Manifest (`app.rovo`, `rovo:agent`, `rovo:mcp`), prompt rules, `runtimeContext` fallback, `proofMode: 'deterministic'`, structured `proofChain`, and `confirmed: true` write gates pass `forge lint` (`0` issues) & `test/actions.test.js`. Live Rovo Chat execution awaits a Rovo-provisioned site (`Rovo Standard Beta` billing active on dev org, `User count: 0`). |

## 2. Observed Engineering & Performance Metrics

| Metric | Observed Result | Source / Benchmark |
|---|---|---|
| **ESLint (`npm run lint`)** | `0` errors | `eslint src test eslint.config.js` |
| **Automated Test Suite (`npm test`)** | **`185` tests passing (`0` failed)** | `node --test "test/**/*.test.js"` (`v3.1.0`) |
| **Forge Manifest Validation (`forge lint`)** | `0` errors, `0` warnings (`No issues found.`) | Forge CLI `16.1.0` |
| **Offline Manifest Schema Check** | `success: true`, `0` errors | `node scripts/validate-manifest-offline.js` |
| **Paired Cosmetic vs. Real Drift Regression** | `0` cosmetic false positives · `100%` real drift detected | `test/sprint-hardening.test.js` (`REQ-C10` ↔ `DL-20`) |
| **Engine Scale Benchmark (100 reqs × 200 items, 4 packs)** | **`< 15 ms`** (`4–14 ms` observed) generating `650` findings (`< 500 ms` budget) | `test/sprint-hardening.test.js` |
| **Issue Trace Latency Parallelization (40 ms/RT sim)** | **`254 ms → 85 ms`** (`<= 2` serial round trips) | `test/perf.test.js` |
| **Live Notion Dev Scan (`REQ-N01`–`REQ-N05`)** | **`2.32 s`** end-to-end (`58 ms` engine compute) | Live dev logs on `driftledger417.atlassian.net` (`DL`) |
| **Dual-Env Forge Deploy (`v3.1.0` Release)** | **`development 2.11.0` & `production 2.3.0` Success** | Verified via `forge deploy list -e development` & `forge deploy list -e production` |

## 3. Known Boundaries & Honest Disclosures

- Interactive Jira/Confluence operations always run as `api.asUser()`. Only opt-in project `autoScan` runs use read-only `api.asApp()` for background Jira/Confluence reads.
- Live Rovo Chat interactive runs were not possible on `driftledger417.atlassian.net` because Atlassian has not provisioned Rovo seats on the free dev site (`User count: 0` despite `Rovo Standard Beta` billing activation).
- `searchProjectIssues` scans up to `500` issues per scan (`maxPages = 20`, with truncation guarding via `scopeWorkItemKeys`), and Notion history tracking caps at `500` (`MAX_TRACKED_REQS`) requirements per project with bounded pruning concurrency.
