<!-- Drift Ledger — Devpost submission draft (English). Created 2026-12-06. DRAFT: replace every [TODO] with verified facts before submitting. Do not claim anything not demonstrated in the video or the deployed app. -->
# Drift Ledger

**Tagline (draft):** Know which Jira work was built against an old version of the brief — with proof.

**Previous tagline:** An evidence-backed ledger of where Jira work has drifted from the brief, drawing, proof or policy it was built against — deterministic, no AI guesswork.

**Category:** Apps for Business Teams
**Bonus prizes targeted:** Best Rovo Agent · Best app with Atlassian MCP · [TODO: Teamwork Graph only if implemented]
**App ID:** `ari:cloud:ecosystem::app/0ce1e202-10a1-499b-9984-041157935f5f` (registered; [TODO: confirm production deployment/distribution link])
**Test site / install link:** [TODO]

## Inspiration
Business teams write the brief in one tool and do the work in another. The brief changes after the work has started — and nobody downstream finds out. A cosmetics team moves its 12.12 discount from 20% to 25% in the Notion campaign brief on Friday evening; the hero banner in Jira was already approved at 20%. A mold shop machines a cavity against drawing Rev C after ECO-0417 made Rev D effective. A print plant makes plates from proof v3 when the client approved v4. A broker quotes last quarter's policy terms. Each time, the source of truth and the Jira work item silently disagree, and the cost shows up as rework, scrap, reprints or a compliance problem.

Plenty of tools sync Notion and Jira. None of them can tell you *which work was built against an older version of the requirement* — and prove it.

## What it does
- **Version-aware drift detection.** Every Jira work item is pinned to the requirement version it was built against. When the requirement changes in Notion or Confluence, Drift Ledger shows exactly which work is now behind: field, built-against value, now-required value, when it changed, who changed it, and a link back to the source.
- **Notion as a first-class source** (plus Confluence out of the box). Notion has no property-history API, so Drift Ledger records its own version snapshots on every scan. The Notion token is entered once by a Jira admin, stored in Forge encrypted secret storage and never shown again.
- **Deterministic rules, not AI guesses.** Seven core rules (changed after work started, key-field mismatch, done-but-deprecated, orphan work, uncovered requirement, acceptance changed, dangling link) and four **industry rule packs** that understand *effective versions*: campaign briefs, mold drawing revisions / ECOs, approved print proofs, and insurance policy terms.
- **An append-only ledger.** Findings are opened, acknowledged and resolved — never silently overwritten — so the history is auditable.
- **Drift Score and trend.** A 0–100 score with a plain formula, counts by severity and pack, and what changed since the last scan.
- **Built for a 10-minute evaluation.** Load demo (preview or real, idempotent), Reset demo (removes only demo-labelled issues), a first-run checklist, and a judge guide (JUDGES.md).
- **Three doors, one engine.** Jira project page, issue panel and issue-context summary (UI Kit); a Rovo agent that only reports what the ledger proves and asks before writing; and a `rovo:mcp` server with read-only tools (`list-drift`, `explain-drift`, `trace-issue`).

## How we built it
- Atlassian Forge, Node.js 24 runtime, UI Kit (`@forge/react`), `@forge/resolver`, Forge KVS.
- A pure-JavaScript rule engine with no Forge dependencies, covered by `node:test` unit tests (87 passing as of 2026-12-06, plus ESLint and offline manifest validation).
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

1. **Install** Drift Ledger on your Jira site ([TODO: installation / distribution link]).
2. **Create or open a project.** We recommend a **team-managed Scrum** software project (any key, e.g. `DL`).
3. **Add Drift Ledger to the project navigation:** in the project's tab bar click **+** → **Apps** → **Drift Ledger** → **Add to navigation**. In team-managed projects the tab and its URL are not available until this is done. In company-managed projects the tab may already be present.
4. **Preview without writes:** open the **Drift Ledger** tab → **Load demo** → keep *Preview only* checked → choose *All scenarios*, **Phase 1**, then run again with **Phase 2**. Findings appear with `expected -> actual` evidence. Nothing is written to Jira.
5. **Live data (optional, writes demo issues):** **Load demo** → uncheck *Preview only* → type `CONFIRM` → run **Phase 1**, then **Phase 2**. This creates issues labelled `drift-ledger-demo` and records the findings in the ledger. Then click **Run scan**.
6. **Open an issue** (e.g. *CNC machining of cavity insert*). The compact **Drift Ledger** section on the right shows severity counts and versions behind. Open the full panel via **View app actions** (next to the title) → **Drift Ledger** to see evidence, link a requirement (with confirmation) and refresh.
7. **Rovo agent:** open Rovo Chat in the project and pick the **Drift Ledger** agent. Try *"Show high severity drift in this project"*, *"Explain finding F-…"*, *"Trace DL-5 to its requirement"*. Then try *"Create a fix task for F-…"*: the agent should describe the write and wait for your explicit "yes".
8. **MCP (optional):** an MCP-compatible client can call the read-only tools `list-drift`, `explain-drift` and `trace-issue` exposed by `drift-ledger-mcp`.

**Important note on Rovo.** The Rovo agent, the five Rovo actions and the `rovo:mcp` module were validated by offline Forge manifest validation, ESLint and unit tests (input handling, confirmation gate, read-only MCP surface). They have **not** yet been exercised live: Rovo Chat is not available on our free developer site (it is only offered there via a Teamwork Collection Premium trial). Per an organizer forum reply by Janet Fang, judges' test sites have Rovo, the Teamwork Graph API and Forge LLM ([Will judges' test environments have Rovo enabled?](https://codegeist2026.devpost.com/forum_topics/45901-will-judges-test-environments-have-rovo-enabled)). Steps 7–8 can therefore be tested on the judges' sites, but have not been live-tested by us.

### Live test results so far (owner, 2026-12-06)

Site `https://driftledger417.atlassian.net`, team-managed Scrum project `DL`:
- ✅ Project page loads; Load demo **preview**; **write mode with `CONFIRM`**.
- ✅ Demo phase 1 + 2 produced **55 findings**; issues **DL-1 … DL-12** were created.
- ✅ **Run scan**; **8-column findings table**; **issue panel**; **link requirement confirmation**.
- ⏳ Not yet live-tested: Rovo agent / actions / MCP (no Rovo Chat on the free site; see the organizer forum reply linked above). The issue-context module, evidence collapse, and panel skeleton were retested on development version 2.1.0 (2026-12-06, Taipei): sidebar issue context, evidence Show more/less, and skeleton-first render all passed. First issue-panel open still took ~8 s end-to-end (resolver itself 0.3–1.5 s; the rest is Forge UI Kit iframe / function cold start — see README).

## Built with
atlassian-forge · jira · confluence · rovo · mcp · ui-kit · javascript · node.js · forge-kvs · notion-api (optional)
