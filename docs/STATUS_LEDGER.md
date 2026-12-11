<!-- Drift Ledger — Verification & Status Ledger. Created 2026-12-11. Every metric below is directly observed from repository tests, linters, and Forge deployments. -->
# Drift Ledger — Verification & Status Ledger

This status ledger separates what has been **live-verified** on a Jira Cloud + Notion instance, what is **automated unit/integration verified**, and what remains **pending platform provisioning**. Numbers reflect observed results only.

## 1. Capability Verification Ledger

| Surface / Capability | Verification Status | Verified Evidence / Scope |
|---|---|---|
| **Core Rule Engine (`R1`–`R7`)** | ✅ Automated Verified + ✅ Live-Verified | Pure JS engine (`src/engine/rules.js`), zero `@forge/*` imports, zero LLM calls. Verified across `test/rules.test.js`, `test/packs.test.js`, `test/sprint-hardening.test.js`. |
| **4 Industry Packs (`campaign`, `mold-eco`, `print-proof`, `insurance`)** | ✅ Automated Verified + ✅ Live-Verified | Cosmetic normalization, future `revEffectiveDate` / `effectiveDate` handling, proof mismatch & creative stale detection (`test/packs.test.js`, `test/demo.test.js`). |
| **Append-Only KVS Ledger & Replay (`src/storage.js`, `src/engine/ledger.js`)** | ✅ Automated Verified + ✅ Live-Verified | 200-entry chunked KVS, bounded `mapLimit` reads, `FINDING_OPENED` / `FINDING_UPDATED` / `FINDING_ACKNOWLEDGED` / `FINDING_RESOLVED`, `allowResolve` source-failure safety (`test/ledger.test.js`, `test/sprint-hardening.test.js`). |
| **Jira UI Kit — Project Page (`jira:projectPage`)** | ✅ Automated Verified + ✅ Dual-Env Deployed (`dev 2.10.0 / prod 2.2.0`) | Three-tier semantic `xcss` Drift Score bar, semantic `#DE350B / #FF991F / #6B778C` pack chart, clickable 4-column `<Grid>` KPI cards, `<Grid>` Filter Toolbar (zero inline `style=`), 5-column table, `DiffDetailModal`, Impact Radar expand/collapse drill-down, Version Timeline, Audit Exports (`Executive Summary` Markdown + CWE-1236 CSV), Settings & Demo (`DELETE <PROJECT_KEY>` + optional Jira link cleanup). |
| **Jira UI Kit — Issue Panel & Context (`jira:issuePanel`, `jira:issueContext`)** | ✅ Automated Verified + ✅ Dual-Env Deployed (`dev 2.10.0 / prod 2.2.0`) | Green `In sync` strictly on 0 findings & 0 versions behind, neutral `Not linked` / `Requirement not found` states, searchable requirement `<Select>` + re-baseline flow, `Open in Notion`, 4-column table, inline `Inspect diff` / `Create fix` (`Relates` link) / `Acknowledge` modals (`test/frontend-helpers.test.js`). |
| **Jira UI Kit — Admin Settings (`jira:adminPage`)** | ✅ Automated Verified + ✅ Dual-Env Deployed (`dev 2.10.0 / prod 2.2.0`) | Encrypted `kvs.setSecret` storage, last-4-char + `savedBy` display only, **Project access allowlist** (`saveAdminPolicy`), read-only `Test connection`, and **Background auto-scan health** diagnostics (`test/upgrade.test.js`). |
| **Confluence & Notion Adapters (`src/adapters/`)** | ✅ Automated Verified + ✅ Live-Verified (Notion) | Confluence XHTML & ADF parser (`test/adapters.test.js`); Notion API `2025-09-03` data sources, formula dates, `/v1/users/{id}` display name resolution with 5-min cache, and observed `v1 → v2` version timeline (`test/notion-demo.test.js`, live `REQ-N01` → `DL-14`). |
| **Background Auto-Scan Triggers (`scheduledTrigger`, `avi:jira:updated:issue`)** | ✅ Automated Verified (`forge lint` + Unit Tests) | Opt-in hourly scheduled scan (`autoScan: false` default, cursor rotation, 25s budget) & issue-update trigger (changelog filtering, self-label loop filtering, lease-guarded 60s cooldown, `asApp` security-level filtering) verified in `test/sprint-hardening.test.js`. |
| **Security & 3-Tier RBAC Hardening** | ✅ Automated Verified | Fail-closed `ADMINISTER`, `ADMINISTER_PROJECTS`, `EDIT_ISSUES`, `CREATE_ISSUES`, `BROWSE_PROJECTS` gates; `CONFIRM` / `RESET` / `DELETE <PROJECT_KEY>` confirmation checks; CWE-1236 CSV neutralization; prototype-key blacklists; Unicode entity bounds; secret redaction (`test/review-fixes.test.js`, `test/review-win.test.js`, `test/sprint-hardening.test.js`). |
| **Rovo Agent & Read-Only MCP (`rovo:agent`, `rovo:mcp`, 5 actions)** | ⏳ Ready — Pending Site Rovo Provisioning | Manifest (`app.rovo`, `rovo:agent`, `rovo:mcp`), prompt rules, `runtimeContext` fallback, `proofMode: 'deterministic'`, structured `proofChain`, and `confirmed: true` write gates pass `forge lint` (`0` issues) & `test/actions.test.js`. Live Rovo Chat execution awaits a Rovo-provisioned site (`Rovo Standard Beta` billing active on dev org, `User count: 0`). |

