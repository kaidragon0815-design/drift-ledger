<!-- Created 2026-12-06 -->
# Drift Ledger

> **An append-only, evidence-backed ledger of where Jira work items have drifted from the requirement they were built against — 100% deterministic, zero AI guesswork.**

Built on **Atlassian Forge** (`v3.9.1`, MIT License) for **Codegeist 2026** (Category: *Apps for Business Teams*).

---

## What It Is

Business teams rarely fail because nobody wrote the requirement down. They fail because the requirement changes *after* execution begins and downstream work items silently continue against an outdated version:

- A cosmetics campaign brief changes the discount from **20% → 25%** and updates claim copy after the hero banner is already marked **Done**.
- A mold tooling shop keeps machining a cavity against drawing **Rev C** after **ECO-0417** made **Rev D** effective.
- A print plant produces plates from **proof v3** while the customer approved **proof v4**.
- An insurance broker works on a renewal using **2026.1** policy terms after **2026.2** took effect.

**Drift Ledger** pins each Jira work item to a versioned snapshot of its source requirement (stored in a Confluence requirement table, or optionally a Notion database) and records every detected discrepancy as an immutable entry in an append-only ledger (`FINDING_OPENED`, `FINDING_UPDATED`, `FINDING_ACKNOWLEDGED`, `FINDING_RESOLVED`, `SCAN`). Every finding includes exact evidence (`field`, `expected`, `actual`, `changedAt`, `changedBy`, `source`) and a deterministic plain-English explanation with a suggested fix.

---

## Features

