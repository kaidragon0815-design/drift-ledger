<!-- Drift Ledger — Devpost submission draft (English). Created 2026-12-06. Verify deployed Production version number after deployment; YouTube video URL to be added once recorded and approved by user. -->
# Drift Ledger

**Tagline:** Know which Jira work was built against an older version of the brief — with deterministic proof.

**Category:** Apps for Business Teams  
**Bonus prizes targeted:** Best Rovo Agent · Best app with Atlassian MCP  
**App ID:** `ari:cloud:ecosystem::app/0ce1e202-10a1-499b-9984-041157935f5f` (`v3.0.0` — Development & Production deployed, MIT licensed)  
**GitHub repository:** https://github.com/kaidragon0815-design/drift-ledger  
**Install link (Jira + Confluence):** https://developer.atlassian.com/console/install/0ce1e202-10a1-499b-9984-041157935f5f?signature=AYABeMmya8gm1gocoPxhOWJh7D8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBCfdnFp16u3xh44Vulf7hkgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDOGPacA2I2z%2BIu4RpgIBEIA7OsnYETqm1oGrrAUt6Z36yU%2FnCqQSXRi%2B5r0Tc8dcV%2BvA4iH0%2FkziOvLp6RhFqhnfnp0CHI2rJtBzJnwAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFourcUFl2XgCDszl4e3XD%2BAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMGrg6vpabUHusvFcKAgEQgDul5k6wimzoN4G1N6NUTSvbB4jIsUMLpRbdGFi2erYuCzh4ryzy3MSpIfclorDOGOQyRXMAy%2BLsngV%2BAgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAchWPjqRtNytmFLIvbCSFCoAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwp87oyHTdrb7xNfZ8CARCAO%2FTBcSmaaJgC0EGjy%2F58dGbiCYGUbcXlmUGL%2FmVSqtf8teQiG6pJ1LuRsCRiQthBsiMeXlRA23kuzRWUAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJfw3qd6jEqdBLfHmrsiUL3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKgA0MEX1qLew18txdRAAoTeclD2hq9TBEP0sLBv0JxZO1Him27eSEYLVqXbHam129MDAVyPd5KXC3Ibd5U3rroBBg%3D&product=jira&product=confluence  
**Demo video:** *(Pending recording & upload — see `docs/demo-script.md`)*

## Inspiration
Business teams write the brief in one tool and execute work in another. The brief changes after execution starts — and nobody downstream finds out. A cosmetics team raises its 12.12 discount from 20% to 25% in Notion on Friday evening; the hero banner in Jira was already approved at 20%. A mold shop machines a cavity against drawing Rev C after ECO-0417 made Rev D effective. A print plant makes plates from proof v3 after the client approved v4. An insurance broker quotes last quarter's policy terms. Each time, the requirement and the Jira work item silently disagree, turning into rework, scrap, reprints, or compliance exposure.

Plenty of tools sync Notion and Jira. None of them prove *which Jira work was built against an older version of the requirement* — with field-level evidence and zero AI guesswork.

