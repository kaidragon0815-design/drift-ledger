<!-- Drift Ledger — backend notes for upgrade round "win" (what was done, deviations from UPGRADE-CONTRACT.md). Created 2026-12-06. -->
# Upgrade notes: backend (round "win")

Owner: backend agent (Claude Code). This covers contract sections A, B (data), C, the manifest, the docs and the tests. Frontend files (section D) were not touched.

## What was done

### A. Notion as a first-class source
- **Manifest:** new `jira:adminPage` module `drift-ledger-admin-page` (`render: native`, `resource: adminPage` → `src/frontend/adminPage.jsx`, `resolver.function: resolver`, title "Drift Ledger settings", app icon). The syntax was checked against the jira-admin-page manifest reference. `adminPage.jsx` already existed (written by Antigravity) when validation ran, so there is no validation error. `scripts/validate-manifest-offline.js` reports `success: true`, and `forge lint` reports *No issues found*.
- **Token storage** (`src/notionAuth.js`): `kvs.setSecret('notion:token', token)`, `getSecret` and `deleteSecret` from `@forge/kvs` 2.1.3. The signatures were checked in `node_modules/@forge/kvs/out/kvs.d.ts`. Non-secret metadata `{configured,last4,savedAt,savedBy}` lives in the plain key `notionmeta`. Status and overview calls therefore never read the secret. The token resolution order is the secret first, then env `NOTION_TOKEN`. Format check: `^(secret_|ntn_)[A-Za-z0-9]{20,}$`, max 200 characters. Error messages never echo the input. The per-invocation KVS memo passes secret calls straight through and never caches them. Notion failure messages are mapped to fixed texts (401/403/404/429) or redacted.
- **Admin check:** `jira.isJiraAdmin()` calls `GET /rest/api/3/mypermissions?permissions=ADMINISTER` as the user and requires `permissions.ADMINISTER.havePermission === true`. It fails closed: any error means "not an admin". Every admin resolver calls `assertAdmin()` before any KVS or Notion access.
- **Admin resolvers:** `getAdminSettings`, `saveNotionToken`, `clearNotionToken`, `testNotionConnection`. They are registered in `src/resolvers/index.js` and implemented in `src/service.js`.
- **Notion API** (`src/adapters/notion.js`): `Notion-Version: 2025-09-03`. The adapter calls `GET /v1/databases/{id}` to get `title` and `data_sources[].id`, then `POST /v1/data_sources/{id}/query` with `page_size` and `start_cursor`. If the database lookup returns 404, the id is treated as a data source id. It reads at most 5 data sources and 10 pages per source. `fetch` comes from `@forge/api` 8.5.1. Egress is unchanged: only `https://api.notion.com`.
- **Version snapshots** (`src/engine/history.js`, pure): the content hash covers normalised fields, the acceptance hash and the status. A change appends `{version, hash, fields, acceptance, status, observedAt, lastEditedTime, lastEditedBy}` to `reqhist:<pk>:<reqId>`, capped at 50 versions. Version numbers keep increasing after the cap. Read-only paths (`listDrift` preview, issue trace without a cache) compute versions without writing. The index key `reqhistindex:<pk>` (`{v:2, scan, seen:{reqId: scan}}`, written before any `reqhist` value) lists the ids so `resetDemo` can clear them; ids unseen for 20 observing scans (or beyond 1000) are pruned, and at most 500 rows are tracked per scan (warning beyond).
- **Evidence:** `engine.scan` adds `url: https://www.notion.so/<pageId without dashes>` to every `source:'notion'` evidence entry of a Notion requirement. Only well-formed URLs are used, and finding ids are unchanged. `changedAt` and `changedBy` come from the observed history, i.e. when the field took its current value. `getIssueTrace` also returns `requirement.url`.
- **Link snapshot:** `linkRequirement` stores `snapshot.requirementVersion` = the observed version, plus `requirementSource` and `observedVersion` on the link property. It returns `{ok, requirementId, observedVersion, source}`.

### B. Overview data
- `getOverview` adds `score`, `trend` and `onboarding` (`src/engine/health.js`, pure). `byPack` and `bySeverity` are unchanged.