- **Tamper-Evident Dual-Digest + Secret HMAC Hash-Chained Ledger, RFC 6962 Merkle Proofs & Sublinear Consistency Verifier:** Current finding state is derived deterministically by replaying immutable ledger entries (`FINDING_OPENED`, `FINDING_UPDATED`, `FINDING_ACKNOWLEDGED`, `FINDING_RESOLVED`, `REBASELINED`, `SCAN`) protected by a 256-bit SHA-256 chain (`prevHash` → `hash`), pre-truncation `evidenceDigest`, persisted `storedDigest` (even on compressed `truncated: true` entries), strict RFC 6962 §2.1 `MTH` `merkleRoot` + single-entry inclusion proofs + $O(\log n)$ sublinear consistency proofs (`buildConsistencyProof`/`verifyConsistencyProof`), per-site encrypted `kvs.setSecret('ledger:hmac-key')` HMAC signatures (timing-safe verified & fail-closed against HMAC stripping), CAS optimistic retry (`ledgerhead:<pk>`), optional external Jira Comment Audit Checkpoints (`[DRIFT-LEDGER-CHECKPOINT v1]`), forward hash-chained site deletion audit (`siteaudit:deletions`), and a zero-dependency CLI verifier (`scripts/verify-bundle.js --expected-head <hash> --hmac-key <hex> --prev-seq <n> --prev-head <hash> --prev-size <n> --prev-root <hex>`) with CT-style rollback/fork detection.
- **Native Jira Workflow Ship Gates & O(1) Jira Automation (`jira:workflowValidator` + `jira:entityProperty`):** Pre-registers two zero-cold-start Jira Expression validators (`Drift Ledger — Block open high-risk drift` and `Strict compliance gate`) reading `issue.properties['drift-ledger.status']` synchronized via Delta Gate (>100 issues, auto-unlock on `RESOLVED`), plus `jira:entityProperty` index (`drift-ledger.link`) for two-phase JQL, O(1) incremental updates, closed-loop `Fix-task Done` auto-rebaselining (`Won't Do` safely ignored), live `POST /rest/api/3/issue/bulkfetch` work-item status refresh (up to 500 items per overview load, immediately spotting issues marked `Done` after the last scan), and optional interactive `drift-high` label syncing.
- **100% Deterministic Rule Engine (No Forge LLM):** Pure JavaScript engine (`src/engine/`) with zero `@forge/*` dependencies and zero external AI calls (`@forge/llm` is never used). Designed as the deterministic System of Record complementing probabilistic AI copilots (`100%` invariant match across `16` semantically equivalent format perturbations spanning all `4/4` industry packs in `npm run benchmark`), verified by **`227` automated tests** via `node --test` (`0` ESLint errors, `0` `forge lint` warnings) plus end-to-end Rovo/MCP verification (`npm run verify:rovo`) and self-audit benchmark (`npm run benchmark`). See [docs/STATUS_LEDGER.md](docs/STATUS_LEDGER.md) for the complete verification & benchmark ledger.
- **7 Core Rules (`R1`–`R7`) + 4 Business Rule Packs (`11` rules total):** Out-of-the-box support for cosmetics e-commerce campaigns (`campaign`), precision mold ECOs (`mold-eco`), print & packaging proofs (`print-proof`), and insurance broker policy terms (`insurance`), plus custom project-level high-risk watched fields (`watchedFields`).
- **One Engine, Three Doors:**
  1. **Jira UI Kit (`@forge/react`, 4 modules):**
     - **Project Page (`jira:projectPage`):** Top **Release Risk Spotlight** banner, **Focus / Audit** mode switch, default `Open only` + `Hide To Do` + issue-grouped collapse, Select-All checkbox + **BulkActionBar** (`Bulk Acknowledge`, `Bulk Re-baseline`, `Mark as no-req`), **Auto-link matched** toolbar preview/apply, 3-color Drift Score bar, clickable `<Inline>` KPI filter cards & equal-width side-by-side red/green contrast cards, semantic `#DE350B / #FF991F / #6B778C` chart, CJK-aware LCS word diff + polarity-flip warnings + multi-unit rework exposure, **Accept & re-baseline**, progressive-disclosure `SettingsPanel` (collapsible advanced mapping/monitoring controls), and 4-format audit exports (**Markdown**, **Slack Digest**, CWE-1236-safe **CSV**, **SOC 2 JSON Bundle** with `merkleRoot` & legacy-ledger upgrade guidance).
     - **Issue Panel (`jira:issuePanel`):** 3-second plain-language top summary, **Ship gate: Ready / Blocked** badge, zero-modal **One-click link** (`Undo link`) & Top-3 lexical match candidates, **Not a spec task (`no-req`)**, **Live check**, searchable `Select` + manual requirement linker + `Re-baseline snapshot`, inline `Inspect diff`, `Accept & re-baseline`, `Create fix` (`Relates` link), and `Acknowledge` (`<DatePicker>` expiry) modals.
     - **Issue Context (`jira:issueContext`):** Compact right-hand summary showing `In sync` (green) only when 0 findings & 0 versions behind, direct **Suggested match** one-click `Link` button, neutral `Not linked` / `Requirement not found` states, or severity badges + versions behind + `Open in Notion`.
     - **Admin Settings (`jira:adminPage`):** Site-admin Notion token setup (`kvs.setSecret`, never echoed or returned), **Project access allowlist** (up to 500 projects), paginated **Cross-project portfolio risk & MTTR**, hash-chained **Immutable deletion audit log**, read-only **Test connection**, and **Background auto-scan health** diagnostics.
  2. **Rovo Agent (`Drift Ledger`, `drift-ledger-agent`):** Answers drift questions strictly from action results (never invents findings), attaches `proofMode: 'deterministic'`, structured `proofChain`, and untrusted-data isolation notices (`untrustedDataNotice` + control/BiDi/zero-width character scrubbing across all read actions), exposes cross-project `portfolio-summary`, and enforces two-step confirmation with `confirmed: true` AND a server-issued single-use caller/recursive-arg-bound multi-slot `confirmationTicket` (10-min TTL, up to 5 concurrent tabs) before executing write actions (`link-requirement`, `create-fix-task`, `acknowledge-drift`, `run-scan`).
  3. **Atlassian MCP (`Drift Ledger MCP`, `drift-ledger-mcp`):** Exposes **read-only (`GET`)** tools (`list-drift`, `explain-drift`, `trace-issue`, `portfolio-summary`) so external MCP-compatible agents can inspect drift safely.
