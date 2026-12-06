/**
 * Drift Ledger — compact Jira issue context (jira:issueContext, UI Kit) frontend: severity counts and
 * "versions behind" for this issue. One getIssueTrace call; same skeleton as the issue panel.
 * Created 2026-12-06.
 */
import React from 'react';
import ForgeReconciler, { Inline, Lozenge, SectionMessage, Stack, Text, useProductContext } from '@forge/react';
import { TraceSkeleton, useIssueTrace } from './issueTrace.jsx';
import { severityCounts, versionsBehindView } from './helpers.jsx';

function IssueContextApp() {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key || null;
  const { trace, loading, error } = useIssueTrace(issueKey);

  if (!context || (issueKey && loading)) return <TraceSkeleton issueKey={issueKey} compact />;

  if (!issueKey) {
    return (
      <SectionMessage appearance="error" title="Issue context unavailable">
        <Text>Drift Ledger could not determine the current Jira issue.</Text>
      </SectionMessage>
    );
  }

  if (error) {
    return (
      <SectionMessage appearance="error" title="Could not check drift">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }

  const findings = Array.isArray(trace?.findings) ? trace.findings : [];
  const counts = severityCounts(findings);
  const requirementId = trace?.item?.requirementId || null;
  const behind = versionsBehindView(trace?.versionsBehind, requirementId);

  return (
    <Stack space="space.100">
      <Inline space="space.075" alignBlock="center" shouldWrap>
        <Lozenge appearance="removed">{`HIGH ${counts.high}`}</Lozenge>
        <Lozenge appearance="moved">{`MEDIUM ${counts.medium}`}</Lozenge>
        <Lozenge appearance="default">{`LOW ${counts.low}`}</Lozenge>
      </Inline>
      <Inline space="space.075" alignBlock="center" shouldWrap>
        <Lozenge appearance={behind.appearance}>{behind.text}</Lozenge>
        {requirementId ? <Text size="small">{requirementId}</Text> : null}
      </Inline>
      <Text size="small" color="color.text.subtle">
        {counts.total === 0 && requirementId
          ? 'No active drift findings for this issue.'
          : 'For evidence and requirement linking, open the full Drift Ledger panel: View app actions (next to the issue title) → Drift Ledger.'}
      </Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <IssueContextApp />
  </React.StrictMode>,
);
