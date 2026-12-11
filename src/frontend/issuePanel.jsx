/**
 * Drift Ledger — Jira Issue Panel UI Kit v12 frontend.
 * Created 2026-12-06.
 */
import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  Form,
  Heading,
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
  Stack,
  Text,
  Textfield,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import {
  EVIDENCE_COLUMN_LABEL,
  errorMessage,
  evidenceView,
  findingStatusAppearance,
  findingStatusLabel,
  formatAuthor,
  formatRuleLabel,
  formatTimestamp,
  notionPageUrl,
  packShortLabel,
  severityAppearance,
  severityLabel,
  toggleExpanded,
  versionsBehindView,
} from './helpers.jsx';
import { DiffDetailModal } from './DiffDetailModal.jsx';
import { EvidenceCell, TraceSkeleton, useIssueTrace } from './issueTrace.jsx';

const panelStyle = xcss({
  padding: 'space.150',
});

const sectionCardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const ISSUE_FINDINGS_HEAD = {
  cells: [
    { key: 'severity', content: 'Severity' },
    { key: 'rule', content: 'What drifted' },
    { key: 'evidence', content: EVIDENCE_COLUMN_LABEL },
    { key: 'actions', content: 'Actions' },
  ],
};

function IssuePanelApp() {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key || null;

  // Exactly one getIssueTrace call per issue key; no other resolver is called on load.
  const { trace, loading, error, reload } = useIssueTrace(issueKey);
  const [banner, setBanner] = useState(null);
  const [expandedEvidence, setExpandedEvidence] = useState({});
  const [detailFinding, setDetailFinding] = useState(null);
  const [ackTarget, setAckTarget] = useState(null);
  const [ackNote, setAckNote] = useState('');
  const [ackExpiresAt, setAckExpiresAt] = useState('');
  const [ackSubmitting, setAckSubmitting] = useState(false);
  const [ackError, setAckError] = useState(null);
  const [fixTarget, setFixTarget] = useState(null);
  const [fixSubmitting, setFixSubmitting] = useState(false);
  const [fixError, setFixError] = useState(null);

  // Link requirement form & confirm modal state
  const [reqIdInput, setReqIdInput] = useState('');
  const [manualReqMode, setManualReqMode] = useState(false);
  const danglingInitRef = useRef(null);
  const [formError, setFormError] = useState(null);
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [pendingReqId, setPendingReqId] = useState('');
  const [linking, setLinking] = useState(false);
  const [linkModalError, setLinkModalError] = useState(null);

  useEffect(() => {
    const linked = trace?.item?.requirementId;
    if (linked) {
      setReqIdInput((prev) => prev || linked);
      const list = Array.isArray(trace?.availableRequirements) ? trace.availableRequirements : [];
      if (list.length > 0 && !list.some((r) => r.id === linked) && danglingInitRef.current !== linked) {
        danglingInitRef.current = linked;
        setManualReqMode(true);
      }
    }
  }, [trace]);

  const toggleEvidence = (id) => setExpandedEvidence((prev) => toggleExpanded(prev, id));

  const openLinkConfirmFor = (rawId) => {
    const normalized = String(rawId || reqIdInput || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,7}-[A-Z0-9_-]+$/.test(normalized)) {
      setFormError('Enter or select a valid requirement ID (e.g. REQ-C01 or ECO-12).');
      return;
    }
    setFormError(null);
    setPendingReqId(normalized);
    setLinkModalError(null);
    setLinkModalOpen(true);
  };

  const handleOpenLinkConfirm = () => openLinkConfirmFor(reqIdInput);

  const handleCloseLinkModal = () => {
    if (linking) return;
    setLinkModalOpen(false);
    setLinkModalError(null);
  };

  const handleConfirmLink = async () => {
    if (!issueKey || !pendingReqId || linking) return;
    setLinking(true);
    setLinkModalError(null);
    setBanner(null);
    try {
      const wasSame = trace?.item?.requirementId === pendingReqId;
      await invoke('linkRequirement', {
        issueKey,
        requirementId: pendingReqId,
      });
      setLinkModalOpen(false);
      setReqIdInput(pendingReqId);
      setBanner({
        appearance: 'success',
        title: wasSame ? 'Baseline snapshot updated' : 'Requirement linked',
        body: wasSame
          ? `Re-baselined ${issueKey} against the latest snapshot of ${pendingReqId}.`
          : `Linked ${issueKey} to ${pendingReqId} and captured a baseline snapshot of the current requirement version.`,
      });
      await reload({ force: true, silent: true });
    } catch (err) {
      setLinkModalError(errorMessage(err, 'Failed to link requirement.'));
    } finally {
      setLinking(false);
    }
  };

  const projectKey = context?.extension?.project?.key || (issueKey ? issueKey.split('-')[0] : null);

  const handleAcknowledge = async () => {
    if (!projectKey || !ackTarget || ackSubmitting) return;
    setAckSubmitting(true);
    setAckError(null);
    try {
      const res = await invoke('acknowledgeFinding', {
        projectKey,
        findingId: ackTarget.id,
        workItemKey: ackTarget.workItemKey || issueKey,
        note: ackNote.trim(),
        ...(ackExpiresAt.trim() ? { expiresAt: ackExpiresAt.trim() } : {}),
      });
      if (res && res.ok === false) {
        setAckError(res.error || 'Could not acknowledge finding.');
        return;
      }
      setAckTarget(null);
      setAckNote('');
      setAckExpiresAt('');
      setBanner({ appearance: 'success', title: 'Finding acknowledged', body: `${ackTarget.title || formatRuleLabel(ackTarget.ruleId)} marked as acknowledged.` });
      await reload({ force: true, silent: true });
    } catch (err) {
      setAckError(errorMessage(err, 'Failed to acknowledge finding.'));
    } finally {
      setAckSubmitting(false);
    }
  };

  const handleCreateFix = async () => {
    if (!projectKey || !fixTarget || fixSubmitting) return;
    setFixSubmitting(true);
    setFixError(null);
    try {
      const res = await invoke('createFixTask', {
        projectKey,
        findingId: fixTarget.id,
        workItemKey: fixTarget.workItemKey || issueKey,
      });
      const createdKey = res?.issueKey || null;
      const linkWarn = res?.linkWarning ? ` (${res.linkWarning})` : '';
      setFixTarget(null);
      setBanner({
        appearance: res?.linkWarning ? 'warning' : res?.alreadyExisted ? 'information' : 'success',
        title: res?.alreadyExisted && createdKey ? `Fix task ${createdKey} already exists` : createdKey ? `Fix task ${createdKey} created` : 'Fix task created',
        body: res?.alreadyExisted
          ? `Drift Ledger already recorded fix task ${createdKey || ''} for this finding.${linkWarn}`
          : `Created ${createdKey || 'a new issue'}${res?.linkedTo ? ` (linked to ${res.linkedTo})` : ''} with requirement evidence.${linkWarn}`,
        issueKey: createdKey,
      });
      await reload({ force: true, silent: true });
    } catch (err) {
      setFixError(errorMessage(err, 'Failed to create fix task.'));
    } finally {
      setFixSubmitting(false);
    }
  };

  if (!context) {
    // Render instantly, before the product context (and the resolver call) are available.
    return (
      <Box xcss={panelStyle}>
        <TraceSkeleton issueKey={null} />
      </Box>
    );
  }

  if (!issueKey) {
    return (
      <Box xcss={panelStyle}>
        <SectionMessage appearance="error" title="Issue context unavailable">
          <Text>Drift Ledger could not determine the current Jira issue key from context.</Text>
        </SectionMessage>
      </Box>
    );
  }

  const item = trace?.item || null;
  const requirement = trace?.requirement || null;
  const versionsBehind = trace?.versionsBehind ?? null;
  const linkStatus = trace?.linkStatus || (!item?.requirementId ? 'unlinked' : requirement ? 'linked' : 'dangling');
  const findings = Array.isArray(trace?.findings) ? trace.findings : [];
  const availableRequirements = Array.isArray(trace?.availableRequirements) ? trace.availableRequirements : [];
  const tracePerms = trace?.permissions || null;
  const canEditIssues = tracePerms ? Boolean(tracePerms.editIssues) : false;
  const canCreateIssues = tracePerms ? Boolean(tracePerms.createIssues) : false;
  const snapshotVersion = item?.snapshot?.requirementVersion ?? null;
  const isUnlinked = !item?.requirementId && linkStatus !== 'exempt_no_req';
  const reqSelectOptions = availableRequirements.map((r) => ({
    label: `${r.id} — ${r.title} (${packShortLabel(r.pack)} v${r.version}${r.status === 'deprecated' ? ', deprecated' : ''})`,
    value: r.id,
  }));
  const selectedReqOption = reqSelectOptions.find((o) => o.value === reqIdInput.trim().toUpperCase()) || null;
  const isSameLinkedReq = Boolean(item?.requirementId && pendingReqId && item.requirementId === pendingReqId);

  const renderVersionsBehind = () => {
    // versionsBehind is null both when unlinked and when the linked requirement is missing from sources.
    const v = versionsBehindView(versionsBehind, item?.requirementId);
    return <Lozenge appearance={v.appearance}>{v.text}</Lozenge>;
  };

  const findingRows = findings.map((f) => {
    const statusVal = f.status || 'open';
    return {
      key: f.id,
      cells: [
        {
          key: `${f.id}-sev`,
          content: (
            <Stack space="space.050">
              <Lozenge appearance={severityAppearance(f.severity)}>{severityLabel(f.severity)}</Lozenge>
              <Lozenge appearance={findingStatusAppearance(statusVal)}>{findingStatusLabel(statusVal)}</Lozenge>
            </Stack>
          ),
        },
        {
          key: `${f.id}-rule`,
          content: (
            <Stack space="space.025">
              <Text weight="semibold">{f.title || formatRuleLabel(f.ruleId)}</Text>
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Lozenge appearance="default">{packShortLabel(f.pack)}</Lozenge>
                <Text size="small" color="color.text.subtle">
                  {formatRuleLabel(f.ruleId)}
                </Text>
              </Inline>
              {f.fixIssueKey ? (
                <Link href={`/browse/${f.fixIssueKey}`} openNewTab>
                  {`Fix task ${f.fixIssueKey}`}
                </Link>
              ) : null}
              {f.note ? (
                <Text size="small" color="color.text.subtle">
                  Note: {f.note}
                </Text>
              ) : null}
            </Stack>
          ),
        },
        {
          key: `${f.id}-ev`,
          content: (
            <EvidenceCell findingId={f.id} evidence={f.evidence} expanded={Boolean(expandedEvidence[f.id])} onToggle={toggleEvidence} />
          ),
        },
        {
          key: `${f.id}-actions`,
          content: (
            <Stack space="space.050">
              <Button appearance="subtle" spacing="compact" onClick={() => setDetailFinding(f)}>
                Inspect diff
              </Button>
              <ButtonGroup>
                {f.ruleId === 'ORPHAN_WORK_ITEM' ? (
                  <Button
                    appearance="primary"
                    spacing="compact"
                    isDisabled={!canEditIssues}
                    onClick={() => {
                      const typed = reqIdInput.trim();
                      if (!typed) {
                        setFormError('Select a requirement from the list above (or switch to manual entry) first.');
                        return;
                      }
                      openLinkConfirmFor(typed);
                    }}
                  >
                    Link requirement
                  </Button>
                ) : !f.fixIssueKey ? (
                  <Button
                    appearance="default"
                    spacing="compact"
                    isDisabled={!canCreateIssues}
                    onClick={() => {
                      setFixTarget(f);
                      setFixError(null);
                    }}
                  >
                    Create fix
                  </Button>
                ) : null}
                <Button
                  appearance="subtle"
                  spacing="compact"
                  isDisabled={!canEditIssues}
                  onClick={() => {
                    setAckTarget(f);
                    setAckNote(f.note || '');
                    setAckExpiresAt(f.expiresAt ? String(f.expiresAt).slice(0, 10) : '');
                    setAckError(null);
                  }}
                >
                  {f.note ? 'Edit note' : 'Acknowledge'}
                </Button>
              </ButtonGroup>
            </Stack>
          ),
        },
      ],
    };
  });

  const linkCard = (
    <Box xcss={sectionCardStyle}>
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Heading size="xsmall">
            {item?.requirementId ? 'Change or re-baseline requirement link' : 'Link requirement'}
          </Heading>
          {reqSelectOptions.length > 0 ? (
            <Button appearance="subtle" spacing="compact" onClick={() => setManualReqMode((v) => !v)}>
              {manualReqMode ? 'Choose from list' : 'Enter ID manually'}
            </Button>
          ) : null}
        </Inline>
        {isUnlinked && trace?.suggestedRequirement ? (
          <SectionMessage
            appearance="discovery"
            title={`Detected ${trace.suggestedRequirement.id} in this issue`}
          >
            <Stack space="space.100">
              <Text>
                {`Matched "${trace.suggestedRequirement.title}" via ${trace.suggestedRequirement.matchedBy === 'notion_url' ? 'Notion page link' : 'issue text'}. Lock a baseline snapshot in one click:`}
              </Text>
              <Button
                appearance="primary"
                spacing="compact"
                isDisabled={!canEditIssues || linking}
                onClick={() => openLinkConfirmFor(trace.suggestedRequirement.id)}
              >
                {`One-click link ${trace.suggestedRequirement.id}`}
              </Button>
            </Stack>
          </SectionMessage>
        ) : null}
        {isUnlinked ? (
          <SectionMessage appearance="information" title="Work item is not linked to a requirement">
            <Text>
              Select the requirement this issue implements so Drift Ledger can track spec updates, or add the Jira label &quot;no-req&quot; if it is internal/hygiene work.
            </Text>
          </SectionMessage>
        ) : null}
        {formError ? (
          <SectionMessage appearance="error" title="Invalid requirement ID">
            <Text>{formError}</Text>
          </SectionMessage>
        ) : null}

        <Form onSubmit={handleOpenLinkConfirm}>
          <Stack space="space.100">
            {reqSelectOptions.length > 0 && !manualReqMode ? (
              <Stack space="space.050">
                <Label labelFor="issue-req-select">Requirement from project sources</Label>
                <Select
                  inputId="issue-req-select"
                  isSearchable
                  placeholder="Search requirements..."
                  options={reqSelectOptions}
                  value={selectedReqOption}
                  isDisabled={!canEditIssues || linking}
                  onChange={(opt) => {
                    setReqIdInput(opt ? opt.value : '');
                    if (formError) setFormError(null);
                  }}
                />
              </Stack>
            ) : (
              <Stack space="space.050">
                <Label labelFor="issue-req-input">Requirement ID</Label>
                <Textfield
                  id="issue-req-input"
                  name="requirementId"
                  value={reqIdInput}
                  placeholder="e.g. REQ-C01 or ECO-12"
                  isDisabled={!canEditIssues || linking}
                  onChange={(e) => {
                    setReqIdInput(e.target.value);
                    if (formError) setFormError(null);
                  }}
                />
              </Stack>
            )}
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Button type="submit" appearance="primary" isDisabled={!canEditIssues || linking}>
                {item?.requirementId && item.requirementId === reqIdInput.trim().toUpperCase()
                  ? 'Re-baseline snapshot'
                  : 'Link requirement'}
              </Button>
            </Inline>
            <Text size="small" color="color.text.subtle">
              Links {issueKey} to the latest version of the requirement and saves a baseline snapshot on this Jira issue.
            </Text>
          </Stack>
        </Form>
      </Stack>
    </Box>
  );

  return (
    <Box xcss={panelStyle}>
      <Stack space="space.200">
        {/* Header */}
        <Inline spread="space-between" alignBlock="center" shouldWrap space="space.100">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading size="small">Drift Ledger</Heading>
            <Lozenge appearance="inprogress">{issueKey}</Lozenge>
            {loading ? null : renderVersionsBehind()}
            {loading || !trace?.shipGate ? null : trace.shipGate.blocked ? (
              <Lozenge appearance="removed">Ship gate: Blocked</Lozenge>
            ) : (
              <Lozenge appearance="success">Ship gate: Ready</Lozenge>
            )}
          </Inline>
          <Button appearance="subtle" isDisabled={loading} onClick={() => reload({ force: true })}>
            Refresh
          </Button>
        </Inline>

        {error ? (
          <SectionMessage appearance="error" title="Error loading drift trace">
            <Text>{error}</Text>
          </SectionMessage>
        ) : null}

        {banner ? (
          <SectionMessage appearance={banner.appearance} title={banner.title}>
            <Stack space="space.050">
              <Text>{banner.body}</Text>
              {banner.issueKey ? (
                <Box>
                  <Link href={`/browse/${banner.issueKey}`} openNewTab>
                    {`Open ${banner.issueKey} in Jira`}
                  </Link>
                </Box>
              ) : null}
            </Stack>
          </SectionMessage>
        ) : null}

        {loading ? (
          <TraceSkeleton issueKey={issueKey} compact />
        ) : (
          <>
            {isUnlinked ? linkCard : null}

            {/* Linked Requirement Summary */}
            <Box xcss={sectionCardStyle}>
              <Stack space="space.100">
                <Heading size="xsmall">Linked requirement</Heading>

                {requirement ? (
                  <Stack space="space.075">
                    <Inline space="space.100" alignBlock="center" shouldWrap>
                      <Text weight="semibold">{requirement.id}</Text>
                      <Text>{requirement.title}</Text>
                      <Lozenge appearance={requirement.status === 'deprecated' ? 'removed' : 'success'}>
                        {requirement.status}
                      </Lozenge>
                      <Lozenge appearance="default">{packShortLabel(requirement.pack)}</Lozenge>
                    </Inline>
                    <Text size="small" color="color.text.subtle">
                      Built against: {snapshotVersion !== null ? `v${snapshotVersion}` : 'not recorded'} · Now required: v
                      {requirement.version} · Source: {requirement.source}
                      {notionPageUrl(requirement.url) ? (
                        <>
                          {' · '}
                          <Link href={notionPageUrl(requirement.url)} openNewTab>
                            Open in Notion
                          </Link>
                        </>
                      ) : null}
                    </Text>
                    {requirement.updatedAt || requirement.updatedBy ? (
                      <Text size="small" color="color.text.subtle">
                        Last updated: {formatTimestamp(requirement.updatedAt) || 'unknown'}
                        {formatAuthor(requirement.updatedBy) ? ` by ${formatAuthor(requirement.updatedBy)}` : ''}
                      </Text>
                    ) : null}
                  </Stack>
                ) : item?.requirementId ? (
                  <SectionMessage appearance="warning" title="Linked requirement not found in sources">
                    <Text>
                      This issue is linked to {item.requirementId}, but no matching requirement was found in the project&apos;s configured Confluence, Notion, or demo sources.
                    </Text>
                  </SectionMessage>
                ) : linkStatus === 'exempt_no_req' ? (
                  <Text size="small" color="color.text.subtle">
                    Exempt from requirement linking via the &quot;no-req&quot; Jira label.
                  </Text>
                ) : (
                  <Text size="small" color="color.text.subtle">
                    Use the card above to link this work item to a requirement.
                  </Text>
                )}
              </Stack>
            </Box>

            {/* Findings for this issue */}
            <Box xcss={sectionCardStyle}>
              <Stack space="space.150">
                <Inline space="space.100" alignBlock="center">
                  <Heading size="xsmall">Drift findings</Heading>
                  <Badge appearance={findings.length > 0 ? 'removed' : 'default'} max={false}>
                    {findings.length}
                  </Badge>
                </Inline>

                {findings.length === 0 ? (
                  <SectionMessage
                    appearance={isUnlinked || linkStatus === 'exempt_no_req' ? 'information' : 'success'}
                    title={isUnlinked ? 'Not linked yet' : linkStatus === 'exempt_no_req' ? 'Exempt from drift checks' : 'No drift detected'}
                  >
                    <Text>
                      {isUnlinked
                        ? 'No findings recorded yet. Link a requirement above to monitor spec drift.'
                        : linkStatus === 'exempt_no_req'
                          ? 'This issue is marked with the "no-req" label.'
                          : 'This issue matches its linked requirement snapshot with no active findings.'}
                    </Text>
                  </SectionMessage>
                ) : (
                  <DynamicTable head={ISSUE_FINDINGS_HEAD} rows={findingRows} />
                )}
              </Stack>
            </Box>

            {!isUnlinked ? linkCard : null}
          </>
        )}
      </Stack>

      {/* Link Requirement Confirmation Modal */}
      <ModalTransition>
        {linkModalOpen ? (
          <Modal onClose={handleCloseLinkModal} width="small">
            <ModalHeader>
              <ModalTitle>{isSameLinkedReq ? 'Confirm snapshot re-baseline' : 'Confirm requirement link'}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {linkModalError ? (
                  <SectionMessage appearance="error" title="Could not link requirement">
                    <Text>{linkModalError}</Text>
                  </SectionMessage>
                ) : null}

                <SectionMessage
                  appearance={isSameLinkedReq ? 'information' : 'warning'}
                  title={isSameLinkedReq ? 'Re-baseline snapshot on this Jira issue' : 'This action updates the Jira issue'}
                >
                  <Text>
                    {isSameLinkedReq
                      ? `Re-baselining updates the stored baseline snapshot on ${issueKey} to the latest version of ${pendingReqId}. Open drift findings will resolve if fields now match.`
                      : `Linking ${issueKey} to ${pendingReqId} will store a baseline snapshot of the current requirement fields and acceptance criteria on this Jira issue.`}
                  </Text>
                </SectionMessage>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={linking} onClick={handleCloseLinkModal}>
                Cancel
              </Button>
              <Button appearance="primary" isDisabled={linking} onClick={handleConfirmLink}>
                {linking ? 'Saving...' : isSameLinkedReq ? 'Re-baseline snapshot' : 'Confirm & link'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      <DiffDetailModal
        finding={detailFinding}
        onClose={() => setDetailFinding(null)}
        onAcknowledge={
          canEditIssues
            ? (f) => {
                setAckTarget(f);
                setAckNote(f.note || '');
                setAckExpiresAt(f.expiresAt ? String(f.expiresAt).slice(0, 10) : '');
                setAckError(null);
              }
            : null
        }
        onCreateFix={
          canCreateIssues
            ? (f) => {
                setFixTarget(f);
                setFixError(null);
              }
            : null
        }
      />

      {/* Acknowledge Finding Modal */}
      <ModalTransition>
        {ackTarget ? (
          <Modal
            onClose={() => {
              if (!ackSubmitting) {
                setAckTarget(null);
                setAckExpiresAt('');
              }
            }}
            width="medium"
          >
            <ModalHeader>
              <ModalTitle>{ackTarget.note ? 'Edit acknowledgement note' : 'Acknowledge finding'}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {ackError ? (
                  <SectionMessage appearance="error" title="Could not acknowledge">
                    <Text>{ackError}</Text>
                  </SectionMessage>
                ) : null}
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={severityAppearance(ackTarget.severity)}>{severityLabel(ackTarget.severity)}</Lozenge>
                  <Lozenge appearance="default">{packShortLabel(ackTarget.pack)}</Lozenge>
                  <Text size="small" color="color.text.subtle">
                    {formatRuleLabel(ackTarget.ruleId)}
                  </Text>
                </Inline>
                <Text weight="semibold">{ackTarget.title || formatRuleLabel(ackTarget.ruleId)}</Text>
                <Stack space="space.050">
                  <Label labelFor="issue-ack-note">Acknowledgement note</Label>
                  <Textfield
                    id="issue-ack-note"
                    name="issueAckNote"
                    value={ackNote}
                    maxLength={500}
                    placeholder="Optional note (e.g. scheduled for next sprint)"
                    onChange={(e) => setAckNote(e.target.value)}
                  />
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="issue-ack-expires">Review / expiry date (optional, YYYY-MM-DD)</Label>
                  <Textfield
                    id="issue-ack-expires"
                    name="issueAckExpiresAt"
                    value={ackExpiresAt}
                    maxLength={32}
                    placeholder="YYYY-MM-DD"
                    onChange={(e) => setAckExpiresAt(e.target.value)}
                  />
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button
                appearance="subtle"
                isDisabled={ackSubmitting}
                onClick={() => {
                  setAckTarget(null);
                  setAckExpiresAt('');
                }}
              >
                Cancel
              </Button>
              <Button appearance="primary" isDisabled={ackSubmitting} onClick={handleAcknowledge}>
                {ackSubmitting ? 'Saving...' : ackTarget.note ? 'Save note' : 'Acknowledge'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Create Fix Task Modal */}
      <ModalTransition>
        {fixTarget ? (
          <Modal onClose={() => !fixSubmitting && setFixTarget(null)} width="medium">
            <ModalHeader>
              <ModalTitle>Create fix task</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {fixError ? (
                  <SectionMessage appearance="error" title="Could not create fix task">
                    <Text>{fixError}</Text>
                  </SectionMessage>
                ) : null}
                <SectionMessage appearance="warning" title="This action creates a Jira issue">
                  <Text>Creates a fix task in {projectKey} linked to {issueKey} with the requirement evidence.</Text>
                </SectionMessage>
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={severityAppearance(fixTarget.severity)}>{severityLabel(fixTarget.severity)}</Lozenge>
                  <Lozenge appearance="default">{packShortLabel(fixTarget.pack)}</Lozenge>
                  <Text size="small" color="color.text.subtle">
                    {`${formatRuleLabel(fixTarget.ruleId)}${fixTarget.requirementId ? ` · ${fixTarget.requirementId}` : ''}`}
                  </Text>
                </Inline>
                <Text weight="semibold">{fixTarget.title || formatRuleLabel(fixTarget.ruleId)}</Text>
                {evidenceView(fixTarget.evidence, { expanded: true }).items.map((itemRow, idx) => (
                  <Text key={`issue-fix-ev-${idx}`} size="small">
                    {itemRow.text}
                    {itemRow.url ? (
                      <>
                        {' · '}
                        <Link href={itemRow.url} openNewTab>
                          {itemRow.linkLabel || 'Open in Notion'}
                        </Link>
                      </>
                    ) : null}
                  </Text>
                ))}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={fixSubmitting} onClick={() => setFixTarget(null)}>
                Cancel
              </Button>
              <Button appearance="primary" isDisabled={fixSubmitting} onClick={handleCreateFix}>
                {fixSubmitting ? 'Creating...' : 'Create fix task'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </Box>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanelApp />
  </React.StrictMode>,
);