## 2. Observed Engineering & Performance Metrics

| Metric | Observed Result | Source / Benchmark |
|---|---|---|
| **ESLint (`npm run lint`)** | `0` errors | `eslint src test eslint.config.js` |
| **Automated Test Suite (`npm test`)** | **`177` tests passing (`0` failed)** | `node --test "test/**/*.test.js"` (`v3.0.1`) |
| **Forge Manifest Validation (`forge lint`)** | `0` errors, `0` warnings (`No issues found.`) | Forge CLI `16.1.0` |
| **Offline Manifest Schema Check** | `success: true`, `0` errors | `node scripts/validate-manifest-offline.js` |
| **Paired Cosmetic vs. Real Drift Regression** | `0` cosmetic false positives · `100%` real drift detected | `test/sprint-hardening.test.js` (`REQ-C10` ↔ `DL-20`) |
| **Engine Scale Benchmark (100 reqs × 200 items, 4 packs)** | **`< 15 ms`** (`4–14 ms` observed) generating `650` findings (`< 500 ms` budget) | `test/sprint-hardening.test.js` |
| **Issue Trace Latency Parallelization (40 ms/RT sim)** | **`254 ms → 85 ms`** (`<= 2` serial round trips) | `test/perf.test.js` |
| **Live Notion Dev Scan (`REQ-N01`–`REQ-N05`)** | **`2.32 s`** end-to-end (`58 ms` engine compute) | Live dev logs on `driftledger417.atlassian.net` (`DL`) |
| **Dual-Env Forge Deploy (`v3.0.1` Release)** | **`development 2.10.0` & `production 2.2.0` Success** | Verified via `forge deploy list -e development` & `forge deploy list -e production` |

## 3. Known Boundaries & Honest Disclosures

- Interactive Jira/Confluence operations always run as `api.asUser()`. Only opt-in project `autoScan` runs use read-only `api.asApp()` for background Jira/Confluence reads.
- Live Rovo Chat interactive runs were not possible on `driftledger417.atlassian.net` because Atlassian has not provisioned Rovo seats on the free dev site (`User count: 0` despite `Rovo Standard Beta` billing activation).
- `searchProjectIssues` scans up to `500` issues per scan (`maxPages = 20`, with truncation guarding via `scopeWorkItemKeys`), and Notion history tracking caps at `500` (`MAX_TRACKED_REQS`) requirements per project with bounded pruning concurrency.