## What it does
- **Version-aware drift detection:** Every Jira work item is pinned to a snapshot of the requirement version it was built against. When the source changes in Confluence or Notion, Drift Ledger shows the drifted field, built-against value, now-required value, when it changed, who changed it, and a direct link back to the source.
- **Notion as a first-class source (plus zero-setup Confluence):** Because Notion has no property-history API, Drift Ledger maintains its own observed version timeline (`v1 → v2 → vN`) on every scan and resolves editor display names via Notion's user endpoint. The integration token is stored in Forge encrypted secret storage (`kvs.setSecret`), masked from responses/logs, and never returned to the browser.
- **Deterministic rules, zero AI hallucination:** **7 core rules (`R1`–`R7`)** plus **4 industry rule packs** (`campaign`, `mold-eco`, `print-proof`, `insurance` — **11 rules total**) handle version advances after start/Done, key field mismatches (plus due dates, owners, and custom watched fields), deprecated briefs, orphan items, uncovered requirements, order/whitespace-normalized acceptance changes, and dangling links.
- **Append-only audit ledger:** Findings emit immutable events (`FINDING_OPENED`, `FINDING_UPDATED`, `FINDING_ACKNOWLEDGED`, `FINDING_RESOLVED`, `SCAN`) stored in chunked Forge KVS so history is replayable and scans stay idempotent.
- **Semantic SaaS dashboard & diff inspector:** A 0–100 **Drift Score** with a 3-color semantic health bar, stacked horizontal severity chart (`#DE350B` / `#FF991F` / `#6B778C`), clickable KPI filter cards, full-text/severity/status/pack **Filter Toolbar**, clean 5-column zero-horizontal-scroll table, side-by-side red/green **Inspect diff** modal (`DiffDetailModal`) with business rework risk callouts, **Impact radar** grouping affected Jira items per requirement with drill-down, **Version timeline**, and CWE-1236-safe **CSV / Markdown audit exports**.
- **Continuous background monitoring & custom high-risk fields:** An opt-in hourly Forge `scheduledTrigger` and `avi:jira:updated:issue` event trigger (with self-label loop suppression and 60s cooldown) keep project ledgers fresh via read-only `api.asApp()`, while teams can watch arbitrary custom fields (`budgetCap`, `supplierCode`) as HIGH-severity drift triggers. Creating a fix task links back (`Relates`) to the drifted issue automatically.
- **Built for a 10-minute evaluation:** Zero-write **Preview only** demo mode (`Phase 1` & `Phase 2`), live idempotent Jira demo (`CONFIRM`), live Notion one-click demo (`createNotionDemoItems`), scoped **Reset demo** (`RESET`), admin-only **Clear all project data** (`DELETE <PROJECT_KEY>`), and [JUDGES.md](https://github.com/kaidragon0815-design/drift-ledger/blob/main/JUDGES.md).
- **One engine, three doors:** 4 Forge UI Kit surfaces (`jira:projectPage`, `jira:issuePanel`, `jira:issueContext`, `jira:adminPage`), a Rovo agent (`drift-ledger-agent`) backed by 5 confirmation-gated actions, and a `rovo:mcp` server (`drift-ledger-mcp`) exposing 3 read-only (`GET`) tools.

## How we built it
- **Platform & Runtime:** Atlassian Forge (`nodejs24.x`, `arm64`, 512 MB), UI Kit (`@forge/react`), `@forge/resolver` (17 handlers), `@forge/kvs` (chunked storage + encrypted secrets), 8 Forge functions, 2 background triggers.
- **Pure-JS Deterministic Engine (`src/engine/`):** Zero `@forge/*` imports and zero Forge LLM calls, verified by **174 `node:test` unit & integration tests** (`< 15 ms` for `100` requirements × `200` work items across all 4 packs; `0` cosmetic false positives), **0 ESLint errors**, **0 `forge lint` errors/warnings**, and passing offline manifest validation. See [docs/STATUS_LEDGER.md](https://github.com/kaidragon0815-design/drift-ledger/blob/main/docs/STATUS_LEDGER.md).
- **3-Tier RBAC Security Model:** Interactive resolvers strictly run via `api.asUser()`. Site admins (`ADMINISTER`) manage Notion credentials; project admins (`ADMINISTER_PROJECTS`) manage settings and `clearProjectData`; issue editors (`EDIT_ISSUES`) acknowledge findings, link requirements, or create fix tasks; project viewers (`BROWSE_PROJECTS`) browse and scan.
- **Shared Rovo & MCP Actions:** `rovo:agent` and `rovo:mcp` share the same `src/actions/index.js` handlers with `runtimeContext` fallback, fail-closed validation, and explicit `confirmed: true` gates on writes.

## Challenges we ran into
- **Deterministic idempotency across sources:** Building stable finding IDs from rule, requirement, work item, and normalized field evidence while normalizing case/array ordering/ISO timestamps so cosmetic differences never create alert fatigue.
- **Issue panel latency:** Parallelizing authorization, issue `GET`, KVS config/reqcache/demo reads, and chunked ledger reads cut `getIssueTrace` from 6 sequential round trips to ≤2 (`254 ms → 85 ms` in our 40 ms simulated round-trip benchmark) while discarding all speculative data if authorization fails.
- **Forge UI Kit & security hardening:** Preventing CWE-1236 CSV formula injection on exports, blocking prototype-pollution field names (`constructor`, `__proto__`, `prototype`), preserving healthy `reqcache` when an upstream source fails transiently, and eliminating horizontal table scroll and clipped chart labels inside Atlassian UI Kit constraints.

## Accomplishments that we're proud of
- **100% pass rate across 174 automated tests**, covering core/pack rules, paired zero-false-positive boundary regression, scale benchmark (`< 15 ms` for `100 × 200` scan across all 4 packs), idempotent ledger replay, KVS chunk boundaries, fail-closed RBAC negative gates, CSV/prototype security hardening, Notion pagination/formula dates, and UI Kit schema constraints — with **0 ESLint errors** and **0 `forge lint` warnings**.
- **One shared deterministic engine across 3 Atlassian surfaces** (4 UI Kit modules, 5 Rovo actions, 3 read-only MCP tools) with live Notion ↔ Jira end-to-end drift verification (`2.32 s` scan, `58 ms` engine compute in live dev testing).
- **Zero external LLM cost and strict privacy guarantees**, backed by a documented RBAC model, encrypted Notion secrets, and admin-controlled full project data deletion.

## What we learned
- **Observed snapshots unlock non-versioned tools:** Because Notion does not expose property-level history via API, recording compact, diff-normalized snapshots inside Forge KVS enables true version-behind governance across external tools without ever writing back to them.
- **Security hardening belongs across every layer:** Even deterministic UI exports (CSV/Markdown), dynamic header parsing, and background Jira issue triggers need strict formula escaping, prototype blacklists, loop suppression, and authorization-first ordering.
- **UI Kit clarity comes from progressive disclosure:** Replacing wide 8-column tables with a clean 5-column layout + side-by-side `DiffDetailModal` makes business rework risk immediately actionable for non-technical teams.

## What's next for Drift Ledger
- Additional regulated packs (food lot/recall, clinical protocol revisions, vendor SOW amendments).
- Teamwork Graph integration to publish verified requirement ↔ work-item traceability edges across Atlassian products.
- Bidirectional field-ownership policies and additional read-only brief connectors (Google Docs, Linear).

## Testing instructions (for judges)

1. **Install** Drift Ledger on your Jira site using the Production install link above (or follow [JUDGES.md](https://github.com/kaidragon0815-design/drift-ledger/blob/main/JUDGES.md)).
2. **Open or create a team-managed Scrum project** (e.g. `DL`) and add **Drift Ledger** to the tab bar (**+** → **Apps** → **Drift Ledger** → **Add to navigation**).
3. **Zero-write Preview:** Go to **Settings & Demo** → keep *Preview only* checked → run **Phase 1**, then **Phase 2**.
4. **Live Demo & Notion Integration (optional):** Type `CONFIRM` for Phase 1 + Phase 2 live Jira items, or connect a Notion database from [docs/notion-demo-database.md](https://github.com/kaidragon0815-design/drift-ledger/blob/main/docs/notion-demo-database.md) via **Jira settings → Apps → Drift Ledger settings** and use **Create work items for Notion requirements**. Edit a field in Notion and click **Run scan** to inspect live red/green diffs, Impact Radar expand/collapse drill-down, Version Timeline, and CSV/Markdown audit exports.
5. **Issue View:** Open any drifted issue to inspect the right-hand **Drift Ledger** context card and **View app actions → Drift Ledger** panel (searchable requirement linker, `Inspect diff`, `Create fix`, `Acknowledge`).
6. **Rovo Agent & MCP:** In Rovo Chat (on a Rovo-enabled site), select **Drift Ledger** and try *"Show high severity drift in this project"*, *"Trace DL-5 to its requirement"*, and *"Create a fix task for F-…"* (verifies confirmation gate). MCP clients can call read-only `list-drift`, `explain-drift`, and `trace-issue`.

**Note on Rovo availability during development:** `Rovo Standard Beta` was activated on our developer organization billing, but Atlassian had not yet provisioned Rovo users onto our free developer site (`User count: 0`), so Rovo Chat could not yet be exercised live on our dev site. All Rovo manifests, prompts, confirmation gates, and handlers pass `forge lint` (0 issues) and automated tests, and are ready for live execution on judges' Rovo-enabled sites ([forum confirmation](https://codegeist2026.devpost.com/forum_topics/45901-will-judges-test-environments-have-rovo-enabled)).

## Built with
atlassian-forge · jira · confluence · rovo · mcp · ui-kit · javascript · node.js · forge-kvs · notion-api