- **Multi-Source Confluence (Tables + Structured Prose Fallback) & Multi-DB Notion + Unicode/Attachments:** Reads tables, 2-column Page Properties, or non-table structured headings/panels/prose paragraphs (zero-LLM deterministic regex spec extraction) from Confluence pages (`api.asUser()`, or `api.asApp()` on opt-in background auto-scan) and up to `8` Notion databases per project (`2025-09-03` API, including `files`, `relation`, `rollup`, date end-ranges, and custom ID prefixes like `REQ`, `ECO`, `CTL`, `SOW`). Also cross-checks Jira work-item attachments (`proofFile`/`drawingFile`) directly inside the rule engine (`R2` high severity on mismatch) and queries Jira issues via `ORDER BY updated DESC` so active sprints stay prioritized even on large projects.
- **Opt-In Background Auto-Scan (`scheduledTrigger` + `avi:jira:updated:issue`):** When a project configures sources with `autoScan` enabled, an hourly scheduled trigger and an issue-update event trigger (ignoring internal `drift-ledger-demo` / `drift-ledger-fix` labels and enforcing a 60s per-project cooldown) keep the ledger fresh via read-only `api.asApp()`.
- **Drift Score (0–100):** Each open finding adds weight (`high` 4, `medium` 1.5, `low` 0.5; acknowledged half). Score = `100 × e^(−weight ÷ 100)`, capped at `79` with any open `high` finding and `94` with open `medium` findings alone. Healthy `≥ 80`, Watch `≥ 50`, otherwise At risk.
- **Judge-Friendly Dry-Run Demo Mode:** Built-in 4-scenario fictional dataset (`Lumina Skin`, `Kestrel Molds`, `Inkwell Print`, `Harbor Mutual`) defaults to **Preview only (`dryRun: true`)** — zero writes to Jira or KVS until explicitly confirmed with `CONFIRM`. Plus one-click **Notion live demo** (`createNotionDemoItems`).

---

## Architecture

```text
+------------------------------------------------------------------------------+
|                            Four Entry Mechanisms                             |
+----------------------------+------------------------+------------------------+
| Jira UI Kit (4 modules)    | Rovo Agent, MCP & Gates| Background Triggers    |
| - jira:projectPage         | - drift-ledger-agent   | - scheduledTrigger     |
| - jira:issuePanel          |   (8 actions, confirm  |   (hourly auto-scan)   |
| - jira:issueContext        |    before writes)      | - issue-updated        |
| - jira:adminPage           | - drift-ledger-mcp     |   (O(1) + Fix-Done +   |
|                            |   (4 GET-only tools)   |    60s cooldown)       |
|                            | - 2 workflowValidators |                        |
|                            | - 1 entityProperty idx |                        |
+-------------+--------------+-----------+------------+-----------+------------+
              |                          |                        |
              v                          v                        v
+----------------------------+   +---------------------------------------------+
| UI Resolver (27 handlers)  |   | Rovo Actions & Trigger Handlers             |
| (src/resolvers/index.js)   |   | (src/actions/index.js, src/index.js)        |
| 27 resolver handlers       |   | 11 Forge functions declared in manifest.yml |
+-------------+--------------+   +----------------------+----------------------+
              |                                         |
              +--------------------+--------------------+
                                   |
                                   v
            +----------------------------------------------+
            |     Application Service (src/service.js)     |
            |  3-tier RBAC, config normalization,          |
            |  reqcache preservation, scan orchestration,  |
            |  tracing, fix tasks, demo & Notion loader    |
            +-----+--------------------+-------------+-----+
                  |                    |             |
      +-----------+                    |             +----------------+
      v                                v                              v
+-------------------------+  +-------------------+  +---------------------------+
| Pure-JS Engine          |  | Forge KVS Storage |  | Adapters (src/adapters/)  |
| (src/engine/)           |  | (src/storage.js)  |  |                           |
| - rules.js (R1-R7)      |  | - ledger:<pk>[:n] |  | - jira.js (asUser / App)  |
| - packs/* (4 packs)     |  | - config:<pk>     |  |   POST /search/jql        |
| - ledger.js (replay)    |  | - reqcache:<pk>   |  |   `drift-ledger.link`     |
| - health.js (scoring)   |  | - reqhist:<pk>:*  |  | - confluence.js           |
| - explain.js (no LLM)   |  | - demo:<pk>       |  |   v2 pages storage/ADF    |
| - trace.js              |  | - autoscan:index  |  | - notion.js (read-only)   |
| (zero @forge imports)   |  +-------------------+  |   https://api.notion.com  |
+-------------------------+                         +---------------------------+
```

