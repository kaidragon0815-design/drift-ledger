<!-- Drift Ledger — demo video script, story version (target 4:15, hard limit < 5:00). Created 2026-12-06. English voice-over + burned-in captions. Fictional brands only (Lumina Skin, Kestrel Molds, Inkwell Print, Harbor Mutual). -->
# Demo video script — "The 12.12 discount nobody told design about" (≈4:15)

## Before recording (warm-up, hides Forge cold start)
1. Open `https://driftledger417.atlassian.net` signed in as the demo user. Open project `DL` → **Drift Ledger** tab and wait for initial render; open `DL-14` issue panel once so Forge functions are warm.
2. In **Settings & Demo**, ensure the Notion database ID is saved and click **Create work items for Notion requirements** (type `CONFIRM`) against the baseline v1 Notion brief (`REQ-N01`: `discountPct` = 20, `offerPrice` = 1280, `launchDate` = `2026-12-12`).
3. Verify `Run scan` shows `In sync` (0 findings) on the newly linked Notion items (`DL-13`–`DL-18`).
4. Close unrelated tabs/notifications, hide bookmarks bar, set 1920×1080 resolution and 110% browser zoom.

## Shot list (Golden Path + Visual Source Ledger)

| Time | Visual Source | Screen | Voice-over |
|---|---|---|---|
| 0:00–0:15 | `Title Card → Cropped Notion Table` | "Friday 6 pm. The 12.12 discount changed. Design shipped the banner anyway." → Cursor edits `discountPct` `20 → 25`, `offerPrice` `1280 → 1200` in Notion table body | "Business teams write the brief in Notion and track work in Jira. When the brief changes after work starts, nobody downstream finds out." |
| 0:15–0:35 | `Live Jira Recording` | Jira `DL` board: `DL-14` hero banner card still shows `20%` creative spec and status **Done** | "This hero banner was approved against version 1 of the brief. Design already marked it Done." |
| 0:35–1:05 | `Live Jira Recording` | **Drift Ledger** tab → click **Run scan** → **Drift Score** drops into *At risk* with 3-color semantic health bar, red/orange/gray pack chart, clickable KPI cards, and trend delta | "Drift Ledger maintains an append-only ledger of where Jira work drifted from its requirement — 100% deterministic, zero AI guesswork." |
| 1:05–1:50 | `Live Jira Recording` | Filter `HIGH` via **Filter Toolbar** → **Inspect diff** on `CAMPAIGN_CREATIVE_STALE` (`Built against 20%` vs `Now required 25%`, rework risk, `Open in Notion`) → **Impact radar** (`REQ-N01`) → **Version timeline** (`v1 → v2`) → **Export audit report** (`Executive Summary` Markdown + CSV) | "Every finding is evidence-backed: side-by-side diffs, blast-radius impact radar, an observed Notion version timeline, and one-click stakeholder audit summaries." |
| 1:50–2:20 | `Live Jira Recording` | Open `DL-14` → right-hand **Drift Ledger** context + issue panel **Ship gate: Blocked** badge → try transitioning `DL-14` to **Done** and show the **Drift Ledger Workflow Ship Gate** blocking release with exact explanation → click **Create fix** → confirmation modal creates `Relates`-linked fix task | "Inside Jira itself, our native Workflow Ship Gate deterministically blocks shipping any item with unacknowledged high-risk drift until it is resolved, re-baselined, or acknowledged with an optional expiry date." |
| 2:20–3:15 | `Live Jira Recording` | Switch pack filter across industry packs (`mold-eco` with custom `ECO-` prefix & CJK headers, `print-proof` attachments, `insurance` terms) → show **Hash chain verified** badge & expiring acknowledgement review dates | "The same engine supports multi-DB Notion sources, custom prefixes like ECO and CTL, Unicode fields, attachment fingerprints, and a SHA-256 hash-chained audit trail across regulated industries." |
| 3:15–3:45 | `Live Jira Recording` | **Jira settings → Apps → Drift Ledger settings** (`kvs.setSecret`, `Test connection`) + **Settings & Demo** (`notionDatabaseIds`, `reqIdPrefixes`, `watchedFields`, `syncLabels`, opt-in `autoScan`, `Clear all project data`) | "Notion tokens live encrypted in Forge secret storage (`kvs.setSecret`). Teams configure multiple databases, custom ID prefixes, high-risk fields, and optional `drift-high` labels with zero new permissions." |
| 3:45–4:05 | `Architecture Slide` | One Pure-JS Engine (`185` passing tests, `< 15 ms` for `100×200` scan) → 4 UI Kit Modules · 2 Workflow Ship Gates · 5 Rovo Actions · Read-only `GET` MCP Tools | "One deterministic engine powers Jira UI, native Workflow Ship Gates, confirmation-gated Rovo actions, and read-only MCP tools — verified across 185 automated tests." |
| 4:05–4:15 | `Title Card` | **Drift Ledger — Keep Jira work honest to the brief.** MIT Open Source · Codegeist 2026 | "Drift Ledger — deterministic requirement governance for Jira business teams." |

## Honest Disclosure & Forbidden-Terms Self-Check
- **Visual source honesty:** Never simulate fake Jira/Notion UI with AI video; crop Notion to table body only; label Architecture Slide clearly as architecture/test verification (`Rovo Chat` is never shown as live footage unless captured on a Rovo-provisioned site).
- **Forbidden content check (0 hits required before upload):** No personal email addresses, no raw Notion tokens (`ntn_` / `secret_`), no unverified clinical/accuracy percentages, only numbers verified in [docs/STATUS_LEDGER.md](STATUS_LEDGER.md).
- **Pre-upload checklist:** Burned-in captions enabled, total runtime `< 5:00`, review privately first before any YouTube or Devpost upload.
