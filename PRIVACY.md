<!-- Drift Ledger — Privacy Policy. Created 2026-12-06. -->
# Drift Ledger — Privacy Policy

**Last updated:** 2026-12-11

Drift Ledger is an Atlassian Forge app that detects requirement drift between Confluence / Notion requirement specifications and Jira work items.

## 1. Data We Process
- **Interactive Jira & Confluence data (`api.asUser()`):** All interactive reads, scans, requirement linking, finding acknowledgements, fix-task creation, project configuration, and admin operations execute strictly under the permissions and identity of the signed-in Atlassian user (`api.asUser()`), using `read:jira-work`, `write:jira-work`, and `read:page:confluence`.
- **Opt-in background auto-scan (`api.asApp()`):** When a project administrator configures a requirement source and keeps automatic scanning enabled (`autoScan`, opt-in per project), Drift Ledger runs background scans on the hourly schedule (`scheduledTrigger`) and issue-update events (`avi:jira:updated:issue`) via `api.asApp()`. Background auto-scans read Jira work items (`ORDER BY updated DESC` so recent issues stay prioritized) and configured Confluence pages to update the project drift ledger, and synchronize only the hidden issue property `drift-ledger.status` so Jira Workflow Ship Gates remain accurate in real time. Background auto-scans never modify Jira visible fields, comments, or labels, and never write to Notion.
- **Notion data (optional, read-only):** When a Jira administrator configures a read-only Notion internal integration token, Drift Ledger queries only the configured Notion database ID(s) (up to `8` per project) via `https://api.notion.com`. To display readable author names in drift evidence, Drift Ledger also performs best-effort `GET /v1/users/{id}` display-name lookups (falling back to `"Notion editor"` when user access is not granted). Drift Ledger never writes to Notion.
- **No external AI / third-party sharing:** Drift Ledger runs 100% deterministic JavaScript rules inside Forge. It does not collect, sell, or share customer data with third parties, and never sends Jira, Confluence, or Notion data to external LLM APIs.

## 2. Storage & Security
- **Minimal Forge KVS data (`storage:app`):** Drift Ledger stores only the minimal identifiers and snapshots needed to compute and explain drift inside Atlassian-managed **Forge Key-Value Storage** scoped to your Atlassian site: project configuration (source IDs, custom ID prefixes, packs, custom watched fields, optional `drift-high` label sync, optional `ignoreOrphans` suppression, auto-scan flag), tamper-evident 256-bit SHA-256 hash-chained ledger audit entries (including pre-truncation `evidenceDigest`, `truncated` flag when compressed, and optional expiry/reason metadata), cached requirements, observed version snapshots (including resolved editor display names when available), and demo issue tracking keys. On scans and mutations, Drift Ledger updates the hidden issue property `drift-ledger.status` (and optionally the `drift-high` label during interactive scans when `syncLabels` is enabled) to power built-in Workflow Ship Gates and Jira Automation.
- **Encrypted Notion secret (`kvs.setSecret`):** The optional Notion integration token is stored exclusively in **Forge encrypted secret storage**. It is never returned to the browser, never written to logs, redacted from error strings, and can be cleared at any time by a Jira administrator.
- **Role-based access control (RBAC):** Project configuration and data deletion require Jira project administrator permission (`ADMINISTER_PROJECTS`); global Notion token settings and `allowedProjects` policy require Jira site administrator permission (`ADMINISTER`); acknowledgements and requirement linking require `EDIT_ISSUES`; fix-task creation requires `CREATE_ISSUES`; all project views require `BROWSE_PROJECTS`. Jira administrators can also restrict which Jira projects may read the shared Notion token via the `allowedProjects` allowlist.

## 3. Data Retention & Deletion
- **Reset demo:** Removes demo-labelled Jira issues created by Drift Ledger and clears the project ledger and requirement cache while preserving project settings.
- **Clear all project data:** A project administrator can permanently delete all stored data for a project (project settings, ledger chunks, requirement cache, observed version history, demo tracking records, and auto-scan registration) in **Settings & Demo → Clear all project data** by typing `DELETE <PROJECT_KEY>` (and optionally choosing to clear Drift Ledger link properties from Jira issues).
- **Uninstalling the app:** Removing Drift Ledger from your Jira site stops all triggers and renders app storage inaccessible per Atlassian Forge platform lifecycle.

## 4. Contact
For questions, privacy requests, or support, please open an issue at:
https://github.com/kaidragon0815-design/drift-ledger/issues