---

## Install & Deploy Steps

### Prerequisites

- Node.js **>= 22** (`>= 24` recommended; runtime in `manifest.yml` is `nodejs24.x`, `arm64`)
- Atlassian Forge CLI (`forge`, verified on `16.1.0`) logged into an Atlassian Developer account (`forge login`)
- A Jira Cloud site (and optionally Confluence on the same site for live requirement pages)

### 1. Local Verification (No Network / No Forge Required)

```bash
source ./env.sh
npm run lint
npm test
node scripts/validate-manifest-offline.js
forge lint
```

`env.sh` prepends the local Node/Forge toolchain paths (`$HOME/.local/node/bin`, `$HOME/.local/bin`, etc.) so `node` and `forge` resolve consistently.

### 2. Register, Deploy, and Install

First authenticate with Forge interactively:

```bash
source ./env.sh
forge login
```

Then run [`scripts/deploy-after-login.sh`](scripts/deploy-after-login.sh):

```bash
scripts/deploy-after-login.sh <your-site>.atlassian.net
```

To upgrade an existing installation on your site after updating triggers or permissions:

```bash
source ./env.sh
forge deploy -e development --non-interactive
forge install --upgrade --site <your-site>.atlassian.net --product jira --environment development --non-interactive
forge deploy -e production --non-interactive
```

### 3. Optional: Configure a Confluence Requirement Page

Create any Confluence page with a table whose header starts with `REQ-ID`:

| REQ-ID | Title | Pack | Version | Status | Offer Price | Discount % | Claim Copy | Acceptance |
|---|---|---|---|---|---|---|---|---|
| REQ-C01 | Serum Launch Brief | campaign | 1 | active | 1280 | 20 | Visibly brighter skin in 14 days | Banner shows price; Copy approved |

Copy the numeric Confluence page ID into **Jira Project → Drift Ledger → Settings & Demo → Confluence page IDs** and click **Save settings**.

### 4. Optional: Enable Notion Source

**Preferred:** a Jira administrator opens **Jira settings → Apps → Drift Ledger settings**, pastes a read-only Notion internal integration token, clicks **Save token**, and runs **Test connection** with the database ID. The token is stored with `kvs.setSecret` and is never shown again (only its last 4 characters are). Then set the Notion Database ID in the project's **Settings & Demo** tab. Schema and demo rows: [docs/notion-demo-database.md](docs/notion-demo-database.md).

**Fallback:** an encrypted Forge environment variable (`forge variables set -e development --encrypt NOTION_TOKEN`). A token saved on the admin page takes precedence.

---

## First-time setup in a new Jira project

`jira:projectPage` adds the app to a project's horizontal navigation ([module reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-project-page/)). In **team-managed** or **company-managed** projects, add or open it per project:

1. In team-managed projects, click **+** in the project's tab bar → **Apps** → **Drift Ledger** → **Add to navigation**. (The deep app URL returns 404 until added.)
2. Open the **Drift Ledger** tab (**Scrum** or **Kanban** project supported).
3. On any Jira issue, the compact **Drift Ledger** context card (`jira:issueContext`) appears on the right-hand sidebar; click **View app actions → Drift Ledger** for the full `jira:issuePanel`.
4. **Workflow Ship Gates (`jira:workflowValidator`):** Attaching the custom Forge workflow validators (**Drift Ledger — Block open high-risk drift** / **Strict compliance gate**) directly to a workflow transition requires a **company-managed** Jira project. Team-managed Jira workflows expose Jira's 12 built-in rules only, where enforcement still operates via the Issue Panel **Ship gate: Blocked** badge and Jira Automation reading `issue.properties['drift-ledger.status']`.

