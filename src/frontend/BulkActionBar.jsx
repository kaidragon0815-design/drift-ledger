/**
 * Drift Ledger — Contextual Bulk Action Bar for multi-finding triage (UI Kit v12).
 * Created 2026-12-06.
 */
import React from 'react';
import { Box, Button, ButtonGroup, Inline, Text, xcss } from '@forge/react';

const bulkBarStyle = xcss({
  backgroundColor: 'color.background.information',
  borderColor: 'color.border.information',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.150',
});

export function BulkActionBar({
  selectedCount = 0,
  orphanCount = 0,
  rebaselineCount = 0,
  canEditIssues = false,
  submitting = false,
  onBulkAck,
  onBulkNoReq,
  onBulkRebaseline,
  onClear,
}) {
  if (!selectedCount) return null;
  return (
    <Box xcss={bulkBarStyle}>
      <Inline spread="space-between" alignBlock="center" shouldWrap space="space.100">
        <Text weight="semibold">{`${selectedCount} finding(s) selected`}</Text>
        <ButtonGroup>
          <Button appearance="primary" spacing="compact" isDisabled={!canEditIssues || submitting} onClick={onBulkAck}>
            Bulk Acknowledge
          </Button>
          {rebaselineCount > 0 && typeof onBulkRebaseline === 'function' ? (
            <Button appearance="default" spacing="compact" isDisabled={!canEditIssues || submitting} onClick={onBulkRebaseline}>
              {`Bulk Re-baseline (${rebaselineCount})`}
            </Button>
          ) : null}
          {orphanCount > 0 ? (
            <Button appearance="default" spacing="compact" isDisabled={!canEditIssues || submitting} onClick={onBulkNoReq}>
              {`Mark ${orphanCount} as no-req`}
            </Button>
          ) : null}
          <Button appearance="subtle" spacing="compact" isDisabled={submitting} onClick={onClear}>
            Clear selection
          </Button>
        </ButtonGroup>
      </Inline>
    </Box>
  );
}
