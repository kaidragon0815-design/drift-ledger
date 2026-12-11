/**
 * Drift Ledger — Findings search/filter toolbar, bulk action bar, and table section.
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Button,
  DynamicTable,
  Grid,
  Inline,
  Label,
  Lozenge,
  Select,
  Stack,
  Text,
  Textfield,
  xcss,
} from '@forge/react';
import { BulkActionBar } from './BulkActionBar.jsx';
import { truncateText } from './helpers.jsx';

const checklistBoxStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

export function FindingsSection({
  searchQuery,
  setSearchQuery,
  severityFilter,
  setSeverityFilter,
  severityFilterOptions,
  statusFilter,
  setStatusFilter,
  statusFilterOptions,
  packFilter,
  setPackFilter,
  packFilterOptions,
  currentAccountId,
  myItemsOnly,
  setMyItemsOnly,
  hideToDo,
  setHideToDo,
  groupedView,
  setGroupedView,
  isPreviewMode,
  canEditIssues,
  batchAutoLoading,
  onPreviewBatchAutoLink,
  onApplyBatchAutoLink,
  batchAutoPreview,
  setBatchAutoPreview,
  hasActiveFilters,
  onResetAllFilters,
  reqIdFilter,
  setReqIdFilter,
  filteredFindings,
  activeFindings,
  selectedFindingIds,
  setSelectedFindingIds,
  selectedOrphanCount,
  selectedRebaselineCount,
  bulkBusy,
  onBulkAck,
  onBulkNoReq,
  onBulkRebaseline,
  findingsTableHead,
  rows,
  scanning,
}) {
  return (
    <Stack space="space.150">
      <Grid templateColumns="2fr 1fr 1fr 1fr auto" columnGap="space.100" alignItems="end">
        <Stack space="space.050">
          <Label labelFor="findings-search">Search findings</Label>
          <Textfield
            id="findings-search"
            name="findingsSearch"
            value={searchQuery}
            placeholder="Jira key, REQ ID, field, or summary..."
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="severity-filter">Severity</Label>
          <Select
            inputId="severity-filter"
            options={severityFilterOptions}
            value={severityFilter}
            onChange={(opt) => setSeverityFilter(opt || severityFilterOptions[0])}
          />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="status-filter">Status</Label>
          <Select
            inputId="status-filter"
            options={statusFilterOptions}
            value={statusFilter}
            onChange={(opt) => setStatusFilter(opt || statusFilterOptions[0])}
          />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="pack-filter">Check pack</Label>
          <Select
            inputId="pack-filter"
            options={packFilterOptions}
            value={packFilter}
            onChange={(opt) => setPackFilter(opt || packFilterOptions[0])}
          />
        </Stack>
        <Inline space="space.075" alignBlock="center" shouldWrap>
          {currentAccountId ? (
            <Button
              appearance={myItemsOnly ? 'primary' : 'default'}
              onClick={() => setMyItemsOnly((v) => !v)}
            >
              {myItemsOnly ? 'Showing: My items' : 'My items'}
            </Button>
          ) : null}
          <Button
            appearance={hideToDo ? 'primary' : 'default'}
            onClick={() => setHideToDo((v) => !v)}
          >
            {hideToDo ? 'Hiding To Do' : 'Hide To Do'}
          </Button>
          <Button
            appearance="subtle"
            onClick={() => setGroupedView((v) => !v)}
          >
            {groupedView ? 'Grouped by issue' : 'Flat list'}
          </Button>
          {!isPreviewMode && canEditIssues ? (
            <Button
              appearance="default"
              isDisabled={batchAutoLoading}
              onClick={onPreviewBatchAutoLink}
            >
              {batchAutoLoading ? 'Scanning matches...' : 'Auto-link matched'}
            </Button>
          ) : null}
          {hasActiveFilters ? (
            <Button appearance="subtle" onClick={onResetAllFilters}>
              Show all
            </Button>
          ) : null}
        </Inline>
      </Grid>

      {batchAutoPreview ? (
        <Box xcss={checklistBoxStyle}>
          <Stack space="space.075">
            <Inline spread="space-between" alignBlock="center" shouldWrap>
              <Inline space="space.075" alignBlock="center">
                <Text weight="semibold">Auto-link candidate preview</Text>
                <Lozenge appearance={batchAutoPreview.count > 0 ? 'inprogress' : 'default'}>
                  {`${batchAutoPreview.count || 0} match(es)`}
                </Lozenge>
              </Inline>
              <Inline space="space.075">
                {batchAutoPreview.count > 0 ? (
                  <Button appearance="primary" spacing="compact" isDisabled={batchAutoLoading || !canEditIssues} onClick={onApplyBatchAutoLink}>
                    {batchAutoPreview.count > 50 ? 'Link first 50 matches' : `Link all ${batchAutoPreview.count}`}
                  </Button>
                ) : null}
                <Button appearance="subtle" spacing="compact" onClick={() => setBatchAutoPreview(null)}>
                  Dismiss
                </Button>
              </Inline>
            </Inline>
            {Array.isArray(batchAutoPreview.matches) && batchAutoPreview.matches.length > 0 ? (
              <Stack space="space.025">
                {batchAutoPreview.matches.slice(0, 8).map((m) => (
                  <Text key={`toolbar-autolink-${m.issueKey}`} size="small" color="color.text.subtle">
                    {`${m.issueKey} → ${m.requirementId} (${m.matchedBy}) — ${truncateText(m.summary || '', 56)}`}
                  </Text>
                ))}
                {batchAutoPreview.matches.length > 8 ? (
                  <Text size="small" color="color.text.subtle">{`… and ${batchAutoPreview.matches.length - 8} more match(es)`}</Text>
                ) : null}
              </Stack>
            ) : (
              <Text size="small" color="color.text.subtle">No unlinked issues with exact REQ IDs, Notion URLs, or Confluence links found.</Text>
            )}
          </Stack>
        </Box>
      ) : null}

      {reqIdFilter || hasActiveFilters ? (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance="inprogress">{`Filtered scope: ${filteredFindings.length} of ${activeFindings.length}`}</Lozenge>
          <Text size="small" color="color.text.subtle">
            KPIs, Drift Score &amp; Impact Radar reflect this active scope
          </Text>
          {reqIdFilter ? (
            <Inline space="space.050" alignBlock="center">
              <Lozenge appearance="inprogress">{`Requirement: ${reqIdFilter}`}</Lozenge>
              <Button appearance="subtle" spacing="compact" onClick={() => setReqIdFilter('')}>
                Clear requirement
              </Button>
            </Inline>
          ) : null}
        </Inline>
      ) : null}

      <BulkActionBar
        selectedCount={selectedFindingIds.length}
        orphanCount={selectedOrphanCount}
        rebaselineCount={selectedRebaselineCount}
        canEditIssues={!isPreviewMode && canEditIssues}
        submitting={bulkBusy}
        onBulkAck={onBulkAck}
        onBulkNoReq={onBulkNoReq}
        onBulkRebaseline={onBulkRebaseline}
        onClear={() => setSelectedFindingIds([])}
      />

      <DynamicTable
        head={findingsTableHead}
        rows={rows}
        rowsPerPage={15}
        isLoading={scanning}
        emptyView={
          <Box padding="space.300">
            <Stack space="space.100" alignInline="center">
              <Text weight="semibold">
                {hasActiveFilters ? 'No findings match these filters' : 'No drift found'}
              </Text>
              <Text size="small" color="color.text.subtle">
                {hasActiveFilters
                  ? 'Adjust or reset your filters to view all findings.'
                  : 'Every scanned work item matches the current version of its requirement.'}
              </Text>
            </Stack>
          </Box>
        }
      />
    </Stack>
  );
}