---

## Demo Walkthrough

Judges can evaluate Drift Ledger in under 3 minutes without creating Confluence pages or modifying Jira issues ([JUDGES.md](JUDGES.md)):

1. **Zero-Write Preview (Phase 1 & Phase 2):** Open **Settings & Demo** (or **Load demo**), keep **Preview only (no Jira writes)** checked, select *All scenarios*, run **Phase 1** (baseline) then **Phase 2** (drift across all 7 core rules `R1`–`R7` and all 4 industry rule packs).
2. **Optional Live Demo (`CONFIRM`):** Uncheck **Preview only**, type `CONFIRM`, and load **Phase 1** then **Phase 2** to create idempotent demo issues (`drift-ledger-demo`) and inspect the dashboard:
   - Filter by text, severity, status, pack, or click KPI severity cards.
   - Click **Inspect diff** on any finding for side-by-side red/green evidence (`Built against` vs. `Now required`) + rework risk hints.
   - Switch to **Impact radar** (requirement-grouped Jira items) and **Version timeline** (observed `v1 → v2` Notion changes), or click **Export audit report** (CSV / Markdown).
   - Open an issue to see **Issue Context** (`In sync` green lozenge or severity badges + `Open in Notion`) and **Issue Panel** (`Inspect diff`, `Create fix` with `Relates` link, `Acknowledge`).
3. **Optional Live Notion Demo:** Connect Notion and click **Create work items for Notion requirements** (`CONFIRM`), then edit `REQ-N01` in Notion and click **Run scan** to watch drift appear live with `Open in Notion` links and `v1 → v2` snapshots.
4. **Clean Up:** Click **Reset demo** (`RESET`) to delete only demo-labelled Jira issues and ledger/cache, or **Clear all project data** (`DELETE <PROJECT_KEY>`, project admin only) to wipe all KVS project data and settings.

---

## Rules and Packs

### Core Rules (`src/engine/rules.js`)

| ID | Rule Name | Default Severity | Trigger Condition |
|---|---|---|---|
| **R1** | `REQ_CHANGED_AFTER_START` | `medium` (`high` if Done) | Requirement updated (`updatedAt > min(capturedAt, statusChangedAt)` for Done items, or `updatedAt > statusChangedAt` for In Progress) while `requirement.version > snapshot.requirementVersion`. |
| **R2** | `KEY_FIELD_MISMATCH` | `medium` (pack-overridable; `high` for custom `watchedFields`) | Any pack key field, custom watched field, `dueDate`, or pack `ownerField` differs between current `requirement.fields` and `item.snapshot.fields` (only when a snapshot exists; normalized for cosmetic formatting/array order). |
| **R3** | `DONE_BUT_DEPRECATED` | `medium` | Work item is `done` while its linked requirement status is `deprecated`. |
| **R4** | `ORPHAN_WORK_ITEM` | `low` | Work item has no `requirementId` (excludes labels `no-req` and `drift-ledger-fix`). |
| **R5** | `UNCOVERED_REQUIREMENT` | `medium` | Active requirement has zero linked work items. |
| **R6** | `ACCEPTANCE_CHANGED` | `medium` (`high` if Done) | Order/whitespace-insensitive SHA-256 hash of `requirement.acceptance` differs from `snapshot.acceptanceHash`. |
| **R7** | `DANGLING_LINK` | `medium` | Work item links to a `requirementId` no longer returned by configured sources (skipped whenever any configured source fails to load or truncates). |

### Industry Rule Packs (`src/engine/packs/`)

