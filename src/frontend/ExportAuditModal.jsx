/**
 * Drift Ledger — Audit Report Export Modal with Executive Summary Strip & SOC 2 Offline Verifier Receipt.
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Button,
  CodeBlock,
  Inline,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  Spinner,
  Stack,
  Text,
  xcss,
} from '@forge/react';
import {
  computeProjectRiskTelemetry,
  formatAuditCsv,
  formatAuditMarkdown,
  formatSlackDigest,
  severityCounts,
} from './helpers.jsx';

const receiptStripStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
});

export function ExportAuditModal({
  open = false,
  projectKey,
  auditFormat = 'markdown',
  onSelectFormat,
  onClose,
  hasActiveFilters = false,
  filteredFindings = [],
  activeFindings = [],
  rawScore = null,
  lastScanAt = null,
  ledgerIntegrity = null,
  auditBundleLoading = false,
  auditBundleText = '',
}) {
  const counts = severityCounts(filteredFindings);
  const telemetry = computeProjectRiskTelemetry(filteredFindings);
  const headShort = ledgerIntegrity?.headHash ? String(ledgerIntegrity.headHash).slice(0, 12) : null;
  const affectedItems = new Set((filteredFindings || []).map((f) => f?.workItemKey).filter(Boolean)).size;
  const affectedReqs = new Set((filteredFindings || []).map((f) => f?.requirementId).filter(Boolean)).size;

  return (
    <ModalTransition>
      {open ? (
        <Modal onClose={onClose} width="x-large">
          <ModalHeader>
            <ModalTitle>{`Audit report export — ${projectKey || ''}`}</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Stack space="space.150">
              {/* Executive Audit Summary & Hash-Chain Receipt Strip */}
              <Box xcss={receiptStripStyle}>
                <Stack space="space.075">
                  <Inline spread="space-between" alignBlock="center" shouldWrap>
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Lozenge appearance={rawScore && rawScore.value >= 80 ? 'success' : rawScore && rawScore.value >= 50 ? 'moved' : 'removed'}>
                        {`Score: ${rawScore && typeof rawScore.value === 'number' ? rawScore.value : '—'}/100`}
                      </Lozenge>
                      <Lozenge appearance="removed">{`${counts.high} HIGH`}</Lozenge>
                      <Lozenge appearance="moved">{`${counts.medium} MED`}</Lozenge>
                      <Lozenge appearance="default">{`${counts.low} LOW`}</Lozenge>
                      <Text size="small" color="color.text.subtle">
                        {`${affectedReqs} brief(s) · ${affectedItems} Jira item(s)`}
                      </Text>
                    </Inline>
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      {ledgerIntegrity?.verified ? (
                        <Lozenge appearance="success">
                          {`Hash-chain verified (${ledgerIntegrity.hashedEntries || 0} entries)`}
                        </Lozenge>
                      ) : ledgerIntegrity?.status === 'unverified_legacy' || ledgerIntegrity?.status === 'partial_legacy' ? (
                        <Lozenge appearance="moved">Legacy unhashed entries</Lozenge>
                      ) : null}
                      {headShort ? <Lozenge appearance="default">{`Head ${headShort}`}</Lozenge> : null}
                    </Inline>
                  </Inline>
                  <Text size="small" color="color.text.subtle">
                    {`${telemetry.headline}${telemetry.topExposures.length ? ` · ${telemetry.topExposures[0]}` : ''}`}
                  </Text>
                </Stack>
              </Box>

              <Inline spread="space-between" alignBlock="center" shouldWrap>
                <Inline space="space.075" alignBlock="center" shouldWrap>
                  <Button
                    appearance={auditFormat === 'markdown' ? 'primary' : 'default'}
                    onClick={() => onSelectFormat('markdown')}
                  >
                    Executive Markdown
                  </Button>
                  <Button
                    appearance={auditFormat === 'slack' ? 'primary' : 'default'}
                    onClick={() => onSelectFormat('slack')}
                  >
                    Slack / Team Digest
                  </Button>
                  <Button
                    appearance={auditFormat === 'csv' ? 'primary' : 'default'}
                    onClick={() => onSelectFormat('csv')}
                  >
                    Spreadsheet (CSV)
                  </Button>
                  <Button
                    appearance={auditFormat === 'json' ? 'primary' : 'default'}
                    onClick={() => onSelectFormat('json')}
                  >
                    SOC 2 JSON Bundle
                  </Button>
                </Inline>
                <Text size="small" color="color.text.subtle">
                  {hasActiveFilters
                    ? `Partial filtered export: ${filteredFindings.length} of ${activeFindings.length} finding(s)`
                    : `Exporting all ${activeFindings.length} finding(s)`}
                </Text>
              </Inline>
              {auditFormat === 'json' ? (
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle">
                    {`Verify independently offline: node scripts/verify-bundle.js <bundle.json>${headShort ? ` --expected-head ${ledgerIntegrity.headHash}` : ''} [--prev-seq <n> --prev-head <hash>] [--prev-size <n> --prev-root <merkleRoot>]`}
                  </Text>
                  {ledgerIntegrity?.status === 'unverified_legacy' || ledgerIntegrity?.status === 'partial_legacy' ? (
                    <Text size="small" color="color.text.subtle">
                      Legacy entries predate hash chaining. Project admins can clear &amp; re-scan in Settings to start a full HMAC + RFC 6962 Merkle chain.
                    </Text>
                  ) : null}
                </Stack>
              ) : null}
              {auditBundleLoading && auditFormat === 'json' ? (
                <Inline space="space.100" alignBlock="center">
                  <Spinner size="small" />
                  <Text size="small">Building verifiable audit bundle...</Text>
                </Inline>
              ) : (
                <CodeBlock
                  language={auditFormat === 'json' ? 'json' : auditFormat === 'markdown' ? 'markdown' : 'text'}
                  text={
                    auditFormat === 'json'
                      ? auditBundleText || '{}'
                      : auditFormat === 'slack'
                        ? formatSlackDigest({ projectKey, findings: filteredFindings, score: rawScore })
                        : auditFormat === 'csv'
                          ? formatAuditCsv(filteredFindings)
                          : formatAuditMarkdown({
                              projectKey,
                              score: rawScore,
                              lastScanAt,
                              findings: filteredFindings,
                              ledgerIntegrity,
                              filtered: hasActiveFilters,
                            })
                  }
                />
              )}
            </Stack>
          </ModalBody>
          <ModalFooter>
            <Button appearance="primary" onClick={onClose}>
              Done
            </Button>
          </ModalFooter>
        </Modal>
      ) : null}
    </ModalTransition>
  );
}
