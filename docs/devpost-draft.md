<!-- Drift Ledger — Devpost submission draft (English). Created 2026-12-06. DRAFT: replace every [TODO] with verified facts before submitting. Do not claim anything not demonstrated in the video or the deployed app. -->
# Drift Ledger

**Tagline:** An evidence-backed ledger of where Jira work has drifted from the brief, drawing, proof or policy it was built against — deterministic, no AI guesswork.

**Category:** Apps for Business Teams
**Bonus prizes targeted:** Best Rovo Agent · Best app with Atlassian MCP · [TODO: Teamwork Graph only if implemented]
**App ID:** [TODO after `forge register`]
**Test site / install link:** [TODO]

## Inspiration
Business teams rarely fail because nobody wrote the requirement down. They fail because the requirement changed *after* the work started and nobody downstream noticed. A cosmetics campaign brief moves the discount from 20% to 25% after the banner is already approved. A mold shop machines a cavity against drawing Rev C while ECO-0417 made Rev D effective. A print plant makes plates from proof v3 when the client approved v4. An insurance broker sends a quote using last quarter's policy terms. In every case the source of truth (a Confluence page, sometimes a Notion database) and the Jira work item silently disagree, and the cost shows up as rework, scrap, reprints or a compliance issue.

## What it does
- **Ledger, not a dashboard.** Drift Ledger records every drift finding as an append-only entry with evidence: which field, expected vs actual value, when it changed and who changed it. Findings are opened, acknowledged and resolved — never silently overwritten.
- **Deterministic rules.** Six core rules (requirement changed after work started, key-field mismatch, done-but-deprecated, orphan work item, uncovered requirement, acceptance criteria changed) plus industry **rule packs**:
  - Campaign brief (e-commerce): offer price / discount / claim copy changed after creative was done.
  - Mold drawing revision / ECO: work referencing a superseded drawing revision.
  - Print approved proof: production referencing a proof version that is not the approved one.
  - Insurance effective terms: case documents using terms that were not effective on the case date.
- **Zero-setup demo.** "Load demo" runs all four scenarios in preview mode without writing to Jira, or creates real demo work items after explicit confirmation.
- **Three doors, one engine.** A Jira project page and issue panel (UI Kit), a Rovo agent that only reports what the ledger proves and asks before writing, and a `rovo:mcp` server exposing read-only tools (`list-drift`, `explain-drift`, `trace-issue`) to external MCP clients.
- **Sources.** Confluence pages (requirement table) out of the box; Notion database as an optional source.

## How we built it
- Atlassian Forge, Node.js 24 runtime, UI Kit (`@forge/react`), `@forge/resolver`, Forge KVS.
- A pure-JavaScript rule engine with no Forge dependencies, covered by `node:test` unit tests. [TODO: N tests passing]
- Rovo `action` modules shared by the `rovo:agent` and the `rovo:mcp` module, so Rovo chat and external MCP clients call exactly the same code.
- Reads run as the current user (`asUser`) with minimal scopes; writes (link requirement, create fix task, demo loader) always require explicit confirmation.
- No Forge LLM calls: every finding is reproducible from data, which keeps cost at zero for the customer's AI budget beyond normal Rovo usage and makes findings auditable.

## Challenges we ran into
- Designing findings that are stable across scans (stable IDs from rule + requirement + work item + evidence key) so the ledger stays idempotent.
- Rovo action constraints (at most 10 inputs, `context` is reserved) and falling back to the deterministic Atlassian context instead of trusting LLM-extracted inputs.
- Multi-app compatibility (Jira required, Confluence optional) so the agent and tools can read Confluence requirement pages.
- [TODO: add real challenges hit during deploy/testing]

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

## Built with
atlassian-forge · jira · confluence · rovo · mcp · ui-kit · javascript · node.js · forge-kvs · notion-api (optional)
