/**
 * Drift Ledger — Jira Issue Panel UI Kit v12 frontend.
 * Created 2026-12-06.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  Checkbox,
  DynamicTable,
  Form,
  Heading,
  Inline,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import {
  errorMessage,
  findingStatusAppearance,
  formatEvidenceLines,
  formatTimestamp,
  packLabel,
  severityAppearance,
  severityLabel,
} from './helpers.jsx';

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
    { key: 'rule', content: 'Rule' },
    { key: 'evidence', content: 'Evidence (expected -> actual)' },
    { key: 'status', content: 'Status' },
  ],
};

function IssuePanelApp() {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key || null;

  const [trace, setTrace] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);

  // Link requirement form & confirm modal state
  const [reqIdInput, setReqIdInput] = useState('');
  const [formError, setFormError] = useState(null);
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [pendingReqId, setPendingReqId] = useState('');
  const [linkConfirmed, setLinkConfirmed] = useState(false);
  const [linking, setLinking] = useState(false);
  const [linkModalError, setLinkModalError] = useState(null);

  const loadTrace = useCallback(
    async ({ silent = false } = {}) => {
      if (!issueKey) return;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await invoke('getIssueTrace', { issueKey });
        setTrace(res);
        if (res?.item?.requirementId) {
          setReqIdInput((prev) => prev || res.item.requirementId);
        }
      } catch (err) {
        setError(errorMessage(err, 'Failed to load issue drift trace.'));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [issueKey],
  );

  useEffect(() => {
    if (issueKey) {
      loadTrace();
    }
  }, [issueKey, loadTrace]);

  const handleOpenLinkConfirm = () => {
    const normalized = reqIdInput.trim().toUpperCase();
    if (!/^REQ-[A-Z0-9_-]+$/.test(normalized)) {
      setFormError('Enter a valid requirement ID starting with REQ- (e.g. REQ-C01).');
      return;
    }
    setFormError(null);
    setPendingReqId(normalized);
    setLinkConfirmed(false);
    setLinkModalError(null);
    setLinkModalOpen(true);
  };

  const handleCloseLinkModal = () => {
    if (linking) return;
    setLinkModalOpen(false);
    setLinkConfirmed(false);
    setLinkModalError(null);
  };

  const handleConfirmLink = async () => {
    if (!issueKey || !pendingReqId || !linkConfirmed || linking) return;
    setLinking(true);
    setLinkModalError(null);
    setBanner(null);
    try {
      await invoke('linkRequirement', {
        issueKey,
        requirementId: pendingReqId,
      });
      setLinkModalOpen(false);
      setLinkConfirmed(false);
      setReqIdInput(pendingReqId);
      setBanner({
        appearance: 'success',
        title: 'Requirement linked',
        body: `Linked ${issueKey} to ${pendingReqId} and captured a snapshot of the current requirement version.`,
      });
      await loadTrace({ silent: true });
    } catch (err) {
      setLinkModalError(errorMessage(err, 'Failed to link requirement.'));
    } finally {
      setLinking(false);
    }
  };

  if (!context) {
    return (
      <Box xcss={panelStyle}>
        <Inline space="space.150" alignBlock="center">
          <Spinner size="small" />
          <Text>Loading Jira issue context...</Text>
        </Inline>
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
  const findings = Array.isArray(trace?.findings) ? trace.findings : [];
  const snapshotVersion = item?.snapshot?.requirementVersion ?? null;

  const renderVersionsBehind = () => {
    if (versionsBehind === null || versionsBehind === undefined) {
      // versionsBehind is null both when unlinked and when the linked requirement is missing from sources.
      return item?.requirementId ? (
        <Lozenge appearance="moved">Requirement not found</Lozenge>
      ) : (
        <Lozenge appearance="default">Not linked</Lozenge>
      );
    }
    if (versionsBehind === 0) {
      return <Lozenge appearance="success">0 versions behind (up to date)</Lozenge>;
    }
    return (
      <Lozenge appearance="removed">
        {versionsBehind} {versionsBehind === 1 ? 'version' : 'versions'} behind
      </Lozenge>
    );
  };

  const findingRows = findings.map((f) => {
    const statusVal = f.status || 'open';
    const evidenceLines = formatEvidenceLines(f.evidence);
    return {
      key: f.id,
      cells: [
        {
          key: `${f.id}-sev`,
          content: (
            <Lozenge appearance={severityAppearance(f.severity)}>
              {severityLabel(f.severity)}
            </Lozenge>
          ),
        },
        {
          key: `${f.id}-rule`,
          content: (
            <Stack space="space.025">
              <Text weight="semibold">{f.ruleId}</Text>
              <Text size="small">{f.title}</Text>
            </Stack>
          ),
        },
        {
          key: `${f.id}-ev`,
          content: (
            <Stack space="space.050">
              {evidenceLines.map((line, idx) => (
                <Text key={`${f.id}-ev-${idx}`} size="small">
                  {line}
                </Text>
              ))}
            </Stack>
          ),
        },
        {
          key: `${f.id}-status`,
          content: (
            <Stack space="space.025">
              <Lozenge appearance={findingStatusAppearance(statusVal)}>{statusVal}</Lozenge>
              {f.note ? <Text size="small">Note: {f.note}</Text> : null}
            </Stack>
          ),
        },
      ],
    };
  });

  return (
    <Box xcss={panelStyle}>
      <Stack space="space.200">
        {/* Header */}
        <Inline spread="space-between" alignBlock="center" shouldWrap space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Heading size="small">Drift Ledger</Heading>
            <Lozenge appearance="inprogress">{issueKey}</Lozenge>
            {renderVersionsBehind()}
          </Inline>
          <Button appearance="subtle" isDisabled={loading} onClick={() => loadTrace()}>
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
            <Text>{banner.body}</Text>
          </SectionMessage>
        ) : null}

        {loading ? (
          <Inline space="space.150" alignBlock="center">
            <Spinner size="small" />
            <Text>Tracing linked requirement and findings...</Text>
          </Inline>
        ) : (
          <>
            {/* Linked Requirement Summary */}
            <Box xcss={sectionCardStyle}>
              <Stack space="space.100">
                <Inline spread="space-between" alignBlock="center" shouldWrap>
                  <Heading size="xsmall">Linked requirement</Heading>
                  {renderVersionsBehind()}
                </Inline>

                {requirement ? (
                  <Stack space="space.075">
                    <Inline space="space.100" alignBlock="center" shouldWrap>
                      <Text weight="semibold">{requirement.id}</Text>
                      <Text>{requirement.title}</Text>
                      <Lozenge appearance={requirement.status === 'deprecated' ? 'removed' : 'success'}>
                        {requirement.status}
                      </Lozenge>
                      <Lozenge appearance="default">{packLabel(requirement.pack)}</Lozenge>
                    </Inline>
                    <Text size="small">
                      Current version: v{requirement.version} | Snapshot version:{' '}
                      {snapshotVersion !== null ? `v${snapshotVersion}` : 'none'} | Source: {requirement.source}
                    </Text>
                    {requirement.updatedAt || requirement.updatedBy ? (
                      <Text size="small">
                        Last updated: {formatTimestamp(requirement.updatedAt) || 'unknown'} by{' '}
                        {requirement.updatedBy || 'unknown'}
                      </Text>
                    ) : null}
                  </Stack>
                ) : item?.requirementId ? (
                  <SectionMessage appearance="warning" title="Linked requirement not found in sources">
                    <Text>
                      This issue is linked to {item.requirementId}, but no matching requirement was found in the project&apos;s configured Confluence, Notion, or demo sources.
                    </Text>
                  </SectionMessage>
                ) : (
                  <Text size="small">
                    This work item is not linked to any requirement yet. Use the form below to link one.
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
                  <SectionMessage appearance="success" title="No drift detected">
                    <Text>This issue matches its linked requirement snapshot with no active findings.</Text>
                  </SectionMessage>
                ) : (
                  <DynamicTable head={ISSUE_FINDINGS_HEAD} rows={findingRows} />
                )}
              </Stack>
            </Box>

            {/* Link requirement form */}
            <Box xcss={sectionCardStyle}>
              <Stack space="space.150">
                <Heading size="xsmall">Link requirement</Heading>
                {formError ? (
                  <SectionMessage appearance="error" title="Invalid requirement ID">
                    <Text>{formError}</Text>
                  </SectionMessage>
                ) : null}

                <Form onSubmit={handleOpenLinkConfirm}>
                  <Stack space="space.100">
                    <Text weight="semibold">Requirement ID</Text>
                    <Inline space="space.100" alignBlock="center">
                      <Textfield
                        name="requirementId"
                        value={reqIdInput}
                        placeholder="e.g. REQ-C01"
                        onChange={(e) => {
                          setReqIdInput(e.target.value);
                          if (formError) setFormError(null);
                        }}
                      />
                      <Button type="submit" appearance="primary" isDisabled={linking}>
                        Link requirement
                      </Button>
                    </Inline>
                    <Text size="small">
                      Links {issueKey} to the latest version of the requirement and saves a baseline snapshot on the Jira issue.
                    </Text>
                  </Stack>
                </Form>
              </Stack>
            </Box>
          </>
        )}
      </Stack>

      {/* Link Requirement Confirmation Modal */}
      <ModalTransition>
        {linkModalOpen ? (
          <Modal onClose={handleCloseLinkModal} width="small">
            <ModalHeader>
              <ModalTitle>Confirm requirement link</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {linkModalError ? (
                  <SectionMessage appearance="error" title="Could not link requirement">
                    <Text>{linkModalError}</Text>
                  </SectionMessage>
                ) : null}

                <SectionMessage appearance="warning" title="This action updates the Jira issue">
                  <Text>
                    Linking {issueKey} to {pendingReqId} will write the &quot;drift-ledger.link&quot; issue property with a snapshot of the current requirement fields and acceptance criteria.
                  </Text>
                </SectionMessage>

                <Checkbox
                  name="confirmLinkRequirement"
                  label={`I confirm linking ${issueKey} to ${pendingReqId}.`}
                  isChecked={linkConfirmed}
                  onChange={(e) => setLinkConfirmed(Boolean(e.target.checked))}
                />
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={linking} onClick={handleCloseLinkModal}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                isDisabled={!linkConfirmed || linking}
                onClick={handleConfirmLink}
              >
                {linking ? 'Linking...' : 'Confirm & link'}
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
