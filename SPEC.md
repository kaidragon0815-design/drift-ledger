# Drift Ledger — Build Spec (Codegeist 2026, category: Apps for Business Teams)
Created 2026-12-06 (Asia/Taipei). All code in this repo is new work created after 2026-10-27; every source file must start with a header comment containing `Created 2026-12-06` (or later date).

## One-liner
Drift Ledger keeps an append-only, evidence-backed ledger of where Jira work items have drifted from the requirement they were built against (Confluence page as the zero-setup source; Notion database optional). 100% deterministic rules — NO Forge LLM, no external AI calls. Rovo agent + rovo:mcp expose the same actions.

## Hard constraints
- Pure-JS engine in `src/engine/` with NO Forge imports, so it is unit-testable with `node --test`.
- No Forge LLM (`@forge/llm`) — the developer pays for it. Rovo agent is fine (customer site pays).
- Reads as the user (`api.asUser()`) with minimal scopes; writes (link-requirement, create-fix-task, demo loader) require explicit user confirmation in UI / agent prompt.
- Do not reference third-party trademarks in demo data (use fictional brands: "Lumière Lab" cosmetics → rename to "Lumina Skin", "Kestrel Molds", "Inkwell Print", "Harbor Mutual").
- Node runtime `nodejs24.x`, arm64. Manifest must pass `forge lint` (app id placeholder ok until `forge register`).
- No network calls in tests. No secrets in repo.

## Domain model (src/engine/model.js)
- Requirement: { id:"REQ-xxx", source:"confluence"|"notion"|"demo", sourceRef, title, version:int, status:"active"|"deprecated", updatedAt ISO, updatedBy, pack:"campaign"|"mold-eco"|"print-proof"|"insurance"|"core", fields:{...pack key fields}, acceptance:[string] }
- WorkItem: { key:"DL-12", summary, status, statusCategory:"new"|"indeterminate"|"done", statusChangedAt, assignee, dueDate, requirementId|null, snapshot:{ requirementVersion, fields:{...}, acceptanceHash, capturedAt } , labels:[] }
- Finding: { id (stable hash of ruleId+reqId+itemKey+evidenceKey), ruleId, severity:"high"|"medium"|"low", requirementId, workItemKey, title, evidence:[{field, expected, actual, changedAt, changedBy, source}], detectedAt, status:"open"|"acknowledged"|"resolved" }
- Ledger: append-only list of entries {seq, at, type:"FINDING_OPENED"|"FINDING_RESOLVED"|"FINDING_ACKNOWLEDGED"|"SCAN", findingId, by, note}. Never mutate prior entries; current state is derived by replay.

## Core rules (src/engine/rules.js) — at least these 6, each pure fn (ctx)=>Finding[]
- R1 REQ_CHANGED_AFTER_START: requirement.updatedAt > item.statusChangedAt while item in indeterminate/done AND requirement.version > snapshot.requirementVersion.
- R2 KEY_FIELD_MISMATCH: any pack key field in requirement.fields differs from item.snapshot.fields (also dueDate vs requirement.fields.dueDate, owner vs assignee when pack declares it).
- R3 DONE_BUT_DEPRECATED: item done, requirement status deprecated.
- R4 ORPHAN_WORK_ITEM: item has no requirementId (exclude labels `no-req`).
- R5 UNCOVERED_REQUIREMENT: active requirement with zero linked items.
- R6 ACCEPTANCE_CHANGED: hash(requirement.acceptance) != snapshot.acceptanceHash.
- R7 DANGLING_LINK (added 2026-12-06 after review): item.requirementId set but absent from every configured source → medium; suppressed when any source failed to load.
Each finding must carry evidence (old/new value, time, who).

