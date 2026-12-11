/**
 * Drift Ledger — Audit Report Export Modal (Markdown, Slack Digest, CSV, SOC 2 Offline JSON Bundle).
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Button,
  CodeBlock,
  Inline,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import {
  formatAuditCsv,
  formatAuditMarkdown,
  formatSlackDigest,
} from './helpers.jsx';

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
  return (
    <ModalTransition>
      {open ? (
        <Modal onClose={onClose} width="x-large">
          <ModalHeader>
            <ModalTitle>{`Audit report export — ${projectKey || ''}`}</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Stack space="space.150">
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
