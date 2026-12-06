<!-- Drift Ledger — cross-review of the UI Kit frontend (src/frontend/) by Claude. Created 2026-12-06. -->
# Frontend cross-review (Claude) — Created 2026-12-06

Scope: `src/frontend/projectPage.jsx`, `src/frontend/issuePanel.jsx`, `src/frontend/helpers.js`, reviewed against
`SPEC.md`, `src/resolvers/index.js` and `src/service.js`. Component props verified against the installed type
definitions (`@forge/react` 12.6.0 → `@atlaskit/forge-react-types` 2.20.0 → `@atlaskit/primitives`, `button`,
`section-message`, `spinner`), not from memory.

## What checked out
- **Components / props**: every imported component is exported by `@forge/react` 12.6.0. Prop values match the type
  unions: Lozenge appearances (`default|inprogress|moved|new|removed|success`), Badge (`primary|removed|important|default`,
  `max={false}`), Button (`primary|default|subtle|warning`, `type="submit"`), SectionMessage
  (`information|warning|error|success`), Heading sizes, Text `size`/`weight`/`color="color.text.subtle"`, Inline
  `spread="space-between"`/`shouldWrap`/`alignBlock`, Modal `width` (`small|medium`), Box `padding`, Form
  `onSubmit: () => void`, Textfield/Checkbox `onChange(e)` with `e.target.value` / `e.target.checked`
  (SerialisableEvent), xcss tokens (`radius.medium`, `border.width`, `elevation.surface.raised`).
- **invoke() payloads** match the resolver contract exactly: `getOverview`/`runScan {projectKey}`,
  `acknowledgeFinding {projectKey, findingId, note}`, `saveConfig {projectKey, confluencePageIds, notionDatabaseId, packs}`,
  `loadDemo {projectKey, scenario, phase:number, dryRun:boolean}`, `createFixTask {projectKey, findingId}`,
  `getIssueTrace {issueKey}`, `linkRequirement {issueKey, requirementId}`. Response fields used
  (`summary.bySeverity/byPack`, `findings[].pack/status/note/evidence`, `findingsPreview`, `dryRun`, `created/skipped`,
  `ok/error`, `issueKey`, `item.requirementId/snapshot`, `versionsBehind`) all exist in `service.js`.
- **Context**: `useProductContext()` → `extension.project.key` (project page) / `extension.issue.key` (issue panel);
  `undefined` context handled with a spinner. `ForgeReconciler.render(<React.StrictMode><App/></React.StrictMode>)` OK.
- **Confirm-before-write**: Load demo defaults to "Preview only (no Jira writes)" ON; turning it off requires typing
  `CONFIRM` (button disabled + handler re-checks). Create fix task and Link requirement each need a confirm checkbox
  in a modal. Acknowledge only appends to the app's own ledger (modal with note).
- **Promises**: every async handler wraps `invoke` in try/catch/finally; `loadOverview`/`loadTrace` catch internally,
  so fire-and-forget calls (useEffect, Refresh) cannot produce unhandled rejections.
- **No secrets**, no network calls other than `invoke`; all UI text is English; header comments say Created 2026-12-06.

## Issues found and fixed
1. **DynamicTable sorting was broken** (projectPage). Atlaskit DynamicTable sorts by each cell's `key`; cells used
   `${finding.id}-sev`, `${finding.id}-rule`, … so every sortable column effectively sorted by finding id. Sortable cells
   now use `<sortValue>-<id>` keys (severity uses new `severityRank()` helper so HIGH < MEDIUM < LOW).
2. **Fix-task confirm text overstated the side effect**: it always said the finding "will be acknowledged", but
   `service.createFixTask` only acknowledges when status is `open`. Text is now conditional; "Jira Task" → "Jira work
   item" because `pickIssueType` may fall back to a non-Task type.
3. **Issue panel showed "Not linked" for linked issues whose requirement is missing** from configured sources
   (`versionsBehind` is `null` in both cases). Header/card Lozenge now shows "Requirement not found" when
   `item.requirementId` is set.
4. **Load demo could be opened while a scan was running** (concurrent ledger writes from the same user). Button is
   now disabled while scanning.

## Verification
- Offline manifest validation with the Forge CLI's bundled `@forge/manifest` (`validate(false)`): `success: true`
  (the earlier "resource file missing" errors are gone now that both `.jsx` resources exist).
- `npm test`: 47/47 pass. `npm run lint`: clean (frontend linted as ESM + JSX).
- `tsc --checkJs` (Forge CLI bundled TypeScript 5.9) over both entry points: all imports resolve; remaining diagnostics
  are noise from untyped `invoke()` responses and Atlaskit `Pick<>` types losing optionality, not real prop errors.

## Residual risks
- Not rendered in a real Jira site (no deploy allowed); layout of 8-column DynamicTable inside a project page and the
  `Text`-in-`Inline` header in narrow issue panels is unverified visually.
- `React.StrictMode` may double-invoke the initial `getOverview`/`getIssueTrace` in development bundles (harmless, read-only).
- `loadDemo` with writes runs Jira creation + full scan in one resolver call; on large projects it may approach the
  Forge resolver timeout — UI surfaces the error in the modal but cannot show partial progress.
- The issue panel recomputes findings live (`getIssueTrace`) while the project page shows ledger state, so counts can
  differ until the next `Run scan`; acknowledgements only appear in the panel for findings already in the ledger.
- Acknowledge stays enabled for already-acknowledged findings (re-acknowledging appends a new note entry by design of
  `engine.acknowledge`); acceptable, but the button label does not say "Update note".
