/**
 * Drift Ledger — Top-of-page Release Risk Spotlight banner (UI Kit v12).
 * Highlights completed/shipping deliverables out of sync with their requirement brief.
 * Created 2026-12-06.
 */
import React, { useState } from 'react';
import { Button, Inline, Lozenge, SectionMessage, Stack, Text } from '@forge/react';
import { estimateReworkExposure, isWorkItemDone, severityRank } from './helpers.jsx';

export function SpotlightBanner({ findings = [], suppressSingleOverlap = false, onInspectTop, onFilterHigh }) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const list = Array.isArray(findings) ? findings : [];
  const doneOrBlocking = list
    .filter(
      (f) =>
        f &&
        (f.status || 'open') === 'open' &&
        (isWorkItemDone(f) || f.severity === 'high' || f.ruleId === 'CAMPAIGN_CREATIVE_STALE' || f.ruleId === 'SUPERSEDED_REVISION'),
    )
    .sort(
      (a, b) =>
        Number(isWorkItemDone(b)) - Number(isWorkItemDone(a)) ||
        severityRank(a.severity) - severityRank(b.severity),
    );

  if (!doneOrBlocking.length) return null;
  if (suppressSingleOverlap && doneOrBlocking.length === 1) return null;

  const doneFindings = doneOrBlocking.filter((f) => isWorkItemDone(f));
  const doneCount = doneFindings.length;
  const doneHighOpenCount = doneFindings.filter((f) => f.severity === 'high').length;
  const topBlockers = doneOrBlocking.slice(0, 3);
  const safeIdx = selectedIdx < topBlockers.length ? selectedIdx : 0;
  const top = topBlockers[safeIdx];
  const topExposure = estimateReworkExposure(top);
  const seenExposure = new Set(topExposure ? [topExposure] : []);
  const extraExposure = [];
  for (const f of topBlockers) {
    const exp = estimateReworkExposure(f);
    if (!exp || seenExposure.has(exp)) continue;
    seenExposure.add(exp);
    extraExposure.push(exp);
    if (extraExposure.length >= 2) break;
  }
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
        {doneHighOpenCount > 0 ? (
          <Text size="small">
            {`${doneHighOpenCount} completed (Done) item(s) still carry open HIGH drift — ensure Workflow Validator "Drift Ledger — Block open high-risk drift" is attached to your Done transition.`}
          </Text>
        ) : null}
        {extraExposure.length > 0 ? (
          <Text size="small">{`Additional exposure: ${extraExposure.join(' · ')}`}</Text>
        ) : null}
        <Inline space="space.075" alignBlock="center" shouldWrap>
          {doneCount > 0 ? <Lozenge appearance="removed">{`${doneCount} Done & stale`}</Lozenge> : null}
          <Lozenge appearance="moved">{`${doneOrBlocking.length} Priority risk(s)`}</Lozenge>
          {topBlockers.length > 1
            ? topBlockers.map((b, idx) => (
                <Button
                  key={b.id || idx}
                  appearance={idx === safeIdx ? 'default' : 'subtle'}
                  spacing="compact"
                  onClick={() => setSelectedIdx(idx)}
                >
                  {`#${idx + 1} ${b.workItemKey || b.requirementId || 'Risk'}`}
                </Button>
              ))
            : null}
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