### C. Judge path and demo robustness
- **`resetDemo({projectKey, confirm:'RESET'})`:** checks `confirm` before any I/O, then verifies *Browse* for the project. With no recorded demo it returns `ok:false` ("No demo loaded") and touches nothing. It then requires *Delete issues* (`GET /rest/api/3/mypermissions?projectKey=<pk>&permissions=DELETE_ISSUES`, fail-closed). It deletes only issues that are recorded in `demo:<pk>` whose LIVE key equals the recorded key (moved issues are kept, reason `moved`), belong to this project and still carry `drift-ledger-demo` (re-read live), 4 at a time. Deletion uses `DELETE /rest/api/3/issue/{key}` as the user. Only when no recorded, labelled issue failed does it clear `demo:`, all ledger chunks (following the hint and existing chunks), `ledgermeta:`, `reqcache:`, `reqhist:*` and `reqhistindex:`; otherwise the ledger is kept and `demo:<pk>` keeps the failed issues for a retry. `config:` is kept.
- **`loadDemo`:**
  - Every created issue is recorded immediately, and marked `linked` once its link and transition are done. A retry after an interrupted run repairs the issue instead of creating a duplicate.
  - Phases never go backwards.
  - An unchanged re-run is a true no-op: no KVS write and no scan. The response has `noop: true`.
- `JUDGES.md`: the 10-minute path.

### Docs
`docs/notion-demo-database.md`, `scripts/notion-seed.json`, and the Notion section of `README.md`.

## Scopes (unchanged, verified)
The Jira OpenAPI spec (`swagger-v3.v3.json`, `x-atlassian-oauth2-scopes`) gives:
- `DELETE /rest/api/3/issue/{issueIdOrKey}`: classic scope **`write:jira-work`**. Granular `delete:issue:jira` is Beta.
- `GET /rest/api/3/mypermissions`: classic scope **`read:jira-work`**. Granular `read:permission:jira` is Beta.

No scope was added. The scopes remain `read:jira-work`, `write:jira-work`, `storage:app` and `read:page:confluence`. `forge lint` is clean.

## Deviations from the contract
1. **Evidence `expected` / `actual` orientation.** The contract writes `expected(old), actual(new)` for Notion evidence. Every existing rule, `explain()` and the frontend header ("Evidence (expected -> actual)") use the opposite convention: `expected` = what the requirement says **now** and `actual` = what the work item was built against (the snapshot). Flipping it only for Notion would make the same rule read differently per source. **The existing convention was kept.** The old→new reading is available through `changedAt`/`changedBy` and the stored version history. If the frontend wants an arrow from old to new, it should render `actual → expected` for these rules.
2. **Notion-Version `2025-09-03` instead of `2022-06-28`.** Notion still accepts 2022-06-28, but its `POST /v1/databases/{id}/query` is marked deprecated as of 2025-09-03 and fails on multi-source databases. We did not pick the newest version (`2026-12-01`) because on it a query returns only the title property unless `filter_properties` is passed.
3. **`updatedAt` for Notion requirements** = the Notion `last_edited_time` recorded when the current *version* was first observed. It is not the row's latest `last_edited_time`. Edits that do not change content (e.g. the Title) then do not move the requirement's change time, which would otherwise create false `REQ_CHANGED_AFTER_START` timing.
4. **`testNotionConnection`:**
   - `rowCount` is the number of rows in the single sample page (≤ 10), because Notion has no count endpoint. An extra `hasMore` flag shows whether more rows exist.
   - Notion or HTTP failures return `{ok:false, error}` with a token-free message.
   - An invalid id or a non-admin caller throws.
   - On success the id is saved as `defaults.notionDatabaseId`. It is a suggestion for the project config and is not applied to projects automatically.
5. **`resetDemo`:**
   - Extra fields: `missing` (recorded but already deleted), `reasons` (why an issue was kept) and `error` (when `ok:false`).
   - Issues whose deletion failed (no *Delete issues* permission) stay recorded in `demo:<pk>` so a retry can remove them. Everything else is cleared.
   - The reset is not admin-only. It relies on *Browse* plus Jira's own *Delete issues* permission, because the call runs as the user.
6. **Score labels and rounding:** the contract did not define them. Labels: Healthy ≥ 80, Watch ≥ 50, otherwise At risk. Rounding uses `Math.round` after the half-weight for acknowledged findings. The text is in `score.formula`.
7. **Trend:** `scoreDelta` = the score replayed up to the last SCAN minus the score replayed up to the previous SCAN, so acknowledgements made in between count. With only one scan, the counts cover that scan and `previousScanAt` and `scoreDelta` are `null`. The current `score` reflects the live state, including acknowledgements made after the last scan.
8. **Seed REQ-IDs are `REQ-N01…REQ-N05`,** not `REQ-C01` and so on, so a Notion database never collides with the built-in demo requirements. The content is the same story: the 12.12 campaign plus one row per other pack.
9. **Admin page visibility:** the jira-admin-page reference does not say the page is limited to admins (it mentions `displayConditions: isAdmin` only for subpages). Every admin resolver checks ADMINISTER as the caller anyway, so a non-admin cannot read or change settings even if the page is reachable.
10. **`loadDemo` response:** gains `noop`. `loadDemoIntoJira` returns `changed` and `repaired`.

