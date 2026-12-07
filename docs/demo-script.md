<!-- Drift Ledger — demo video script, story version (target 4:15, hard limit < 5:00). Created 2026-12-06. English voice-over + burned-in captions. Fictional brands only (Lumina Skin, Kestrel Molds, Inkwell Print, Harbor Mutual). Do not show third-party logos (including Notion's) beyond what appears incidentally in a browser tab; prefer cropping the Notion page body; say "a Notion database" in voice-over only. [TODO: confirm with the user whether showing Notion UI is acceptable under the Codegeist trademark rule; if not, crop to the table body.] -->
# Demo video script — "The 12.12 discount nobody told design about" (≈4:15)

## Before recording (warm-up, hides Forge cold start)
1. Open the dev site in the recording browser, signed in. Open the DL project → Drift Ledger tab, wait for it to render. Open DL-1 issue panel once and close it. (Forge functions are now warm for ~5–15 min.)
2. Reset demo (type RESET), then load demo **Phase 1** for real (not preview). Run scan once so the ledger has a baseline.
3. In the Notion demo database, make sure REQ-N01 shows the v1 values (discount 20 %, price 1280, launch 2026-12-12) and that a scan recorded v1. Link DL-1 ("Hero banner") to REQ-N01 and move it to Done.
4. Close other tabs/notifications; hide bookmarks bar; 1920×1080; browser zoom 110 %.

## Shot list

| Time | Screen | Voice-over |
|---|---|---|
| 0:00–0:20 | Black title card: "Friday 6 pm. The 12.12 discount changed. Design shipped the banner anyway." → cut to Notion brief table (cropped), cursor changes discountPct 20 → 25 and offerPrice 1280 → 1200 | "Business teams write the brief in one tool and do the work in Jira. When the brief changes after work starts, nobody downstream finds out — until the banner is wrong, the plates are made, or the quote uses last quarter's terms." |
| 0:20–0:40 | Jira DL board: "Hero banner — 25% off?" no, card still says 20 %, status Done | "This hero banner was approved against version 1 of the brief. It's already done." |
| 0:40–1:10 | Drift Ledger tab → Run scan → Drift Score drops (e.g. 79 Watch → 24 At risk; any open high finding keeps it at 79 or below), trend "+4 new since 17:58" | "Drift Ledger keeps an append-only ledger of where work drifted from the requirement it was built against. One scan, and the score tells the team where they stand." |
| 1:10–1:50 | Click **Inspect diff** on `CAMPAIGN_CREATIVE_STALE` (HIGH): red/green side-by-side diff (`discountPct: 20 → 25`, `offerPrice: 1280 → 1200`), business rework risk callout, **Open in Notion** link → briefly switch to **By requirement — Impact radar** & **Version timeline (`v1 → v2`)** & **Export audit report** | "Every finding is evidence, not a guess: side-by-side built-against versus now-required values, rework risk, and a direct link back to Notion. Because Notion has no property-history API, Drift Ledger maintains its own version timeline and exports Markdown or CSV audit reports in one click." |
| 1:50–2:15 | Open DL-1 → right sidebar "Drift Ledger: 1 high · 1 version behind" → View app actions → panel | "Inside the work item, the designer sees it is one version behind and exactly why." |
| 2:15–2:40 | Finding → Create fix task → confirm modal → new issue with evidence in description | "One click turns the finding into a fix task with the evidence attached. Nothing is written without confirmation." |
| 2:40–3:20 | Load demo Phase 2 (already-recorded) or switch filter by pack: mold-eco "drawingRev: built against Rev C → now Rev D (ECO-0417)", print-proof "approved proof v3 → v4", insurance "terms 2026.1 → 2026.2 effective 12/01" | "The same ledger works far beyond marketing. Rule packs understand effective versions: a mold drawing revision, an approved print proof, insurance policy terms. That's where drift costs real money — scrap, reprints, compliance." |
| 3:20–3:45 | Jira settings → Apps → Drift Ledger settings: "Notion · configured · ends in ••••", Test connection → 5 rows | "Admins connect a Notion database with a read-only integration. The token is kept in Forge encrypted storage and never shown again. Confluence pages work out of the box." |
| 3:45–4:05 | Architecture slide: one engine → Jira UI · Rovo agent (confirm before write) · MCP (read-only tools) | "One engine, three doors: the Jira UI, a Rovo agent that only reports what the ledger proves, and read-only tools for any MCP client." [TODO: only claim live Rovo/MCP if tested on a Rovo-enabled site; otherwise say 'built for' and show the manifest/agent config briefly] |
| 4:05–4:15 | End card: "Drift Ledger — keep work honest to the brief." + Amiba Studio / team name [TODO] | — |

Recording checklist: no real people's names/avatars (use the demo user only); no email addresses visible; captions burned in; total < 5:00; upload to YouTube as Public; put the URL in Devpost.
