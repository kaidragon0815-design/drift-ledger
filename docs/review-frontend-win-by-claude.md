<!-- Drift Ledger — integration review of the round "win" frontend (Antigravity, commit 0b86cfb) against the backend. Created 2026-12-06. -->
# Frontend integration review (round "win")

Reviewer: Claude Code (backend owner).
Scope:
- **Frontend reviewed:** `src/frontend/projectPage.jsx`, `adminPage.jsx`, `issueTrace.jsx`, `helpers.jsx` and `test/frontend-helpers.test.js` from commit 0b86cfb.
- **Checked against:** `src/service.js`, `src/resolvers/index.js`, `src/engine/health.js` and `docs/UPGRADE-NOTES.md`.
- **Also touched:** `issuePanel.jsx`, which shares the evidence cell, for column-label and status consistency.

## Contract check

| Area | Result |
|---|---|
| `invoke()` names | All 13 names used by the frontend exist in `buildHandlers`. A new test enforces this. |
| `getOverview` / `runScan`: `score`, `trend`, `onboarding` | Read correctly. `scoreView` / `trendText` tolerate missing fields. A fallback score is computed only for previews, because `loadDemo` dry-run returns no `score`. |
| `loadDemo` | Payload OK. **Fixed:** the `noop: true` response was ignored, so the UI showed "Demo loaded". It now says nothing changed. |
| `resetDemo` | Payload `{projectKey, confirm:'RESET'}` OK. **Fixed (important):** `ok:false` is a *partial* reset: issues were already deleted and KVS was already cleared. Before the fix, the UI kept the dialog open, showed only `error`, did not reload and dropped `missing`/`reasons`. Now the dialog closes, the page reloads and a warning lists deleted, already-gone and kept issues with their reasons, plus the backend error and a retry hint (`resetResultView`). On success, `kept` issues were all labelled "(label removed)". They now show the real `reasons[key]`. |
| RESET confirm | The button is disabled until `RESET` is typed exactly (case-sensitive), and the handler checks again. This was already OK and is now pinned by a test. |
| Admin resolvers | Names and payloads OK. `getAdminSettings` source values `secret`/`env`/`null` match `notionAuth.status()`. **Fixed:** `testNotionConnection` `hasMore` was not shown; it now reads "read a sample of 10 row(s); the database has more". **Fixed:** a failed test (`ok:false`) also printed "Database: (untitled) / Rows checked: 0" and "no REQ IDs"; it now shows only the error. **Fixed:** "Clear token" was enabled for an env-only token, which the resolver cannot clear; it is now enabled only when `source === 'secret'`. |
| Password field | `type="password"`, `value={tokenInput}` with initial `''`, never set from the server, cleared after a save and after a clear. This was already OK and is now pinned by a test that allows only `setTokenInput('')` or user typing. |
| Evidence orientation | **Fixed (important).** The backend sends `expected` = what is required now and `actual` = what the work item was built against. The UI printed `expected -> actual` under "Evidence (expected -> actual)", so readers saw new → old. Lines now read `field: built against <actual> → now required <expected> (changed <at> by <who>)`. The column is "Evidence (built against → now required)" on both the project page and the issue panel. Unknown time or author is omitted instead of printing "unknown time, unknown author". |
| Evidence links | **Fixed.** `evidenceLink` accepted *any* `http(s)` URL (also `http:`, `notion.site` and look-alike hosts). It now links only `^https://www.notion.so/[A-Za-z0-9-]{1,200}$`, which is exactly what the backend emits. The issue panel also links `requirement.url` through the same check (`notionPageUrl`). |
| Empty state | `!loading && overview && !preview && no findings && !hasScan`. **Fixed:** after a failed `getOverview`, the hero and the Settings form were rendered with *default* values, and "Save settings" could then overwrite the real saved config. Both are now hidden until the overview loads. |
| @forge/react 12.6.0 props | Checked against `@atlaskit/forge-react-types`. Every prop is valid: `Textfield type/maxLength/value`, `Badge max={false}` and appearances, `Button appearance="warning"/"danger"`, `Icon glyph="status-success"/"check-circle-unchecked" color`, `Heading size="xxlarge"`, `Text color/weight="medium"`, `Box padding`, `Tooltip content`, `Link href (relative allowed) openNewTab` and `Form onSubmit`. |

## Copy for business teams
- **Product name:** always "Drift Ledger". A test fails on any other spelling.
- **Plainer wording:**
  - The table columns are now "What drifted" (the finding title, with the rule id below it in subtle text), "Check" (the pack label instead of the raw key) and the status as Open / Acknowledged / Resolved.
  - The score is "Drift Score (100 = no open drift)" with a "How it is scored" tooltip.
  - "Rule packs" is now "Industry checks".
- **Engineer jargon removed:** "deterministic rule engine", "append-only ledger", "in-memory fixtures", "Forge KVS" and "write requirement link properties". Field hints now say where to find a Confluence page ID or a Notion database ID.
- **Admin page:** a numbered 3-step Notion setup, the token source shown as "Saved here (encrypted)" or "Set by the app developer", and clearer test-connection text.
- **Reset dialog:** states what is deleted and what is kept (settings), and that the reset cannot be undone.

## Not changed (noted)
- The onboarding step 1 ("Add Drift Ledger to the project navigation") is always shown as Ready because the page is open. Harmless.
- The `/jira/settings/apps` link opens the Manage apps page rather than the admin page itself, because the admin page URL contains the app and environment ids. The link text tells the user where to click.
- The preview score is computed client-side with the same formula as `health.js`.

## Verification
- `npm test`: **128 passed, 0 failed**. There were 120 before; 8 new tests were added and 2 existing evidence tests were updated for the new orientation and the URL allow-list.
- `npm run lint`: clean. ESLint parses the `.jsx` files; this was confirmed by checking that a deliberately broken JSX file fails to parse.
- `node scripts/validate-manifest-offline.js`: `success: true`.
- `forge lint`: *No issues found*.
- No deploy, install or push.
