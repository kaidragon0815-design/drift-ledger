# Upgrade contract (round "win"), created 2026-12-06
Shared contract between the backend agent (Claude Code) and the frontend agent (Antigravity). Do not change it unilaterally; if impossible, note it in docs/UPGRADE-NOTES.md.

## A. Notion as a first-class source
- New module `jira:adminPage` (UI Kit, render native, resource `adminPage` → src/frontend/adminPage.jsx, resolver function `resolver`, title "Drift Ledger settings"). Verify syntax against https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-admin-page/ .
- Token storage: Notion internal-integration token entered by a Jira admin on the admin page; stored with `kvs.setSecret('notion:token', token)` (@forge/kvs). Never returned to the frontend (only `{configured:true, last4:'abcd', savedAt, savedBy}`), never logged. Fallback: env var NOTION_TOKEN still works if set. Admin-only: resolver checks the caller is a Jira admin (`GET /rest/api/3/mypermissions?permissions=ADMINISTER` as user) before any admin resolver; also admin page is only visible to admins by Jira.
- Admin resolvers:
  - `getAdminSettings()` → `{ notion: {configured, last4, savedAt, source:'secret'|'env'|null}, defaults: {notionDatabaseId|null} }`
  - `saveNotionToken({ token })` → `{ok, notion:{configured,last4,savedAt}}` (validate format `^(secret_|ntn_)[A-Za-z0-9]{20,}$`, max 200 chars)
  - `clearNotionToken()` → `{ok}`
  - `testNotionConnection({ databaseId })` → `{ok, databaseTitle, rowCount, sampleRequirementIds:[...], warnings:[...]}` (read-only Notion query, page_size ≤ 10)
- Per-project config keeps `notionDatabaseId` (existing saveConfig).
- Version snapshots: Notion has no property history API. On every scan, for each Notion requirement compute a content hash of (fields, acceptance, status); if it changed vs the last stored snapshot, store a new version `{version:n+1, hash, fields, acceptance, status, observedAt, lastEditedTime, lastEditedBy}` in KVS key `reqhist:<projectKey>:<reqId>` (cap 50 versions). Requirement.version for Notion = our observed version number (1-based), updatedAt = Notion last_edited_time. Drift evidence for Notion requirements must include `{field, expected(old), actual(new), changedAt, changedBy, source:'notion', url:'https://www.notion.so/<pageId without dashes>'}`.
- Link snapshot: when a work item is linked (link-requirement or demo), snapshot records the observed version.
- Docs: docs/notion-demo-database.md — exact Notion database schema (property names & types) for the demo, and `scripts/notion-seed.json` (rows for the 12.12 campaign story + one per other pack) that another agent can create through the Notion API/connector. Property names must match the parser (REQ-ID, Title, Pack, Version, Status, Acceptance + pack key fields, e.g. offerPrice, discountPct, launchDate, skuList, channels, claimCopy for campaign).

## B. First-impression UX data
- `getOverview` adds:
  - `score`: `{ value: 0-100, label: 'Healthy'|'Watch'|'At risk', formula: 'string explanation' }` — deterministic (calibrated 2026-12-06, see UPGRADE-NOTES "Notion live demo + score calibration"): weights high 4 / medium 1.5 / low 0.5 (acknowledged half, resolved 0), W = sum, score = round(100·e^(−W/100)); any open high caps at 79, open mediums (no high) cap at 94; no findings = 100.
  - `trend`: `{ previousScanAt|null, openedSinceLast:int, resolvedSinceLast:int, scoreDelta:int|null }` derived from ledger replay (the last two SCAN entries).
  - `byPack` and `bySeverity` already in summary — keep.
  - `onboarding`: `{ demoLoaded:bool, hasScan:bool, sourcesConfigured:bool, notionConfigured:bool }`.
- Empty state: no findings and no scan → frontend shows hero with "Load demo (preview)" CTA + 3-step checklist (1. Add Drift Ledger to the project navigation — informational; 2. Connect a source: Confluence page IDs or Notion database; 3. Run scan).

## C. Judge path / demo robustness
- `resetDemo({ projectKey, confirm:'RESET' })` → `{ ok, deleted:[issueKeys], kept:[...], kvsCleared:[keys] }`: deletes ONLY issues that (a) are recorded in `demo:<pk>` AND (b) still carry label `drift-ledger-demo`; clears `demo:`, `ledger:` chunks, `ledgermeta:`, `reqcache:`, `reqhist:` for that project. Requires `confirm === 'RESET'`. Needs scope `delete:issue:jira`?? — prefer classic `write:jira-work` (DELETE /rest/api/3/issue/{key} is covered by write:jira-work); verify with forge lint.
- loadDemo must be idempotent per scenario/phase (re-running phase 1 after phase 2 must not duplicate issues; re-running phase 2 is a no-op).
- `JUDGES.md`: 10-minute path.

## D. Frontend files owned by Antigravity
src/frontend/projectPage.jsx, src/frontend/adminPage.jsx (new), src/frontend/issuePanel.jsx, src/frontend/issueContext.jsx, src/frontend/issueTrace.jsx, src/frontend/helpers.jsx (pure helpers + tests in test/frontend-helpers.test.js may be extended by Antigravity).
Everything else is owned by Claude Code.
