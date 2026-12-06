<!-- Drift Ledger — demo video script (target 3:45, hard limit < 5:00). Created 2026-12-06. Rules: English voice-over/captions; show only Atlassian UI and our own app; fictional brands only (Lumina Skin, Kestrel Molds, Inkwell Print, Harbor Mutual); do not show third-party logos (Notion, Microsoft, etc.) without permission — refer to "an optional external database source" on screen. -->
# Demo video script (≈3:45)

## Before recording: setup (once per site/project)

1. **Project template:** create a **team-managed Scrum** software project (Kanban also works) with key `DL`. Its default *To Do / In Progress / Done* workflow is what the live demo loader transitions through.
2. **Install** the app on the site (development environment).
3. **Add the project page to the tab bar.** In team-managed projects the Drift Ledger tab is not shown until you add it, and the deep URL 404s before that: open the project → **+** in the tab bar → **Apps** → **Drift Ledger** → **Add to navigation**. In company-managed projects (not verified by us) the tab may appear automatically. Otherwise use the same step.
4. **Load demo data (write mode):** Drift Ledger tab → **Load demo** → uncheck *Preview only* → type `CONFIRM` → Phase 1, then again with Phase 2. Expect 55 findings and issues DL-1 … DL-12 (observed on our dev site).
5. **Issue view:** the compact **Drift Ledger** summary shows in the right-hand context area. The full panel opens from **View app actions** next to the issue title → **Drift Ledger**.
6. **Rovo segment:** needs a site with Rovo Chat. Our free dev site does not offer it, so record this part on a Rovo-enabled site [TODO: confirm site] or drop the segment.
7. If anything is missing, see README → *Troubleshooting*.

## Script

| Time | Screen | Voice-over |
|---|---|---|
| 0:00–0:25 | Title card → a Confluence campaign brief page | "Requirements don't get lost. They change after the work starts — and nobody downstream notices. Drift Ledger catches that, with evidence." |
| 0:25–0:50 | Jira project → Drift Ledger tab → Load demo modal, "Preview only" checked | "No setup: load four demo scenarios — a cosmetics campaign, a mold drawing ECO, a print approved proof and insurance policy terms. Preview mode writes nothing to Jira." |
| 0:50–1:30 | Phase 1 → ledger shows requirements, linked work items, an orphan task and an uncovered requirement | "Every work item is pinned to the requirement version it was built against." |
| 1:30–2:15 | Phase 2 (requirements change) → Run scan → findings table: discount 20%→25% after banner done; Rev C vs Rev D; proof v3 vs approved v4; terms 2026.1 vs 2026.2 | "Each finding is a ledger entry: field, expected, actual, when and who. Six core rules plus industry rule packs. Fully deterministic — no AI guesswork." |
| 2:15–2:35 | Issue view → compact Drift Ledger context (right side: severity counts, "1 version behind") → View app actions → Drift Ledger panel on the CNC machining task; click "Show more" on one evidence cell | "Inside the issue, the team sees it is one revision behind and why." |
| 2:35–3:05 | Rovo chat: "Which work items drifted this week?" → agent answers from list-drift → "Create a fix task" → agent asks for confirmation → confirm | "The Rovo agent only reports what the ledger proves, and never writes without confirmation." |
| 3:05–3:30 | External MCP client calling list-drift / trace-issue against https://mcp.atlassian.com/forge/<appId> (blur personal data) | "The same read-only tools are exposed through Atlassian MCP, so coding and ops agents check drift before they act." |
| 3:30–3:45 | Architecture slide + what's next | "One engine, three doors. Drift Ledger — keep work honest to the brief." |

Recording checklist: hide email/avatars of real people; use the dev site with demo data only; 1080p; captions burned in; upload as Public on YouTube; final length < 5:00.