## Tests
`test/upgrade.test.js` (21 tests) covers:
- **Token handling:** the token is never returned, logged (timing sink + console captured) or stored in a plain key. Format errors do not echo it, and leaky transport errors are redacted.
- **Settings:** clearing the token and the env fallback.
- **Admin check:** the service gate with no KVS access on denial, and `isJiraAdmin` parsing and fail-closed behaviour.
- **testNotionConnection:** read-only, `page_size ≤ 10`, saves the default.
- **Notion client:** 2025-09-03 flow, pagination, data source fallback, URL safety.
- **Version history:** hashing, cap of 50, observed version replacing the `Version` column.
- **Notion end to end:** v1→v2 through scans; evidence URL, `changedAt` and `changedBy`; trace `url` and versions behind; read-only paths do not write.
- **Score and trend math,** plus the overview fields.
- **`resetDemo`:**
  - `confirm` is required and nothing happens without it.
  - Only recorded and labelled issues are deleted. Unrecorded, relabelled and fix-task issues are kept.
  - The KVS keys are cleared, `config` and other projects are kept, and forbidden deletions are retried.
- **`loadDemo` idempotency:** phase 1 after phase 2, a phase 2 re-run as a no-op, and repair of an interrupted run.
- **Seed parsing:** `scripts/notion-seed.json` through the real parser.

`test/manifest.test.js` adds an admin page module check and pins the scopes. Existing tests were updated for the new overview keys and resolver names.

Not done (out of scope or not allowed for this agent): `forge deploy`, `forge install`, live verification against a real Notion workspace or Jira site.

---

## Addendum (2026-12-06): Notion live demo + score calibration

### Notion live demo — `createNotionDemoItems({ projectKey, confirm, dryRun })`

Resolver `createNotionDemoItems` (src/resolvers/index.js): trusted `context.extension` project key first; the service checks *Browse projects* (asUser) before any KVS or Notion read. Implementation: `src/demo/notionDemo.js` (plan + Jira creator), `service.createNotionDemoItems`.

**Flow**
1. `dryRun` (default `true`): reads the Notion database read-only and runs the observed-version machinery with `persist: false`. Returns `plan` (summary, requirement, target status, labels, `builtAgainstVersion`, Notion url, `action` = create / repair / exists / skip) and `warnings`. No KVS or Jira writes.
2. Real run: `confirm` must be exactly `CONFIRM` (checked before anything else). The Notion rows are observed exactly like a scan (`applyNotionHistory(..., { persist: true })`: `reqhist:<pk>:<REQ-ID>` + `reqhistindex:<pk>`), so the version the items are built against (v1 on a fresh project) is recorded first.
3. Items are created 4 at a time with the same per-invocation Jira client (createmeta cached), recorded in `demo:<pk>` right after creation (ids `notion-n01-banner`, …), then linked with the same link shape as `linkRequirement` (`snapshot = buildSnapshot(observed req)`, `requirementSource`, `observedVersion`, `linkedAt`, `linkedBy`, plus `demoId`) and transitioned, in parallel.
4. Same time budget as `loadDemo` (`DEMO_TIME_BUDGET_MS`, 15 s for starting new items): when reached the call returns `partial: true, next: 'call again', progress`; the UI re-invokes (max 5 rounds). Interrupted items (recorded but not linked) are repaired, never duplicated.
5. When complete, a scan runs and the result is `{ ok, created, skipped, noop, partial, warnings, plan, overview }`. When every planned item already exists the call is `noop: true` and does not even read Notion (it scans only if the project was never scanned).

**Plan** (REQ ids matched exactly; a missing or deprecated row is skipped with a warning):

| REQ | Work item | Status | Extra labels |
|---|---|---|---|
| REQ-N01 | Design hero banner for the 12.12 serum launch | Done | `creative` |
| REQ-N01 | Write product page copy for the 12.12 serum launch | In Progress | `copy` |
| REQ-N02 | Produce free-sample sachet artwork | In Progress | `creative` |
| REQ-N03 | CNC machining KM-HC-220 housing cavity | In Progress | — |
| REQ-N04 | Plate making for gift box IP-GB-08 | Done | — |
| REQ-N05 | Prepare SME property quote document | Done | — (due date, see below) |

All carry `drift-ledger-demo` + `drift-ledger-notion`. Summaries are prefixed `[Demo] ` like the built-in demo.

