<!-- Drift Ledger — Devpost submission draft (English). Created 2026-12-06. DRAFT: replace every [TODO] with verified facts before submitting. Do not claim anything not demonstrated in the video or the deployed app. -->
# Drift Ledger

**Tagline (draft):** Know which Jira work was built against an old version of the brief — with proof.

**Previous tagline:** An evidence-backed ledger of where Jira work has drifted from the brief, drawing, proof or policy it was built against — deterministic, no AI guesswork.

**Category:** Apps for Business Teams
**Bonus prizes targeted:** Best Rovo Agent · Best app with Atlassian MCP · [TODO: Teamwork Graph only if implemented]
**App ID:** `ari:cloud:ecosystem::app/0ce1e202-10a1-499b-9984-041157935f5f` (Production v2.0.0 deployed & sharing enabled)
**GitHub repository:** https://github.com/kaidragon0815-design/drift-ledger
**Install link (Jira + Confluence):** https://developer.atlassian.com/console/install/0ce1e202-10a1-499b-9984-041157935f5f?signature=AYABeMmya8gm1gocoPxhOWJh7D8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBCfdnFp16u3xh44Vulf7hkgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDOGPacA2I2z%2BIu4RpgIBEIA7OsnYETqm1oGrrAUt6Z36yU%2FnCqQSXRi%2B5r0Tc8dcV%2BvA4iH0%2FkziOvLp6RhFqhnfnp0CHI2rJtBzJnwAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFourcUFl2XgCDszl4e3XD%2BAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMGrg6vpabUHusvFcKAgEQgDul5k6wimzoN4G1N6NUTSvbB4jIsUMLpRbdGFi2erYuCzh4ryzy3MSpIfclorDOGOQyRXMAy%2BLsngV%2BAgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAchWPjqRtNytmFLIvbCSFCoAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwp87oyHTdrb7xNfZ8CARCAO%2FTBcSmaaJgC0EGjy%2F58dGbiCYGUbcXlmUGL%2FmVSqtf8teQiG6pJ1LuRsCRiQthBsiMeXlRA23kuzRWUAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJfw3qd6jEqdBLfHmrsiUL3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKgA0MEX1qLew18txdRAAoTeclD2hq9TBEP0sLBv0JxZO1Him27eSEYLVqXbHam129MDAVyPd5KXC3Ibd5U3rroBBg%3D&product=jira&product=confluence

## Inspiration
Business teams write the brief in one tool and do the work in another. The brief changes after the work has started — and nobody downstream finds out. A cosmetics team moves its 12.12 discount from 20% to 25% in the Notion campaign brief on Friday evening; the hero banner in Jira was already approved at 20%. A mold shop machines a cavity against drawing Rev C after ECO-0417 made Rev D effective. A print plant makes plates from proof v3 when the client approved v4. A broker quotes last quarter's policy terms. Each time, the source of truth and the Jira work item silently disagree, and the cost shows up as rework, scrap, reprints or a compliance problem.

Plenty of tools sync Notion and Jira. None of them can tell you *which work was built against an older version of the requirement* — and prove it.