## Rule packs (src/engine/packs/*.js) — {key, label, keyFields:[...], severityOverrides, extraRules:[fn]}
- campaign (6B, cosmetics e-commerce campaign brief): keyFields offerPrice, discountPct, launchDate, skuList, channels, claimCopy. extra rule CAMPAIGN_CREATIVE_STALE: creative/asset item done while offerPrice/discountPct/claimCopy changed → high.
- mold-eco (7B, precision mold drawing revision / ECO): keyFields drawingRev, ecoNumber, material, tolerance. extra rule SUPERSEDED_REVISION: item snapshot drawingRev != current effective drawingRev → high ("machining against Rev C while Rev D is effective").
- print-proof (8B, print & packaging approved proof): keyFields approvedProofVersion, spotColor, dieline, quantity. extra rule UNAPPROVED_PROOF_IN_PRODUCTION: item in production/done references proof version not equal approvedProofVersion → high.
- insurance (2B, broker effective policy terms): keyFields termsVersion, effectiveDate, coverageLimit, deductible. extra rule TERMS_NOT_EFFECTIVE: case item's termsVersion effective date > case date or superseded → high.

## Engine API (src/engine/index.js)
- scan({requirements, workItems, packs?, now}) → {findings, summary:{total, byRule, bySeverity, byPack}}
- applyScan(ledgerEntries, findings, {by, now}) → new entries (opens new, resolves vanished), idempotent.
- replay(entries) → Map findingId → current state.
- explain(finding) → plain English deterministic explanation string + suggested fix.
- trace(itemKey, ctx) → {item, requirement, versionsBehind, findings}.

## Adapters (src/adapters/)
- confluence.js: parse a Confluence page storage/ADF body that contains a table with header row `REQ-ID | Title | Pack | Version | Status | <field columns...>`; also page version → version, lastUpdated → updatedAt/by. Pure parse function `parseRequirementTable(storageXhtml, pageMeta)` must be unit-tested; fetch function uses `api.asUser().requestConfluence(route\`/wiki/api/v2/pages/${id}?body-format=storage\`)`.
- notion.js (optional): `parseNotionRows(rows)` pure + fetch via `fetch('https://api.notion.com/v1/databases/<id>/query')` with token from Forge env var NOTION_TOKEN (forge variables set --encrypt). Disabled if var not set.
- jira.js: search issues in project (POST /rest/api/3/search/jql), read/write issue entity property `drift-ledger.link` = {requirementId, snapshot}. createIssue for create-fix-task.

## Storage
KVS via `@forge/kvs` (`kvs.get/set`). Keys: `ledger:<projectKey>` (entries; chunk if >200 entries into `ledger:<projectKey>:<n>`), `reqcache:<projectKey>`, `config:<projectKey>` ({confluencePageIds:[], notionDatabaseId?, packs:[]}), `demo:<projectKey>`.

## Resolver contract (src/resolvers/index.js, one `function` key `resolver`) — UI depends on this exactly
- getOverview({projectKey}) → {config, summary, findings:[Finding+state], lastScanAt, demoLoaded:bool}
- runScan({projectKey}) → same shape as getOverview
- getIssueTrace({issueKey}) → {item, requirement|null, versionsBehind, findings}
- acknowledgeFinding({projectKey, findingId, note}) → {ok}
- saveConfig({projectKey, confluencePageIds, notionDatabaseId, packs}) → {ok, config}
- loadDemo({projectKey, scenario:"campaign"|"mold-eco"|"print-proof"|"insurance"|"all", phase:1|2, dryRun:bool}) → {created:[keys], skipped:[keys], findingsPreview}. Idempotent (tag issues with label `drift-ledger-demo` and remember keys in KVS). Phase 1 = create requirements v1 + linked work items; phase 2 = bump requirement versions (simulate the brief/ECO/proof/terms change) so drift appears. dryRun=true writes nothing to Jira and runs on in-memory fixtures (judge-friendly).
- linkRequirement({issueKey, requirementId}) → {ok}
- createFixTask({projectKey, findingId}) → {issueKey}

## Rovo actions (src/actions/index.js) — action keys and inputs (max 10 inputs, never name an input `context`)
- list-drift (GET): projectKey?, severity?  — fall back to payload.context.jira.projectKey
- explain-drift (GET): findingId (required)
- trace-issue (GET): issueKey? (fall back to context)
- link-requirement (UPDATE): issueKey, requirementId
- create-fix-task (CREATE): findingId
rovo:mcp `drift-ledger-mcp` name "Drift Ledger MCP" exposes GET tools only: list-drift, explain-drift, trace-issue.
rovo:agent `drift-ledger-agent` name "Drift Ledger" prompt from resource `resource/agent/prompt.txt`: never invent drift; only report from action results; always ask for confirmation before link-requirement/create-fix-task.