**Clean start.** Right after creation + scan the six items have zero findings (tested on the seed rows). After the documented `driftEdits` + scan: `REQ_CHANGED_AFTER_START` (banner: high, copy: medium), `KEY_FIELD_MISMATCH` (offerPrice, discountPct, launchDate, claimCopy), `ACCEPTANCE_CHANGED`, `CAMPAIGN_CREATIVE_STALE` (banner only; it is Done and creative), plus `SUPERSEDED_REVISION`, `UNAPPROVED_PROOF_IN_PRODUCTION` and `TERMS_NOT_EFFECTIVE`; Notion evidence carries the page URL.

**Deviations**
1. **Insurance due date is on/after `effectiveDate`, not before it.** `TERMS_NOT_EFFECTIVE` fires *premature* when the item uses the current `termsVersion` and its case date (due date, else status change time) is **before** `effectiveDate`. A due date before effectiveDate would therefore make the demo start dirty. The quote's due date = later of `effectiveDate` and today. After the documented edit (2026.2 effective 2026-12-01) the quote becomes a *superseded* case, which is the intended story. If the create screen has no *Due date*, the item is created without it (case date = status change time, same outcome).
2. **Creative detection** (`isCreativeItem`, src/engine/context.js) uses labels `creative/asset/design/copy` OR summary keywords (`banner`, `artwork`, `copy`, …). The banner satisfies both. The copy and sachet items are creative too but In Progress, so `CAMPAIGN_CREATIVE_STALE` (Done only) fires only for the banner.
3. **Deprecated rows are skipped** (not in the brief): a Done item on a deprecated requirement would start with `DONE_BUT_DEPRECATED`.
4. **Time budget** reuses `DEMO_TIME_BUDGET_MS` = 15 s (the brief said ~18 s): the in-flight items and the closing scan must still fit in Forge's 25 s.
5. The item creator lives in its own module (`src/demo/notionDemo.js`) and reuses `createDemoWriter`, `mapLimit` and the `partial` contract from the loader instead of refactoring `loadDemoIntoJira`.
6. The items share the demo record with the built-in demo, so `onboarding.demoLoaded` becomes `true` and the **Reset demo** button appears.

**Reset demo** deletes these items (recorded + still labelled `drift-ledger-demo` + same key/project) and nothing else, then clears the project's Drift Ledger data, **including the observed Notion versions (`reqhist:*`)**. After a Reset, re-run **Create work items for Notion requirements** (or **Run scan**) **before** editing Notion, otherwise the edited values are observed as the new v1 and no drift appears.

**UI** (src/frontend/projectPage.jsx): card *Notion live demo* shown only when `onboarding.notionConfigured` and `config.notionDatabaseId` are both set (hidden in preview mode). Button → modal with the dry-run plan, a "This writes to Jira" warning, a `CONFIRM` text field, auto-continue while `partial` (max 5 rounds, progress message), and a banner with the created keys. Hint under the button: *Then edit a requirement in Notion and click Run scan.*

### Drift Score calibration (src/engine/health.js, src/frontend/helpers.jsx fallback)

The linear 15/5/1 penalty hit 0 at seven high findings (the dev site read 0/100 with 26H/26M/1L), so it stopped telling projects apart. New, deterministic formula:

- weights: high 4, medium 1.5, low 0.5; acknowledged half; resolved 0. `W` = sum.
- `score = round(100 × e^(−W/100))`.
- caps: any **open** high → `min(score, 79)` (a high finding never reads Healthy); else any open medium → `min(score, 94)`. Acknowledged findings do not trigger a cap.
- labels unchanged: ≥ 80 Healthy, ≥ 50 Watch, else At risk.

| Findings | W | raw | score |
|---|---|---|---|
| none | 0 | 100 | **100** Healthy |
| 1 high | 4 | 96.1 | **79** (capped) Watch |
| 1 high + 2 medium | 7 | 93.2 | **79** (capped) Watch |
| 1 medium | 1.5 | 98.5 | **94** (capped) Healthy |
| 5 medium | 7.5 | 92.8 | **93** Healthy |
| W = 100 (e.g. 25 high) | 100 | 36.8 | **37** At risk |
| 26 high + 26 medium + 1 low (dev site) | 143.5 | 23.8 | **24** At risk |

`trend.scoreDelta` uses the same function (`scoreAt` → `scoreFindings`). The frontend fallback (`computeFallbackScore`) mirrors it; a test asserts both agree on a range of mixes. `score.formula` is now a plain-language sentence.

**Tests:** `test/notion-demo.test.js` (8: dry run/CONFIRM, links + built-against version + reqhist, noop without Notion read, missing/deprecated rows, partial + interrupted resume, Reset scope, clean start + documented drift edit with Notion URLs, plan helper); `test/upgrade.test.js` and `test/frontend-helpers.test.js` updated for the new score.