| Pack Key | Domain | Key Fields | Severity Overrides | Extra Rule (`high`) |
|---|---|---|---|---|
| `campaign` | Campaign brief (cosmetics e-commerce) | `offerPrice`, `discountPct`, `launchDate`, `skuList`, `channels`, `claimCopy` (`ownerField: owner`) | `KEY_FIELD_MISMATCH` on `discountPct`, `offerPrice`, `claimCopy` → `high` | **`CAMPAIGN_CREATIVE_STALE`**: Creative/hero item is `done` while `offerPrice`, `discountPct`, or `claimCopy` changed. |
| `mold-eco` | Mold drawing revision / ECO | `drawingRev`, `ecoNumber`, `material`, `tolerance` | `REQ_CHANGED_AFTER_START`, `KEY_FIELD_MISMATCH` on `tolerance`, `material` → `high` | **`SUPERSEDED_REVISION`**: Item snapshot `drawingRev` differs from currently effective `drawingRev` (respects future `revEffectiveDate`). |
| `print-proof` | Print & packaging approved proof | `approvedProofVersion`, `spotColor`, `dieline`, `quantity` | `KEY_FIELD_MISMATCH` on `spotColor`, `dieline` → `high` | **`UNAPPROVED_PROOF_IN_PRODUCTION`**: Item in production or `done` has no approved proof or references a version different from `approvedProofVersion`. |
| `insurance` | Broker effective policy terms | `termsVersion`, `effectiveDate`, `coverageLimit`, `deductible` | `ACCEPTANCE_CHANGED`, `KEY_FIELD_MISMATCH` on `coverageLimit`, `deductible` → `high` | **`TERMS_NOT_EFFECTIVE`**: Case uses superseded terms after `effectiveDate`, or prematurely uses terms before `effectiveDate`. |

---

## Security & Privacy Notes

- **Interactive User Context (`api.asUser()`) + Background Ship Gate Sync (`api.asApp()`):** Every interactive resolver and Rovo action executes strictly as the signed-in Atlassian user (`api.asUser()`). When opt-in `autoScan` is enabled, background triggers (`scheduledTrigger` hourly and `avi:jira:updated:issue` with self-label loop filtering + 60s project cooldown) use `api.asApp()` to read recent Jira issues (`ORDER BY updated DESC`) / Confluence pages and synchronize only the hidden `drift-ledger.status` property so Workflow Ship Gates stay fresh—never editing visible fields, comments, or Jira labels.
- **3-Tier Role-Based Access Control (RBAC, fail-closed):**
  - `ADMINISTER` (Jira site admin): `getAdminSettings`, `saveNotionToken`, `clearNotionToken`, `testNotionConnection`, `saveAdminPolicy`.
  - `ADMINISTER_PROJECTS` (Project admin): `saveConfig`, `clearProjectData`.
  - `EDIT_ISSUES` (Project editor): `acknowledgeFinding`, `linkRequirement`.
  - `CREATE_ISSUES` (Jira create-issue permission): `createFixTask`.
  - `BROWSE_PROJECTS` (Project viewer): read/scan operations (`getOverview`, `runScan`, `getRequirementHistory`, `getIssueTrace`, `loadDemo` dry-run).
- **Minimal Forge Scopes & Single Egress:** `manifest.yml` requests only `read:jira-work`, `write:jira-work`, `storage:app`, and `read:page:confluence`. Outbound fetch is restricted to `https://api.notion.com` (read-only).
- **Zero External LLMs:** All drift detection and explanations are deterministic JavaScript; customer issue and requirement text are never sent to external LLM APIs.
- **Trusted Context First & Authorization-Before-Return:** Resolvers derive `projectKey` / `issueKey` from Forge `context.extension`, Rovo actions from `payload.context.jira` (falling back to `runtimeContext`). Latency-critical `getIssueTrace` pipelines `authorize`, `getWorkItem`, and KVS reads in parallel, dropping all results if authorization fails.
- **Injection, Prototype & Secret Protection:**
  - **CWE-1236 CSV Neutralization:** `csvCell` prefixes values starting with `=`, `+`, `-`, `@`, `\t`, or `\r` (including leading whitespace) with `'`; Markdown cells escape control delimiters.
  - **Prototype Pollution Guards:** `watchedFields` and requirement table headers reject `__proto__`, `constructor`, and `prototype`; rules use `Object.prototype.hasOwnProperty.call(...)`.
  - **Bounded Parsing & Redaction:** `decodeEntities` validates Unicode code points (`<= 0x10FFFF`); Notion `resolveUserNames` falls back safely; `src/errors.js` masks `Bearer`, `Basic`, `ntn_`, `secret_`, and arbitrary secret tokens without fragile word-boundary assumptions.
