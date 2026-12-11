/**
 * Drift Ledger — Observed Notion requirement version timeline tab content.
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Button,
  Inline,
  Link,
  Lozenge,
  Spinner,
  Stack,
  Text,
  xcss,
} from '@forge/react';
import {
  displayValue,
  formatAuthor,
  formatFieldName,
  formatTimestamp,
  packShortLabel,
} from './helpers.jsx';

const timelineBoxStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

export function VersionTimelineSection({
  historyLoading,
  historyItems,
  onViewFindingsForReq,
}) {
  return (
    <Stack space="space.150">
      <Text size="small" color="color.text.subtle">
        Tracks observed Notion requirement revisions recorded across scans (v1, v2, …).
      </Text>
      {historyLoading ? (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" />
          <Text size="small">Loading Notion version history...</Text>
        </Inline>
      ) : historyItems.length === 0 ? (
        <Box padding="space.300">
          <Stack space="space.100" alignInline="center">
            <Text weight="semibold">No observed Notion history yet</Text>
            <Text size="small" color="color.text.subtle">
              Connect a Notion database under Settings &amp; Demo and run a scan to start recording requirement versions.
            </Text>
          </Stack>
        </Box>
      ) : (
        <Stack space="space.150">
          {historyItems.map((item) => (
            <Box key={`hist-${item.reqId}`} xcss={timelineBoxStyle}>
              <Stack space="space.100">
                <Inline spread="space-between" alignBlock="center" shouldWrap>
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Text weight="semibold">{`${item.reqId} — ${item.title}`}</Text>
                    <Lozenge appearance="default">{packShortLabel(item.pack)}</Lozenge>
                    <Lozenge appearance={item.currentVersion > 1 ? 'moved' : 'success'}>
                      {`v${item.currentVersion} current`}
                    </Lozenge>
                  </Inline>
                  <Inline space="space.150" alignBlock="center">
                    <Button
                      appearance="subtle"
                      spacing="compact"
                      onClick={() => onViewFindingsForReq(item.reqId)}
                    >
                      View findings
                    </Button>
                    {item.url ? (
                      <Link href={item.url} openNewTab>
                        Open in Notion
                      </Link>
                    ) : null}
                  </Inline>
                </Inline>
                {item.versions.map((ver) => (
                  <Inline key={`${item.reqId}-v${ver.version}`} space="space.100" alignBlock="baseline" shouldWrap>
                    <Lozenge appearance={ver.version === item.currentVersion ? 'inprogress' : 'default'}>
                      {`v${ver.version}`}
                    </Lozenge>
                    <Text size="small" color="color.text.subtle">
                      {formatTimestamp(ver.lastEditedTime || ver.observedAt) || 'Observed'}
                      {formatAuthor(ver.lastEditedBy) ? ` by ${formatAuthor(ver.lastEditedBy)}` : ''}
                    </Text>
                    <Text size="small">
                      {ver.changes && ver.changes.length > 0
                        ? ver.changes.map((c) => `${formatFieldName(c.field)}: ${displayValue(c.from)} → ${displayValue(c.to)}`).join(' · ')
                        : 'Baseline version recorded'}
                    </Text>
                  </Inline>
                ))}
              </Stack>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