## What it does
- **Version-aware drift detection.** Every Jira work item is pinned to the requirement version it was built against. When the requirement changes in Notion or Confluence, Drift Ledger shows exactly which work is now behind: field, built-against value, now-required value, when it changed, who changed it, and a link back to the source.
- **Notion as a first-class source** (plus Confluence out of the box). Notion has no property-history API, so Drift Ledger records its own version snapshots on every scan. The Notion token is entered once by a Jira admin, stored in Forge encrypted secret storage and never shown again.
- **Deterministic rules, not AI guesses.** Seven core rules (changed after work started, key-field mismatch, done-but-deprecated, orphan work, uncovered requirement, acceptance changed, dangling link) and four **industry rule packs** that understand *effective versions*: campaign briefs, mold drawing revisions / ECOs, approved print proofs, and insurance policy terms.
- **An append-only ledger.** Findings are opened, acknowledged and resolved — never silently overwritten — so the history is auditable.
- **Drift Score, visual dashboard, and impact radar.** A 0–100 score with progress bar, a stacked horizontal bar chart by industry pack and severity, a clean 5-column zero-horizontal-scroll table, a side-by-side red/green **Inspect diff** modal with business rework risk hints, and a **By requirement — Impact radar** tab showing every Jira item affected by a changed brief.
- **Version timeline & one-click audit export.** Browse the full observed `v1 → v2 → vN` version timeline for every Notion requirement (with per-version field diffs) and export a structured **Markdown** or **CSV** audit report for compliance and stakeholder review.
- **Continuous background monitoring & custom high-risk fields.** An hourly Forge `scheduledTrigger` plus an `avi:jira:updated:issue` event trigger keep the ledger current automatically, while teams can add custom watched fields (e.g. `budgetCap`, `supplierCode`) that always raise a HIGH alert when changed. Creating a fix task automatically links it (`Relates`) back to the drifted Jira work item with the Notion source URL.
- **Built for a 10-minute evaluation.** Load demo (preview or real, idempotent), Reset demo (removes only demo-labelled issues), a first-run checklist, and a judge guide (JUDGES.md).
- **Three doors, one engine.** Jira project page, issue panel and issue-context summary (UI Kit); a Rovo agent that only reports what the ledger proves and asks before writing; and a `rovo:mcp` server with read-only tools (`list-drift`, `explain-drift`, `trace-issue`).

## How we built it
- Atlassian Forge, Node.js 24 runtime, UI Kit (`@forge/react`), `@forge/resolver`, Forge KVS.
- A pure-JavaScript rule engine with no Forge dependencies, covered by `node:test` unit tests (**161 passing** as of 2026-12-07, plus ESLint and `forge lint` with 0 errors and 0 warnings).
- Rovo `action` modules shared by the `rovo:agent` and the `rovo:mcp` module, so Rovo chat and external MCP clients call exactly the same code.
- Reads run as the current user (`asUser`) with minimal scopes; writes (link requirement, create fix task, demo loader) always require explicit confirmation.
- No Forge LLM calls: every finding is reproducible from data, which keeps cost at zero for the customer's AI budget beyond normal Rovo usage and makes findings auditable.

## Challenges we ran into
- Designing findings that are stable across scans (stable IDs from rule + requirement + work item + evidence key) so the ledger stays idempotent.
- Rovo action constraints (at most 10 inputs, `context` is reserved) and falling back to the deterministic Atlassian context instead of trusting LLM-extracted inputs.
- Multi-app compatibility (Jira required, Confluence optional) so the agent and tools can read Confluence requirement pages.
- Issue panel latency: the first live open took ~10–15 s. We cut `getIssueTrace` from 6 serial round trips (3-chunk ledger) to ≤2 by starting the permission check, the issue read and all KVS reads in parallel, while still returning nothing before authorization succeeds. In a fake-latency benchmark: 254 ms → 85 ms. Live (development 2.1.0): the resolver itself takes 0.3–1.5 s; the rest of the first open is Forge function cold start and UI Kit loading, so we render a skeleton first and recommend a warm-up.
- Discoverability: in team-managed projects the project page must be added to the tab bar (**+ → Apps → Add to navigation**), and the issue panel sits behind **View app actions**. We added a compact `jira:issueContext` summary that appears in the issue view's context area.

## Accomplishments that we're proud of
- One engine, three surfaces (Jira UI, Rovo agent, MCP) with identical results.
- Four industry rule packs that show the same ledger works far beyond software teams.
- [TODO: verified metrics only]

## What we learned
[TODO]

## What's next for Drift Ledger
- More rule packs (food lot/recall, clinic protocol versions, staffing contracts).
- Teamwork Graph: publish requirement↔work-item relationships to the graph.
- Field ownership model (which system owns which field) and Microsoft Loop / OneNote sources.

## Testing instructions (for judges)

