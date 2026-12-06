<!-- Created 2026-12-06 -->
# Drift Ledger

> **An append-only, evidence-backed ledger of where Jira work items have drifted from the requirement they were built against — 100% deterministic, zero AI guesswork.**

Built on **Atlassian Forge** for **Codegeist 2026** (Category: *Apps for Business Teams*).

---

## What It Is

Business teams rarely fail because nobody wrote the requirement down. They fail because the requirement changes *after* execution begins and downstream work items silently continue against an outdated version:

- A cosmetics campaign brief changes the discount from **20% → 25%** and updates claim copy after the hero banner is already marked **Done**.
- A mold tooling shop keeps machining a cavity against drawing **Rev C** after **ECO-0417** made **Rev D** effective.
- A print plant produces plates from **proof v3** while the customer approved **proof v4**.
- An insurance broker works on a renewal using **2026.1** policy terms after **2026.2** took effect.

**Drift Ledger** pins each Jira work item to a versioned snapshot of its source requirement (stored in a Confluence requirement table, or optionally a Notion database) and records every detected discrepancy as an immutable entry in an append-only ledger (`FINDING_OPENED`, `FINDING_ACKNOWLEDGED`, `FINDING_RESOLVED`, `SCAN`). Every finding includes exact evidence (`field`, `expected`, `actual`, `changedAt`, `changedBy`, `source`) and a deterministic plain-English explanation with a suggested fix.

---

## Features

