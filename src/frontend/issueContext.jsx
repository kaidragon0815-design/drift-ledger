/**
 * Drift Ledger — compact Jira issue context (jira:issueContext, UI Kit) frontend: severity counts and
 * "versions behind" for this issue. One getIssueTrace call; same skeleton as the issue panel.
 * Created 2026-12-06.
 */
import React, { useState } from 'react';
import ForgeReconciler, { Box, Button, Inline, Link, Lozenge, SectionMessage, Stack, Text, useProductContext } from '@forge/react';
import { invoke } from '@forge/bridge';
import { TraceSkeleton, useIssueTrace } from './issueTrace.jsx';
import { displayValue, errorMessage, formatFieldName, notionPageUrl, severityCounts, severityRank, truncateText, versionsBehindView } from './helpers.jsx';

function IssueContextApp() {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key || null;
  const { trace, loading, error, reload } = useIssueTrace(issueKey);
  const [linkingQuick, setLinkingQuick] = useState(false);
  const [quickErr, setQuickErr] = useState(null);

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
  const requirement = trace?.requirement || null;
  const requirementId = trace?.item?.requirementId || null;
  const linkStatus = trace?.linkStatus || (!requirementId ? 'unlinked' : requirement ? 'linked' : 'dangling');
  const versionsBehind = trace?.versionsBehind ?? null;
  const openFindings = findings.filter((f) => (f?.status || 'open') === 'open').sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
  const openFindingsCount = openFindings.length;
  const acknowledgedCount = findings.filter((f) => f?.status === 'acknowledged').length;
  const behind = versionsBehindView(versionsBehind, requirementId, openFindingsCount);
  const notionUrl = notionPageUrl(requirement?.url);
  const isFullySynced = Boolean(requirement?.id) && versionsBehind === 0 && openFindingsCount === 0 && acknowledgedCount === 0;
  const topOpenEv = openFindings[0] && Array.isArray(openFindings[0].evidence)
    ? openFindings[0].evidence.find((e) => e && e.field && (e.actual !== undefined || e.expected !== undefined))
    : null;
  const glanceDiffLine = topOpenEv
    ? `${formatFieldName(topOpenEv.field)}: ${truncateText(displayValue(topOpenEv.actual), 20)} → ${truncateText(displayValue(topOpenEv.expected), 20)}`
    : openFindings[0]?.title
      ? truncateText(openFindings[0].title, 64)
      : null;
  const suggested = trace?.suggestedRequirement || null;
  const canEditIssues = Boolean(trace?.permissions?.editIssues);

  const handleQuickLink = async () => {
    if (!issueKey || !suggested?.id || linkingQuick) return;
    setLinkingQuick(true);
    setQuickErr(null);
    try {
      await invoke('linkRequirement', { issueKey, requirementId: suggested.id });
      await reload({ force: true, silent: true });
    } catch (e) {
      setQuickErr(errorMessage(e, 'Could not link requirement.'));
    } finally {
      setLinkingQuick(false);
    }
  };

  return (
    <Stack space="space.100">
      <Inline space="space.075" alignBlock="center" shouldWrap>
        {linkStatus === 'exempt_no_req' ? (
          <Lozenge appearance="default">No requirement needed</Lozenge>
        ) : linkStatus === 'unlinked' ? (
          <Lozenge appearance="default">Not linked</Lozenge>
        ) : linkStatus === 'dangling' ? (
          <Lozenge appearance="moved">Requirement not found</Lozenge>
        ) : isFullySynced ? (
          <>
            <Lozenge appearance="success">In sync</Lozenge>
            <Text size="small" color="color.text.subtle">
              {`v${requirement.version}`}
            </Text>
          </>
        ) : openFindingsCount === 0 && acknowledgedCount > 0 ? (
          <>
            <Lozenge appearance="inprogress">{`${acknowledgedCount} acknowledged`}</Lozenge>
            {versionsBehind !== 0 ? <Lozenge appearance={behind.appearance}>{behind.text}</Lozenge> : null}
          </>
        ) : (
          <>
            {counts.openHigh > 0 ? <Lozenge appearance="removed">{`HIGH ${counts.openHigh}`}</Lozenge> : null}
            {counts.openMedium > 0 ? <Lozenge appearance="moved">{`MEDIUM ${counts.openMedium}`}</Lozenge> : null}
            {counts.openLow > 0 ? <Lozenge appearance="default">{`LOW ${counts.openLow}`}</Lozenge> : null}
            {acknowledgedCount > 0 ? <Lozenge appearance="inprogress">{`${acknowledgedCount} acknowledged`}</Lozenge> : null}
            {versionsBehind !== 0 ? <Lozenge appearance={behind.appearance}>{behind.text}</Lozenge> : null}
          </>
        )}
      </Inline>
      {requirementId ? (
        <Stack space="space.050">
          <Inline space="space.075" alignBlock="center" shouldWrap>
            <Text size="small" weight="semibold">
              {requirementId}
            </Text>
            {requirement?.title ? (
              <Text size="small" color="color.text.subtle">
                {truncateText(requirement.title, 44)}
              </Text>
            ) : null}
          </Inline>
          {notionUrl ? (
            <Box>
              <Link href={notionUrl} openNewTab>
                Open in Notion
              </Link>
            </Box>
          ) : requirement?.source === 'confluence' ? (
            <Text size="small" color="color.text.subtle">
              Source: Confluence
            </Text>
          ) : null}
        </Stack>
      ) : null}
      {linkStatus === 'unlinked' && suggested ? (
        <Stack space="space.075">
          <Text size="small" weight="medium">
            {`Suggested match: ${suggested.id} — ${truncateText(suggested.title || '', 36)}`}
          </Text>
          {quickErr ? (
            <Text size="small" color="color.text.danger">
              {quickErr}
            </Text>
          ) : null}
          {canEditIssues ? (
            <Box>
              <Button appearance="primary" spacing="compact" isDisabled={linkingQuick} onClick={handleQuickLink}>
                {linkingQuick ? 'Linking...' : `Link ${suggested.id}`}
              </Button>
            </Box>
          ) : null}
        </Stack>
      ) : null}
      {!isFullySynced ? (
        <Stack space="space.025">
          {glanceDiffLine ? (
            <Text size="small" weight="medium">
              {glanceDiffLine}
            </Text>
          ) : null}
          <Text size="small" color="color.text.subtle">
            Open View app actions → Drift Ledger to inspect details or fix drift.
          </Text>
        </Stack>
      ) : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <IssueContextApp />
  </React.StrictMode>,
);
