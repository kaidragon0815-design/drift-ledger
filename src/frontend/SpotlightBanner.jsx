/**
 * Drift Ledger — Top-of-page Release Risk Spotlight banner (UI Kit v12).
 * Highlights completed/shipping deliverables out of sync with their requirement brief.
 * Created 2026-12-06.
 */
import React from 'react';
import { Button, Inline, Lozenge, SectionMessage, Stack, Text } from '@forge/react';
import { estimateReworkExposure, severityRank } from './helpers.jsx';

export function SpotlightBanner({ findings = [], onInspectTop, onFilterHigh }) {
  const list = Array.isArray(findings) ? findings : [];
  const doneOrBlocking = list
    .filter(
      (f) =>
        f &&
        (f.status || 'open') === 'open' &&
        (f.workItemStatusCategory === 'done' || f.severity === 'high' || f.ruleId === 'CAMPAIGN_CREATIVE_STALE' || f.ruleId === 'SUPERSEDED_REVISION'),
    )
    .sort(
      (a, b) =>
        Number(b.workItemStatusCategory === 'done') - Number(a.workItemStatusCategory === 'done') ||
        severityRank(a.severity) - severityRank(b.severity),
    );

  if (!doneOrBlocking.length) return null;

  const doneCount = doneOrBlocking.filter((f) => f.workItemStatusCategory === 'done').length;
  const top = doneOrBlocking[0];
  const topExposure = estimateReworkExposure(top);
  const title =
    doneCount > 0
      ? `Release Risk Spotlight — ${doneCount} completed deliverable(s) out of sync`
      : `Release Risk Spotlight — ${doneOrBlocking.length} high-priority drift item(s) blocking release`;

  return (
    <SectionMessage appearance="error" title={title}>
      <Stack space="space.075">
        <Text weight="semibold">
          {`${top.workItemKey || top.requirementId || 'Top blocker'}: ${top.title}`}
        </Text>
        {topExposure ? (
          <Text size="small">{topExposure}</Text>
        ) : null}
        <Inline space="space.075" alignBlock="center" shouldWrap>
          {doneCount > 0 ? <Lozenge appearance="removed">{`${doneCount} Done & stale`}</Lozenge> : null}
          <Lozenge appearance="moved">{`${doneOrBlocking.length} Priority risk(s)`}</Lozenge>
          {onInspectTop ? (
            <Button appearance="primary" spacing="compact" onClick={() => onInspectTop(top)}>
              Inspect top blocker
            </Button>
          ) : null}
          {onFilterHigh ? (
            <Button appearance="subtle" spacing="compact" onClick={onFilterHigh}>
              Filter high-risk
            </Button>
          ) : null}
        </Inline>
      </Stack>
    </SectionMessage>
  );
}