- **Append-Only Ledger with Replay:** Current finding state is derived deterministically by replaying immutable ledger entries stored in chunked Forge KVS (`200` entries per chunk). Scans are idempotent — re-scanning unchanged state opens no duplicates, and fixed drift automatically emits `FINDING_RESOLVED`.
- **100% Deterministic Rule Engine (No Forge LLM):** Pure JavaScript engine (`src/engine/`) with zero Forge dependencies and zero external AI calls (`@forge/llm` is never used). Every finding is reproducible and unit-tested (`87` tests via `node --test`).
- **6 Core Rules + 4 Business Rule Packs:** Out-of-the-box support for cosmetics e-commerce campaigns (`campaign`), precision mold ECOs (`mold-eco`), print & packaging proofs (`print-proof`), and insurance broker policy terms (`insurance`).
- **One Engine, Three Doors:**
  1. **Jira UI Kit (`@forge/react`):** Project Page (summary cards, filterable findings table, settings, acknowledge/fix-task modals, demo loader), Issue Panel (linked requirement, versions behind, per-issue findings, link form) and a compact Issue Context summary (severity counts + versions behind in the issue view's right-hand context area).
  2. **Rovo Agent (`Drift Ledger`):** Answers drift questions strictly from action results (never invents findings) and requires explicit user confirmation before executing write actions (`link-requirement`, `create-fix-task`).
  3. **Atlassian MCP (`Drift Ledger MCP`):** Exposes **read-only (`GET`)** tools (`list-drift`, `explain-drift`, `trace-issue`) so external MCP-compatible agents can inspect drift safely.
- **Zero-Setup Confluence Source + Optional Notion:** Reads standard requirement tables from Confluence pages via `api.asUser()`. Optionally queries a Notion database (Notion API `2025-09-03`, data sources). A Jira admin pastes the integration token on the **Drift Ledger settings** admin page, where it is stored in Forge encrypted secret storage. Notion rows get observed version history, and their evidence links to the Notion page.
- **Notion live demo:** with a Notion connection and a Notion database id, the project page shows **Create work items for Notion requirements**. It previews, asks for `CONFIRM`, then creates six labelled Jira work items linked to REQ-N01…N05 as they read today and runs a scan (no findings). Edit a requirement in Notion, click **Run scan**, and the drift appears with *Open in Notion* links. **Reset demo** removes these items too.
- **Drift Score (0–100):** each open finding adds weight (high 4, medium 1.5, low 0.5; acknowledged half). Score = 100 × e^(−weight ÷ 100), so the tenth finding costs less than the first and a busy project does not instantly hit 0. Any open high finding caps the score at 79 (never *Healthy*); open mediums cap it at 94. Examples: no findings 100; 1 high 79; 5 mediums 93; 26 high + 26 medium + 1 low 24. Healthy ≥ 80, Watch ≥ 50, otherwise At risk.
- **Judge-Friendly Dry-Run Demo Mode:** Built-in 4-scenario fictional dataset (`Lumina Skin`, `Kestrel Molds`, `Inkwell Print`, `Harbor Mutual`) defaults to **Preview only (`dryRun: true`)** — zero writes to Jira or KVS until explicitly confirmed.

---

## Architecture

```text
+------------------------------------------------------------------------------+
|                            Three Entry Surfaces                              |
+----------------------------+------------------------+------------------------+
| Jira UI Kit (@forge/react) | Rovo Agent             | Rovo MCP (GET-only)    |
| - jira:projectPage         | - drift-ledger-agent   | - drift-ledger-mcp     |
| - jira:issuePanel          |   (5 actions, confirm  |   - list-drift         |
|   (confirm modals for      |    before writes)      |   - explain-drift      |
|    live writes)            |                        |   - trace-issue        |
+-------------+--------------+-----------+------------+-----------+------------+
              |                          |                        |
              v                          v                        v
+----------------------------+   +---------------------------------------------+
| UI Resolver                |   | Rovo Action Handlers (src/actions/index.js) |
| (src/resolvers/index.js)   |   | listDrift, explainDrift, traceIssue,        |
| 8 resolver functions       |   | linkRequirement, createFixTask              |
+-------------+--------------+   +----------------------+----------------------+
              |                                         |
              +--------------------+--------------------+
                                   |
                                   v
            +----------------------------------------------+
            |     Application Service (src/service.js)     |
            |  Config validation, scan orchestration,      |
            |  tracing, fix tasks, demo preview/loader     |
            +-----+--------------------+-------------+-----+
                  |                    |             |
      +-----------+                    |             +----------------+
      v                                v                              v
+-------------------------+  +-------------------+  +---------------------------+
| Pure-JS Engine          |  | Forge KVS Storage |  | Adapters (src/adapters/)  |
| (src/engine/)           |  | (src/storage.js)  |  |                           |
| - rules.js (R1-R6)      |  | - ledger:<pk>[:n] |  | - jira.js (api.asUser)    |
| - packs/* (4 packs)     |  | - config:<pk>     |  |   POST /search/jql        |
| - ledger.js (replay)    |  | - reqcache:<pk>   |  |   issue property          |
| - explain.js (no LLM)   |  | - demo:<pk>       |  |   `drift-ledger.link`     |
| - trace.js              |  +-------------------+  | - confluence.js (asUser)  |
| (zero @forge imports)   |                         |   v2 pages storage/ADF    |
+-------------------------+                         | - notion.js (optional)    |
                                                    |   https://api.notion.com  |
                                                    |   (disabled w/o token)    |
                                                    +---------------------------+
```

---

## Install & Deploy Steps

### Prerequisites

- Node.js **>= 24.22.1** (for Forge CLI 16; runtime in `manifest.yml` is `nodejs24.x`, `arm64`)
- Atlassian Forge CLI (`forge`) logged into an Atlassian Developer account (`forge login`)
- A Jira Cloud development site (and optionally Confluence on the same site for live requirement pages)

### 1. Local Verification (No Network / No Forge Required)

```bash
source ./env.sh
npm test
npm run lint
```

`env.sh` prepends the local Node/Forge toolchain paths (`$HOME/.local/node-forge/bin`, `$HOME/.local/bin`, etc.) so `node` and `forge` resolve consistently.

### 2. Register, Deploy, and Install

First authenticate with Forge interactively:

```bash
source ./env.sh
forge login
```

Then run the documented deployment helper script [`scripts/deploy-after-login.sh`](scripts/deploy-after-login.sh):

```bash
scripts/deploy-after-login.sh <your-site>.atlassian.net
```

What `scripts/deploy-after-login.sh` does:
1. Sources [`env.sh`](env.sh) and checks `forge whoami`.
2. Runs `forge register "Drift Ledger"` if `manifest.yml` still has the placeholder `app.id`.
3. Runs `npm install`, `npm test`, and `forge lint`.
4. Deploys to `development` (`forge deploy -e development`).
5. Installs the app onto Jira (`--product jira`) and optionally Confluence (`--product confluence`).

### 3. Optional: Configure a Confluence Requirement Page

Create any Confluence page with a table whose header starts with `REQ-ID`:

| REQ-ID | Title | Pack | Version | Status | Offer Price | Discount % | Claim Copy | Acceptance |
|---|---|---|---|---|---|---|---|---|
| REQ-C01 | Serum Launch Brief | campaign | 1 | active | 1280 | 20 | Visibly brighter skin in 14 days | Banner shows price; Copy approved |

Copy the numeric Confluence page ID into **Jira Project → Apps → Drift Ledger → Settings → Confluence page IDs** and click **Save settings**.

### 4. Optional: Enable Notion Source

**Preferred:** a Jira admin opens **Jira settings → Apps → Drift Ledger settings**, pastes the Notion internal integration token, and clicks **Test connection** with the database id. The token is stored with `kvs.setSecret` and is never shown again (only its last 4 characters are). Then set the database id in the project settings. Schema and demo rows: [docs/notion-demo-database.md](docs/notion-demo-database.md).

**Fallback:** an encrypted Forge environment variable. The interactive prompt is recommended so the token stays out of shell history. Redeploy afterwards. A token saved on the admin page takes precedence.

```bash
source ./env.sh
forge variables set -e development --encrypt NOTION_TOKEN
forge deploy -e development
```

*(Note: `scripts/deploy-after-login.sh` never takes the token as an argument; it asks whether to store one and then runs `forge variables set` without a value, so the Forge CLI prompts for it and the token stays out of shell history and `ps`.)*

---

## First-time setup in a new Jira project

`jira:projectPage` is documented as adding the app "in the horizontal tab navigation in Jira" ([module reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-project-page/)). The manifest reference has **no option** (not `displayConditions`, `layout`, `pages` or `sections`) that pins the page into a project's navigation, so this is a per-project step done in the Jira UI:

- **Team-managed projects (verified live on our dev site):** after installing the app, the Drift Ledger tab does **not** appear by itself, and the deep URL `/jira/software/projects/<KEY>/apps/<appId>/<envId>` returns a 404 until the page is added. Add it once per project: in the project's tab bar click **+** → **Apps** → **Drift Ledger** → **Add to navigation**.
- **Company-managed projects:** not verified by us. The page may appear in the project navigation automatically, or it may need the same "add to navigation" step; check the project's tab bar / **Apps** menu.
- **Issue view:** the full **Drift Ledger issue panel** (`jira:issuePanel`) is opened from **View app actions** next to the issue title → **Drift Ledger**. The compact **Drift Ledger** summary (`jira:issueContext`) is a collapsible section in the issue view's right-hand context area ("under the other fields on the right side of the issue view", per the module reference) and needs no click to find.
- **Recommended template for a quick test:** a team-managed **Scrum** (or Kanban) software project with any key (we use `DL`). Its default workflow has *To Do / In Progress / Done*, which the live demo loader uses for status transitions.

---

## Demo Walkthrough

Judges can evaluate Drift Ledger in under 3 minutes without creating Confluence pages or modifying Jira issues:

1. **Open the Project Page:** In the project's tab bar click **Drift Ledger** (first time in a team-managed project: **+** → **Apps** → **Drift Ledger** → **Add to navigation**, see [First-time setup](#first-time-setup-in-a-new-jira-project)).
2. **Run a Zero-Write Preview (Phase 1 — Baseline):**
   - Click **Load demo**.
   - Keep **Scenario** = *All scenarios*, choose **Phase 1**, and leave **Preview only (no Jira writes)** checked (ON by default).
   - Run preview: all work items are pinned to v1 requirement snapshots. Only the intentional `ORPHAN_WORK_ITEM` and `UNCOVERED_REQUIREMENT` findings appear.
3. **Simulate Requirement Changes (Phase 2 — Drift Appears):**
   - Click **Load demo** again, choose **Phase 2**, keep **Preview only** checked.
   - Observe findings across **all 6 core rules (`R1`–`R6`)** and **all 4 industry pack rules** with exact `expected -> actual` evidence and severity badges (`HIGH`, `MEDIUM`, `LOW`).
4. **Optional Live Demo (Explicit Confirmation):**
   - Uncheck **Preview only**, type `CONFIRM`, and load Phase 1 then Phase 2 to create idempotent demo Jira issues (tagged `drift-ledger-demo`) and populate the live KVS ledger.
   - Open a created issue (e.g., *CNC machining of cavity insert*): the compact **Drift Ledger** context section on the right shows severity counts and versions behind; open the full **Drift Ledger Issue Panel** via **View app actions** → **Drift Ledger** (versions behind, linked requirement details, per-issue findings with evidence).
   - From the Project Page, test **Acknowledge** (appends `FINDING_ACKNOWLEDGED`) and **Create fix task** (confirmation modal → creates a Jira Task tagged `drift-ledger-fix`).
5. **Try the Rovo Agent & MCP Tools:**
   - Open Rovo chat and ask: *"Show high severity drift in this project"* or *"Explain finding `<F-...>`"* or *"Trace this issue to its requirement"*.
   - Ask *"Create a fix task for `<F-...>`"* — the agent states the exact write parameters and waits for explicit confirmation before calling `create-fix-task`.
   - External MCP clients can invoke the read-only tools (`list-drift`, `explain-drift`, `trace-issue`) exposed by `drift-ledger-mcp`.

---

## Rules and Packs

### Core Rules (`src/engine/rules.js`)

| ID | Rule Name | Default Severity | Trigger Condition |
|---|---|---|---|
| **R1** | `REQ_CHANGED_AFTER_START` | `medium` (`high` if Done) | Requirement `updatedAt > item.statusChangedAt` while item is In Progress or Done, AND `requirement.version > snapshot.requirementVersion`. |
| **R2** | `KEY_FIELD_MISMATCH` | `medium` (pack-overridable) | Any pack key field differs between current `requirement.fields` and `item.snapshot.fields` (also checks `dueDate` and pack `ownerField` vs `assignee`). |
| **R3** | `DONE_BUT_DEPRECATED` | `medium` | Work item is `done` while its linked requirement status is `deprecated`. |
| **R4** | `ORPHAN_WORK_ITEM` | `low` | Work item has no `requirementId` (excludes labels `no-req` and `drift-ledger-fix`). |
| **R5** | `UNCOVERED_REQUIREMENT` | `medium` | Active requirement has zero linked work items. |
| **R6** | `ACCEPTANCE_CHANGED` | `medium` (`high` if Done) | Order/whitespace-insensitive hash of `requirement.acceptance` differs from `snapshot.acceptanceHash`. |
| **R7** | `DANGLING_LINK` | `medium` | Work item links to a `requirementId` that no configured source contains any more (skipped when a source failed to load). |

### Industry Rule Packs (`src/engine/packs/`)

| Pack Key | Domain | Key Fields | Severity Overrides | Extra Rule (`high`) |
|---|---|---|---|---|
| `campaign` | Campaign brief (cosmetics e-commerce) | `offerPrice`, `discountPct`, `launchDate`, `skuList`, `channels`, `claimCopy` (`ownerField: owner`) | `KEY_FIELD_MISMATCH` on `discountPct`, `offerPrice`, `claimCopy` → `high` | **`CAMPAIGN_CREATIVE_STALE`**: Creative/asset item is `done` while `offerPrice`, `discountPct`, or `claimCopy` changed. |
| `mold-eco` | Mold drawing revision / ECO | `drawingRev`, `ecoNumber`, `material`, `tolerance` | `REQ_CHANGED_AFTER_START`, `KEY_FIELD_MISMATCH` on `tolerance`, `material` → `high` | **`SUPERSEDED_REVISION`**: Item snapshot `drawingRev` differs from currently effective `drawingRev` (respects future `revEffectiveDate`). |
| `print-proof` | Print & packaging approved proof | `approvedProofVersion`, `spotColor`, `dieline`, `quantity` | `KEY_FIELD_MISMATCH` on `spotColor`, `dieline` → `high` | **`UNAPPROVED_PROOF_IN_PRODUCTION`**: Item in production (`indeterminate`) or `done` references a proof version different from `approvedProofVersion`. |
| `insurance` | Broker effective policy terms | `termsVersion`, `effectiveDate`, `coverageLimit`, `deductible` | `ACCEPTANCE_CHANGED`, `KEY_FIELD_MISMATCH` on `coverageLimit`, `deductible` → `high` | **`TERMS_NOT_EFFECTIVE`**: Case uses superseded terms after `effectiveDate`, or uses terms prematurely before `effectiveDate`. |

---

## Security & Privacy Notes

- **User-Context API Access (`api.asUser()`):** All Jira and Confluence requests execute as the signed-in Atlassian user (`api.asUser()`). The app never uses `api.asApp()`.
- **Minimal Forge Scopes:** `manifest.yml` requests only `read:jira-work`, `write:jira-work`, `storage:app`, and `read:page:confluence`.
- **Strict Egress Boundary:** External backend fetch is restricted solely to `https://api.notion.com` and is completely inactive unless a Jira admin saves a Notion token (encrypted secret storage) or sets `NOTION_TOKEN`. Notion access is read-only.
- **No Forge LLM / No External AI Calls:** All drift detection and explanations are deterministic JavaScript; customer issue and requirement data are never sent to third-party AI APIs.
- **Trusted Context First:** Resolvers take the project / issue from the Forge `context.extension`, Rovo actions from `payload.context.jira`; an LLM- or payload-supplied key that disagrees with the page context is rejected.
- **Project Authorization Before Data Leaves the Backend:** Every project-keyed call checks (once per invocation) that the calling user can browse that project via `api.asUser()` `GET /rest/api/3/project/{key}`. All writes, and all reads except one, happen only after that check. The exception is the latency-critical `getIssueTrace` (issue panel / issue context / `trace-issue`): it starts the permission check, the `asUser` issue GET and the KVS reads at the same time, and returns nothing until the check succeeds. On failure the speculative results are dropped and only the permission error is returned.
- **Input Validation & JQL Safety:** Project keys (`/^[A-Z][A-Z0-9_]{1,9}$/`), issue keys (`/^[A-Z][A-Z0-9_]+-\d+$/`), finding IDs (`/^F-[0-9a-f]{12}$/`), requirement IDs, Confluence page IDs, and Notion database IDs are validated before use; JQL queries accept only validated project keys.
- **Sanitised Errors:** Upstream HTTP response bodies are never stored or returned; errors are reduced to `<what> failed: HTTP <status>`, single-line printable text, max 200 characters.
- **No Secrets in Repo & No PII Logging:** Zero hardcoded credentials. The only backend log is one timing line per resolver/action call (`src/timing.js`): `{"tag":"drift-ledger.timing","fn","ok","totalMs","steps":{authorize,workItem,kvs,engine,...}}`. It has whitelisted fields only, with no keys, account ids or issue text.
- **Confirmation Gates:** UI write flows require explicit confirmation modals (including typing `CONFIRM` for live demo creation). The Rovo write actions `link-requirement` and `create-fix-task` write only when the boolean input `confirmed` is exactly `true`; otherwise they return a confirmation request and write nothing. The agent prompt additionally mandates describing every write and waiting for the user's explicit "yes".
- **Read-Only MCP Surface:** `rovo:mcp` exposes only `GET` actions (`list-drift`, `explain-drift`, `trace-issue`), and these never write KVS: on a never-scanned project `list-drift` computes findings in memory and marks them `preview: true`.
- **Independent Review:** See [`docs/review-backend-by-antigravity.md`](docs/review-backend-by-antigravity.md) for a full security, correctness, and compliance audit with prioritized remediation items.

---

## Performance (issue panel)

The issue panel used to take ~10–15 s to show on the live dev site. Profiling by reasoning and fake-latency unit tests (`test/perf.test.js`) found 6 serial awaited round trips for a 3-chunk ledger in `getIssueTrace`: `authorize` → (`getWorkItem` ‖ `config` ‖ ledger chunks read one after another) → requirement cache → demo record.

- **Now:** permission check, issue GET, config, requirement cache, demo record, chunk-count hint and ledger chunks 0–1 all start at once. Any remaining chunks are fetched in one more parallel wave. That makes ≤2 serial round trips (1 for ledgers ≤ 400 entries + hint), and nothing is returned before authorization succeeds. In a fake 40 ms/round-trip benchmark the same call went from 254 ms to 85 ms.
- A per-invocation KVS memo means no key is read twice in one call, and Confluence/Notion sources are fetched in parallel.
- The frontend renders a skeleton immediately, then makes exactly one `getIssueTrace` call per issue key. In-flight calls are de-duplicated, so React StrictMode double effects do not cause a second call.
- Each call logs one timing line. Run `forge logs -e development` after opening an issue to see where the time goes. `getIssueTrace` also returns `timings`.
- **Live timings (development 2.1.0, 2026-12-06 15:36–15:39 Taipei, `forge logs -e development`):**
  - Opening DL-1 (panel expanded 15:37:03): user saw skeleton ~0.8 s, full content ~8 s. Resolver invocations: 15:36:32 `getIssueTrace` 1477 ms (likely the new issue-context module when the issue first opened: `kvs` 997, `authorize` 1000, `workItem` 1096, `engine` 380); 15:37:08 panel 901 ms (`kvs` 844, `authorize` 843, `workItem` 900, `engine` 1); 15:37:43 another 515 ms.
  - Opening DL-2 at 15:38:33: skeleton ~2.6 s, full ~4.6 s; resolver 15:38:38 307 ms (`kvs` 242, `workItem` 301, `authorize` 306, `engine` 1).
  - No Confluence/Notion fetch appeared in the timing lines (demo requirements came from KVS). The engine step was only expensive on the first invocation (380 ms), then 1 ms.
  - **Conclusion:** our resolver is 0.3–1.5 s and already parallel. The remaining 3–7 s of what the user waits is **outside** the function body: Forge function cold start (not included in `totalMs`) plus the UI Kit iframe/bundle. A short-lived result cache would not cut wall time safely, because we must still `GET` the issue as the current user (issue security); that Jira call is already the long pole and runs in parallel with KVS.
  - Runtime memory was subsequently raised from 256 MB to 512 MB (Forge default) so the function has more CPU during cold start, and the first invocation now also logs a `startup` step (ms from module load to handler entry) and `cold: true` to make the next log read clearer.

---

## Troubleshooting

- **No "Drift Ledger" tab / 404 on the project page URL:** add the page to the project navigation (team-managed: **+** → **Apps** → **Drift Ledger** → **Add to navigation**). See [First-time setup](#first-time-setup-in-a-new-jira-project).
- **Can't find the issue panel:** open it via **View app actions** next to the issue title → **Drift Ledger**. The compact summary is in the right-hand context area. Per the module reference, only users who can edit the issue see the panel's button.
- **Issue panel slow:** check the `drift-ledger.timing` lines in `forge logs -e development` (`authorize`, `workItem`, `kvs`, `engine`, `sources` in ms).
- **Browser console shows a 400 on `/rest/internal/2/log/safe/error`:** this is a Jira-internal error-logging endpoint, not called by our code. We reviewed our UI Kit usage (component props and values against `@forge/react` 12.6 types, list keys, updates after unmount) and found no cause in the app. If it persists, capture the request payload in DevTools to see which component reports it.
- **Rovo agent missing:** Rovo must be enabled on the site. Our free dev site does not offer Rovo Chat, so the agent has not been exercised live by us yet (see status below). Judges' test sites have Rovo, per the organizer forum reply linked in that section.

---

## Live test status (2026-12-06)

Verified live on `https://driftledger417.atlassian.net` (team-managed Scrum project, key `DL`) by the owner:
- The project page loads; Load demo **preview** works; **write mode with `CONFIRM`** works; demo phase 1 + 2 produced **55 findings** and created issues **DL-1 … DL-12**.
- **Run scan** works; the **8-column findings table** renders; the **issue panel** works; the **link requirement confirmation** works.
- **Retested on development 2.1.0** (2026-12-06 15:37–15:39 Taipei): issue-context sidebar (**Drift Ledger DEV**, HIGH/MEDIUM/LOW counts + versions behind) passed; evidence collapse passed on the project page and the issue panel; skeleton-first render passed; no app JavaScript errors in the console (a 404 then 201 on Jira's own panel-state property is benign). First panel open was still ~8 s end-to-end; see [Performance](#performance-issue-panel).
- **Not yet exercised live:** the Rovo agent, the Rovo actions and `rovo:mcp`. Rovo Chat is not available on our free dev site (only via a Teamwork Collection Premium trial). These were validated only by offline manifest validation, ESLint and unit tests. Per an organizer forum reply by Janet Fang, judges' test sites have Rovo, the Teamwork Graph API and Forge LLM: https://codegeist2026.devpost.com/forum_topics/45901-will-judges-test-environments-have-rovo-enabled

---

## Limitations

- **Project Scan Cap:** `searchProjectIssues` currently paginates up to `500` issues per project (`maxIssues = 500`).
- **KVS Concurrency:** Forge KVS is not transactional; simultaneous scans or acknowledgements on the same project can race on the trailing ledger chunk.
- **Confluence Table Parser:** Supports Confluence storage XHTML and ADF flat tables starting with `REQ-ID`; nested HTML `<table>` elements are not supported.
- **Manifest `app.rovo` Block:** Commented out in `manifest.yml` because Forge CLI `16.0.0` rejects `app.rovo` in schema validation (`additionalProperties: false`); must be uncommented once the CLI supports it (required for `rovo:mcp` starting 2027-01-05).
- **Live Demo Parity:** Live demo issue creation relies on available project workflow transitions to move items to *In Progress* / *Done*. Jira `duedate` is set when the project's create screen allows it; otherwise the item is created without it and live-mode insurance dates fall back to status change / scan timestamps.
- **Shared Notion Integration Token:** If enabled, the token (admin-page secret or `NOTION_TOKEN`) is a single app-level credential shared by all projects; administrators should scope the Notion integration strictly to approved requirement databases.

---

## License

`[LICENSE PLACEHOLDER — Currently UNLICENSED in package.json. Choose and add a license file (e.g., MIT or Apache-2.0) before public release.]`
