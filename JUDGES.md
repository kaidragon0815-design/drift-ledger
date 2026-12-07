<!-- Drift Ledger — 10-minute judge path. Created 2026-12-06. -->
# Drift Ledger: the 10-minute judge path

**Drift Ledger** spots Jira work that drifts from the requirement it was built against. Each finding records exact evidence: field, expected value, actual value, when, who and the source. The checks are deterministic rules, with no AI guessing, and the results are kept in an append-only ledger.

You need a Jira Cloud site with the app installed and a **team-managed Scrum project** (e.g. key `DL`). Steps marked *(admin)* need a Jira administrator.

| Min | Step | What you should see |
|---|---|---|
| 0–1 | Open the project → **+** in the tab bar → **Apps** → **Drift Ledger** → *Add to navigation*. Then open the **Drift Ledger** tab. | First-run hero with a 3-step checklist: 1. add to navigation, 2. connect a source, 3. run scan. The Drift Score card appears after the first scan or demo load. |
| 1–2 | Click **Load demo (preview)**. | A findings preview computed in memory. Nothing is written to Jira. |
| 2–4 | Load the demo for real (uncheck preview and confirm): **Phase 1**, then **Phase 2**. | 12 issues labelled `drift-ledger-demo` (created 4 at a time; on a slow site the dialog shows "Still loading…" and continues automatically). Phase 2 changes the requirements, then a scan runs. You see the score (e.g. *At risk*), the trend (opened since last scan, score delta) and findings by severity and pack. Re-running a phase creates no duplicates and changes nothing. |
| 4–6 | Open a finding via **Inspect diff** (e.g. *discount 20 → 25 after the hero banner was done*). Switch to **By requirement — Impact radar** and **Version timeline**, or click **Export audit report** (Markdown / CSV). Then open that issue: the **Drift Ledger** context box on the right, and **View app actions → Drift Ledger**. | Side-by-side red/green diff modal (`Built against` vs. `Now required`), business rework risk callout, `Open in Notion`, impact radar grouping affected Jira keys per requirement, observed `v1 → v2` version timeline, and one-click audit export. The issue shows "1 version behind". |
| 6–8 *(admin, optional)* | **Jira settings → Apps → Drift Ledger settings**: paste a Notion internal integration token, Save, then **Test connection** with a database built from [docs/notion-demo-database.md](docs/notion-demo-database.md). Set the database id in the project config → **Save settings**. The **Notion live demo** card appears → **Create work items for Notion requirements** → check the preview → type `CONFIRM` → *Create work items*. Then change REQ-N01 in Notion (`offerPrice` 1280 → 1200, `discountPct` 20 → 25) → **Run scan**. | The settings page only ever shows "configured · ends in abcd". The token is stored encrypted and never returned. Six work items (labels `drift-ledger-demo` + `drift-ledger-notion`) are linked to REQ-N01…N05 *as they read today* and the first scan shows no findings for them. After the Notion edit: `REQ_CHANGED_AFTER_START`, `KEY_FIELD_MISMATCH`, `ACCEPTANCE_CHANGED` (if you add an acceptance line) and `CAMPAIGN_CREATIVE_STALE` on the Done hero banner, each with **Open in Notion** and the Notion edit time. |
| 8–9 *(optional, needs Rovo)* | Rovo chat with the **Drift Ledger** agent: "Show high severity drift in this project" → "Create a fix task for the first one". | Answers come only from the ledger. Writes always ask for confirmation first. |
| 9–10 | **Reset demo** and type `RESET`. | Needs *Delete issues*. Deletes **only** the issues the demo recorded that are still in this project under the same key and still carry the `drift-ledger-demo` label (moved issues are kept). Only if every such issue was deleted does it clear the project's ledger, demo record and requirement cache; otherwise the history is kept so you can retry. With no demo loaded it does nothing. Your own issues and fix tasks are kept. The Notion live demo items are removed too. Reset also clears the observed Notion versions, so before editing Notion again, click **Create work items for Notion requirements** (or **Run scan**) first, otherwise your edited values become the new version 1. |

## Why it is safe to try

- Every read and write runs as **you** (`api.asUser()`). Project data needs *Browse projects*. Settings need *Jira administrator*. Reset needs *Delete issues*.
- Scopes: `read:jira-work`, `write:jira-work`, `storage:app`, `read:page:confluence`. The only egress is `https://api.notion.com`, read-only.
- The Notion token is kept in Forge encrypted secret storage (`kvs.setSecret`). It is never logged or returned. Only the last 4 characters are shown.

## How the Drift Score reads

Each open finding adds weight: high 4, medium 1.5, low 0.5 (acknowledged findings count half, resolved ones nothing). Score = 100 × e^(−total weight ÷ 100), rounded. One open high finding caps the score at 79, so a project with a high finding never reads *Healthy*; open mediums alone cap it at 94. Examples: no findings 100 · 1 high 79 · 5 mediums 93 · 26 high + 26 medium + 1 low 24 (*At risk*). The trend's score change uses the same formula.

Troubleshooting: README → *Troubleshooting*. Demo video script: [docs/demo-script.md](docs/demo-script.md).
