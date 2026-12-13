/**
 * Drift Ledger — Top-level 3-second side-by-side live contrast card on populated project dashboards.
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Button,
  ButtonGroup,
  Heading,
  Inline,
  Link,
  Lozenge,
  Stack,
  Text,
  xcss,
} from '@forge/react';
import {
  displayValue,
  estimateReworkExposure,
  formatFieldName,
  formatRuleLabel,
  isEvidenceItem,
  isWorkItemDone,
  packShortLabel,
  severityAppearance,
  severityLabel,
  severityRank,
  truncateText,
} from './helpers.jsx';

const stripBoxStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const staleBoxStyle = xcss({
  backgroundColor: 'color.background.danger',
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  flexGrow: 1,
  width: '45%',
  minWidth: '240px',
});

const latestBoxStyle = xcss({
  backgroundColor: 'color.background.success',
  borderColor: 'color.border.success',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  flexGrow: 1,
  width: '45%',
  minWidth: '240px',
});

export function LiveContrastStrip({
  findings = [],
  excludeFindingId = null,
  isPreviewMode = false,
  canEditIssues = false,
  busy = false,
  onInspect,
  onRebaseline,
}) {
  const openFindings = (Array.isArray(findings) ? findings : [])
    .filter((f) => f && (f.status || 'open') === 'open' && Array.isArray(f.evidence) && f.evidence.some(isEvidenceItem))
    .sort(
      (a, b) =>
        Number(isWorkItemDone(b)) - Number(isWorkItemDone(a)) ||
        severityRank(a.severity) - severityRank(b.severity) ||
        Number(Array.isArray(b.evidence) && b.evidence.some((e) => e && e.actual !== undefined && e.expected !== undefined)) -
          Number(Array.isArray(a.evidence) && a.evidence.some((e) => e && e.actual !== undefined && e.expected !== undefined)),
    );

  const distinct = excludeFindingId ? openFindings.filter((f) => f.id !== excludeFindingId) : openFindings;
  const top = distinct[0] || openFindings[0];
  if (!top) return null;

  const ev = top.evidence.find((e) => isEvidenceItem(e) && e.field && (e.actual !== undefined || e.expected !== undefined)) || top.evidence.find(isEvidenceItem);
  if (!ev) return null;

  const fieldLabel = formatFieldName(ev.field);
  const builtAgainst = truncateText(displayValue(ev.actual), 90);
  const nowRequired = truncateText(displayValue(ev.expected), 90);
  const exposure = estimateReworkExposure(top);
  const isDone = isWorkItemDone(top);

  return (
    <Box xcss={stripBoxStyle}>
      <Stack space="space.125">
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.075" alignBlock="center" shouldWrap>
            <Lozenge appearance={severityAppearance(top.severity)}>{severityLabel(top.severity)}</Lozenge>
            <Lozenge appearance="default">{packShortLabel(top.pack)}</Lozenge>
            {isDone ? <Lozenge appearance="removed">Done &amp; out of sync</Lozenge> : null}
            {top.severity === 'high' ? <Lozenge appearance="removed">Ship Gate: Blocked</Lozenge> : null}
            <Text weight="semibold">
              {`${top.workItemKey ? `${top.workItemKey} · ` : ''}${top.requirementId || formatRuleLabel(top.ruleId)} — ${fieldLabel}`}
            </Text>
          </Inline>
          <ButtonGroup>
            {onInspect ? (
              <Button appearance="default" spacing="compact" onClick={() => onInspect(top)}>
                Inspect full diff
              </Button>
            ) : null}
            {!isPreviewMode && canEditIssues && onRebaseline && top.workItemKey && top.requirementId ? (
              <Button appearance="primary" spacing="compact" isDisabled={busy} onClick={() => onRebaseline(top)}>
                Accept &amp; re-baseline
              </Button>
            ) : null}
          </ButtonGroup>
        </Inline>
        <Inline space="space.150" alignBlock="stretch" grow="fill" shouldWrap>
          <Box xcss={staleBoxStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtle" weight="semibold">
                {`Built against (stale ${top.workItemKey || 'work item'})`}
              </Text>
              <Heading size="small">{builtAgainst}</Heading>
            </Stack>
          </Box>
          <Box xcss={latestBoxStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtle" weight="semibold">
                {`Now required (latest ${top.requirementId || 'brief'})`}
              </Text>
              <Heading size="small">{nowRequired}</Heading>
            </Stack>
          </Box>
        </Inline>
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Text size="small" color="color.text.subtle">
            {exposure || top.title || formatRuleLabel(top.ruleId)}
          </Text>
          {top.workItemKey ? (
            <Link href={`/browse/${top.workItemKey}`} openNewTab>
              {`Open ${top.workItemKey} in Jira`}
            </Link>
          ) : null}
        </Inline>
      </Stack>
    </Box>
  );
}
