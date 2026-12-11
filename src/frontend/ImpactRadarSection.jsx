/**
 * Drift Ledger — Requirement Impact Radar table module (UI Kit v12).
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  Inline,
  Link,
  Lozenge,
  Stack,
  Text,
  xcss,
} from '@forge/react';
import {
  evidenceView,
  formatRuleLabel,
  packShortLabel,
  severityAppearance,
  severityLabel,
  severityRank,
} from './helpers.jsx';

const detailBoxStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.150',
});

const IMPACT_RADAR_HEAD = {
  cells: [
    { key: 'severity', content: 'Risk', isSortable: true },
    { key: 'requirement', content: 'Requirement', isSortable: true },
    { key: 'workItems', content: 'Affected Jira work' },
    { key: 'breakdown', content: 'Drift breakdown' },
    { key: 'actions', content: 'Actions' },
  ],
};

export function ImpactRadarSection({
  requirementGroups = [],
  reqTitles = {},
  expandedGroups = {},
  scanning = false,
  onToggleGroup,
  onViewGroupFindings,
  onInspectFinding,
}) {
  const rows = requirementGroups.map((group) => {
    const reqTitle = reqTitles[group.requirementId] || '';
    const isExpanded = Boolean(expandedGroups[group.requirementId]);
    return {
      key: `req-group-${group.requirementId}`,
      cells: [
        {
          key: `${severityRank(group.topSeverity)}-${group.requirementId}`,
          content: (
            <Lozenge appearance={severityAppearance(group.topSeverity)}>
              {severityLabel(group.topSeverity)}
            </Lozenge>
          ),
        },
        {
          key: group.requirementId,
          content: (
            <Stack space="space.050">
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Text weight="semibold">
                  {reqTitle ? `${group.requirementId} — ${reqTitle}` : group.requirementId}
                </Text>
                <Lozenge appearance="default">{packShortLabel(group.pack)}</Lozenge>
              </Inline>
              {group.notionUrl ? (
                <Link href={group.notionUrl} openNewTab>
                  Open in Notion
                </Link>
              ) : null}
            </Stack>
          ),
        },
        {
          key: `${group.requirementId}-items`,
          content: group.workItems.length ? (
            <Stack space="space.075">
              <Inline space="space.050" alignBlock="center" shouldWrap>
                {group.workItems.map((k) => (
                  <Link key={`${group.requirementId}-${k}`} href={`/browse/${k}`} openNewTab>
                    {k}
                  </Link>
                ))}
              </Inline>
              {isExpanded ? (
                <Stack space="space.075">
                  {group.findings.map((f) => {
                    const topEv = evidenceView(f.evidence, { collapsedLines: 1 }).lines[0];
                    return (
                      <Box key={`radar-detail-${f.id}`} xcss={detailBoxStyle}>
                        <Stack space="space.025">
                          <Inline space="space.075" alignBlock="center" shouldWrap>
                            {f.workItemKey ? (
                              <Link href={`/browse/${f.workItemKey}`} openNewTab>
                                {f.workItemKey}
                              </Link>
                            ) : (
                              <Text weight="semibold">{group.requirementId}</Text>
                            )}
                            {f.workItemStatus ? (
                              <Lozenge
                                appearance={
                                  f.workItemStatusCategory === 'done' || /done|closed|resolved|已完成|已結案|已關閉/i.test(f.workItemStatus)
                                    ? 'success'
                                    : 'inprogress'
                                }
                              >
                                {f.workItemStatus}
                              </Lozenge>
                            ) : null}
                            <Lozenge appearance={severityAppearance(f.severity)}>{severityLabel(f.severity)}</Lozenge>
                          </Inline>
                          {f.workItemSummary ? (
                            <Text size="small" weight="medium">
                              {f.workItemSummary}
                            </Text>
                          ) : null}
                          <Text size="small" color="color.text.subtle">
                            {`${f.workItemAssignee ? `Owner: ${f.workItemAssignee} · ` : ''}${topEv || f.title || formatRuleLabel(f.ruleId)}`}
                          </Text>
                        </Stack>
                      </Box>
                    );
                  })}
                </Stack>
              ) : null}
            </Stack>
          ) : (
            <Text size="small" color="color.text.subtle">
              No linked Jira work item
            </Text>
          ),
        },
        {
          key: `${group.requirementId}-counts`,
          content: (
            <Inline space="space.075" alignBlock="center" shouldWrap>
              {group.high > 0 ? <Lozenge appearance="removed">{`${group.high} HIGH`}</Lozenge> : null}
              {group.medium > 0 ? <Lozenge appearance="moved">{`${group.medium} MED`}</Lozenge> : null}
              {group.low > 0 ? <Lozenge appearance="default">{`${group.low} LOW`}</Lozenge> : null}
            </Inline>
          ),
        },
        {
          key: `${group.requirementId}-action`,
          content: (
            <Stack space="space.050">
              {group.workItems.length > 0 ? (
                <Button appearance="subtle" spacing="compact" onClick={() => onToggleGroup(group.requirementId)}>
                  {isExpanded ? 'Collapse details' : 'Expand details'}
                </Button>
              ) : null}
              <ButtonGroup>
                <Button appearance="default" spacing="compact" onClick={() => onViewGroupFindings(group.requirementId)}>
                  {`View ${group.total} finding${group.total === 1 ? '' : 's'}`}
                </Button>
                {group.findings[0] ? (
                  <Button appearance="subtle" spacing="compact" onClick={() => onInspectFinding(group.findings[0])}>
                    Inspect top risk
                  </Button>
                ) : null}
              </ButtonGroup>
            </Stack>
          ),
        },
      ],
    };
  });

  return (
    <DynamicTable
      head={IMPACT_RADAR_HEAD}
      rows={rows}
      rowsPerPage={15}
      isLoading={scanning}
      emptyView={
        <Box padding="space.300">
          <Stack space="space.100" alignInline="center">
            <Text weight="semibold">All requirements are in sync</Text>
            <Text size="small" color="color.text.subtle">
              No requirements currently have drifted work items.
            </Text>
          </Stack>
        </Box>
      }
    />
  );
}
