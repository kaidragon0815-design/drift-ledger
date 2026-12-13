/**
 * Drift Ledger — Project Settings, Custom Column Aliases, Ship Gate Guide & Demo/Danger Controls.
 * Created 2026-12-06.
 */
import React, { useState } from 'react';
import {
  Box,
  Button,
  Checkbox,
  Form,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  xcss,
} from '@forge/react';
import { PACK_OPTIONS, parseFieldAliases, truncateText } from './helpers.jsx';

const subSectionStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const dangerCardStyle = xcss({
  backgroundColor: 'color.background.danger',
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

export function SettingsPanel({
  projectKey,
  canAdminister = false,
  canEditIssues = false,
  hasProjectData = false,
  onboarding = {},
  loading = false,
  scanning = false,
  savingConfig = false,
  configError = null,
  configMessage = null,
  confluenceIdsInput = '',
  setConfluenceIdsInput,
  notionDbInput = '',
  setNotionDbInput,
  selectedPacks = [],
  onTogglePack,
  watchedFieldsInput = '',
  setWatchedFieldsInput,
  fieldAliasesInput = '',
  setFieldAliasesInput,
  reqPrefixesInput = 'REQ',
  setReqPrefixesInput,
  autoScanEnabled = false,
  setAutoScanEnabled,
  syncLabelsEnabled = false,
  setSyncLabelsEnabled,
  ignoreOrphansEnabled = false,
  setIgnoreOrphansEnabled,
  autoRebaselineEnabled = false,
  setAutoRebaselineEnabled,
  checkpointIssueInput = '',
  setCheckpointIssueInput,
  batchAutoLoading = false,
  batchAutoPreview = null,
  onPreviewBatchAutoLink,
  onApplyBatchAutoLink,
  onSaveConfig,
  showNotionDemo = false,
  notionDemoSubmitting = false,
  liveSourcesActive = false,
  showDemoTools = false,
  setShowDemoTools,
  onOpenNotionDemoModal,
  onOpenDemoModal,
  onOpenResetModal,
  onOpenClearAllModal,
}) {
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
  const watchedCount = String(watchedFieldsInput || '')
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;
  const aliasCount = Object.keys(parseFieldAliases(fieldAliasesInput)).length;

  return (
    <Stack space="space.250">
      {!canAdminister ? (
        <SectionMessage appearance="information" title="Project administrator permission required to edit settings">
          <Text>
            You have read access to {projectKey}. Only project administrators can change requirement sources, monitoring settings, or clear project data.
          </Text>
        </SectionMessage>
      ) : null}

      <Box xcss={subSectionStyle}>
        <Stack space="space.200">
          <Stack space="space.050">
            <Heading size="small">Project source &amp; monitoring settings</Heading>
            <Text size="small" color="color.text.subtle">
              Choose where requirements for {projectKey} live, which industry checks run, and how Drift Ledger monitors changes.
            </Text>
          </Stack>

          {configError ? (
            <SectionMessage appearance="error" title="Could not save settings">
              <Text>{configError}</Text>
            </SectionMessage>
          ) : null}

          {configMessage ? (
            <SectionMessage appearance="success" title="Settings updated">
              <Text>{configMessage}</Text>
            </SectionMessage>
          ) : null}

          <Form onSubmit={onSaveConfig}>
            <Stack space="space.200">
              <Stack space="space.050">
                <Label labelFor="settings-confluence-ids">Confluence page URLs or IDs (comma-separated)</Label>
                <Textfield
                  id="settings-confluence-ids"
                  name="confluencePageIds"
                  value={confluenceIdsInput}
                  isDisabled={!canAdminister || savingConfig}
                  placeholder="e.g. 12345678 or https://.../wiki/.../pages/12345678"
                  onChange={(e) => setConfluenceIdsInput(e.target.value)}
                />
                <Text size="small" color="color.text.subtle">
                  Paste full Confluence page URLs or numeric IDs containing requirement tables or ADF sections (up to 20 pages).
                </Text>
              </Stack>

              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Label labelFor="settings-notion-db">Notion database URL(s) or ID(s) (optional, comma-separated)</Label>
                  {onboarding.notionConfigured ? (
                    <Lozenge appearance="success">Notion connected</Lozenge>
                  ) : null}
                </Inline>
                <Textfield
                  id="settings-notion-db"
                  name="notionDatabaseId"
                  value={notionDbInput}
                  isDisabled={!canAdminister || savingConfig}
                  placeholder="e.g. https://www.notion.so/... or 12345678-1234-..."
                  onChange={(e) => setNotionDbInput(e.target.value)}
                />
                <Text size="small" color="color.text.subtle">
                  Paste up to 8 Notion database URLs or 32-character IDs (query params stripped automatically). Jira admins manage the integration token in{' '}
                  <Link href="/jira/settings/apps" openNewTab>
                    Jira settings &gt; Apps &gt; Drift Ledger settings
                  </Link>
                  .
                </Text>
              </Stack>

              <Stack space="space.075">
                <Text weight="semibold">Industry checks</Text>
                {PACK_OPTIONS.map((pack) => (
                  <Checkbox
                    key={pack.key}
                    name={`pack-${pack.key}`}
                    label={pack.label}
                    isChecked={selectedPacks.includes(pack.key)}
                    isDisabled={!canAdminister || savingConfig}
                    onChange={(e) => onTogglePack(pack.key, Boolean(e.target.checked))}
                  />
                ))}
              </Stack>

              <Box xcss={subSectionStyle}>
                <Stack space="space.125">
                  <Inline spread="space-between" alignBlock="center" shouldWrap>
                    <Stack space="space.025">
                      <Text weight="semibold">Advanced monitoring, field mapping &amp; audit anchors</Text>
                      <Inline space="space.075" alignBlock="center" shouldWrap>
                        <Lozenge appearance={watchedCount > 0 ? 'inprogress' : 'default'}>
                          {`${watchedCount} watched field(s)`}
                        </Lozenge>
                        <Lozenge appearance={aliasCount > 0 ? 'inprogress' : 'default'}>
                          {`${aliasCount} alias(es)`}
                        </Lozenge>
                        <Lozenge appearance={autoScanEnabled ? 'success' : 'default'}>
                          {autoScanEnabled ? 'Auto-scan ON' : 'Auto-scan OFF'}
                        </Lozenge>
                        {checkpointIssueInput.trim() ? (
                          <Lozenge appearance="inprogress">{`Anchor: ${checkpointIssueInput.trim()}`}</Lozenge>
                        ) : null}
                      </Inline>
                    </Stack>
                    <Button
                      appearance="subtle"
                      spacing="compact"
                      onClick={() => setShowAdvancedSettings((prev) => !prev)}
                    >
                      {showAdvancedSettings ? 'Hide advanced settings' : 'Show advanced settings'}
                    </Button>
                  </Inline>

                  {showAdvancedSettings ? (
                    <Stack space="space.200">
                      <Stack space="space.050">
                        <Label labelFor="settings-watched-fields">Custom high-risk fields (optional, comma or newline-separated)</Label>
                        <Textfield
                          id="settings-watched-fields"
                          name="watchedFields"
                          value={watchedFieldsInput}
                          isDisabled={!canAdminister || savingConfig}
                          placeholder="e.g. budgetCap, Steel Grade, approvalLevel"
                          onChange={(e) => setWatchedFieldsInput(e.target.value)}
                        />
                        <Text size="small" color="color.text.subtle">
                          Multi-word headers such as &quot;Steel Grade&quot; are matched automatically alongside camelCase field keys.
                        </Text>
                      </Stack>

                      <Stack space="space.050">
                        <Label labelFor="settings-field-aliases">Custom column aliases (optional, SourceHeader=targetKey)</Label>
                        <Textfield
                          id="settings-field-aliases"
                          name="fieldAliases"
                          value={fieldAliasesInput}
                          isDisabled={!canAdminister || savingConfig}
                          placeholder="e.g. Epic Ref=id, Story ID=id, Unit Price=offerPrice"
                          onChange={(e) => setFieldAliasesInput(e.target.value)}
                        />
                        <Text size="small" color="color.text.subtle">
                          Map custom Confluence/Notion table column headers directly to standard fields (such as id, offerPrice, tolerance, or dueDate) with zero AI.
                        </Text>
                      </Stack>

                      <Stack space="space.050">
                        <Label labelFor="settings-req-prefixes">Custom requirement ID prefixes (optional)</Label>
                        <Textfield
                          id="settings-req-prefixes"
                          name="reqIdPrefixes"
                          value={reqPrefixesInput}
                          isDisabled={!canAdminister || savingConfig}
                          placeholder="e.g. REQ, ECO, CTL, SOW"
                          onChange={(e) => setReqPrefixesInput(e.target.value)}
                        />
                        <Text size="small" color="color.text.subtle">
                          Recognizes IDs like REQ-001, ECO-12, CTL-05, or SOW-3 across Notion, Confluence, and Jira issue keys.
                        </Text>
                      </Stack>

                      <Stack space="space.050">
                        <Text weight="semibold">Automatic background monitoring &amp; workflow enforcement</Text>
                        <Checkbox
                          name="autoScan"
                          label="Run hourly scheduled scan and check drift automatically when Jira work items are updated"
                          isChecked={autoScanEnabled}
                          isDisabled={!canAdminister || savingConfig}
                          onChange={(e) => setAutoScanEnabled(Boolean(e.target.checked))}
                        />
                        <Checkbox
                          name="syncLabels"
                          label="Sync drift-high Jira label automatically during scans for JQL filters and boards"
                          isChecked={syncLabelsEnabled}
                          isDisabled={!canAdminister || savingConfig}
                          onChange={(e) => setSyncLabelsEnabled(Boolean(e.target.checked))}
                        />
                        <Checkbox
                          name="ignoreOrphans"
                          label="Suppress unlinked routine work-item alerts (only check items linked to a requirement)"
                          isChecked={ignoreOrphansEnabled}
                          isDisabled={!canAdminister || savingConfig}
                          onChange={(e) => setIgnoreOrphansEnabled(Boolean(e.target.checked))}
                        />
                        <Checkbox
                          name="autoRebaselineOnFixDone"
                          label="Automatically re-baseline linked snapshot when its Drift Ledger fix task is completed (Done)"
                          isChecked={autoRebaselineEnabled}
                          isDisabled={!canAdminister || savingConfig}
                          onChange={(e) => setAutoRebaselineEnabled(Boolean(e.target.checked))}
                        />
                      </Stack>

                      <Stack space="space.050">
                        <Label labelFor="settings-checkpoint-issue">Audit checkpoint Jira issue key (optional external anchor)</Label>
                        <Textfield
                          id="settings-checkpoint-issue"
                          name="auditCheckpointIssueKey"
                          value={checkpointIssueInput}
                          isDisabled={!canAdminister || savingConfig}
                          placeholder="e.g. COMP-1"
                          onChange={(e) => setCheckpointIssueInput(e.target.value)}
                        />
                        <Text size="small" color="color.text.subtle">
                          When set, Drift Ledger posts immutable hash-chain checkpoints as Jira comments on this issue after ledger changes.
                        </Text>
                      </Stack>

                      <Box xcss={subSectionStyle}>
                        <Stack space="space.075">
                          <Inline spread="space-between" alignBlock="center" shouldWrap>
                            <Text weight="semibold">Batch auto-link existing Jira items</Text>
                            <Button
                              appearance="default"
                              spacing="compact"
                              isDisabled={!canEditIssues || batchAutoLoading}
                              onClick={onPreviewBatchAutoLink}
                            >
                              {batchAutoLoading ? 'Checking...' : 'Preview auto-link matches'}
                            </Button>
                          </Inline>
                          <Text size="small" color="color.text.subtle">
                            Finds unlinked Jira issues mentioning exact REQ IDs, Notion links, or Confluence page URLs and links them in one batch.
                          </Text>
                          {batchAutoPreview ? (
                            <Stack space="space.075">
                              <Inline space="space.100" alignBlock="center" shouldWrap>
                                <Lozenge appearance={batchAutoPreview.count > 0 ? 'inprogress' : 'default'}>
                                  {`${batchAutoPreview.count || 0} exact match(es) ready`}
                                </Lozenge>
                                {batchAutoPreview.count > 0 ? (
                                  <Button appearance="primary" spacing="compact" isDisabled={batchAutoLoading || !canEditIssues} onClick={onApplyBatchAutoLink}>
                                    {batchAutoPreview.count > 50 ? 'Link first 50 matches' : `Link all ${batchAutoPreview.count}`}
                                  </Button>
                                ) : null}
                              </Inline>
                              {Array.isArray(batchAutoPreview.matches) && batchAutoPreview.matches.length > 0 ? (
                                <Stack space="space.025">
                                  {batchAutoPreview.matches.slice(0, 8).map((m) => (
                                    <Text key={`autolink-${m.issueKey}`} size="small" color="color.text.subtle">
                                      {`${m.issueKey} → ${m.requirementId} (${m.matchedBy}) — ${truncateText(m.summary || '', 48)}`}
                                    </Text>
                                  ))}
                                  {batchAutoPreview.matches.length > 8 ? (
                                    <Text size="small" color="color.text.subtle">{`… and ${batchAutoPreview.matches.length - 8} more match(es)`}</Text>
                                  ) : null}
                                </Stack>
                              ) : null}
                            </Stack>
                          ) : null}
                        </Stack>
                      </Box>
                    </Stack>
                  ) : null}
                </Stack>
              </Box>

              <Inline space="space.100" alignBlock="center">
                <Button type="submit" appearance="primary" isDisabled={!canAdminister || savingConfig}>
                  {savingConfig ? 'Saving...' : 'Save settings'}
                </Button>
                {savingConfig ? <Spinner size="small" /> : null}
              </Inline>
            </Stack>
          </Form>
        </Stack>
      </Box>

      {/* Workflow Ship Gate & Source Health Verification Guide */}
      <Box xcss={subSectionStyle}>
        <Stack space="space.100">
          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <Heading size="small">Workflow Ship Gate &amp; Source Health</Heading>
            <Inline space="space.075">
              <Lozenge appearance={confluenceIdsInput.trim() ? 'success' : 'default'}>
                {confluenceIdsInput.trim() ? 'Confluence Zero-Egress Ready' : 'Confluence Unset'}
              </Lozenge>
              <Lozenge appearance={notionDbInput.trim() ? 'inprogress' : 'default'}>
                {notionDbInput.trim() ? 'Notion Read-Only Ready' : 'Notion Unset'}
              </Lozenge>
              <Lozenge appearance={autoScanEnabled ? 'success' : 'default'}>
                {autoScanEnabled ? 'Auto-Scan ON' : 'Auto-Scan Manual'}
              </Lozenge>
            </Inline>
          </Inline>
          <Text size="small" color="color.text.subtle">
            {`Active column aliases: ${Object.keys(parseFieldAliases(fieldAliasesInput)).length} mapping(s). Attach pre-registered workflow validators ("Drift Ledger — Block open high-risk drift" or "Drift Ledger — Strict compliance gate") via Project settings → Workflows → Done transition → Add validator. Jira Automation can also inspect issue.properties['drift-ledger.status'].`}
          </Text>
        </Stack>
      </Box>

      {/* Demo & Notion simulation section */}
      <Box xcss={subSectionStyle}>
        <Stack space="space.100">
          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Heading size="small">Demo &amp; Notion simulation</Heading>
              {showNotionDemo ? <Lozenge appearance="inprogress">Notion connected</Lozenge> : null}
            </Inline>
            {liveSourcesActive ? (
              <Button appearance="subtle" spacing="compact" onClick={() => setShowDemoTools((v) => !v)}>
                {showDemoTools ? 'Hide demo tools' : 'Show demo tools'}
              </Button>
            ) : null}
          </Inline>
          {!liveSourcesActive || showDemoTools ? (
            <Stack space="space.100">
              {showNotionDemo ? (
                <Text size="small" color="color.text.subtle">
                  Create sample Jira work items linked to your Notion requirements, then edit a brief in Notion and run a scan to test live drift detection.
                </Text>
              ) : (
                <Text size="small" color="color.text.subtle">
                  Run a safe in-memory preview or load demo data to test Drift Ledger workflows.
                </Text>
              )}
              <Inline space="space.100" alignBlock="center" shouldWrap>
                {showNotionDemo ? (
                  <Button appearance="default" isDisabled={scanning || notionDemoSubmitting} onClick={onOpenNotionDemoModal}>
                    Create work items for Notion requirements
                  </Button>
                ) : null}
                {canAdminister ? (
                  <Button appearance="default" isDisabled={loading || scanning} onClick={onOpenDemoModal}>
                    Load demo scenarios
                  </Button>
                ) : null}
                {onboarding.demoLoaded && canAdminister ? (
                  <Button appearance="subtle" isDisabled={loading || scanning} onClick={onOpenResetModal}>
                    Reset demo items
                  </Button>
                ) : null}
              </Inline>
            </Stack>
          ) : (
            <Text size="small" color="color.text.subtle">
              Live requirement sources are active in this project. Expand if you want to run simulation exercises.
            </Text>
          )}
        </Stack>
      </Box>

      {canAdminister && hasProjectData ? (
        <Box xcss={dangerCardStyle}>
          <Stack space="space.100">
            <Heading size="small">Danger zone — Clear Drift Ledger data</Heading>
            <Text size="small" color="color.text.subtle">
              Permanently remove this project&apos;s stored findings ledger, observed Notion version history, requirement cache, and source settings. Jira issues are not deleted.
            </Text>
            <Inline space="space.100" alignBlock="center">
              <Button appearance="danger" isDisabled={loading || scanning} onClick={onOpenClearAllModal}>
                Clear all project data
              </Button>
            </Inline>
          </Stack>
        </Box>
      ) : null}
    </Stack>
  );
}