1. **Install** Drift Ledger on your Jira site using the one-click Production install link above (or via `JUDGES.md`).
2. **Create or open a project.** We recommend a **team-managed Scrum** software project (any key, e.g. `DL`).
3. **Add Drift Ledger to the project navigation:** in the project's tab bar click **+** → **Apps** → **Drift Ledger** → **Add to navigation**. In team-managed projects the tab and its URL are not available until this is done. In company-managed projects the tab may already be present.
4. **Preview without writes:** open the **Drift Ledger** tab → **Load demo** → keep *Preview only* checked → choose *All scenarios*, **Phase 1**, then run again with **Phase 2**. Findings appear with `expected -> actual` evidence. Nothing is written to Jira.
5. **Live data (optional, writes demo issues):** **Load demo** → uncheck *Preview only* → type `CONFIRM` → run **Phase 1**, then **Phase 2**. This creates issues labelled `drift-ledger-demo` and records the findings in the ledger. Then click **Run scan**.
6. **Open an issue** (e.g. *CNC machining of cavity insert*). The compact **Drift Ledger** section on the right shows severity counts and versions behind. Open the full panel via **View app actions** (next to the title) → **Drift Ledger** to see evidence, link a requirement (with confirmation) and refresh.
7. **Rovo agent:** open Rovo Chat in the project and pick the **Drift Ledger** agent. Try *"Show high severity drift in this project"*, *"Explain finding F-…"*, *"Trace DL-5 to its requirement"*. Then try *"Create a fix task for F-…"*: the agent should describe the write and wait for your explicit "yes".
8. **MCP (optional):** an MCP-compatible client can call the read-only tools `list-drift`, `explain-drift` and `trace-issue` exposed by `drift-ledger-mcp`.

**Important note on Rovo.** The Rovo agent, the five Rovo actions and the `rovo:mcp` module were validated by offline Forge manifest validation, ESLint and unit tests (input handling, confirmation gate, read-only MCP surface). They have **not** yet been exercised live: Rovo Chat is not available on our free developer site (it is only offered there via a Teamwork Collection Premium trial). Per an organizer forum reply by Janet Fang, judges' test sites have Rovo, the Teamwork Graph API and Forge LLM ([Will judges' test environments have Rovo enabled?](https://codegeist2026.devpost.com/forum_topics/45901-will-judges-test-environments-have-rovo-enabled)). Steps 7–8 can therefore be tested on the judges' sites, but have not been live-tested by us.

### Live test results so far (owner, 2026-12-07, version 2.6.0)

Site `https://driftledger417.atlassian.net`, team-managed Scrum project `DL`, live Notion database `Drift Ledger Demo (Codegeist 2026)`:
- ✅ Project page loads with Drift Score progress bar, stacked horizontal bar chart, 5-column zero-overflow table, **Inspect diff** side-by-side modal, **By requirement — Impact radar**, **Version timeline**, and **Export audit report** (Markdown & CSV).
- ✅ **Notion live demo** created 6 work items (`DL-13`–`DL-18`) linked to `REQ-N01`–`REQ-N05` at v1 (0 findings right after creation; Drift Score `24 → 26`).
- ✅ Live edit in Notion on `REQ-N01` (`discountPct` `20 → 25`, `offerPrice` `1280 → 1200`, new acceptance line) → **Run scan** (`2.32 s`, rule engine `58 ms`) immediately detected **+9 findings** (`7 HIGH`, `2 MEDIUM`), dropping Drift Score `26 → 19`, with `Open in Notion` links and `v1 → v2` timeline recorded.
- ✅ Demo phase 1 + 2, **issue context**, **issue panel**, **link requirement confirmation**, and **custom high-risk fields / auto-scan settings** verified live.
- ⏳ Rovo agent / MCP live demo: next step on a Rovo-enabled test site (offline manifest validation, `forge lint` 0 warnings, and unit tests all passing).

## Built with
atlassian-forge · jira · confluence · rovo · mcp · ui-kit · javascript · node.js · forge-kvs · notion-api (optional)
