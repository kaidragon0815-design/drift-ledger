/**
 * Drift Ledger — Drift Score health gauge & interactive severity KPI cards grid.
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Heading,
  Inline,
  Lozenge,
  Pressable,
  Stack,
  Text,
  Tooltip,
  xcss,
} from '@forge/react';

const cardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const summaryCardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width.selected',
  borderRadius: 'radius.medium',
  padding: 'space.200',
  textAlign: 'left',
});

const summaryCardActiveStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border.selected',
  borderStyle: 'solid',
  borderWidth: 'border.width.selected',
  borderRadius: 'radius.medium',
  padding: 'space.200',
  textAlign: 'left',
});

const scoreTrackStyle = xcss({
  backgroundColor: 'color.background.neutral',
  borderRadius: 'radius.small',
  height: '8px',
  width: '100%',
  overflow: 'hidden',
});

export function KpiSummaryGrid({
  scoreInfo,
  scorePercent,
  trendLine,
  isPreviewMode,
  scoreNextActionHint,
  riskTelemetry = null,
  severityFilter,
  activeSummary,
  severityCountsByStatus,
  onToggleKpiSeverity,
}) {
  return (
    <Stack space="space.150">
      <Box xcss={cardStyle}>
        <Stack space="space.150">
          <Inline spread="space-between" alignBlock="center" shouldWrap space="space.150">
            <Stack space="space.050">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Text size="small" weight="semibold">
                  Drift Score (100 = no open drift)
                </Text>
                <Tooltip content={scoreInfo.formula}>
                  <Lozenge appearance="default">How it is scored</Lozenge>
                </Tooltip>
              </Inline>
              <Inline space="space.150" alignBlock="center" shouldWrap>
                <Heading size="xxlarge">{scoreInfo.displayValue}</Heading>
                <Text size="small" color="color.text.subtle">
                  / 100
                </Text>
                <Lozenge appearance={scoreInfo.appearance}>{scoreInfo.label}</Lozenge>
              </Inline>
            </Stack>

            <Stack space="space.050">
              {trendLine ? (
                <Text size="small" weight="medium">
                  {trendLine}
                </Text>
              ) : isPreviewMode ? (
                <Text size="small" color="color.text.subtle">
                  Computed from in-memory demo preview findings.
                </Text>
              ) : (
                <Text size="small" color="color.text.subtle">
                  Run another scan after changes to track new and resolved drift over time.
                </Text>
              )}
              {scoreNextActionHint ? (
                <Text size="small" color="color.text.subtle">
                  {scoreNextActionHint}
                </Text>
              ) : null}
            </Stack>
          </Inline>
          {scoreInfo.available ? (
            <Box xcss={scoreTrackStyle}>
              <Box
                xcss={xcss({
                  backgroundColor:
                    scorePercent >= 80
                      ? 'color.background.success.bold'
                      : scorePercent >= 50
                        ? 'color.background.warning.bold'
                        : 'color.background.danger.bold',
                  borderRadius: 'radius.small',
                  height: '8px',
                  width: `${scorePercent}%`,
                })}
              />
            </Box>
          ) : null}
          {riskTelemetry ? (
            <Inline spread="space-between" alignBlock="center" shouldWrap space="space.100">
              <Text size="small" weight="medium">
                {`Executive telemetry: ${riskTelemetry.headline}`}
              </Text>
              {riskTelemetry.topExposures && riskTelemetry.topExposures.length > 0 ? (
                <Text size="small" color="color.text.subtle">
                  {`Quantified rework: ${riskTelemetry.topExposures[0]}`}
                </Text>
              ) : null}
            </Inline>
          ) : null}
        </Stack>
      </Box>

      <Inline space="space.200" alignBlock="stretch" grow="fill" shouldWrap>
        <Pressable
          xcss={(severityFilter?.value || 'all') === 'all' ? summaryCardActiveStyle : summaryCardStyle}
          onClick={() => onToggleKpiSeverity(null)}
        >
          <Stack space="space.050" alignInline="start">
            <Inline space="space.075" alignBlock="center">
              <Lozenge appearance="inprogress">ALL FINDINGS</Lozenge>
            </Inline>
            <Heading size="large">{activeSummary.total ?? 0}</Heading>
            <Text size="small" color="color.text.subtle">
              Click to show all
            </Text>
          </Stack>
        </Pressable>

        <Pressable
          xcss={severityFilter?.value === 'high' ? summaryCardActiveStyle : summaryCardStyle}
          onClick={() => onToggleKpiSeverity('high')}
        >
          <Stack space="space.050" alignInline="start">
            <Inline space="space.075" alignBlock="center">
              <Lozenge appearance="removed">HIGH</Lozenge>
            </Inline>
            <Heading size="large">{activeSummary.bySeverity?.high ?? 0}</Heading>
            <Text size="small" color="color.text.subtle">
              {`${severityCountsByStatus.high.open} open · ${severityCountsByStatus.high.ack} acknowledged`}
            </Text>
          </Stack>
        </Pressable>

        <Pressable
          xcss={severityFilter?.value === 'medium' ? summaryCardActiveStyle : summaryCardStyle}
          onClick={() => onToggleKpiSeverity('medium')}
        >
          <Stack space="space.050" alignInline="start">
            <Inline space="space.075" alignBlock="center">
              <Lozenge appearance="moved">MEDIUM</Lozenge>
            </Inline>
            <Heading size="large">{activeSummary.bySeverity?.medium ?? 0}</Heading>
            <Text size="small" color="color.text.subtle">
              {`${severityCountsByStatus.medium.open} open · ${severityCountsByStatus.medium.ack} acknowledged`}
            </Text>
          </Stack>
        </Pressable>

        <Pressable
          xcss={severityFilter?.value === 'low' ? summaryCardActiveStyle : summaryCardStyle}
          onClick={() => onToggleKpiSeverity('low')}
        >
          <Stack space="space.050" alignInline="start">
            <Inline space="space.075" alignBlock="center">
              <Lozenge appearance="default">LOW</Lozenge>
            </Inline>
            <Heading size="large">{activeSummary.bySeverity?.low ?? 0}</Heading>
            <Text size="small" color="color.text.subtle">
              {`${severityCountsByStatus.low.open} open · ${severityCountsByStatus.low.ack} acknowledged`}
            </Text>
          </Stack>
        </Pressable>
      </Inline>
    </Stack>
  );
}