## Manifest essentials (verified against developer.atlassian.com manifest reference, 2026-12-06)
- app.id placeholder `ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000` (replaced by `forge register`).
- app.runtime {name: nodejs24.x, architecture: arm64, memoryMB: 256}
- app.compatibility {jira:{required:true}, confluence:{required:false}} (multi-app, needed so the agent/tools can read Confluence).
- app.rovo {tag: "driftldg" (≤8), description ≤100 chars, keywords combined ≤50 chars} — required for rovo:mcp from 2027-01-05.
- modules: jira:projectPage (render: native, resource projectPage, resolver function resolver, title "Drift Ledger"), jira:issuePanel (render native, resource issuePanel, title, icon), rovo:agent, action[], rovo:mcp (≤30 char name), function[] (resolver: index.handler? → use `src/index.js` exporting `handler`, plus action handlers).
- permissions.scopes: minimal — read:jira-work, write:jira-work, storage:app, read:page:confluence (v2) — validate with forge lint and adjust.
- permissions.external.fetch.backend: ["https://api.notion.com"].
- resources: projectPage → src/frontend/projectPage.jsx, issuePanel → src/frontend/issuePanel.jsx, agent → resource/agent.

## Frontend (UI Kit, @forge/react, src/frontend/)
- projectPage.jsx: header + summary cards (by severity / pack), DynamicTable of findings (rule, severity Lozenge, requirement, work item, evidence expected→actual, detected), buttons: Run scan, Load demo (ModalDialog: choose scenario + phase + "Preview only (no Jira writes)" checkbox default ON; confirm before writing), Acknowledge, Create fix task (confirm modal). Settings section: Confluence page IDs, optional Notion DB id, pack toggles → saveConfig.
- issuePanel.jsx: shows linked requirement (id, version, versions behind), findings for this issue with evidence, Link requirement form (confirm).
- Only use components that exist in @forge/react 12 (Box, Stack, Inline, Heading, Text, Lozenge, DynamicTable, Button, ButtonGroup, ModalDialog/Modal, Form, Textfield, Select, Checkbox, SectionMessage, Spinner, Badge, Tag, xcss). Use `invoke` from @forge/bridge, `useProductContext` from @forge/react.

## Demo fixtures (src/demo/fixtures.js) — 4 scenarios, each v1 and v2 requirement states + work items, fully fictional
- campaign: "Lumina Skin 12.12 Serum Launch" brief: discountPct 20→25, claimCopy change, launchDate shift; items: banner design (done), product page copy (in progress), ad set (todo), one orphan task.
- mold-eco: "Kestrel Molds housing cavity" Rev C→Rev D via ECO-0417; items: CNC machining (in progress, snapshot Rev C), EDM (done Rev C), QA first article (todo).
- print-proof: "Inkwell Print gift box" approved proof v3→v4 (brand spot colour change); items: plate making (done with v3), die cutting (in progress).
- insurance: "Harbor Mutual SME property terms" termsVersion 2026.1→2026.2 effective 2026-12-01, deductible change; items: quote document (done, 2026.1), renewal case (in progress).
Expected: dryRun all phase 2 produces ≥1 finding for each of R1..R6 and each pack extra rule. Tests must assert this.

## Tests (test/*.test.js, node:test + node:assert/strict)
- rules each positive + negative case; packs; ledger idempotency (scan twice → no duplicate opens; resolved when fixed); replay; confluence table parse; notion parse; explain; demo expectations; action input fallback to context; manifest sanity (parse yaml? — avoid new deps: do a simple text check for required keys).

## Scripts
- scripts/deploy-after-login.sh — documented, NOT run: source env.sh; forge register "Drift Ledger"; forge deploy -e development; forge install -e development --site <your-site>.atlassian.net --product jira (then confluence); forge variables set (optional NOTION_TOKEN --encrypt).
