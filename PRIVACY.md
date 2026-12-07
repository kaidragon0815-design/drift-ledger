<!-- Drift Ledger — Privacy Policy. Created 2026-12-06. -->
# Drift Ledger — Privacy Policy

**Last updated:** 2026-12-07

Drift Ledger is an Atlassian Forge app that detects requirement drift between Confluence / Notion requirement specifications and Jira work items.

## 1. Data We Process
- **Jira & Confluence data:** Read and written via Atlassian Forge APIs using the permissions granted during app installation (`read:jira-work`, `write:jira-work`, `read:page:confluence`). Interactive actions execute in the context of the calling user (`api.asUser()`).
- **Notion data (optional):** When a Jira administrator configures a read-only Notion internal integration token, Drift Ledger queries only the Notion database ID configured per project via `https://api.notion.com`. Drift Ledger never writes to Notion.
- **No personal data collection:** Drift Ledger does not collect, sell, or share personal data with third parties, and does not send customer data to external LLM APIs.

## 2. Storage & Security
- All ledger records, configuration, and observed requirement snapshots are stored inside Atlassian-managed **Forge Key-Value Storage (`storage:app`)** scoped to your Atlassian site.
- The optional Notion integration token is stored exclusively in **Forge encrypted secret storage (`kvs.setSecret`)**. It is never returned to the browser, never written to logs, and can be cleared at any time by a Jira administrator.

## 3. Data Retention & Deletion
- Project demo data and Drift Ledger history can be cleared at any time using **Reset demo** or by uninstalling the app from your Jira site.

## 4. Contact
For questions or support, please open an issue at:
https://github.com/kaidragon0815-design/drift-ledger/issues