- **Privacy Policy:** Full details in [PRIVACY.md](PRIVACY.md).

---

## Performance (Issue Panel)

- Parallelized `getIssueTrace` reads (`authorize` ‖ `getWorkItem` ‖ `config` ‖ `reqCache` ‖ `demo` ‖ chunk hint + chunks 0–1) reduce a 3-chunk trace from 6 sequential round trips (`254 ms`) to ≤2 round trips (`85 ms` in `test/perf.test.js` 40 ms simulated latency benchmarks).
- Per-invocation KVS memo avoids duplicate key reads; upstream Confluence/Notion fetches run in parallel via `Promise.allSettled`; transient source failures preserve healthy `reqcache` and skip false `DANGLING_LINK` / finding resolution (`allowResolve: false`).
- Frontend renders a skeleton immediately and de-duplicates in-flight `getIssueTrace` calls per issue key.

---

## Troubleshooting

- **No "Drift Ledger" tab / 404 on the project page URL:** Add the page to project navigation (**+** → **Apps** → **Drift Ledger** → **Add to navigation**).
- **Can't find the issue panel:** Click **View app actions** next to the issue title → **Drift Ledger**. Compact status always appears in the right-hand **Drift Ledger** context section.
- **Rovo agent missing on a free dev site:** Rovo Chat requires Rovo provisioned on your Atlassian site (`Rovo Standard Beta` was activated on our developer org billing, while Atlassian had not yet provisioned users onto our dev site). All 8 Rovo actions and 4 read-only `rovo:mcp` tools pass `forge lint` (`0` issues), unit tests, and the offline end-to-end verifier (`npm run verify:rovo`, covering all actions/tools plus prompt-injection `CONTEXT_MISMATCH` and confirmation gates), and run on Rovo-enabled judge sites.

---

## Limitations

- **Project Scan Cap:** `searchProjectIssues` uses Two-Phase JQL (`linkedIssues` full coverage up to `1,500+` issues + up to `500` most recently updated unlinked issues, `maxPages = 20`), caps Notion databases at `8`, custom ID prefixes at `10`, and custom column aliases (`fieldAliases`) at `30` per project, and tracks up to `500` (`MAX_TRACKED_REQS`) observed Notion histories per project with bounded pruning concurrency.
- **KVS Concurrency:** Forge KVS is not transactional; background event triggers enforce a 60s project cooldown to minimize contention during bursts, while ledger appends use generation-tagged shards and optimistic CAS retries.
- **Confluence & Text Table Parser:** Supports Confluence storage XHTML (including nested `<table>`, `colspan`/`rowspan`, and 2-column KV specs), ADF section-split tables, IDs in any of the first 3 columns, trailing unit parentheses stripping (e.g. `公差 (mm)` → `tolerance`), and custom per-project `fieldAliases` mappings, returning explicit `parseWarnings` when no requirement table is matched.
- **Shared Notion Integration Token & Strict Allowlist:** Stored app-wide in `kvs.setSecret` (or encrypted `NOTION_TOKEN`); administrators should scope the Notion integration to approved databases and can enable **Strict Allowlist (`strictAllowlist`)** in Admin Settings to enforce fail-closed project isolation even when the allowlist is empty.

---

## License

Licensed under the **MIT License** — see [LICENSE](LICENSE).
