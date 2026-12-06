<!-- Drift Ledger — Notion demo database: exact schema, seed rows and the drift edit. Created 2026-12-06. -->
# Notion demo database

Drift Ledger reads requirements from one Notion database per Jira project, as an optional source next to Confluence. Machine-readable seed: [`scripts/notion-seed.json`](../scripts/notion-seed.json). It contains the schema, five rows and the edits that produce drift. Another agent can create the database through the Notion API or the Notion connector from that file. `test/upgrade.test.js` round-trips the seed through the real parser, so the property names below are checked against the code.

## API used by Drift Ledger

- `Notion-Version: 2025-09-03`. Databases contain *data sources*. Drift Ledger calls `GET /v1/databases/{database_id}` to read `title` and `data_sources[].id`. It then calls `POST /v1/data_sources/{data_source_id}/query` with `page_size` (max 100; the admin connection test uses 10), following `next_cursor`.
- `2022-06-28` is still accepted by Notion, but its `POST /v1/databases/{id}/query` is deprecated and fails on databases with more than one data source. Drift Ledger does not use it.
- Read-only. Drift Ledger never writes to Notion. It needs the integration capability **Read content** only.
- If you paste a *data source* id instead of a database id, the database lookup returns 404 and Drift Ledger queries the data source directly.

## Schema (property names are case-insensitive; types as listed)

| Property | Notion type | Meaning |
|---|---|---|
| `REQ-ID` | **Title** | Requirement id, `REQ-` + letters/digits (e.g. `REQ-N01`). Rows without one are ignored. |
| `Title` | Text | Human title |
| `Pack` | Select: `campaign`, `mold-eco`, `print-proof`, `insurance`, `core` | Rule pack. Unknown values fall back to `core`. |
| `Version` | Number | Informational only. Drift Ledger numbers versions itself (see below). |
| `Status` | Select: `Active`, `Deprecated` | Values containing *deprecat/retired/superseded/withdrawn* count as deprecated. |
| `Acceptance` | Text | One acceptance criterion per line |
| `offerPrice` | Number | campaign key field |
| `discountPct` | Number | campaign key field |
| `launchDate` | Date | campaign key field (`start` date is used) |
| `skuList` | Multi-select | campaign key field |
| `channels` | Multi-select | campaign key field |
| `claimCopy` | Text | campaign key field |
| `drawingRev`, `ecoNumber`, `material`, `tolerance` | Text | mold-eco key fields |
| `approvedProofVersion`, `spotColor`, `dieline` | Text | print-proof key fields |
| `quantity` | Number | print-proof key field |
| `termsVersion` | Text | insurance key field (kept as a string: `2026.1` ≠ `2026.10`) |
| `effectiveDate` | Date | insurance key field |
| `coverageLimit`, `deductible` | Number | insurance key fields |

Any other property becomes a requirement field as well, compared by core rules. The supported types are text, number, select, multi-select, status, date, checkbox, url, email, phone, people, formula and unique id.

Use `Select` for `Status`, not Notion's *Status* type. The API cannot create *Status* properties, although Drift Ledger can read them.

## Rows (12.12 campaign story + one per other pack)

| REQ-ID | Title | Pack | Key values (v1) |
|---|---|---|---|
| REQ-N01 | Lumina Skin 12.12 Serum Launch brief | campaign | offerPrice 1280, discountPct 20, launchDate 2026-12-12, skuList LS-SER-30/LS-SER-50, channels web/app/Messaging app, claimCopy "Visibly brighter skin in 14 days" |
| REQ-N02 | Free sample sachet bundle (gift with purchase) | campaign | skuList LS-SAMPLE-2ML, channels web |
| REQ-N03 | Kestrel Molds housing cavity KM-HC-220 | mold-eco | drawingRev C, ecoNumber ECO-0388, tolerance ±0.01 mm |
| REQ-N04 | Inkwell Print gift box IP-GB-08 | print-proof | approvedProofVersion v3, spotColor Brand Teal v1, dieline DL-08-A, quantity 5000 |
| REQ-N05 | Harbor Mutual SME property policy terms | insurance | termsVersion 2026.1, effectiveDate 2026-01-01, coverageLimit 20000000, deductible 50000 |

The ids use the `REQ-N` prefix on purpose. The built-in demo uses `REQ-C01`, `REQ-M01` and so on. If a Notion row reused one of those ids, two sources would define the same requirement.

## How versions work (Notion has no property history API)

On every scan, each row's content hash (fields + acceptance + status) is compared with the last stored snapshot in KVS `reqhist:<projectKey>:<REQ-ID>`. A change stores version *n+1* with `observedAt`, Notion `last_edited_time` and `last_edited_by`, capped at 50 versions. The requirement's `version` is this observed number, starting at 1. Its `updatedAt` is the Notion edit time of the current version. Evidence for Notion requirements links to `https://www.notion.so/<pageId without dashes>`.

So a scan must run *before* an edit to record v1. An edit made between two scans is observed as one version.

## Setup and the drift edit

1. Create the database from the schema above (or `scripts/notion-seed.json`) and add the five rows.
2. Create an internal integration (notion.so/profile/integrations) with **Read content** only. Then open the database → **…** → **Connections** → add the integration.
3. In Jira: **Settings → Apps → Drift Ledger settings**. Paste the token (`ntn_…`) → Save → **Test connection** with the database id (the 32-hex part of the database URL). Expect the title, row count 5 and sample ids `REQ-N01…`.
4. Project page → configuration → Notion database id → save → **Run scan**. Expect `UNCOVERED_REQUIREMENT` for each row, with an *Open in Notion* link.
5. Link a work item to `REQ-N01` (issue panel, or the Rovo `link-requirement` action) and move it to *Done*.
6. Apply the `driftEdits` for REQ-N01 in Notion: offerPrice 1280 → **1200**, discountPct 20 → **25**, launchDate → 2026-12-11, the new claim copy, and the extra acceptance line.
7. **Run scan** again. Expect `REQ_CHANGED_AFTER_START` (v2 after done), `KEY_FIELD_MISMATCH` per changed field, `ACCEPTANCE_CHANGED` and `CAMPAIGN_CREATIVE_STALE` for a creative item. The evidence shows the Notion edit time, the editor id and *Open in Notion*.
