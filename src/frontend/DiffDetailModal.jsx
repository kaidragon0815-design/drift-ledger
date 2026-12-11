/**
 * Drift Ledger — shared Side-by-Side Diff Detail Modal (used by Project Page & Issue Panel).
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Button,
  Grid,
  Heading,
  Inline,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Stack,
  Text,
  xcss,
} from '@forge/react';
import {
  estimateReworkExposure,
  findingStatusAppearance,
  findingStatusLabel,
  formatRuleLabel,
  packShortLabel,
  reworkRiskHint,
  severityAppearance,
  severityLabel,
  structuredEvidenceRows,
} from './helpers.jsx';

const cardBoxStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const diffBoxOldStyle = xcss({
  backgroundColor: 'color.background.danger',
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
});

const diffBoxNewStyle = xcss({
  backgroundColor: 'color.background.success',
  borderColor: 'color.border.success',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
});

const LONG_VALUE_THRESHOLD = 40;

function renderDiffValue(val) {
  const s = String(val ?? '');
  return s.length > LONG_VALUE_THRESHOLD ? (
    <Text weight="medium">{s}</Text>
  ) : (
    <Heading size="small">{s}</Heading>
  );
}

export function DiffDetailModal({ finding, isPreviewMode = false, onClose, onAcknowledge, onCreateFix, onRebaseline }) {
  const risk = finding ? reworkRiskHint(finding.pack, finding.severity) : null;
  const exposure = finding ? estimateReworkExposure(finding) : null;
  const rows = finding ? structuredEvidenceRows(finding.evidence) : [];
  const ackButtonLabel = finding?.status === 'acknowledged' || finding?.note ? 'Edit note' : 'Acknowledge';
  const hasPolarityFlip = rows.some((r) => r.wordDiff && r.wordDiff.polarityFlip);

  return (
    <ModalTransition>
      {finding ? (
        <Modal onClose={onClose} width="large">
          <ModalHeader>
            <ModalTitle>{finding.title || formatRuleLabel(finding.ruleId)}</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Stack space="space.200">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Lozenge appearance={severityAppearance(finding.severity)}>{severityLabel(finding.severity)}</Lozenge>
                <Lozenge appearance={findingStatusAppearance(finding.status || 'open')}>
                  {findingStatusLabel(finding.status || 'open')}
                </Lozenge>
                <Lozenge appearance="default">{packShortLabel(finding.pack)}</Lozenge>
                {finding.watched ? <Lozenge appearance="moved">Watched field</Lozenge> : null}
                {finding.severity === 'high' && finding.status !== 'acknowledged' && finding.status !== 'resolved' ? (
                  <Lozenge appearance="removed">Blocks Ship Gate</Lozenge>
                ) : null}
                <Text size="small" color="color.text.subtle">
                  {`${formatRuleLabel(finding.ruleId)} · ${finding.requirementId || 'Unlinked'}`}
                </Text>
                {finding.workItemKey ? (
                  <Link href={`/browse/${finding.workItemKey}`} openNewTab>
                    {`Open ${finding.workItemKey} in Jira`}
                  </Link>
                ) : null}
                {finding.fixIssueKey ? (
                  <Link href={`/browse/${finding.fixIssueKey}`} openNewTab>
                    {`Fix task ${finding.fixIssueKey}`}
                  </Link>
                ) : null}
              </Inline>

              <Stack space="space.150">
                <Heading size="xsmall">What changed (Built against vs Now required)</Heading>
                {rows.length === 0 ? (
                  <Box xcss={cardBoxStyle}>
                    <Text size="small" color="color.text.subtle">
                      No field-level brief comparison is attached to this finding. Check the requirement link or Jira item status directly.
                    </Text>
                  </Box>
                ) : (
                  rows.map((evRow, idx) => (
                    <Box key={`${finding.id}-diff-${idx}`} xcss={cardBoxStyle}>
                      <Stack space="space.100">
                        <Inline spread="space-between" alignBlock="center" shouldWrap>
                          <Text weight="semibold">{evRow.fieldLabel}</Text>
                          <Inline space="space.100" alignBlock="center" shouldWrap>
                            {evRow.changedAt ? (
                              <Text size="small" color="color.text.subtle">
                                {`Changed ${evRow.changedAt}${evRow.changedBy ? ` by ${evRow.changedBy}` : ''}`}
                              </Text>
                            ) : null}
                            {evRow.link ? (
                              <Link href={evRow.link.url} openNewTab>
                                {evRow.link.label}
                              </Link>
                            ) : null}
                          </Inline>
                        </Inline>
                        <Grid templateColumns="1fr 1fr" columnGap="space.150">
                          <Box xcss={diffBoxOldStyle}>
                            <Stack space="space.050">
                              <Text size="small" color="color.text.subtle" weight="semibold">
                                Built against (stale)
                              </Text>
                              {renderDiffValue(evRow.builtAgainst)}
                            </Stack>
                          </Box>
                          <Box xcss={diffBoxNewStyle}>
                            <Stack space="space.050">
                              <Text size="small" color="color.text.subtle" weight="semibold">
                                Now required (latest brief)
                              </Text>
                              {renderDiffValue(evRow.nowRequired)}
                            </Stack>
                          </Box>
                        </Grid>
                        {evRow.wordDiff ? (
                          <Stack space="space.050">
                            {Array.isArray(evRow.wordDiff.segments) && evRow.wordDiff.segments.length ? (
                              <Inline space="space.050" alignBlock="center" shouldWrap>
                                {evRow.wordDiff.segments.map((seg, sIdx) =>
                                  seg.type === 'removed' ? (
                                    <Lozenge key={sIdx} appearance="removed">{`- ${seg.text}`}</Lozenge>
                                  ) : seg.type === 'added' ? (
                                    <Lozenge key={sIdx} appearance="success">{`+ ${seg.text}`}</Lozenge>
                                  ) : (
                                    <Text key={sIdx} size="small" color="color.text.subtle">
                                      {seg.text}
                                    </Text>
                                  ),
                                )}
                              </Inline>
                            ) : (
                              <Inline space="space.100" alignBlock="center" shouldWrap>
                                {evRow.wordDiff.removed.length ? (
                                  <Lozenge appearance="removed">{`- ${evRow.wordDiff.removed.join(', ')}`}</Lozenge>
                                ) : null}
                                {evRow.wordDiff.added.length ? (
                                  <Lozenge appearance="success">{`+ ${evRow.wordDiff.added.join(', ')}`}</Lozenge>
                                ) : null}
                              </Inline>
                            )}
                          </Stack>
                        ) : null}
                      </Stack>
                    </Box>
                  ))
                )}
              </Stack>

              {hasPolarityFlip ? (
                <SectionMessage appearance="warning" title="Requirement negation / polarity flip detected">
                  <Text size="small">
                    Wording between the prior baseline and current requirement flipped negation keywords (e.g. excluded/included, supported/not supported). Inspect carefully before shipping.
                  </Text>
                </SectionMessage>
              ) : null}

              {risk ? (
                <SectionMessage appearance={risk.appearance} title="Business impact">
                  <Stack space="space.050">
                    <Text>{risk.text}</Text>
                    {exposure ? <Text weight="semibold">{exposure}</Text> : null}
                  </Stack>
                </SectionMessage>
              ) : exposure ? (
                <SectionMessage appearance="information" title="Quantitative impact">
                  <Text>{exposure}</Text>
                </SectionMessage>
              ) : null}

              {finding.workItemSummary || finding.workItemStatus || finding.workItemAssignee ? (
                <Box xcss={cardBoxStyle}>
                  <Stack space="space.075">
                    {finding.workItemSummary ? (
                      <Text weight="semibold">
                        {`${finding.workItemKey ? `${finding.workItemKey}: ` : ''}${finding.workItemSummary}`}
                      </Text>
                    ) : null}
                    <Inline space="space.100" alignBlock="center" shouldWrap>
                      {finding.workItemStatus ? (
                        <Lozenge
                          appearance={
                            finding.workItemStatusCategory === 'done' || /done|closed|resolved|已完成|已結案|已關閉/i.test(finding.workItemStatus)
                              ? 'success'
                              : 'inprogress'
                          }
                        >
                          {finding.workItemStatus}
                        </Lozenge>
                      ) : null}
                      {finding.workItemAssignee ? (
                        <Text size="small" color="color.text.subtle">
                          {`Assignee: ${finding.workItemAssignee}`}
                        </Text>
                      ) : null}
                    </Inline>
                  </Stack>
                </Box>
              ) : null}

              {finding.note ? (
                <SectionMessage appearance="information" title="Acknowledgement note">
                  <Stack space="space.025">
                    <Text>{finding.note}</Text>
                    {finding.expiresAt ? (
                      <Text size="small" color="color.text.subtle">
                        {`Expires: ${String(finding.expiresAt).slice(0, 10)}`}
                      </Text>
                    ) : null}
                  </Stack>
                </SectionMessage>
              ) : null}
            </Stack>
          </ModalBody>
          <ModalFooter>
            <Button appearance="subtle" onClick={onClose}>
              Close
            </Button>
            {!isPreviewMode && onAcknowledge ? (
              <Button
                appearance="subtle"
                onClick={() => {
                  const f = finding;
                  onClose();
                  onAcknowledge(f);
                }}
              >
                {ackButtonLabel}
              </Button>
            ) : null}
            {!isPreviewMode && onCreateFix && !finding.fixIssueKey ? (
              <Button
                appearance="default"
                onClick={() => {
                  const f = finding;
                  onClose();
                  onCreateFix(f);
                }}
              >
                Create fix task
              </Button>
            ) : null}
            {!isPreviewMode && onRebaseline && finding.workItemKey && finding.requirementId ? (
              <Button
                appearance="primary"
                onClick={() => {
                  const f = finding;
                  onClose();
                  onRebaseline(f);
                }}
              >
                Accept &amp; re-baseline
              </Button>
            ) : null}
          </ModalFooter>
        </Modal>
      ) : null}
    </ModalTransition>
  );
}
