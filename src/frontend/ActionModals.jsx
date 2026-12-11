/**
 * Drift Ledger — Action confirmation and workflow modals for Jira Project Page.
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Button,
  Checkbox,
  DatePicker,
  Inline,
  Label,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import {
  DEMO_PHASE_OPTIONS,
  DEMO_SCENARIO_OPTIONS,
  JIRA_WRITE_CONFIRM_PHRASE,
  evidenceView,
  packShortLabel,
  severityAppearance,
  severityLabel,
} from './helpers.jsx';

export function ActionModals({
  projectKey,
  canAdminister,
  // Demo modal
  demoModalOpen,
  closeDemoModal,
  demoModalError,
  setDemoModalError,
  demoProgress,
  demoScenario,
  setDemoScenario,
  demoPhase,
  setDemoPhase,
  demoDryRun,
  setDemoDryRun,
  demoConfirmText,
  setDemoConfirmText,
  demoSubmitting,
  demoWriteBlocked,
  handleLoadDemo,
  // Notion demo modal
  notionDemoOpen,
  closeNotionDemoModal,
  notionDemoError,
  notionDemoProgress,
  notionDemoLoading,
  notionDemoPlan,
  notionDemoWarnings,
  notionPlanToCreate,
  notionDemoConfirm,
  setNotionDemoConfirm,
  notionDemoSubmitting,
  notionDemoBlocked,
  handleCreateNotionDemo,
  // Acknowledge modal
  ackTarget,
  bulkAckMode,
  closeAckModal,
  ackError,
  ackNote,
  setAckNote,
  ackExpiresAt,
  setAckExpiresAt,
  ackSubmitting,
  handleAcknowledge,
  // Fix task modal
  fixTarget,
  closeFixModal,
  fixError,
  fixSubmitting,
  handleCreateFixTask,
  // Clear all data modal
  clearAllOpen,
  setClearAllOpen,
  clearAllError,
  setClearAllError,
  clearAllSubmitting,
  demoLoaded,
  clearAllLinks,
  setClearAllLinks,
  clearAllConfirm,
  setClearAllConfirm,
  clearAllBlocked,
  handleClearAllProjectData,
}) {
  const clearDataConfirmPhrase = `DELETE ${projectKey || 'PROJECT'}`;
  return (
    <>
      {/* Load Demo Modal */}
      <ModalTransition>
        {demoModalOpen ? (
          <Modal onClose={closeDemoModal} width="medium">
            <ModalHeader>
              <ModalTitle>Load demo scenario</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.200">
                {demoModalError ? (
                  <SectionMessage appearance="error" title="Demo loader error">
                    <Text>{demoModalError}</Text>
                  </SectionMessage>
                ) : null}
                {demoProgress ? (
                  <SectionMessage appearance="information" title="Loading demo">
                    <Text>{demoProgress}</Text>
                  </SectionMessage>
                ) : null}

                <Stack space="space.050">
                  <Text weight="semibold">Scenario</Text>
                  <Select
                    inputId="demo-scenario-select"
                    options={DEMO_SCENARIO_OPTIONS}
                    value={demoScenario}
                    onChange={(opt) => setDemoScenario(opt || DEMO_SCENARIO_OPTIONS[0])}
                  />
                </Stack>

                <Stack space="space.050">
                  <Text weight="semibold">Phase</Text>
                  <Select
                    inputId="demo-phase-select"
                    options={DEMO_PHASE_OPTIONS}
                    value={demoPhase}
                    onChange={(opt) => setDemoPhase(opt || DEMO_PHASE_OPTIONS[1])}
                  />
                </Stack>

                <Checkbox
                  name="demoDryRun"
                  label={
                    canAdminister
                      ? 'Preview only (no Jira writes)'
                      : 'Preview only (project admin required to write demo items)'
                  }
                  isChecked={demoDryRun}
                  isDisabled={!canAdminister}
                  onChange={(e) => {
                    if (!canAdminister) {
                      setDemoDryRun(true);
                      return;
                    }
                    const checked = Boolean(e.target.checked);
                    setDemoDryRun(checked);
                    if (checked) {
                      setDemoConfirmText('');
                      setDemoModalError(null);
                    }
                  }}
                />

                {demoDryRun ? (
                  <SectionMessage appearance="information" title="Preview mode enabled">
                    <Text>
                      Shows what Drift Ledger would find on fictional demo data. Nothing is created or changed in Jira.
                    </Text>
                  </SectionMessage>
                ) : (
                  <Stack space="space.150">
                    <SectionMessage appearance="warning" title="Explicit confirmation required before Jira writes">
                      <Text>
                        Turning off preview creates or updates demo work items labeled &quot;drift-ledger-demo&quot; in {projectKey}, links them to demo requirements and records a scan in Drift Ledger. Use Reset demo to remove them later.
                      </Text>
                    </SectionMessage>
                    <Stack space="space.050">
                      <Text weight="semibold">
                        Type {JIRA_WRITE_CONFIRM_PHRASE} to confirm writing demo data to Jira project {projectKey}:
                      </Text>
                      <Textfield
                        name="demoConfirmText"
                        value={demoConfirmText}
                        placeholder={JIRA_WRITE_CONFIRM_PHRASE}
                        onChange={(e) => setDemoConfirmText(e.target.value)}
                      />
                    </Stack>
                  </Stack>
                )}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={demoSubmitting} onClick={closeDemoModal}>
                Cancel
              </Button>
              <Button
                appearance={demoDryRun ? 'primary' : 'warning'}
                isDisabled={demoSubmitting || demoWriteBlocked}
                onClick={handleLoadDemo}
              >
                {demoSubmitting
                  ? 'Running...'
                  : demoDryRun
                    ? 'Run preview'
                    : 'Confirm & write demo to Jira'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Notion live demo modal */}
      <ModalTransition>
        {notionDemoOpen ? (
          <Modal onClose={closeNotionDemoModal} width="medium">
            <ModalHeader>
              <ModalTitle>Create work items for Notion requirements</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.200">
                {notionDemoError ? (
                  <SectionMessage appearance="error" title="Something went wrong">
                    <Text>{notionDemoError}</Text>
                  </SectionMessage>
                ) : null}
                {notionDemoProgress ? (
                  <SectionMessage appearance="information" title="Working">
                    <Text>{notionDemoProgress}</Text>
                  </SectionMessage>
                ) : null}
                {notionDemoLoading ? (
                  <Inline space="space.100" alignBlock="center">
                    <Spinner size="small" />
                    <Text>Reading the requirements in Notion…</Text>
                  </Inline>
                ) : null}
                {notionDemoPlan ? (
                  <Stack space="space.075">
                    <Text weight="semibold">Work items</Text>
                    {notionDemoPlan.map((p) => (
                      <Inline key={p.id} space="space.100" alignBlock="center" shouldWrap>
                        <Lozenge appearance={p.action === 'skip' ? 'removed' : p.action === 'exists' ? 'success' : 'new'}>
                          {p.action === 'skip' ? 'Skipped' : p.action === 'exists' ? `Exists ${p.issueKey || ''}` : p.status || 'New'}
                        </Lozenge>
                        <Text>
                          {p.summary} → {p.requirementId}
                          {p.builtAgainstVersion ? ` (as of version ${p.builtAgainstVersion})` : ''}
                        </Text>
                      </Inline>
                    ))}
                  </Stack>
                ) : null}
                {notionDemoWarnings.length ? (
                  <SectionMessage appearance="warning" title="Notes">
                    <Stack space="space.050">
                      {notionDemoWarnings.map((w, idx) => (
                        <Text key={`nw-${idx}`}>{w}</Text>
                      ))}
                    </Stack>
                  </SectionMessage>
                ) : null}
                {notionDemoPlan && notionPlanToCreate.length === 0 ? (
                  <SectionMessage appearance="information" title="Nothing to create">
                    <Text>All work items already exist. Edit a requirement in Notion and click Run scan.</Text>
                  </SectionMessage>
                ) : null}
                {notionPlanToCreate.length > 0 ? (
                  <Stack space="space.150">
                    <SectionMessage appearance="warning" title="This writes to Jira">
                      <Text>
                        Creates {notionPlanToCreate.length} work item(s) in {projectKey} labeled &quot;drift-ledger-demo&quot; and
                        &quot;drift-ledger-notion&quot;, links each to its Notion requirement, sets its status and records a scan.
                        Notion itself is never changed. Reset demo removes these work items again.
                      </Text>
                    </SectionMessage>
                    <Stack space="space.050">
                      <Text weight="semibold">Type {JIRA_WRITE_CONFIRM_PHRASE} to confirm:</Text>
                      <Textfield
                        name="notionDemoConfirm"
                        value={notionDemoConfirm}
                        placeholder={JIRA_WRITE_CONFIRM_PHRASE}
                        onChange={(e) => setNotionDemoConfirm(e.target.value)}
                      />
                    </Stack>
                  </Stack>
                ) : null}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={notionDemoSubmitting} onClick={closeNotionDemoModal}>
                Cancel
              </Button>
              <Button appearance="primary" isDisabled={notionDemoSubmitting || notionDemoBlocked} onClick={handleCreateNotionDemo}>
                {notionDemoSubmitting ? 'Creating...' : 'Create work items'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Acknowledge Finding Modal */}
      <ModalTransition>
        {ackTarget ? (
          <Modal onClose={closeAckModal} width="medium">
            <ModalHeader>
              <ModalTitle>
                {bulkAckMode ? 'Bulk acknowledge drift findings' : ackTarget.note ? 'Edit acknowledgement note' : 'Acknowledge drift finding'}
              </ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {ackError ? (
                  <SectionMessage appearance="error" title="Acknowledge failed">
                    <Text>{ackError}</Text>
                  </SectionMessage>
                ) : null}

                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={severityAppearance(ackTarget.severity)}>
                    {severityLabel(ackTarget.severity)}
                  </Lozenge>
                  <Lozenge appearance="default">{packShortLabel(ackTarget.pack)}</Lozenge>
                  <Text size="small" color="color.text.subtle">
                    {`${ackTarget.requirementId || '—'}${ackTarget.workItemKey ? ` → ${ackTarget.workItemKey}` : ''}`}
                  </Text>
                </Inline>

                <Text>{ackTarget.title}</Text>

                <Stack space="space.050">
                  <Label labelFor="project-ack-note">Acknowledgement note</Label>
                  <Textfield
                    id="project-ack-note"
                    name="ackNote"
                    value={ackNote}
                    maxLength={500}
                    placeholder="Add context or decision note (e.g. Approved exception until next sprint)"
                    onChange={(e) => setAckNote(e.target.value)}
                  />
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="project-ack-expires">Review / expiry date (optional)</Label>
                  <DatePicker
                    id="project-ack-expires"
                    name="ackExpiresAt"
                    value={ackExpiresAt}
                    onChange={(val) => setAckExpiresAt(val || '')}
                  />
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={ackSubmitting} onClick={closeAckModal}>
                Cancel
              </Button>
              <Button appearance="primary" isDisabled={ackSubmitting} onClick={handleAcknowledge}>
                {ackSubmitting ? 'Saving...' : bulkAckMode ? 'Acknowledge selected' : ackTarget.note ? 'Save note' : 'Acknowledge finding'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Create Fix Task Confirm Modal */}
      <ModalTransition>
        {fixTarget ? (
          <Modal onClose={closeFixModal} width="medium">
            <ModalHeader>
              <ModalTitle>Confirm creating Jira fix task</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {fixError ? (
                  <SectionMessage appearance="error" title="Could not create fix task">
                    <Text>{fixError}</Text>
                  </SectionMessage>
                ) : null}

                <SectionMessage appearance="warning" title="This action writes a new issue to Jira">
                  <Text>
                    A new Jira work item titled &quot;Fix drift: {fixTarget.title}&quot; will be created in project {projectKey}
                    {fixTarget.workItemKey ? ` and linked to ${fixTarget.workItemKey}` : ''}.
                    {fixTarget.status === 'open' || !fixTarget.status
                      ? ' This finding will also be marked as acknowledged in Drift Ledger.'
                      : ''}
                  </Text>
                </SectionMessage>

                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance={severityAppearance(fixTarget.severity)}>
                      {severityLabel(fixTarget.severity)}
                    </Lozenge>
                    <Lozenge appearance="default">{packShortLabel(fixTarget.pack)}</Lozenge>
                    <Text size="small" color="color.text.subtle">
                      {`Requirement: ${fixTarget.requirementId || '—'} · Work item: ${fixTarget.workItemKey || '—'}`}
                    </Text>
                  </Inline>
                  {evidenceView(fixTarget.evidence, { expanded: true }).items.map((item, idx) => (
                    <Text key={`fix-ev-${idx}`} size="small">
                      {item.text}
                      {item.url ? (
                        <>
                          {' · '}
                          <Link href={item.url} openNewTab>
                            {item.linkLabel || 'Open in Notion'}
                          </Link>
                        </>
                      ) : null}
                    </Text>
                  ))}
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={fixSubmitting} onClick={closeFixModal}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                isDisabled={fixSubmitting}
                onClick={handleCreateFixTask}
              >
                {fixSubmitting ? 'Creating...' : 'Create fix task'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Clear All Project Data Modal */}
      <ModalTransition>
        {clearAllOpen ? (
          <Modal onClose={() => !clearAllSubmitting && setClearAllOpen(false)} width="medium">
            <ModalHeader>
              <ModalTitle>{`Clear all Drift Ledger data in ${projectKey}`}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {clearAllError ? (
                  <SectionMessage appearance="error" title="Could not clear data">
                    <Text>{clearAllError}</Text>
                  </SectionMessage>
                ) : null}
                <SectionMessage appearance="warning" title="Project administrators only">
                  <Text>
                    This permanently removes this project&apos;s Drift Ledger findings, observed Notion history, cache, and source settings. Jira issues themselves are untouched.
                  </Text>
                </SectionMessage>
                {demoLoaded ? (
                  <SectionMessage appearance="warning" title="Demo work items still loaded">
                    <Text>
                      Demo work items remain in Jira unless you run Reset demo first (under Settings &amp; Demo).
                    </Text>
                  </SectionMessage>
                ) : null}
                <Checkbox
                  name="clearAllLinks"
                  label="Also remove Drift Ledger link properties from Jira issues"
                  isChecked={clearAllLinks}
                  isDisabled={clearAllSubmitting}
                  onChange={(e) => setClearAllLinks(Boolean(e.target.checked))}
                />
                <Stack space="space.050">
                  <Label labelFor="clear-all-confirm">{`Type ${clearDataConfirmPhrase} to confirm:`}</Label>
                  <Textfield
                    id="clear-all-confirm"
                    name="clearAllConfirmText"
                    value={clearAllConfirm}
                    placeholder={clearDataConfirmPhrase}
                    isDisabled={clearAllSubmitting}
                    onChange={(e) => {
                      setClearAllConfirm(e.target.value);
                      if (clearAllError) setClearAllError(null);
                    }}
                  />
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={clearAllSubmitting} onClick={() => setClearAllOpen(false)}>
                Cancel
              </Button>
              <Button appearance="danger" isDisabled={clearAllBlocked} onClick={handleClearAllProjectData}>
                {clearAllSubmitting ? 'Clearing...' : 'Clear all project data'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </>
  );
}
