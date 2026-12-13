/**
 * Drift Ledger — Findings DynamicTable row builders (flat & work-item grouped views).
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  Inline,
  Link,
  Lozenge,
  Stack,
  Text,
} from '@forge/react';
import {
  estimateReworkExposure,
  findingStatusAppearance,
  findingStatusLabel,
  formatRuleLabel,
  isWorkItemDone,
  packShortLabel,
  severityAppearance,
  severityLabel,
  severityRank,
  toggleExpanded,
} from './helpers.jsx';
import { EvidenceCell } from './issueTrace.jsx';

export function buildFindingRows({
  groupedView,
  filteredFindings,
  workItemGroups,
  selectedFindingIds,
  toggleFindingSelection,
  expandedEvidence,
  toggleEvidence,
  expandedWorkItems,
  setExpandedWorkItems,
  reqTitles,
  focusMode,
  isPreviewMode,
  canEditIssues,
  canCreateIssues,
  bulkBusy,
  setDetailFinding,
  openFixModal,
  openAckModal,
  handleBulkNoReq,
}) {
  const buildFlatRow = (finding) => {
    const statusValue = finding.status || 'open';
    const isChecked = selectedFindingIds.includes(finding.id);
    return {
      key: finding.id,
      cells: [
        {
          key: `sel-${finding.id}`,
          content: (
            <Checkbox
              name={`sel-${finding.id}`}
              label=""
              isChecked={isChecked}
              onChange={() => toggleFindingSelection(finding.id)}
            />
          ),
        },
        {
          // DynamicTable sorts by cell `key`, so sortable cells carry their sort value as key.
          key: `${severityRank(finding.severity)}-${finding.id}`,
          content: (
            <Stack space="space.050">
              <Lozenge appearance={severityAppearance(finding.severity)}>
                {severityLabel(finding.severity)}
              </Lozenge>
              <Lozenge appearance={findingStatusAppearance(statusValue)}>
                {findingStatusLabel(statusValue)}
              </Lozenge>
            </Stack>
          ),
        },
        {
          key: `${finding.ruleId || ''}-${finding.id}`,
          content: (
            <Stack space="space.050">
              <Text weight="medium">{finding.title || formatRuleLabel(finding.ruleId)}</Text>
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Lozenge appearance="default">{packShortLabel(finding.pack)}</Lozenge>
                {!focusMode ? (
                  <Text size="small" color="color.text.subtle">
                    {formatRuleLabel(finding.ruleId)}
                  </Text>
                ) : null}
              </Inline>
              {finding.fixIssueKey ? (
                <Link href={`/browse/${finding.fixIssueKey}`} openNewTab>
                  {`View ${finding.fixIssueKey}`}
                </Link>
              ) : null}
              {finding.note ? (
                <Text size="small" color="color.text.subtle">
                  {`Note: ${finding.note}${finding.expiresAt ? ` (expires ${String(finding.expiresAt).slice(0, 10)})` : ''}`}
                </Text>
              ) : null}
            </Stack>
          ),
        },
        {
          key: `${finding.requirementId || ''}-${finding.workItemKey || ''}-${finding.id}`,
          content: (
            <Stack space="space.050">
              <Text weight="medium">
                {finding.requirementId
                  ? reqTitles[finding.requirementId]
                    ? `${finding.requirementId} — ${reqTitles[finding.requirementId]}`
                    : finding.requirementId
                  : '—'}
              </Text>
              {finding.workItemKey ? (
                <Stack space="space.025">
                  <Inline space="space.075" alignBlock="center" shouldWrap>
                    <Link href={`/browse/${finding.workItemKey}`} openNewTab>
                      {finding.workItemKey}
                    </Link>
                    {finding.workItemStatus ? (
                      <Lozenge appearance={isWorkItemDone(finding) ? 'success' : 'inprogress'}>
                        {finding.workItemStatus}
                      </Lozenge>
                    ) : null}
                  </Inline>
                  {finding.workItemSummary ? (
                    <Text size="small" color="color.text.subtle">
                      {finding.workItemSummary}
                    </Text>
                  ) : null}
                  {finding.workItemAssignee ? (
                    <Text size="small" color="color.text.subtle">
                      {`Owner: ${finding.workItemAssignee}`}
                    </Text>
                  ) : null}
                </Stack>
              ) : (
                <Text size="small" color="color.text.subtle">
                  Unlinked
                </Text>
              )}
            </Stack>
          ),
        },
        {
          key: `${finding.id}-ev`,
          content: (
            <EvidenceCell
              findingId={finding.id}
              evidence={finding.evidence}
              expanded={Boolean(expandedEvidence[finding.id])}
              onToggle={toggleEvidence}
            />
          ),
        },
        {
          key: `${finding.id}-actions`,
          content: (
            <Stack space="space.050">
              <Button appearance="subtle" spacing="compact" onClick={() => setDetailFinding(finding)}>
                Inspect diff
              </Button>
              <ButtonGroup>
                {finding.ruleId === 'ORPHAN_WORK_ITEM' && finding.workItemKey ? (
                  <Button
                    appearance="default"
                    spacing="compact"
                    isDisabled={isPreviewMode || !canEditIssues || bulkBusy}
                    onClick={() => handleBulkNoReq([finding.workItemKey])}
                  >
                    Mark no-req
                  </Button>
                ) : !finding.fixIssueKey ? (
                  <Button
                    appearance="default"
                    spacing="compact"
                    isDisabled={isPreviewMode || !canCreateIssues}
                    onClick={() => openFixModal(finding)}
                  >
                    Create fix
                  </Button>
                ) : null}
                <Button
                  appearance="subtle"
                  spacing="compact"
                  isDisabled={isPreviewMode || !canEditIssues}
                  onClick={() => openAckModal(finding)}
                >
                  {finding.note ? 'Edit note' : 'Acknowledge'}
                </Button>
              </ButtonGroup>
            </Stack>
          ),
        },
      ],
    };
  };

  if (!groupedView) return filteredFindings.map(buildFlatRow);

  return workItemGroups.map((group) => {
    const primary = group.findings[0];
    const groupIds = group.findings.map((f) => f.id);
    const allChecked = groupIds.length > 0 && groupIds.every((id) => selectedFindingIds.includes(id));
    const isExpanded = Boolean(expandedWorkItems[group.groupKey]);
    const exposure = estimateReworkExposure(primary);
    return {
      key: `grp-${group.groupKey}`,
      cells: [
        {
          key: `sel-grp-${group.groupKey}`,
          content: (
            <Checkbox
              name={`sel-grp-${group.groupKey}`}
              label=""
              isChecked={allChecked}
              onChange={() => toggleFindingSelection(groupIds)}
            />
          ),
        },
        {
          key: `${severityRank(group.topSeverity)}-${group.groupKey}`,
          content: (
            <Stack space="space.050">
              <Lozenge appearance={severityAppearance(group.topSeverity)}>{severityLabel(group.topSeverity)}</Lozenge>
              {group.blocksShipGate ? <Lozenge appearance="removed">Blocks release</Lozenge> : null}
            </Stack>
          ),
        },
        {
          key: `title-${group.groupKey}`,
          content: (
            <Stack space="space.075">
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Text weight="semibold">{primary.title || formatRuleLabel(primary.ruleId)}</Text>
                {group.findings.length > 1 ? (
                  <Lozenge appearance="moved">{`+${group.findings.length - 1} more check(s)`}</Lozenge>
                ) : null}
              </Inline>
              {exposure ? (
                <Text size="small" color="color.text.subtle">
                  {exposure}
                </Text>
              ) : null}
              {group.findings.length > 1 ? (
                <Box>
                  <Button
                    appearance="subtle"
                    spacing="compact"
                    onClick={() => setExpandedWorkItems((prev) => toggleExpanded(prev, group.groupKey))}
                  >
                    {isExpanded ? 'Hide checks' : `Show all ${group.findings.length} checks`}
                  </Button>
                </Box>
              ) : null}
              {isExpanded && group.findings.length > 1 ? (
                <Stack space="space.050">
                  {group.findings.map((sub) => (
                    <Inline key={`sub-${sub.id}`} space="space.075" alignBlock="center" shouldWrap>
                      <Checkbox
                        name={`sel-sub-${sub.id}`}
                        label=""
                        isChecked={selectedFindingIds.includes(sub.id)}
                        onChange={() => toggleFindingSelection(sub.id)}
                      />
                      <Lozenge appearance={severityAppearance(sub.severity)}>{severityLabel(sub.severity)}</Lozenge>
                      <Text size="small">{sub.title || formatRuleLabel(sub.ruleId)}</Text>
                      <Button appearance="subtle" spacing="compact" onClick={() => setDetailFinding(sub)}>
                        Diff
                      </Button>
                      {!sub.fixIssueKey && sub.ruleId !== 'ORPHAN_WORK_ITEM' ? (
                        <Button
                          appearance="subtle"
                          spacing="compact"
                          isDisabled={isPreviewMode || !canCreateIssues}
                          onClick={() => openFixModal(sub)}
                        >
                          Create fix
                        </Button>
                      ) : null}
                      <Button
                        appearance="subtle"
                        spacing="compact"
                        isDisabled={isPreviewMode || !canEditIssues}
                        onClick={() => openAckModal(sub)}
                      >
                        {sub.note ? 'Edit note' : 'Ack'}
                      </Button>
                    </Inline>
                  ))}
                </Stack>
              ) : null}
            </Stack>
          ),
        },
        {
          key: `link-${group.groupKey}`,
          content: (
            <Stack space="space.050">
              <Text weight="medium">
                {group.requirementId
                  ? group.requirementTitle || reqTitles[group.requirementId]
                    ? `${group.requirementId} — ${group.requirementTitle || reqTitles[group.requirementId]}`
                    : group.requirementId
                  : '—'}
              </Text>
              {group.workItemKey ? (
                <Inline space="space.075" alignBlock="center" shouldWrap>
                  <Link href={`/browse/${group.workItemKey}`} openNewTab>
                    {group.workItemKey}
                  </Link>
                  {group.workItemStatus ? (
                    <Lozenge appearance={isWorkItemDone(primary) ? 'success' : 'inprogress'}>
                      {group.workItemStatus}
                    </Lozenge>
                  ) : null}
                </Inline>
              ) : null}
              {group.workItemAssignee ? (
                <Text size="small" color="color.text.subtle">
                  {`Owner: ${group.workItemAssignee}`}
                </Text>
              ) : null}
            </Stack>
          ),
        },
        {
          key: `ev-${group.groupKey}`,
          content: (
            <EvidenceCell
              findingId={primary.id}
              evidence={primary.evidence}
              expanded={Boolean(expandedEvidence[primary.id])}
              onToggle={toggleEvidence}
            />
          ),
        },
        {
          key: `act-${group.groupKey}`,
          content: (
            <Stack space="space.050">
              <Button appearance="primary" spacing="compact" onClick={() => setDetailFinding(primary)}>
                Inspect diff
              </Button>
              <ButtonGroup>
                {primary.ruleId === 'ORPHAN_WORK_ITEM' && group.workItemKey ? (
                  <Button
                    appearance="default"
                    spacing="compact"
                    isDisabled={isPreviewMode || !canEditIssues || bulkBusy}
                    onClick={() => handleBulkNoReq([group.workItemKey])}
                  >
                    No req
                  </Button>
                ) : !primary.fixIssueKey ? (
                  <Button
                    appearance="default"
                    spacing="compact"
                    isDisabled={isPreviewMode || !canCreateIssues}
                    onClick={() => openFixModal(primary)}
                  >
                    Create fix
                  </Button>
                ) : null}
                <Button
                  appearance="subtle"
                  spacing="compact"
                  isDisabled={isPreviewMode || !canEditIssues}
                  onClick={() => openAckModal(primary)}
                >
                  {primary.note ? 'Edit note' : 'Ack'}
                </Button>
              </ButtonGroup>
            </Stack>
          ),
        },
      ],
    };
  });
}
