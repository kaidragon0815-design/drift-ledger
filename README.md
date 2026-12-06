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
- **100% Deterministic Rule Engine (No Forge LLM):** Pure JavaScript engine (`src/engine/`) with zero Forge dependencies and zero external AI calls (`@forge/llm` is never used). Every finding is reproducible and unit-tested (`47` tests via `node --test`).
- **6 Core Rules + 4 Business Rule Packs:** Out-of-the-box support for cosmetics e-commerce campaigns (`campaign`), precision mold ECOs (`mold-eco`), print & packaging proofs (`print-proof`), and insurance broker policy terms (`insurance`).
- **One Engine, Three Doors:**
  1. **Jira UI Kit (`@forge/react`):** Project Page (summary cards, filterable findings table, settings, acknowledge/fix-task modals, demo loader) and Issue Panel (linked requirement, versions behind, per-issue findings, link form).
  2. **Rovo Agent (`Drift Ledger`):** Answers drift questions strictly from action results (never invents findings) and requires explicit user confirmation before executing write actions (`link-requirement`, `create-fix-task`).
  3. **Atlassian MCP (`Drift Ledger MCP`):** Exposes **read-only (`GET`)** tools (`list-drift`, `explain-drift`, `trace-issue`) so external MCP-compatible agents can inspect drift safely.
- **Zero-Setup Confluence Source + Optional Notion:** Reads standard requirement tables from Confluence pages via `api.asUser()`. Optionally queries a Notion database when an encrypted `NOTION_TOKEN` is configured.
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

To pull requirements from a Notion database, store an encrypted Forge environment variable (interactive prompt recommended so the token is not stored in shell history) and redeploy:

```bash
source ./env.sh
forge variables set -e development --encrypt NOTION_TOKEN
forge deploy -e development
```

*(Note: `scripts/deploy-after-login.sh` never takes the token as an argument; it asks whether to store one and then runs `forge variables set` without a value, so the Forge CLI prompts for it and the token stays out of shell history and `ps`.)*

---

## Demo Walkthrough

Judges can evaluate Drift Ledger in under 3 minutes without creating Confluence pages or modifying Jira issues:

1. **Open the Project Page:** In your Jira project sidebar, click **Apps → Drift Ledger**.
2. **Run a Zero-Write Preview (Phase 1 — Baseline):**
   - Click **Load demo**.
   - Keep **Scenario** = *All scenarios*, choose **Phase 1**, and leave **Preview only (no Jira writes)** checked (ON by default).
   - Run preview: all work items are pinned to v1 requirement snapshots. Only the intentional `ORPHAN_WORK_ITEM` and `UNCOVERED_REQUIREMENT` findings appear.
3. **Simulate Requirement Changes (Phase 2 — Drift Appears):**
   - Click **Load demo** again, choose **Phase 2**, keep **Preview only** checked.
   - Observe findings across **all 6 core rules (`R1`–`R6`)** and **all 4 industry pack rules** with exact `expected -> actual` evidence and severity badges (`HIGH`, `MEDIUM`, `LOW`).
4. **Optional Live Demo (Explicit Confirmation):**
   - Uncheck **Preview only**, type `CONFIRM`, and load Phase 1 then Phase 2 to create idempotent demo Jira issues (tagged `drift-ledger-demo`) and populate the live KVS ledger.
   - Open a created issue (e.g., *CNC machining of cavity insert*) to inspect the **Drift Ledger Issue Panel** (showing versions behind, linked requirement details, and per-issue findings).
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
- **Strict Egress Boundary:** External backend fetch is restricted solely to `https://api.notion.com` and is completely inactive unless an admin sets `NOTION_TOKEN`.
- **No Forge LLM / No External AI Calls:** All drift detection and explanations are deterministic JavaScript; customer issue and requirement data are never sent to third-party AI APIs.
- **Trusted Context First:** Resolvers take the project / issue from the Forge `context.extension`, Rovo actions from `payload.context.jira`; an LLM- or payload-supplied key that disagrees with the page context is rejected.
- **Project Authorization Before Storage:** Before any KVS read or write keyed by a project, the backend checks (once per invocation) that the calling user can browse that project via `api.asUser()` `GET /rest/api/3/project/{key}`.
- **Input Validation & JQL Safety:** Project keys (`/^[A-Z][A-Z0-9_]{1,9}$/`), issue keys (`/^[A-Z][A-Z0-9_]+-\d+$/`), finding IDs (`/^F-[0-9a-f]{12}$/`), requirement IDs, Confluence page IDs, and Notion database IDs are validated before use; JQL queries accept only validated project keys.
- **Sanitised Errors:** Upstream HTTP response bodies are never stored or returned; errors are reduced to `<what> failed: HTTP <status>`, single-line printable text, max 200 characters.
- **No Secrets in Repo & No PII Logging:** Zero hardcoded credentials and zero `console.*` logging statements in backend source files.
- **Confirmation Gates:** UI write flows require explicit confirmation modals (including typing `CONFIRM` for live demo creation). The Rovo write actions `link-requirement` and `create-fix-task` write only when the boolean input `confirmed` is exactly `true`; otherwise they return a confirmation request and write nothing. The agent prompt additionally mandates describing every write and waiting for the user's explicit "yes".
- **Read-Only MCP Surface:** `rovo:mcp` exposes only `GET` actions (`list-drift`, `explain-drift`, `trace-issue`), and these never write KVS: on a never-scanned project `list-drift` computes findings in memory and marks them `preview: true`.
- **Independent Review:** See [`docs/review-backend-by-antigravity.md`](docs/review-backend-by-antigravity.md) for a full security, correctness, and compliance audit with prioritized remediation items.

---

## Limitations

- **Project Scan Cap:** `searchProjectIssues` currently paginates up to `500` issues per project (`maxIssues = 500`).
- **KVS Concurrency:** Forge KVS is not transactional; simultaneous scans or acknowledgements on the same project can race on the trailing ledger chunk.
- **Confluence Table Parser:** Supports Confluence storage XHTML and ADF flat tables starting with `REQ-ID`; nested HTML `<table>` elements are not supported.
- **Manifest `app.rovo` Block:** Commented out in `manifest.yml` because Forge CLI `16.0.0` rejects `app.rovo` in schema validation (`additionalProperties: false`); must be uncommented once the CLI supports it (required for `rovo:mcp` starting 2027-01-05).
- **Live Demo Parity:** Live demo issue creation relies on available project workflow transitions to move items to *In Progress* / *Done*. Jira `duedate` is set when the project's create screen allows it; otherwise the item is created without it and live-mode insurance dates fall back to status change / scan timestamps.
- **Shared Notion Integration Token:** If enabled, `NOTION_TOKEN` is stored as a single app-level encrypted Forge variable across projects; administrators should scope the Notion integration strictly to approved requirement databases.

---

## License

`[LICENSE PLACEHOLDER — Currently UNLICENSED in package.json. Choose and add a license file (e.g., MIT or Apache-2.0) before public release.]`
