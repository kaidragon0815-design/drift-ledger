/**
 * Drift Ledger — Jira Project Page UI Kit v12 frontend.
 * Created 2026-12-06.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  CodeBlock,
  DatePicker,
  DynamicTable,
  Form,
  Grid,
  Heading,
  HorizontalStackBarChart,
  Icon,
  Inline,
  Label,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  Pressable,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  Tooltip,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import {
  DEMO_PHASE_OPTIONS,
  DEMO_SCENARIO_OPTIONS,
  EVIDENCE_COLUMN_LABEL,
  JIRA_WRITE_CONFIRM_PHRASE,
  PACK_OPTIONS,
  RESET_DEMO_CONFIRM_PHRASE,
  buildPackSeverityChartData,
  computeFallbackScore,
  displayValue,
  errorMessage,
  estimateReworkExposure,
  evidenceView,
  filterFindings,
  findingStatusAppearance,
  findingStatusLabel,
  formatAuditCsv,
  formatAuditMarkdown,
  formatAuthor,
  formatFieldName,
  formatRuleLabel,
  formatSlackDigest,
  formatTimestamp,
  groupFindingsByRequirement,
  groupFindingsByWorkItem,
  packShortLabel,
  parseConfluenceIds,
  parseNotionDatabaseIds,
  parseReqIdPrefixes,
  parseWatchedFields,
  resetResultView,
  scoreView,
  severityAppearance,
  severityLabel,
  severityRank,
  summarizeFindingsForFilter,
  toggleExpanded,
  trendText,
  truncateText,
} from './helpers.jsx';
import { DiffDetailModal } from './DiffDetailModal.jsx';
import { EvidenceCell } from './issueTrace.jsx';
import { SpotlightBanner } from './SpotlightBanner.jsx';
import { BulkActionBar } from './BulkActionBar.jsx';

/** Max loadDemo calls per click while the backend reports partial progress. */
const DEMO_MAX_ROUNDS = 5;

const CHART_SEVERITY_PALETTE = [
  { key: 'High', value: '#DE350B' },
  { key: 'Medium', value: '#FF991F' },
  { key: 'Low', value: '#6B778C' },
];

const SEVERITY_FILTER_OPTIONS = [
  { label: 'All severities', value: 'all' },
  { label: 'High only', value: 'high' },
  { label: 'Medium only', value: 'medium' },
  { label: 'Low only', value: 'low' },
];

const STATUS_FILTER_OPTIONS = [
  { label: 'All statuses', value: 'all' },
  { label: 'Open only', value: 'open' },
  { label: 'Acknowledged only', value: 'acknowledged' },
];

const PACK_FILTER_OPTIONS = [
  { label: 'All checks', value: 'all' },
  ...PACK_OPTIONS.map((p) => ({ label: packShortLabel(p.key), value: p.key })),
  { label: 'Core', value: 'core' },
];

const pageStyle = xcss({
  padding: 'space.300',
});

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

const dangerCardStyle = xcss({
  backgroundColor: 'color.background.danger',
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const heroCardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.300',
});

const checklistBoxStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const FINDINGS_HEAD = {
  cells: [
    { key: 'select', content: 'Select' },
    { key: 'severity', content: 'Severity', isSortable: true },
    { key: 'rule', content: 'What drifted', isSortable: true },
    { key: 'linked', content: 'Req → Work', isSortable: true },
    { key: 'evidence', content: EVIDENCE_COLUMN_LABEL },
    { key: 'actions', content: 'Actions' },
  ],
};

const IMPACT_RADAR_HEAD = {
  cells: [
    { key: 'severity', content: 'Risk', isSortable: true },
    { key: 'requirement', content: 'Requirement', isSortable: true },
    { key: 'workItems', content: 'Affected Jira work' },
    { key: 'breakdown', content: 'Drift breakdown' },
    { key: 'actions', content: 'Actions' },
  ],
};

function ProjectPageApp() {
  const context = useProductContext();
  const projectKey = context?.extension?.project?.key || null;

  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);
  const [warnings, setWarnings] = useState([]);

  const CLEAR_DATA_CONFIRM_PHRASE = `DELETE ${projectKey || 'PROJECT'}`;

  // View modes & bulk selection
  const [focusMode, setFocusMode] = useState(false);
  const [groupedView, setGroupedView] = useState(true);
  const [hideToDo, setHideToDo] = useState(false);
  const [expandedWorkItems, setExpandedWorkItems] = useState({});
  const [selectedFindingIds, setSelectedFindingIds] = useState([]);
  const [bulkAckMode, setBulkAckMode] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [batchAutoPreview, setBatchAutoPreview] = useState(null);
  const [batchAutoLoading, setBatchAutoLoading] = useState(false);
  const [auditBundleText, setAuditBundleText] = useState('');
  const [auditBundleLoading, setAuditBundleLoading] = useState(false);

  // Evidence "Show more" state, keyed by finding id
  const [expandedEvidence, setExpandedEvidence] = useState({});
  const toggleEvidence = (id) => setExpandedEvidence((prev) => toggleExpanded(prev, id));

  // Impact radar expand/collapse drill-down state, keyed by requirementId
  const [expandedGroups, setExpandedGroups] = useState({});
  const toggleRadarGroup = (reqId) => setExpandedGroups((prev) => toggleExpanded(prev, reqId));

  // Collapse demo helpers under Settings once live sources have been scanned
  const [showDemoTools, setShowDemoTools] = useState(false);

  // Finding side-by-side diff detail modal
  const [detailFinding, setDetailFinding] = useState(null);

  // Dry-run demo preview state (when set, displays preview without mutating live ledger)
  const [previewData, setPreviewData] = useState(null);
  const [heroPreviewLoading, setHeroPreviewLoading] = useState(false);

  // Settings form state
  const [confluenceIdsInput, setConfluenceIdsInput] = useState('');
  const [notionDbInput, setNotionDbInput] = useState('');
  const [watchedFieldsInput, setWatchedFieldsInput] = useState('');
  const [reqPrefixesInput, setReqPrefixesInput] = useState('REQ');
  const [syncLabelsEnabled, setSyncLabelsEnabled] = useState(false);
  const [ignoreOrphansEnabled, setIgnoreOrphansEnabled] = useState(false);
  const [autoScanEnabled, setAutoScanEnabled] = useState(false);
  const [autoRebaselineEnabled, setAutoRebaselineEnabled] = useState(false);
  const [checkpointIssueInput, setCheckpointIssueInput] = useState('');
  const [selectedPacks, setSelectedPacks] = useState(PACK_OPTIONS.map((p) => p.key));
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMessage, setConfigMessage] = useState(null);
  const [configError, setConfigError] = useState(null);

  // Requirement version timeline, tabs & filter toolbar state
  const [historyItems, setHistoryItems] = useState([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedTab, setSelectedTab] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [severityFilter, setSeverityFilter] = useState(SEVERITY_FILTER_OPTIONS[0]);
  const [statusFilter, setStatusFilter] = useState(STATUS_FILTER_OPTIONS[1]);
  const [packFilter, setPackFilter] = useState(PACK_FILTER_OPTIONS[0]);
  const [reqIdFilter, setReqIdFilter] = useState('');
  const [myItemsOnly, setMyItemsOnly] = useState(false);
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [auditFormat, setAuditFormat] = useState('markdown');

  // Clear all project data modal (admin)
  const [clearAllOpen, setClearAllOpen] = useState(false);
  const [clearAllConfirm, setClearAllConfirm] = useState('');
  const [clearAllLinks, setClearAllLinks] = useState(true);
  const [clearAllSubmitting, setClearAllSubmitting] = useState(false);
  const [clearAllError, setClearAllError] = useState(null);

  // Load demo modal state
  const [demoModalOpen, setDemoModalOpen] = useState(false);
  const [demoScenario, setDemoScenario] = useState(DEMO_SCENARIO_OPTIONS[0]);
  const [demoPhase, setDemoPhase] = useState(DEMO_PHASE_OPTIONS[1]);
  const [demoDryRun, setDemoDryRun] = useState(true);
  const [demoConfirmText, setDemoConfirmText] = useState('');
  const [demoSubmitting, setDemoSubmitting] = useState(false);
  const [demoModalError, setDemoModalError] = useState(null);
  const [demoProgress, setDemoProgress] = useState(null);

  // Reset demo modal state
  // Notion live demo modal (create Jira work items for the Notion requirements)
  const [notionDemoOpen, setNotionDemoOpen] = useState(false);
  const [notionDemoPlan, setNotionDemoPlan] = useState(null);
  const [notionDemoWarnings, setNotionDemoWarnings] = useState([]);
  const [notionDemoLoading, setNotionDemoLoading] = useState(false);
  const [notionDemoConfirm, setNotionDemoConfirm] = useState('');
  const [notionDemoSubmitting, setNotionDemoSubmitting] = useState(false);
  const [notionDemoError, setNotionDemoError] = useState(null);
  const [notionDemoProgress, setNotionDemoProgress] = useState(null);

  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetError, setResetError] = useState(null);

  // Acknowledge modal state
  const [ackTarget, setAckTarget] = useState(null);
  const [ackNote, setAckNote] = useState('');
  const [ackExpiresAt, setAckExpiresAt] = useState('');
  const [ackSubmitting, setAckSubmitting] = useState(false);
  const [ackError, setAckError] = useState(null);

  // Create fix task modal state
  const [fixTarget, setFixTarget] = useState(null);
  const [fixSubmitting, setFixSubmitting] = useState(false);
  const [fixError, setFixError] = useState(null);

  const syncConfigFields = useCallback((cfg) => {
    if (!cfg) return;
    setConfluenceIdsInput(Array.isArray(cfg.confluencePageIds) ? cfg.confluencePageIds.join(', ') : '');
    setNotionDbInput(
      Array.isArray(cfg.notionDatabaseIds) && cfg.notionDatabaseIds.length
        ? cfg.notionDatabaseIds.join(', ')
        : cfg.notionDatabaseId || '',
    );
    setWatchedFieldsInput(Array.isArray(cfg.watchedFields) ? cfg.watchedFields.join(', ') : '');
    setReqPrefixesInput(
      Array.isArray(cfg.reqIdPrefixes) && cfg.reqIdPrefixes.length ? cfg.reqIdPrefixes.join(', ') : 'REQ',
    );
    setSyncLabelsEnabled(cfg.syncLabels === true);
    setIgnoreOrphansEnabled(cfg.ignoreOrphans === true);
    setAutoScanEnabled(cfg.autoScan === true);
    setAutoRebaselineEnabled(cfg.autoRebaselineOnFixDone === true);
    setCheckpointIssueInput(cfg.auditCheckpointIssueKey || '');
    setSelectedPacks(Array.isArray(cfg.packs) ? cfg.packs : PACK_OPTIONS.map((p) => p.key));
  }, []);

  const loadRequirementHistory = useCallback(async () => {
    if (!projectKey) return;
    setHistoryLoading(true);
    try {
      const res = await invoke('getRequirementHistory', { projectKey });
      setHistoryItems(Array.isArray(res?.items) ? res.items : []);
      setHistoryLoaded(true);
    } catch {
      // Non-blocking: timeline falls back to empty state
    } finally {
      setHistoryLoading(false);
    }
  }, [projectKey]);

  const loadOverview = useCallback(
    async ({ silent = false } = {}) => {
      if (!projectKey) return;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await invoke('getOverview', { projectKey });
        setOverview(res);
        setWarnings(Array.isArray(res?.warnings) ? res.warnings : []);
        syncConfigFields(res?.config);
      } catch (err) {
        setError(errorMessage(err, 'Failed to load Drift Ledger overview.'));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [projectKey, syncConfigFields],
  );

  useEffect(() => {
    if (projectKey) {
      loadOverview();
    }
  }, [projectKey, loadOverview]);

  useEffect(() => {
    if (selectedTab === 2 && projectKey && !historyLoaded && !historyLoading) {
      loadRequirementHistory();
    }
  }, [selectedTab, projectKey, historyLoaded, historyLoading, loadRequirementHistory]);

  const handleRunScan = async () => {
    if (!projectKey || scanning) return;
    setScanning(true);
    setError(null);
    setBanner(null);
    try {
      const res = await invoke('runScan', { projectKey });
      setOverview(res);
      setPreviewData(null);
      setHistoryLoaded(false);
      setSelectedFindingIds([]);
      setWarnings(Array.isArray(res?.warnings) ? res.warnings : []);
      syncConfigFields(res?.config);
      if (selectedTab === 2) loadRequirementHistory();
      setBanner({
        appearance: 'success',
        title: 'Scan completed',
        body: `Drift Ledger found ${res?.summary?.total ?? 0} open or acknowledged drift finding(s) in ${projectKey}.`,
      });
    } catch (err) {
      setError(errorMessage(err, 'Failed to run drift scan.'));
    } finally {
      setScanning(false);
    }
  };

  const openDemoModal = () => {
    setDemoScenario(DEMO_SCENARIO_OPTIONS[0]);
    setDemoPhase(DEMO_PHASE_OPTIONS[1]);
    setDemoDryRun(true);
    setDemoConfirmText('');
    setDemoModalError(null);
    setDemoModalOpen(true);
  };

  const closeDemoModal = () => {
    if (demoSubmitting) return;
    setDemoModalOpen(false);
    setDemoModalError(null);
    setDemoConfirmText('');
  };

  const handleLoadDemo = async () => {
    if (!projectKey || demoSubmitting) return;
    if (!demoDryRun && demoConfirmText.trim().toUpperCase() !== JIRA_WRITE_CONFIRM_PHRASE) {
      setDemoModalError(`Type ${JIRA_WRITE_CONFIRM_PHRASE} to authorize writing demo issues to Jira.`);
      return;
    }
    setDemoSubmitting(true);
    setDemoModalError(null);
    setError(null);
    try {
      const scenarioKey = demoScenario?.value || 'all';
      const phaseNum = Number(demoPhase?.value || 1);
      // A live load is time-boxed per call (Forge 25 s limit): while the backend answers partial:true it has
      // recorded its progress and must be called again; it resumes without creating duplicates.
      let res = null;
      const createdSoFar = [];
      for (let round = 0; round < DEMO_MAX_ROUNDS; round++) {
        res = await invoke('loadDemo', {
          projectKey,
          scenario: scenarioKey,
          phase: phaseNum,
          dryRun: demoDryRun,
          confirm: demoDryRun ? undefined : demoConfirmText.trim().toUpperCase(),
        });
        if (Array.isArray(res?.created)) createdSoFar.push(...res.created);
        if (!res?.partial) break;
        const done = Number(res?.progress?.done) || 0;
        const total = Number(res?.progress?.total) || 0;
        setDemoProgress(`Still loading: ${done} of ${total} demo work items ready. Continuing…`);
      }
      setDemoProgress(null);
      if (res?.partial) {
        throw new Error('The demo is still loading after several rounds. Click Load demo again to continue; nothing is duplicated.');
      }
      if (res && !res.dryRun) res = { ...res, created: createdSoFar };

      if (res?.dryRun) {
        const previewSummary = res?.findingsPreview?.summary || {
          total: 0,
          bySeverity: { high: 0, medium: 0, low: 0 },
          byPack: {},
        };
        const previewFindings = Array.isArray(res?.findingsPreview?.findings) ? res.findingsPreview.findings : [];
        setPreviewData({
          scenario: scenarioKey,
          phase: phaseNum,
          summary: previewSummary,
          findings: previewFindings,
          score: res?.findingsPreview?.score || null,
        });
        setBanner({
          appearance: 'information',
          title: 'Demo preview generated (no Jira writes)',
          body: `Previewing scenario "${scenarioKey}" phase ${phaseNum}: ${previewSummary.total} finding(s) detected in memory.`,
        });
      } else {
        setPreviewData(null);
        const createdCount = Array.isArray(res?.created) ? res.created.length : 0;
        const skippedCount = Array.isArray(res?.skipped) ? res.skipped.length : 0;
        const createdList = createdCount > 0 ? ` Created: ${res.created.join(', ')}.` : '';
        const skippedList = skippedCount > 0 ? ` Reused existing: ${res.skipped.join(', ')}.` : '';
        setBanner(
          res?.noop
            ? {
                appearance: 'information',
                title: `Demo already loaded in ${projectKey} (phase ${phaseNum})`,
                body: 'Nothing changed: this demo step was already applied, so no work items were created and no new scan was recorded.',
              }
            : {
                appearance: 'success',
                title: `Demo loaded into ${projectKey} (phase ${phaseNum})`,
                body: `Scenario "${scenarioKey}" applied and scanned.${createdList}${skippedList}`,
              },
        );
        await loadOverview({ silent: true });
      }
      setDemoModalOpen(false);
      setDemoConfirmText('');
    } catch (err) {
      setDemoProgress(null);
      setDemoModalError(errorMessage(err, 'Failed to load demo scenario.'));
    } finally {
      setDemoSubmitting(false);
    }
  };

  const handleQuickDemoPreview = async () => {
    if (!projectKey || heroPreviewLoading) return;
    setHeroPreviewLoading(true);
    setError(null);
    setBanner(null);
    try {
      const res = await invoke('loadDemo', {
        projectKey,
        scenario: 'all',
        phase: 2,
        dryRun: true,
      });
      const previewSummary = res?.findingsPreview?.summary || {
        total: 0,
        bySeverity: { high: 0, medium: 0, low: 0 },
        byPack: {},
      };
      const previewFindings = Array.isArray(res?.findingsPreview?.findings) ? res.findingsPreview.findings : [];
      setPreviewData({
        scenario: 'all',
        phase: 2,
        summary: previewSummary,
        findings: previewFindings,
        score: res?.findingsPreview?.score || null,
      });
      setBanner({
        appearance: 'information',
        title: 'Demo preview generated (no Jira writes)',
        body: `Previewing all scenarios (phase 2): ${previewSummary.total} finding(s) detected in memory.`,
      });
    } catch (err) {
      setError(errorMessage(err, 'Failed to load demo preview.'));
    } finally {
      setHeroPreviewLoading(false);
    }
  };

  const openNotionDemoModal = async () => {
    if (!projectKey) return;
    setNotionDemoPlan(null);
    setNotionDemoWarnings([]);
    setNotionDemoConfirm('');
    setNotionDemoError(null);
    setNotionDemoProgress(null);
    setNotionDemoOpen(true);
    setNotionDemoLoading(true);
    try {
      // Preview only: reads Notion, writes nothing.
      const res = await invoke('createNotionDemoItems', { projectKey, dryRun: true });
      setNotionDemoPlan(Array.isArray(res?.plan) ? res.plan : []);
      setNotionDemoWarnings(Array.isArray(res?.warnings) ? res.warnings : []);
    } catch (err) {
      setNotionDemoError(errorMessage(err, 'Could not read the Notion requirements.'));
    } finally {
      setNotionDemoLoading(false);
    }
  };

  const closeNotionDemoModal = () => {
    if (notionDemoSubmitting) return;
    setNotionDemoOpen(false);
    setNotionDemoConfirm('');
    setNotionDemoError(null);
    setNotionDemoProgress(null);
  };

  const handleCreateNotionDemo = async () => {
    if (!projectKey || notionDemoSubmitting) return;
    if (notionDemoConfirm.trim().toUpperCase() !== JIRA_WRITE_CONFIRM_PHRASE) {
      setNotionDemoError(`Type ${JIRA_WRITE_CONFIRM_PHRASE} to confirm.`);
      return;
    }
    setNotionDemoSubmitting(true);
    setNotionDemoError(null);
    setError(null);
    try {
      // Time-boxed per call like Load demo: continue while the backend answers partial:true (no duplicates).
      let res = null;
      const createdSoFar = [];
      for (let round = 0; round < DEMO_MAX_ROUNDS; round++) {
        res = await invoke('createNotionDemoItems', { projectKey, dryRun: false, confirm: JIRA_WRITE_CONFIRM_PHRASE });
        if (Array.isArray(res?.created)) createdSoFar.push(...res.created);
        if (!res?.partial) break;
        const done = Number(res?.progress?.done) || 0;
        const total = Number(res?.progress?.total) || 0;
        setNotionDemoProgress(`Creating work items: ${done} of ${total} ready. Continuing…`);
      }
      setNotionDemoProgress(null);
      if (res?.partial) {
        throw new Error('Still creating work items after several rounds. Click the button again to continue; nothing is duplicated.');
      }
      setNotionDemoOpen(false);
      setNotionDemoConfirm('');
      setPreviewData(null);
      if (res?.overview) {
        setOverview(res.overview);
        setWarnings([...(Array.isArray(res.overview.warnings) ? res.overview.warnings : []), ...(Array.isArray(res.warnings) ? res.warnings : [])]);
      }
      setBanner(
        res?.noop && createdSoFar.length === 0
          ? {
              appearance: 'information',
              title: 'Notion demo work items already exist',
              body: `Nothing new was created${Array.isArray(res?.skipped) && res.skipped.length ? ` (existing: ${res.skipped.join(', ')})` : ''}. Now edit a requirement in Notion and click Run scan.`,
            }
          : {
              appearance: 'success',
              title: `Created ${createdSoFar.length} work item(s) for the Notion requirements`,
              body: `${createdSoFar.length ? `Created: ${createdSoFar.join(', ')}. ` : ''}Each one is linked to the Notion requirement as it reads today, and a scan was recorded. Now edit a requirement in Notion (for example the offer price) and click Run scan.`,
            },
      );
      await loadOverview({ silent: true });
    } catch (err) {
      setNotionDemoProgress(null);
      setNotionDemoError(errorMessage(err, 'Could not create the work items.'));
    } finally {
      setNotionDemoSubmitting(false);
    }
  };

  const openResetModal = () => {
    setResetConfirmText('');
    setResetError(null);
    setResetModalOpen(true);
  };

  const closeResetModal = () => {
    if (resetSubmitting) return;
    setResetModalOpen(false);
    setResetConfirmText('');
    setResetError(null);
  };

  const handleResetDemo = async () => {
    if (!projectKey || resetSubmitting) return;
    if (resetConfirmText.trim() !== RESET_DEMO_CONFIRM_PHRASE) {
      setResetError(`Type ${RESET_DEMO_CONFIRM_PHRASE} (in capital letters) to confirm.`);
      return;
    }
    setResetSubmitting(true);
    setResetError(null);
    setError(null);
    try {
      const res = await invoke('resetDemo', {
        projectKey,
        confirm: RESET_DEMO_CONFIRM_PHRASE,
      });
      // ok:false means nothing or only part was reset (no demo, no Delete issues permission, or some issues
      // could not be deleted; then the Drift Ledger history is kept for a retry). Show what happened and reload.
      setResetModalOpen(false);
      setResetConfirmText('');
      setPreviewData(null);
      setExpandedEvidence({});
      setBanner(resetResultView(res, projectKey));
      await loadOverview({ silent: true });
    } catch (err) {
      setResetError(errorMessage(err, 'Failed to reset demo data.'));
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleClearAllProjectData = async () => {
    if (!projectKey || clearAllSubmitting) return;
    if (clearAllConfirm.trim().toUpperCase() !== CLEAR_DATA_CONFIRM_PHRASE) {
      setClearAllError(`Type ${CLEAR_DATA_CONFIRM_PHRASE} to confirm clearing all project data.`);
      return;
    }
    setClearAllSubmitting(true);
    setClearAllError(null);
    try {
      const res = await invoke('clearProjectData', {
        projectKey,
        confirm: CLEAR_DATA_CONFIRM_PHRASE,
        clearLinks: clearAllLinks,
      });
      setClearAllOpen(false);
      setClearAllConfirm('');
      setPreviewData(null);
      setHistoryItems([]);
      const clearedCount = Array.isArray(res?.linksCleared)
        ? res.linksCleared.length
        : Number(res?.linksCleared) || 0;
      const linkSummary = clearedCount > 0
        ? ` Cleared ${clearedCount} issue link propert${clearedCount === 1 ? 'y' : 'ies'}.`
        : '';
      const demoNote = res?.demoWarning ? ` ${res.demoWarning}` : '';
      setBanner({
        appearance: 'information',
        title: `Cleared all Drift Ledger data in ${projectKey}`,
        body: `Findings, observed requirement history, cache, and project source settings have been removed.${linkSummary}${demoNote}`,
      });
      await loadOverview({ silent: true });
    } catch (err) {
      setClearAllError(errorMessage(err, 'Could not clear project data.'));
    } finally {
      setClearAllSubmitting(false);
    }
  };

  const resetAllFilters = () => {
    setSearchQuery('');
    setSeverityFilter(SEVERITY_FILTER_OPTIONS[0]);
    setStatusFilter(STATUS_FILTER_OPTIONS[0]);
    setPackFilter(PACK_FILTER_OPTIONS[0]);
    setReqIdFilter('');
    setMyItemsOnly(false);
    setHideToDo(false);
  };

  const toggleFindingSelection = (ids) => {
    const arr = Array.isArray(ids) ? ids : [ids];
    setSelectedFindingIds((prev) => {
      const set = new Set(prev);
      const allSelected = arr.every((id) => set.has(id));
      for (const id of arr) {
        if (allSelected) set.delete(id);
        else set.add(id);
      }
      return [...set];
    });
  };

  const openBulkAckModal = () => {
    if (!selectedFindingIds.length) return;
    setBulkAckMode(true);
    setAckTarget({ id: 'BULK', severity: 'high', pack: 'core', title: `Bulk acknowledge ${selectedFindingIds.length} selected finding(s)` });
    setAckNote('');
    setAckExpiresAt('');
    setAckError(null);
  };

  const handleRebaselineFromModal = async (finding) => {
    if (!projectKey || !finding?.workItemKey || !finding?.requirementId || bulkBusy) return;
    setBulkBusy(true);
    try {
      await invoke('linkRequirement', {
        issueKey: finding.workItemKey,
        requirementId: finding.requirementId,
        note: `Re-baselined from Diff Modal (${finding.ruleId || 'drift'})`,
      });
      setBanner({
        appearance: 'success',
        title: `Re-baselined ${finding.workItemKey} to ${finding.requirementId}`,
        body: `Updated baseline snapshot and re-evaluated ship gate & findings.`,
        issueKey: finding.workItemKey,
      });
      await loadOverview({ silent: true });
    } catch (err) {
      setError(errorMessage(err, 'Failed to re-baseline snapshot.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const handlePreviewBatchAutoLink = async () => {
    if (!projectKey || batchAutoLoading) return;
    setBatchAutoLoading(true);
    try {
      const res = await invoke('batchAutoLink', { projectKey, dryRun: true });
      setBatchAutoPreview(res || { count: 0, matches: [] });
    } catch (err) {
      setError(errorMessage(err, 'Failed to scan for auto-link candidates.'));
    } finally {
      setBatchAutoLoading(false);
    }
  };

  const handleApplyBatchAutoLink = async () => {
    if (!projectKey || batchAutoLoading) return;
    setBatchAutoLoading(true);
    try {
      const res = await invoke('batchAutoLink', { projectKey, dryRun: false });
      setBatchAutoPreview(null);
      const remNote = res?.remainingCount ? ` ${res.remainingCount} more match(es) remain — click Auto-link matched again to continue.` : '';
      setBanner({
        appearance: 'success',
        title: `Auto-linked ${res?.count || 0} work item(s)`,
        body: `Matched exact requirement IDs / Notion & Confluence URLs and recorded baseline snapshots.${remNote}`,
      });
      await loadOverview({ silent: true });
    } catch (err) {
      setError(errorMessage(err, 'Failed to batch auto-link items.'));
    } finally {
      setBatchAutoLoading(false);
    }
  };

  const handleBulkRebaseline = async () => {
    if (!projectKey || bulkBusy || !selectedFindingIds.length) return;
    setBulkBusy(true);
    try {
      const res = await invoke('bulkRebaselineFindings', { projectKey, findingIds: selectedFindingIds });
      setSelectedFindingIds([]);
      setBanner({
        appearance: 'success',
        title: `Bulk re-baselined ${res?.count || 0} work item(s)`,
        body: `Updated baseline snapshots to latest requirements and refreshed Ship Gate statuses.`,
      });
      await loadOverview({ silent: true });
    } catch (err) {
      setError(errorMessage(err, 'Failed to bulk re-baseline findings.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const toggleKpiSeverity = (sev) => {
    if (!sev) {
      resetAllFilters();
      setSelectedTab(0);
      return;
    }
    const target = SEVERITY_FILTER_OPTIONS.find((o) => o.value === sev) || SEVERITY_FILTER_OPTIONS[0];
    setSeverityFilter((prev) => (prev?.value === sev ? SEVERITY_FILTER_OPTIONS[0] : target));
    setSelectedTab(0);
  };

  const openAckModal = (finding) => {
    setBulkAckMode(false);
    setAckTarget(finding);
    setAckNote(finding.note || '');
    setAckExpiresAt(finding.expiresAt ? String(finding.expiresAt).slice(0, 10) : '');
    setAckError(null);
  };

  const closeAckModal = () => {
    if (ackSubmitting) return;
    setBulkAckMode(false);
    setAckTarget(null);
    setAckNote('');
    setAckExpiresAt('');
    setAckError(null);
  };

  const handleAcknowledge = async () => {
    if (!projectKey || !ackTarget || ackSubmitting) return;
    setAckSubmitting(true);
    setAckError(null);
    try {
      if (bulkAckMode) {
        const res = await invoke('bulkAcknowledgeFindings', {
          projectKey,
          findingIds: selectedFindingIds,
          note: ackNote.trim(),
          ...(ackExpiresAt.trim() ? { expiresAt: ackExpiresAt.trim() } : {}),
        });
        if (!res?.ok) {
          setAckError(res?.error || 'Could not bulk acknowledge findings.');
          return;
        }
        setSelectedFindingIds([]);
        setBulkAckMode(false);
        setAckTarget(null);
        setAckNote('');
        setAckExpiresAt('');
        setBanner({
          appearance: 'success',
          title: `Bulk acknowledged ${res.count || 0} finding(s)`,
          body: 'Updated ledger state and synchronized Ship Gate status.',
        });
        await loadOverview({ silent: true });
        return;
      }
      const res = await invoke('acknowledgeFinding', {
        projectKey,
        findingId: ackTarget.id,
        note: ackNote.trim(),
        ...(ackExpiresAt.trim() ? { expiresAt: ackExpiresAt.trim() } : {}),
      });
      if (!res?.ok) {
        setAckError(res?.error || 'Could not acknowledge finding.');
        return;
      }
      const ackTitle = ackTarget.title || formatRuleLabel(ackTarget.ruleId);
      setAckTarget(null);
      setAckNote('');
      setAckExpiresAt('');
      setBanner({
        appearance: 'success',
        title: 'Finding acknowledged',
        body: `Recorded acknowledgement for "${ackTitle}" in Drift Ledger.`,
      });
      await loadOverview({ silent: true });
    } catch (err) {
      setAckError(errorMessage(err, 'Failed to acknowledge finding.'));
    } finally {
      setAckSubmitting(false);
    }
  };

  const openFixModal = (finding) => {
    setFixTarget(finding);
    setFixError(null);
  };

  const closeFixModal = () => {
    if (fixSubmitting) return;
    setFixTarget(null);
    setFixError(null);
  };

  const handleCreateFixTask = async () => {
    if (!projectKey || !fixTarget || fixSubmitting) return;
    setFixSubmitting(true);
    setFixError(null);
    try {
      const res = await invoke('createFixTask', {
        projectKey,
        findingId: fixTarget.id,
      });
      const createdKey = res?.issueKey || '(unknown key)';
      const targetTitle = fixTarget.title || formatRuleLabel(fixTarget.ruleId);
      const linkWarn = res?.linkWarning ? ` (${res.linkWarning})` : '';
      setFixTarget(null);
      setBanner({
        appearance: res?.linkWarning ? 'warning' : 'success',
        title: `Fix task ${createdKey} created`,
        body: `Created Jira task ${createdKey} for "${targetTitle}" and recorded it in Drift Ledger.${linkWarn}`,
        issueKey: res?.issueKey || null,
      });
      await loadOverview({ silent: true });
    } catch (err) {
      setFixError(errorMessage(err, 'Failed to create Jira fix task.'));
    } finally {
      setFixSubmitting(false);
    }
  };

  const handleTogglePack = (packKey, checked) => {
    setSelectedPacks((prev) => {
      if (checked) return prev.includes(packKey) ? prev : [...prev, packKey];
      return prev.filter((k) => k !== packKey);
    });
  };

  const handleSaveConfig = async () => {
    if (!projectKey || savingConfig) return;
    setSavingConfig(true);
    setConfigError(null);
    setConfigMessage(null);
    try {
      const confluencePageIds = parseConfluenceIds(confluenceIdsInput);
      const notionDatabaseIds = parseNotionDatabaseIds(notionDbInput);
      const notionDatabaseId = notionDatabaseIds[0] || null;
      const reqIdPrefixes = parseReqIdPrefixes(reqPrefixesInput);
      const watchedFields = parseWatchedFields(watchedFieldsInput);
      const cleanCheckpoint = checkpointIssueInput.trim().toUpperCase();
      const res = await invoke('saveConfig', {
        projectKey,
        confluencePageIds,
        notionDatabaseId,
        notionDatabaseIds,
        reqIdPrefixes,
        packs: selectedPacks,
        watchedFields,
        syncLabels: syncLabelsEnabled,
        ignoreOrphans: ignoreOrphansEnabled,
        autoScan: autoScanEnabled,
        autoRebaselineOnFixDone: autoRebaselineEnabled,
        auditCheckpointIssueKey: cleanCheckpoint || null,
      });
      if (res?.config) {
        syncConfigFields(res.config);
        setOverview((prev) => (prev ? { ...prev, config: res.config, configStale: true } : prev));
      }
      setConfigMessage('Settings saved. Run a scan to refresh requirements from the updated sources.');
    } catch (err) {
      setConfigError(errorMessage(err, 'Failed to save settings.'));
    } finally {
      setSavingConfig(false);
    }
  };

  if (!context) {
    return (
      <Box xcss={pageStyle}>
        <Inline space="space.150" alignBlock="center">
          <Spinner size="medium" />
          <Text>Loading Jira project context...</Text>
        </Inline>
      </Box>
    );
  }

  if (!projectKey) {
    return (
      <Box xcss={pageStyle}>
        <SectionMessage appearance="error" title="Project context unavailable">
          <Text>Drift Ledger could not determine the current Jira project key from context.</Text>
        </SectionMessage>
      </Box>
    );
  }

  const isPreviewMode = Boolean(previewData);
  const perms = overview?.permissions || null;
  const canAdminister = perms ? Boolean(perms.administerProject) : false;
  const canEditIssues = perms ? Boolean(perms.editIssues) : false;
  const canCreateIssues = perms ? Boolean(perms.createIssues) : false;
  const reqTitles = (overview && overview.reqTitles) || {};
  const onboarding = {
    demoLoaded: Boolean(overview?.onboarding?.demoLoaded ?? overview?.demoLoaded),
    hasScan: Boolean(overview?.onboarding?.hasScan ?? overview?.lastScanAt),
    sourcesConfigured: Boolean(
      overview?.onboarding?.sourcesConfigured ??
        ((Array.isArray(overview?.config?.confluencePageIds) && overview.config.confluencePageIds.length > 0) ||
          Boolean(overview?.config?.notionDatabaseId)),
    ),
    notionConfigured: Boolean(overview?.onboarding?.notionConfigured),
  };
  const hasProjectData =
    onboarding.demoLoaded ||
    onboarding.hasScan ||
    onboarding.sourcesConfigured ||
    (Array.isArray(overview?.findings) && overview.findings.length > 0);
  const activeFindings = isPreviewMode
    ? previewData.findings
    : Array.isArray(overview?.findings)
      ? overview.findings
      : [];

  // The onboarding hero is only shown for a successfully loaded, never-scanned project (not after a load error).
  const isEmptyState = !loading && Boolean(overview) && !isPreviewMode && activeFindings.length === 0 && !onboarding.hasScan;

  const currentAccountId = context?.accountId || '';
  const hasNarrowingFilters =
    Boolean(searchQuery.trim()) ||
    (severityFilter?.value || 'all') !== 'all' ||
    (packFilter?.value || 'all') !== 'all' ||
    Boolean(reqIdFilter) ||
    myItemsOnly ||
    hideToDo;

  const filteredFindings = filterFindings(activeFindings, {
    query: searchQuery,
    severity: severityFilter?.value || 'all',
    status: statusFilter?.value || 'all',
    pack: packFilter?.value || 'all',
    requirementId: reqIdFilter,
    assigneeAccountId: myItemsOnly && currentAccountId ? currentAccountId : '',
    hideToDo,
  });

  const hasActiveFilters = hasNarrowingFilters || ((statusFilter?.value || 'all') !== 'all' && filteredFindings.length < activeFindings.length);

  // Synchronize KPIs, Drift Score, chart & Impact Radar to active filter scope (including My items / Hide To Do).
  const scopedBaseFindings = hasActiveFilters ? filteredFindings : activeFindings;
  const activeSummary = !hasActiveFilters
    ? isPreviewMode
      ? previewData.summary
      : overview?.summary || summarizeFindingsForFilter(activeFindings)
    : summarizeFindingsForFilter(scopedBaseFindings);

  const rawScore = !hasActiveFilters && !isPreviewMode && overview?.score
    ? overview.score
    : onboarding.hasScan || isPreviewMode || scopedBaseFindings.length > 0
      ? computeFallbackScore(scopedBaseFindings)
      : null;
  const scoreInfo = scoreView(rawScore);
  const trendLine = isPreviewMode ? null : trendText(overview?.trend);

  const chartData = buildPackSeverityChartData(scopedBaseFindings);
  const chartPackCount = new Set(chartData.map((d) => d.pack)).size;
  const requirementGroups = groupFindingsByRequirement(scopedBaseFindings);
  const workItemGroups = groupFindingsByWorkItem(filteredFindings);
  const selectedOrphanCount = activeFindings.filter(
    (f) => selectedFindingIds.includes(f.id) && f.ruleId === 'ORPHAN_WORK_ITEM' && f.workItemKey,
  ).length;
  const selectedRebaselineCount = [
    ...new Set(
      activeFindings
        .filter((f) => selectedFindingIds.includes(f.id) && f.workItemKey && f.requirementId && f.status !== 'resolved')
        .map((f) => f.workItemKey),
    ),
  ].length;
  const visibleFindingIds = filteredFindings.map((f) => f?.id).filter(Boolean);
  const allVisibleSelected = visibleFindingIds.length > 0 && visibleFindingIds.every((id) => selectedFindingIds.includes(id));
  const toggleAllVisibleFindings = () => {
    if (!visibleFindingIds.length) return;
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleFindingIds);
      setSelectedFindingIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedFindingIds((prev) => [...new Set([...prev, ...visibleFindingIds])]);
    }
  };
  const findingsTableHead = {
    cells: [
      {
        key: 'select',
        content: (
          <Checkbox
            name="select-all-visible"
            label=""
            isChecked={allVisibleSelected}
            onChange={toggleAllVisibleFindings}
          />
        ),
      },
      ...FINDINGS_HEAD.cells.slice(1),
    ],
  };

  const handleBulkNoReq = async (explicitKeys = null) => {
    if (!projectKey || bulkBusy) return;
    const keysToMark = explicitKeys || [
      ...new Set(
        activeFindings
          .filter((f) => selectedFindingIds.includes(f.id) && f.ruleId === 'ORPHAN_WORK_ITEM' && f.workItemKey)
          .map((f) => f.workItemKey),
      ),
    ];
    if (!keysToMark.length) return;
    setBulkBusy(true);
    try {
      await invoke('bulkMarkNoReq', { projectKey, issueKeys: keysToMark });
      setSelectedFindingIds([]);
      setBanner({
        appearance: 'success',
        title: `Marked ${keysToMark.length} work item(s) as no-req`,
        body: `Added "no-req" to ${keysToMark.join(', ')} and updated drift tracking.`,
      });
      await loadOverview({ silent: true });
    } catch (err) {
      setError(errorMessage(err, 'Failed to mark items as no-req.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSelectAuditFormat = async (fmt) => {
    setAuditFormat(fmt);
    if (fmt === 'json' && projectKey) {
      setAuditBundleLoading(true);
      try {
        const res = await invoke('getOfflineAuditBundle', { projectKey, filtered: hasActiveFilters });
        setAuditBundleText(JSON.stringify(res, null, 2));
      } catch (err) {
        setAuditBundleText(JSON.stringify({ error: errorMessage(err, 'Could not load audit bundle.') }, null, 2));
      } finally {
        setAuditBundleLoading(false);
      }
    }
  };

  const severityCountsByStatus = scopedBaseFindings.reduce(
    (acc, f) => {
      const sev = f?.severity === 'high' || f?.severity === 'medium' ? f.severity : 'low';
      const isAck = f?.status === 'acknowledged';
      acc[sev][isAck ? 'ack' : 'open'] += 1;
      return acc;
    },
    { high: { open: 0, ack: 0 }, medium: { open: 0, ack: 0 }, low: { open: 0, ack: 0 } },
  );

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
                      <Lozenge appearance={/done|closed|resolved/i.test(finding.workItemStatus) ? 'success' : 'inprogress'}>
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

  const rows = groupedView
    ? workItemGroups.map((group) => {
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
                          <Lozenge appearance={severityAppearance(sub.severity)}>{severityLabel(sub.severity)}</Lozenge>
                          <Text size="small">{sub.title}</Text>
                          <Button appearance="subtle" spacing="compact" onClick={() => setDetailFinding(sub)}>
                            Diff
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
                      ? group.requirementTitle
                        ? `${group.requirementId} — ${group.requirementTitle}`
                        : group.requirementId
                      : '—'}
                  </Text>
                  {group.workItemKey ? (
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Link href={`/browse/${group.workItemKey}`} openNewTab>
                        {group.workItemKey}
                      </Link>
                      {group.workItemStatus ? (
                        <Lozenge appearance={group.workItemStatusCategory === 'done' ? 'success' : 'inprogress'}>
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
      })
    : filteredFindings.map(buildFlatRow);

  const impactRadarRows = requirementGroups.map((group) => {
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
                      <Box key={`radar-detail-${f.id}`} xcss={checklistBoxStyle}>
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
                              <Lozenge appearance={/done|closed|resolved/i.test(f.workItemStatus) ? 'success' : 'inprogress'}>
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
                <Button appearance="subtle" spacing="compact" onClick={() => toggleRadarGroup(group.requirementId)}>
                  {isExpanded ? 'Collapse details' : 'Expand details'}
                </Button>
              ) : null}
              <ButtonGroup>
                <Button
                  appearance="default"
                  spacing="compact"
                  onClick={() => {
                    resetAllFilters();
                    setReqIdFilter(group.requirementId === '(Unlinked work)' ? '' : group.requirementId);
                    setSelectedTab(0);
                  }}
                >
                  {`View ${group.total} finding${group.total === 1 ? '' : 's'}`}
                </Button>
                {group.findings[0] ? (
                  <Button appearance="subtle" spacing="compact" onClick={() => setDetailFinding(group.findings[0])}>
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

  const demoWriteBlocked = !demoDryRun && demoConfirmText.trim().toUpperCase() !== JIRA_WRITE_CONFIRM_PHRASE;
  const resetConfirmBlocked = resetConfirmText.trim().toUpperCase() !== RESET_DEMO_CONFIRM_PHRASE;
  const showNotionDemo = onboarding.notionConfigured && Boolean(overview?.config?.notionDatabaseId) && !isPreviewMode && canAdminister;
  const notionPlanToCreate = (notionDemoPlan || []).filter((p) => p.action === 'create' || p.action === 'repair');
  const notionDemoBlocked = notionDemoConfirm.trim().toUpperCase() !== JIRA_WRITE_CONFIRM_PHRASE || notionDemoLoading || notionPlanToCreate.length === 0;
  const clearAllBlocked = clearAllConfirm.trim().toUpperCase() !== CLEAR_DATA_CONFIRM_PHRASE || clearAllSubmitting;

  const scoreNextActionHint = !scoreInfo.available
    ? ''
    : scoreInfo.label === 'Healthy'
      ? severityCountsByStatus.medium.open > 0
        ? `Healthy — resolve ${severityCountsByStatus.medium.open} open medium finding(s) to reach 100.`
        : severityCountsByStatus.low.open > 0
          ? `Healthy — resolve ${severityCountsByStatus.low.open} open low finding(s) to reach 100.`
          : 'Healthy: no open drift findings.'
      : severityCountsByStatus.high.open > 0
        ? `Resolve ${severityCountsByStatus.high.open} open high-risk finding(s) to lift score above 79.`
        : severityCountsByStatus.medium.open > 0
          ? `Resolve ${severityCountsByStatus.medium.open} open medium finding(s) to reach Healthy (≥ 80).`
          : severityCountsByStatus.low.open > 0
            ? `Resolve ${severityCountsByStatus.low.open} open low finding(s) to lift score to 100.`
            : 'All drift findings resolved.';
  const scorePercent = scoreInfo.available ? Math.max(0, Math.min(100, Number(scoreInfo.value) || 0)) : 0;

  const liveSourcesActive = onboarding.sourcesConfigured && onboarding.hasScan && !onboarding.demoLoaded;
  const renderDemoSection = () => (
    <Box xcss={checklistBoxStyle}>
      <Stack space="space.100">
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading size="small">Demo &amp; Notion simulation</Heading>
            {showNotionDemo ? <Lozenge appearance="inprogress">Notion connected</Lozenge> : null}
          </Inline>
          {liveSourcesActive ? (
            <Button appearance="subtle" spacing="compact" onClick={() => setShowDemoTools((v) => !v)}>
              {showDemoTools ? 'Hide demo tools' : 'Show demo tools'}
            </Button>
          ) : null}
        </Inline>
        {!liveSourcesActive || showDemoTools ? (
          <Stack space="space.100">
            {showNotionDemo ? (
              <Text size="small" color="color.text.subtle">
                Create sample Jira work items linked to your Notion requirements, then edit a brief in Notion and run a scan to test live drift detection.
              </Text>
            ) : (
              <Text size="small" color="color.text.subtle">
                Run a safe in-memory preview or load demo data to test Drift Ledger workflows.
              </Text>
            )}
            <Inline space="space.100" alignBlock="center" shouldWrap>
              {showNotionDemo ? (
                <Button appearance="default" isDisabled={scanning || notionDemoSubmitting} onClick={openNotionDemoModal}>
                  Create work items for Notion requirements
                </Button>
              ) : null}
              {canAdminister ? (
                <Button appearance="default" isDisabled={loading || scanning} onClick={openDemoModal}>
                  Load demo scenarios
                </Button>
              ) : null}
              {onboarding.demoLoaded && canAdminister ? (
                <Button appearance="subtle" isDisabled={loading || scanning} onClick={openResetModal}>
                  Reset demo items
                </Button>
              ) : null}
            </Inline>
          </Stack>
        ) : (
          <Text size="small" color="color.text.subtle">
            Live requirement sources are active in this project. Expand if you want to run simulation exercises.
          </Text>
        )}
      </Stack>
    </Box>
  );

  const renderSettingsAndDemo = () => (
    <Stack space="space.250">
      {!canAdminister ? (
        <SectionMessage appearance="information" title="Project administrator permission required to edit settings">
          <Text>
            You have read access to {projectKey}. Only project administrators can change requirement sources, monitoring settings, or clear project data.
          </Text>
        </SectionMessage>
      ) : null}

      <Box xcss={checklistBoxStyle}>
        <Stack space="space.200">
          <Stack space="space.050">
            <Heading size="small">Project source &amp; monitoring settings</Heading>
            <Text size="small" color="color.text.subtle">
              Choose where requirements for {projectKey} live, which industry checks run, and how Drift Ledger monitors changes.
            </Text>
          </Stack>

          {configError ? (
            <SectionMessage appearance="error" title="Could not save settings">
              <Text>{configError}</Text>
            </SectionMessage>
          ) : null}

          {configMessage ? (
            <SectionMessage appearance="success" title="Settings updated">
              <Text>{configMessage}</Text>
            </SectionMessage>
          ) : null}

          <Form onSubmit={handleSaveConfig}>
            <Stack space="space.200">
              <Stack space="space.050">
                <Label labelFor="settings-confluence-ids">Confluence page URLs or IDs (comma-separated)</Label>
                <Textfield
                  id="settings-confluence-ids"
                  name="confluencePageIds"
                  value={confluenceIdsInput}
                  isDisabled={!canAdminister || savingConfig}
                  placeholder="e.g. 12345678 or https://.../wiki/.../pages/12345678"
                  onChange={(e) => setConfluenceIdsInput(e.target.value)}
                />
                <Text size="small" color="color.text.subtle">
                  Paste full Confluence page URLs or numeric IDs containing a requirements table (up to 20 pages).
                </Text>
              </Stack>

              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Label labelFor="settings-notion-db">Notion database URL(s) or ID(s) (optional, comma-separated)</Label>
                  {onboarding.notionConfigured ? (
                    <Lozenge appearance="success">Notion connected</Lozenge>
                  ) : null}
                </Inline>
                <Textfield
                  id="settings-notion-db"
                  name="notionDatabaseId"
                  value={notionDbInput}
                  isDisabled={!canAdminister || savingConfig}
                  placeholder="e.g. https://www.notion.so/... or 12345678-1234-..."
                  onChange={(e) => setNotionDbInput(e.target.value)}
                />
                <Text size="small" color="color.text.subtle">
                  Paste up to 8 Notion database URLs or 32-character IDs (query params stripped automatically). Jira admins manage the integration token in{' '}
                  <Link href="/jira/settings/apps" openNewTab>
                    Jira settings &gt; Apps &gt; Drift Ledger settings
                  </Link>
                  .
                </Text>
              </Stack>

              <Stack space="space.075">
                <Text weight="semibold">Industry checks</Text>
                {PACK_OPTIONS.map((pack) => (
                  <Checkbox
                    key={pack.key}
                    name={`pack-${pack.key}`}
                    label={pack.label}
                    isChecked={selectedPacks.includes(pack.key)}
                    isDisabled={!canAdminister || savingConfig}
                    onChange={(e) => handleTogglePack(pack.key, Boolean(e.target.checked))}
                  />
                ))}
              </Stack>

              <Stack space="space.050">
                <Label labelFor="settings-watched-fields">Custom high-risk fields (optional, comma or newline-separated)</Label>
                <Textfield
                  id="settings-watched-fields"
                  name="watchedFields"
                  value={watchedFieldsInput}
                  isDisabled={!canAdminister || savingConfig}
                  placeholder="e.g. budgetCap, Steel Grade, approvalLevel"
                  onChange={(e) => setWatchedFieldsInput(e.target.value)}
                />
                <Text size="small" color="color.text.subtle">
                  Multi-word headers such as &quot;Steel Grade&quot; are matched automatically alongside camelCase field keys.
                </Text>
              </Stack>

              <Stack space="space.050">
                <Label labelFor="settings-req-prefixes">Custom requirement ID prefixes (optional)</Label>
                <Textfield
                  id="settings-req-prefixes"
                  name="reqIdPrefixes"
                  value={reqPrefixesInput}
                  isDisabled={!canAdminister || savingConfig}
                  placeholder="e.g. REQ, ECO, CTL, SOW"
                  onChange={(e) => setReqPrefixesInput(e.target.value)}
                />
                <Text size="small" color="color.text.subtle">
                  Recognizes IDs like REQ-001, ECO-12, CTL-05, or SOW-3 across Notion, Confluence, and Jira issue keys.
                </Text>
              </Stack>

              <Stack space="space.050">
                <Text weight="semibold">Automatic background monitoring &amp; workflow enforcement</Text>
                <Checkbox
                  name="autoScan"
                  label="Run hourly scheduled scan and check drift automatically when Jira work items are updated"
                  isChecked={autoScanEnabled}
                  isDisabled={!canAdminister || savingConfig}
                  onChange={(e) => setAutoScanEnabled(Boolean(e.target.checked))}
                />
                <Checkbox
                  name="syncLabels"
                  label="Sync drift-high Jira label automatically during scans for JQL filters and boards"
                  isChecked={syncLabelsEnabled}
                  isDisabled={!canAdminister || savingConfig}
                  onChange={(e) => setSyncLabelsEnabled(Boolean(e.target.checked))}
                />
                <Checkbox
                  name="ignoreOrphans"
                  label="Suppress unlinked routine work-item alerts (only check items linked to a requirement)"
                  isChecked={ignoreOrphansEnabled}
                  isDisabled={!canAdminister || savingConfig}
                  onChange={(e) => setIgnoreOrphansEnabled(Boolean(e.target.checked))}
                />
                <Checkbox
                  name="autoRebaselineOnFixDone"
                  label="Automatically re-baseline linked snapshot when its Drift Ledger fix task is completed (Done)"
                  isChecked={autoRebaselineEnabled}
                  isDisabled={!canAdminister || savingConfig}
                  onChange={(e) => setAutoRebaselineEnabled(Boolean(e.target.checked))}
                />
              </Stack>

              <Stack space="space.050">
                <Label labelFor="settings-checkpoint-issue">Audit checkpoint Jira issue key (optional external anchor)</Label>
                <Textfield
                  id="settings-checkpoint-issue"
                  name="auditCheckpointIssueKey"
                  value={checkpointIssueInput}
                  isDisabled={!canAdminister || savingConfig}
                  placeholder="e.g. COMP-1"
                  onChange={(e) => setCheckpointIssueInput(e.target.value)}
                />
                <Text size="small" color="color.text.subtle">
                  When set, Drift Ledger posts immutable hash-chain checkpoints as Jira comments on this issue after ledger changes.
                </Text>
              </Stack>

              <Box xcss={checklistBoxStyle}>
                <Stack space="space.075">
                  <Inline spread="space-between" alignBlock="center" shouldWrap>
                    <Text weight="semibold">Batch auto-link existing Jira items</Text>
                    <Button
                      appearance="default"
                      spacing="compact"
                      isDisabled={!canEditIssues || batchAutoLoading}
                      onClick={handlePreviewBatchAutoLink}
                    >
                      {batchAutoLoading ? 'Checking...' : 'Preview auto-link matches'}
                    </Button>
                  </Inline>
                  <Text size="small" color="color.text.subtle">
                    Finds unlinked Jira issues mentioning exact REQ IDs, Notion links, or Confluence page URLs and links them in one batch.
                  </Text>
                  {batchAutoPreview ? (
                    <Stack space="space.075">
                      <Inline space="space.100" alignBlock="center" shouldWrap>
                        <Lozenge appearance={batchAutoPreview.count > 0 ? 'inprogress' : 'default'}>
                          {`${batchAutoPreview.count || 0} exact match(es) ready`}
                        </Lozenge>
                        {batchAutoPreview.count > 0 ? (
                          <Button appearance="primary" spacing="compact" isDisabled={batchAutoLoading || !canEditIssues} onClick={handleApplyBatchAutoLink}>
                            {batchAutoPreview.count > 50 ? 'Link first 50 matches' : `Link all ${batchAutoPreview.count}`}
                          </Button>
                        ) : null}
                      </Inline>
                      {Array.isArray(batchAutoPreview.matches) && batchAutoPreview.matches.length > 0 ? (
                        <Stack space="space.025">
                          {batchAutoPreview.matches.slice(0, 8).map((m) => (
                            <Text key={`autolink-${m.issueKey}`} size="small" color="color.text.subtle">
                              {`${m.issueKey} → ${m.requirementId} (${m.matchedBy}) — ${truncateText(m.summary || '', 48)}`}
                            </Text>
                          ))}
                          {batchAutoPreview.matches.length > 8 ? (
                            <Text size="small" color="color.text.subtle">{`… and ${batchAutoPreview.matches.length - 8} more match(es)`}</Text>
                          ) : null}
                        </Stack>
                      ) : null}
                    </Stack>
                  ) : null}
                </Stack>
              </Box>

              <Box xcss={checklistBoxStyle}>
                <Stack space="space.050">
                  <Text weight="semibold">Workflow Ship Gate &amp; Jira Automation ready</Text>
                  <Text size="small" color="color.text.subtle">
                    Drift Ledger pre-registers two Jira workflow validators in Project settings &gt; Workflows: &quot;Drift Ledger — Block open high-risk drift&quot; and &quot;Drift Ledger — Strict compliance gate&quot;. Add either validator to your Done/Release transition. Jira Automation rules can also inspect issue.properties[&apos;drift-ledger.status&apos;].
                  </Text>
                </Stack>
              </Box>

              <Inline space="space.100" alignBlock="center">
                <Button type="submit" appearance="primary" isDisabled={!canAdminister || savingConfig}>
                  {savingConfig ? 'Saving...' : 'Save settings'}
                </Button>
                {savingConfig ? <Spinner size="small" /> : null}
              </Inline>
            </Stack>
          </Form>
        </Stack>
      </Box>

      {renderDemoSection()}

      {canAdminister && hasProjectData ? (
        <Box xcss={dangerCardStyle}>
          <Stack space="space.100">
            <Heading size="small">Danger zone — Clear Drift Ledger data</Heading>
            <Text size="small" color="color.text.subtle">
              Permanently remove this project&apos;s stored findings ledger, observed Notion version history, requirement cache, and source settings. Jira issues are not deleted.
            </Text>
            <Inline space="space.100" alignBlock="center">
              <Button
                appearance="danger"
                isDisabled={loading || scanning}
                onClick={() => {
                  setClearAllConfirm('');
                  setClearAllLinks(true);
                  setClearAllError(null);
                  setClearAllOpen(true);
                }}
              >
                Clear all project data
              </Button>
            </Inline>
          </Stack>
        </Box>
      ) : null}
    </Stack>
  );

  return (
    <Box xcss={pageStyle}>
      <Stack space="space.300">
        {/* Header & primary actions */}
        <Inline spread="space-between" alignBlock="center" shouldWrap space="space.200">
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Heading size="large">Drift Overview</Heading>
              <Lozenge appearance="inprogress">{projectKey}</Lozenge>
              {!focusMode && overview?.ledgerIntegrity?.verified ? (
                <Lozenge appearance="success">Hash chain verified</Lozenge>
              ) : null}
              {!focusMode && overview?.ledgerIntegrity?.status === 'partial_legacy' ? (
                <Lozenge appearance="moved">Partial legacy chain</Lozenge>
              ) : null}
              {onboarding.demoLoaded ? <Lozenge appearance="new">Demo loaded</Lozenge> : null}
              {isPreviewMode ? <Lozenge appearance="moved">Preview mode</Lozenge> : null}
            </Inline>
            <Text size="small" color="color.text.subtle">
              {overview?.lastScanAt
                ? `Last scan: ${formatTimestamp(overview.lastScanAt)}`
                : 'No scan yet. Connect a requirement source or try the demo to see Drift Ledger in action.'}
            </Text>
          </Stack>
          <ButtonGroup>
            <Button
              appearance={focusMode ? 'primary' : 'default'}
              onClick={() => setFocusMode((v) => !v)}
            >
              {focusMode ? 'Focus mode' : 'Audit view'}
            </Button>
            <Button
              appearance="primary"
              isDisabled={scanning || loading || !canEditIssues}
              onClick={handleRunScan}
            >
              {scanning ? 'Scanning...' : 'Run scan'}
            </Button>
            {canAdminister && !liveSourcesActive ? (
              <Button appearance="default" isDisabled={loading || scanning} onClick={openDemoModal}>
                Load demo
              </Button>
            ) : null}
            <Button
              appearance="subtle"
              isDisabled={loading || scanning}
              onClick={() => {
                setPreviewData(null);
                setBanner(null);
                loadOverview();
              }}
            >
              Refresh
            </Button>
          </ButtonGroup>
        </Inline>

        {/* Feedback banners */}
        {error ? (
          <SectionMessage appearance="error" title="Error">
            <Text>{error}</Text>
          </SectionMessage>
        ) : null}

        {banner ? (
          <SectionMessage appearance={banner.appearance} title={banner.title}>
            <Stack space="space.050">
              <Text>{banner.body}</Text>
              {banner.issueKey ? (
                <Box>
                  <Link href={`/browse/${banner.issueKey}`} openNewTab>
                    {`Open ${banner.issueKey} in Jira`}
                  </Link>
                </Box>
              ) : null}
            </Stack>
          </SectionMessage>
        ) : null}

        {!isPreviewMode && overview?.scanStatus?.ok === false ? (
          <SectionMessage appearance="warning" title="Latest background scan reported a warning">
            <Stack space="space.075">
              <Text>
                {overview.scanStatus.error || 'A scheduled or event-driven scan could not complete.'}
              </Text>
              <Box>
                <Button appearance="default" spacing="compact" isDisabled={scanning} onClick={handleRunScan}>
                  Run manual scan now
                </Button>
              </Box>
            </Stack>
          </SectionMessage>
        ) : null}

        {!isPreviewMode && overview?.configStale ? (
          <SectionMessage appearance="warning" title="Settings updated since last scan">
            <Inline space="space.150" alignBlock="center" shouldWrap>
              <Text>Source or monitoring settings changed after the last scan. Run a scan to refresh results.</Text>
              <Button appearance="default" spacing="compact" isDisabled={scanning} onClick={handleRunScan}>
                {scanning ? 'Scanning...' : 'Run scan now'}
              </Button>
            </Inline>
          </SectionMessage>
        ) : null}

        {warnings.length > 0 ? (
          <SectionMessage appearance="warning" title="Source warnings">
            <Stack space="space.050">
              {warnings.map((w, idx) => (
                <Text key={`warn-${idx}`}>{w}</Text>
              ))}
            </Stack>
          </SectionMessage>
        ) : null}

        {isPreviewMode ? (
          <SectionMessage appearance="information" title="Viewing in-memory demo preview">
            <Stack space="space.100">
              <Text>
                Nothing was written to Jira or Drift Ledger. Acknowledge and Create fix task are turned off in the preview.
              </Text>
              <Box>
                <Button appearance="default" onClick={() => setPreviewData(null)}>
                  Back to this project's findings
                </Button>
              </Box>
            </Stack>
          </SectionMessage>
        ) : null}

        {/* Loading indicator */}
        {loading ? (
          <Box xcss={cardStyle}>
            <Inline space="space.150" alignBlock="center">
              <Spinner size="medium" />
              <Text>Loading drift findings...</Text>
            </Inline>
          </Box>
        ) : (
          <>
            {/* Empty-state hero when there are no findings and no scan */}
            {isEmptyState ? (
              <Stack space="space.250">
                <Box xcss={heroCardStyle}>
                  <Stack space="space.250">
                    <Stack space="space.100">
                      <Heading size="xlarge">See where work drifted from the brief</Heading>
                      <Text>
                        Briefs, specs and approved terms change after work starts. Drift Ledger compares each Jira work
                        item with the requirement it was built against (in Confluence or Notion) and shows what changed,
                        who changed it and when, before it reaches launch.
                      </Text>
                      <Inline space="space.150" alignBlock="center" shouldWrap>
                        <Button
                          appearance="primary"
                          isDisabled={heroPreviewLoading || scanning}
                          onClick={handleQuickDemoPreview}
                        >
                          {heroPreviewLoading ? 'Loading demo preview...' : 'Load demo (preview)'}
                        </Button>
                        <Button appearance="subtle" isDisabled={heroPreviewLoading || scanning} onClick={openDemoModal}>
                          Demo options
                        </Button>
                        {heroPreviewLoading ? <Spinner size="small" /> : null}
                      </Inline>
                    </Stack>

                    {/* 3-step onboarding checklist */}
                    <Box xcss={checklistBoxStyle}>
                      <Stack space="space.150">
                        <Text weight="semibold">Get started with Drift Ledger</Text>

                        <Inline space="space.100" alignBlock="start">
                          <Icon glyph="status-success" color="color.icon.success" size="small" label="Completed" />
                          <Stack space="space.025">
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              <Text weight="semibold">1. Add Drift Ledger to the project navigation</Text>
                              <Lozenge appearance="success">Ready</Lozenge>
                            </Inline>
                            <Text size="small" color="color.text.subtle">
                              Drift Ledger is enabled in this Jira project&apos;s navigation sidebar for your team.
                            </Text>
                          </Stack>
                        </Inline>

                        <Inline space="space.100" alignBlock="start">
                          <Icon
                            glyph={onboarding.sourcesConfigured ? 'status-success' : 'check-circle-unchecked'}
                            color={onboarding.sourcesConfigured ? 'color.icon.success' : 'color.icon.subtle'}
                            size="small"
                            label={onboarding.sourcesConfigured ? 'Completed' : 'Pending'}
                          />
                          <Stack space="space.025">
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              <Text weight="semibold">2. Connect a source</Text>
                              <Lozenge appearance={onboarding.sourcesConfigured ? 'success' : 'default'}>
                                {onboarding.sourcesConfigured ? 'Done' : 'To do'}
                              </Lozenge>
                              {onboarding.notionConfigured ? (
                                <Lozenge appearance="success">Notion token configured</Lozenge>
                              ) : null}
                            </Inline>
                            <Text size="small" color="color.text.subtle">
                              Add Confluence page IDs or a Notion database ID under Settings below. To use Notion, a Jira
                              admin first saves the Notion connection in{' '}
                              <Link href="/jira/settings/apps" openNewTab>
                                Jira settings &gt; Apps &gt; Drift Ledger settings
                              </Link>
                              .
                            </Text>
                          </Stack>
                        </Inline>

                        <Inline space="space.100" alignBlock="start">
                          <Icon
                            glyph={onboarding.hasScan ? 'status-success' : 'check-circle-unchecked'}
                            color={onboarding.hasScan ? 'color.icon.success' : 'color.icon.subtle'}
                            size="small"
                            label={onboarding.hasScan ? 'Completed' : 'Pending'}
                          />
                          <Stack space="space.025">
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              <Text weight="semibold">3. Run scan</Text>
                              <Lozenge appearance={onboarding.hasScan ? 'success' : 'default'}>
                                {onboarding.hasScan ? 'Done' : 'To do'}
                              </Lozenge>
                            </Inline>
                            <Text size="small" color="color.text.subtle">
                              Click Run scan above. Drift Ledger checks every work item against its requirement and records
                              your first Drift Score.
                            </Text>
                          </Stack>
                        </Inline>
                      </Stack>
                    </Box>
                  </Stack>
                </Box>
                {overview ? <Box xcss={cardStyle}>{renderSettingsAndDemo()}</Box> : null}
              </Stack>
            ) : (
              <>
                {/* Top Release Risk Spotlight + Drift Score + clickable summary counts */}
                <Stack space="space.150">
                  <SpotlightBanner
                    findings={scopedBaseFindings}
                    onInspectTop={(top) => setDetailFinding(top)}
                    onFilterHigh={() => {
                      toggleKpiSeverity('high');
                    }}
                  />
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
                    </Stack>
                  </Box>

                  <Grid templateColumns="repeat(4, 1fr)" columnGap="space.200">
                    <Pressable
                      xcss={(severityFilter?.value || 'all') === 'all' ? summaryCardActiveStyle : summaryCardStyle}
                      onClick={() => toggleKpiSeverity(null)}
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
                      onClick={() => toggleKpiSeverity('high')}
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
                      onClick={() => toggleKpiSeverity('medium')}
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
                      onClick={() => toggleKpiSeverity('low')}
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
                  </Grid>

                  {!focusMode && chartData.length > 0 ? (
                    <Box xcss={cardStyle}>
                      <HorizontalStackBarChart
                        data={chartData}
                        xAccessor="pack"
                        yAccessor="count"
                        colorAccessor="severity"
                        colorPalette={CHART_SEVERITY_PALETTE}
                        title="Open drift by industry check & severity"
                        plotMarginRight="space.300"
                        height={Math.max(260, chartPackCount * 52 + 80)}
                        showBorder={false}
                        hideMenu
                      />
                    </Box>
                  ) : null}
                </Stack>

                {/* Findings, Impact Radar, Timeline & Settings Tabs */}
                <Box xcss={cardStyle}>
                  <Stack space="space.150">
                    <Inline spread="space-between" alignBlock="center" shouldWrap>
                      <Heading size="medium">
                        {isPreviewMode
                          ? `Demo preview findings (${previewData.scenario === 'all' ? 'all scenarios' : previewData.scenario}, phase ${previewData.phase})`
                          : 'Findings & impact radar'}
                      </Heading>
                      <Inline space="space.100" alignBlock="center">
                        {scanning ? (
                          <Inline space="space.100" alignBlock="center">
                            <Spinner size="small" />
                            <Text size="small">Checking work items against requirements...</Text>
                          </Inline>
                        ) : null}
                        <Button appearance="subtle" onClick={() => setAuditModalOpen(true)}>
                          Export audit report
                        </Button>
                      </Inline>
                    </Inline>

                    <Tabs id="drift-ledger-views" selected={selectedTab} onChange={setSelectedTab}>
                      <TabList>
                        <Tab>{`Drift findings (${filteredFindings.length}${hasActiveFilters ? `/${activeFindings.length}` : ''})`}</Tab>
                        <Tab>{`Impact radar (${requirementGroups.length})`}</Tab>
                        <Tab>{`Version timeline (${historyItems.length})`}</Tab>
                        <Tab>Settings &amp; Demo</Tab>
                      </TabList>
                      <TabPanel>
                        <Box paddingBlockStart="space.150">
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
                                  options={SEVERITY_FILTER_OPTIONS}
                                  value={severityFilter}
                                  onChange={(opt) => setSeverityFilter(opt || SEVERITY_FILTER_OPTIONS[0])}
                                />
                              </Stack>
                              <Stack space="space.050">
                                <Label labelFor="status-filter">Status</Label>
                                <Select
                                  inputId="status-filter"
                                  options={STATUS_FILTER_OPTIONS}
                                  value={statusFilter}
                                  onChange={(opt) => setStatusFilter(opt || STATUS_FILTER_OPTIONS[0])}
                                />
                              </Stack>
                              <Stack space="space.050">
                                <Label labelFor="pack-filter">Check pack</Label>
                                <Select
                                  inputId="pack-filter"
                                  options={PACK_FILTER_OPTIONS}
                                  value={packFilter}
                                  onChange={(opt) => setPackFilter(opt || PACK_FILTER_OPTIONS[0])}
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
                                      onClick={handlePreviewBatchAutoLink}
                                    >
                                      {batchAutoLoading ? 'Scanning matches...' : 'Auto-link matched'}
                                    </Button>
                                  ) : null}
                                  {hasActiveFilters ? (
                                    <Button appearance="subtle" onClick={resetAllFilters}>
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
                                        <Button appearance="primary" spacing="compact" isDisabled={batchAutoLoading || !canEditIssues} onClick={handleApplyBatchAutoLink}>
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
                                  {`KPIs, Drift Score & Impact Radar reflect this active scope`}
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
                              onBulkAck={openBulkAckModal}
                              onBulkNoReq={() => handleBulkNoReq()}
                              onBulkRebaseline={handleBulkRebaseline}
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
                        </Box>
                      </TabPanel>
                      <TabPanel>
                        <Box paddingBlockStart="space.150">
                          <DynamicTable
                            head={IMPACT_RADAR_HEAD}
                            rows={impactRadarRows}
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
                        </Box>
                      </TabPanel>
                      <TabPanel>
                        <Box paddingBlockStart="space.150">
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
                                  <Box key={`hist-${item.reqId}`} xcss={checklistBoxStyle}>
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
                                            onClick={() => {
                                              resetAllFilters();
                                              setReqIdFilter(item.reqId);
                                              setSelectedTab(0);
                                            }}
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
                        </Box>
                      </TabPanel>
                      <TabPanel>
                        <Box paddingBlockStart="space.150">
                          {overview ? renderSettingsAndDemo() : null}
                        </Box>
                      </TabPanel>
                    </Tabs>
                  </Stack>
                </Box>
              </>
            )}
          </>
        )}
      </Stack>

      {/* Load Demo Modal */}
      <ModalTransition>
        {demoModalOpen ? (
          <Modal onClose={closeDemoModal} width="medium">
            <ModalHeader>
              <ModalTitle>Load demo scenario</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.200">
                {demoModalError ? (
                  <SectionMessage appearance="error" title="Demo loader error">
                    <Text>{demoModalError}</Text>
                  </SectionMessage>
                ) : null}
                {demoProgress ? (
                  <SectionMessage appearance="information" title="Loading demo">
                    <Text>{demoProgress}</Text>
                  </SectionMessage>
                ) : null}

                <Stack space="space.050">
                  <Text weight="semibold">Scenario</Text>
                  <Select
                    inputId="demo-scenario-select"
                    options={DEMO_SCENARIO_OPTIONS}
                    value={demoScenario}
                    onChange={(opt) => setDemoScenario(opt || DEMO_SCENARIO_OPTIONS[0])}
                  />
                </Stack>

                <Stack space="space.050">
                  <Text weight="semibold">Phase</Text>
                  <Select
                    inputId="demo-phase-select"
                    options={DEMO_PHASE_OPTIONS}
                    value={demoPhase}
                    onChange={(opt) => setDemoPhase(opt || DEMO_PHASE_OPTIONS[1])}
                  />
                </Stack>

                <Checkbox
                  name="demoDryRun"
                  label={
                    canAdminister
                      ? 'Preview only (no Jira writes)'
                      : 'Preview only (project admin required to write demo items)'
                  }
                  isChecked={demoDryRun}
                  isDisabled={!canAdminister}
                  onChange={(e) => {
                    if (!canAdminister) {
                      setDemoDryRun(true);
                      return;
                    }
                    const checked = Boolean(e.target.checked);
                    setDemoDryRun(checked);
                    if (checked) {
                      setDemoConfirmText('');
                      setDemoModalError(null);
                    }
                  }}
                />

                {demoDryRun ? (
                  <SectionMessage appearance="information" title="Preview mode enabled">
                    <Text>
                      Shows what Drift Ledger would find on fictional demo data. Nothing is created or changed in Jira.
                    </Text>
                  </SectionMessage>
                ) : (
                  <Stack space="space.150">
                    <SectionMessage appearance="warning" title="Explicit confirmation required before Jira writes">
                      <Text>
                        Turning off preview creates or updates demo work items labeled &quot;drift-ledger-demo&quot; in {projectKey}, links them to demo requirements and records a scan in Drift Ledger. Use Reset demo to remove them later.
                      </Text>
                    </SectionMessage>
                    <Stack space="space.050">
                      <Text weight="semibold">
                        Type {JIRA_WRITE_CONFIRM_PHRASE} to confirm writing demo data to Jira project {projectKey}:
                      </Text>
                      <Textfield
                        name="demoConfirmText"
                        value={demoConfirmText}
                        placeholder={JIRA_WRITE_CONFIRM_PHRASE}
                        onChange={(e) => setDemoConfirmText(e.target.value)}
                      />
                    </Stack>
                  </Stack>
                )}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={demoSubmitting} onClick={closeDemoModal}>
                Cancel
              </Button>
              <Button
                appearance={demoDryRun ? 'primary' : 'warning'}
                isDisabled={demoSubmitting || demoWriteBlocked}
                onClick={handleLoadDemo}
              >
                {demoSubmitting
                  ? 'Running...'
                  : demoDryRun
                    ? 'Run preview'
                    : 'Confirm & write demo to Jira'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Notion live demo modal */}
      <ModalTransition>
        {notionDemoOpen ? (
          <Modal onClose={closeNotionDemoModal} width="medium">
            <ModalHeader>
              <ModalTitle>Create work items for Notion requirements</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.200">
                {notionDemoError ? (
                  <SectionMessage appearance="error" title="Something went wrong">
                    <Text>{notionDemoError}</Text>
                  </SectionMessage>
                ) : null}
                {notionDemoProgress ? (
                  <SectionMessage appearance="information" title="Working">
                    <Text>{notionDemoProgress}</Text>
                  </SectionMessage>
                ) : null}
                {notionDemoLoading ? (
                  <Inline space="space.100" alignBlock="center">
                    <Spinner size="small" />
                    <Text>Reading the requirements in Notion…</Text>
                  </Inline>
                ) : null}
                {notionDemoPlan ? (
                  <Stack space="space.075">
                    <Text weight="semibold">Work items</Text>
                    {notionDemoPlan.map((p) => (
                      <Inline key={p.id} space="space.100" alignBlock="center" shouldWrap>
                        <Lozenge appearance={p.action === 'skip' ? 'removed' : p.action === 'exists' ? 'success' : 'new'}>
                          {p.action === 'skip' ? 'Skipped' : p.action === 'exists' ? `Exists ${p.issueKey || ''}` : p.status || 'New'}
                        </Lozenge>
                        <Text>
                          {p.summary} → {p.requirementId}
                          {p.builtAgainstVersion ? ` (as of version ${p.builtAgainstVersion})` : ''}
                        </Text>
                      </Inline>
                    ))}
                  </Stack>
                ) : null}
                {notionDemoWarnings.length ? (
                  <SectionMessage appearance="warning" title="Notes">
                    <Stack space="space.050">
                      {notionDemoWarnings.map((w, idx) => (
                        <Text key={`nw-${idx}`}>{w}</Text>
                      ))}
                    </Stack>
                  </SectionMessage>
                ) : null}
                {notionDemoPlan && notionPlanToCreate.length === 0 ? (
                  <SectionMessage appearance="information" title="Nothing to create">
                    <Text>All work items already exist. Edit a requirement in Notion and click Run scan.</Text>
                  </SectionMessage>
                ) : null}
                {notionPlanToCreate.length > 0 ? (
                  <Stack space="space.150">
                    <SectionMessage appearance="warning" title="This writes to Jira">
                      <Text>
                        Creates {notionPlanToCreate.length} work item(s) in {projectKey} labeled &quot;drift-ledger-demo&quot; and
                        &quot;drift-ledger-notion&quot;, links each to its Notion requirement, sets its status and records a scan.
                        Notion itself is never changed. Reset demo removes these work items again.
                      </Text>
                    </SectionMessage>
                    <Stack space="space.050">
                      <Text weight="semibold">Type {JIRA_WRITE_CONFIRM_PHRASE} to confirm:</Text>
                      <Textfield
                        name="notionDemoConfirm"
                        value={notionDemoConfirm}
                        placeholder={JIRA_WRITE_CONFIRM_PHRASE}
                        onChange={(e) => setNotionDemoConfirm(e.target.value)}
                      />
                    </Stack>
                  </Stack>
                ) : null}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={notionDemoSubmitting} onClick={closeNotionDemoModal}>
                Cancel
              </Button>
              <Button appearance="primary" isDisabled={notionDemoSubmitting || notionDemoBlocked} onClick={handleCreateNotionDemo}>
                {notionDemoSubmitting ? 'Creating...' : 'Create work items'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Acknowledge Finding Modal */}
      <ModalTransition>
        {ackTarget ? (
          <Modal onClose={closeAckModal} width="medium">
            <ModalHeader>
              <ModalTitle>
                {bulkAckMode ? 'Bulk acknowledge drift findings' : ackTarget.note ? 'Edit acknowledgement note' : 'Acknowledge drift finding'}
              </ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {ackError ? (
                  <SectionMessage appearance="error" title="Acknowledge failed">
                    <Text>{ackError}</Text>
                  </SectionMessage>
                ) : null}

                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={severityAppearance(ackTarget.severity)}>
                    {severityLabel(ackTarget.severity)}
                  </Lozenge>
                  <Lozenge appearance="default">{packShortLabel(ackTarget.pack)}</Lozenge>
                  <Text size="small" color="color.text.subtle">
                    {`${ackTarget.requirementId || '—'}${ackTarget.workItemKey ? ` → ${ackTarget.workItemKey}` : ''}`}
                  </Text>
                </Inline>

                <Text>{ackTarget.title}</Text>

                <Stack space="space.050">
                  <Label labelFor="project-ack-note">Acknowledgement note</Label>
                  <Textfield
                    id="project-ack-note"
                    name="ackNote"
                    value={ackNote}
                    maxLength={500}
                    placeholder="Add context or decision note (e.g. Approved exception until next sprint)"
                    onChange={(e) => setAckNote(e.target.value)}
                  />
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="project-ack-expires">Review / expiry date (optional)</Label>
                  <DatePicker
                    id="project-ack-expires"
                    name="ackExpiresAt"
                    value={ackExpiresAt}
                    onChange={(val) => setAckExpiresAt(val || '')}
                  />
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={ackSubmitting} onClick={closeAckModal}>
                Cancel
              </Button>
              <Button appearance="primary" isDisabled={ackSubmitting} onClick={handleAcknowledge}>
                {ackSubmitting ? 'Saving...' : bulkAckMode ? 'Acknowledge selected' : ackTarget.note ? 'Save note' : 'Acknowledge finding'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Create Fix Task Confirm Modal */}
      <ModalTransition>
        {fixTarget ? (
          <Modal onClose={closeFixModal} width="medium">
            <ModalHeader>
              <ModalTitle>Confirm creating Jira fix task</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {fixError ? (
                  <SectionMessage appearance="error" title="Could not create fix task">
                    <Text>{fixError}</Text>
                  </SectionMessage>
                ) : null}

                <SectionMessage appearance="warning" title="This action writes a new issue to Jira">
                  <Text>
                    A new Jira work item titled &quot;Fix drift: {fixTarget.title}&quot; will be created in project {projectKey}
                    {fixTarget.workItemKey ? ` and linked to ${fixTarget.workItemKey}` : ''}.
                    {fixTarget.status === 'open' || !fixTarget.status
                      ? ' This finding will also be marked as acknowledged in Drift Ledger.'
                      : ''}
                  </Text>
                </SectionMessage>

                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance={severityAppearance(fixTarget.severity)}>
                      {severityLabel(fixTarget.severity)}
                    </Lozenge>
                    <Lozenge appearance="default">{packShortLabel(fixTarget.pack)}</Lozenge>
                    <Text size="small" color="color.text.subtle">
                      {`Requirement: ${fixTarget.requirementId || '—'} · Work item: ${fixTarget.workItemKey || '—'}`}
                    </Text>
                  </Inline>
                  {evidenceView(fixTarget.evidence, { expanded: true }).items.map((item, idx) => (
                    <Text key={`fix-ev-${idx}`} size="small">
                      {item.text}
                      {item.url ? (
                        <>
                          {' · '}
                          <Link href={item.url} openNewTab>
                            {item.linkLabel || 'Open in Notion'}
                          </Link>
                        </>
                      ) : null}
                    </Text>
                  ))}
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={fixSubmitting} onClick={closeFixModal}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                isDisabled={fixSubmitting}
                onClick={handleCreateFixTask}
              >
                {fixSubmitting ? 'Creating...' : 'Create fix task'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      <DiffDetailModal
        finding={detailFinding}
        isPreviewMode={isPreviewMode}
        onClose={() => setDetailFinding(null)}
        onAcknowledge={openAckModal}
        onCreateFix={openFixModal}
        onRebaseline={canEditIssues ? handleRebaselineFromModal : null}
      />

      {/* Audit Report Export Modal (Markdown / Slack / CSV / SOC 2 JSON Bundle) */}
      <ModalTransition>
        {auditModalOpen ? (
          <Modal onClose={() => setAuditModalOpen(false)} width="x-large">
            <ModalHeader>
              <ModalTitle>{`Audit report export — ${projectKey || ''}`}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Inline spread="space-between" alignBlock="center" shouldWrap>
                  <Inline space="space.075" alignBlock="center" shouldWrap>
                    <Button
                      appearance={auditFormat === 'markdown' ? 'primary' : 'default'}
                      onClick={() => handleSelectAuditFormat('markdown')}
                    >
                      Executive Markdown
                    </Button>
                    <Button
                      appearance={auditFormat === 'slack' ? 'primary' : 'default'}
                      onClick={() => handleSelectAuditFormat('slack')}
                    >
                      Slack / Team Digest
                    </Button>
                    <Button
                      appearance={auditFormat === 'csv' ? 'primary' : 'default'}
                      onClick={() => handleSelectAuditFormat('csv')}
                    >
                      Spreadsheet (CSV)
                    </Button>
                    <Button
                      appearance={auditFormat === 'json' ? 'primary' : 'default'}
                      onClick={() => handleSelectAuditFormat('json')}
                    >
                      SOC 2 JSON Bundle
                    </Button>
                  </Inline>
                  <Text size="small" color="color.text.subtle">
                    {hasActiveFilters
                      ? `Partial filtered export: ${filteredFindings.length} of ${activeFindings.length} finding(s)`
                      : `Exporting all ${activeFindings.length} finding(s)`}
                  </Text>
                </Inline>
                {auditBundleLoading && auditFormat === 'json' ? (
                  <Inline space="space.100" alignBlock="center">
                    <Spinner size="small" />
                    <Text size="small">Building verifiable audit bundle...</Text>
                  </Inline>
                ) : (
                  <CodeBlock
                    language={auditFormat === 'json' ? 'json' : auditFormat === 'markdown' ? 'markdown' : 'text'}
                    text={
                      auditFormat === 'json'
                        ? auditBundleText || '{}'
                        : auditFormat === 'slack'
                          ? formatSlackDigest({ projectKey, findings: filteredFindings, score: rawScore })
                          : auditFormat === 'csv'
                            ? formatAuditCsv(filteredFindings)
                            : formatAuditMarkdown({
                                projectKey,
                                score: rawScore,
                                lastScanAt: overview?.lastScanAt,
                                findings: filteredFindings,
                                ledgerIntegrity: overview?.ledgerIntegrity,
                                filtered: hasActiveFilters,
                              })
                    }
                  />
                )}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="primary" onClick={() => setAuditModalOpen(false)}>
                Done
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Clear All Project Data Modal */}
      <ModalTransition>
        {clearAllOpen ? (
          <Modal onClose={() => !clearAllSubmitting && setClearAllOpen(false)} width="medium">
            <ModalHeader>
              <ModalTitle>{`Clear all Drift Ledger data in ${projectKey}`}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {clearAllError ? (
                  <SectionMessage appearance="error" title="Could not clear data">
                    <Text>{clearAllError}</Text>
                  </SectionMessage>
                ) : null}
                <SectionMessage appearance="warning" title="Project administrators only">
                  <Text>
                    This permanently removes this project&apos;s Drift Ledger findings, observed Notion history, cache, and source settings. Jira issues themselves are untouched.
                  </Text>
                </SectionMessage>
                {onboarding.demoLoaded ? (
                  <SectionMessage appearance="warning" title="Demo work items still loaded">
                    <Text>
                      Demo work items remain in Jira unless you run Reset demo first (under Settings &amp; Demo).
                    </Text>
                  </SectionMessage>
                ) : null}
                <Checkbox
                  name="clearAllLinks"
                  label="Also remove Drift Ledger link properties from Jira issues"
                  isChecked={clearAllLinks}
                  isDisabled={clearAllSubmitting}
                  onChange={(e) => setClearAllLinks(Boolean(e.target.checked))}
                />
                <Stack space="space.050">
                  <Label labelFor="clear-all-confirm">{`Type ${CLEAR_DATA_CONFIRM_PHRASE} to confirm:`}</Label>
                  <Textfield
                    id="clear-all-confirm"
                    name="clearAllConfirmText"
                    value={clearAllConfirm}
                    placeholder={CLEAR_DATA_CONFIRM_PHRASE}
                    isDisabled={clearAllSubmitting}
                    onChange={(e) => {
                      setClearAllConfirm(e.target.value);
                      if (clearAllError) setClearAllError(null);
                    }}
                  />
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={clearAllSubmitting} onClick={() => setClearAllOpen(false)}>
                Cancel
              </Button>
              <Button appearance="danger" isDisabled={clearAllBlocked} onClick={handleClearAllProjectData}>
                {clearAllSubmitting ? 'Clearing...' : 'Clear all project data'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Reset Demo Confirm Modal */}
      <ModalTransition>
        {resetModalOpen ? (
          <Modal onClose={closeResetModal} width="medium">
            <ModalHeader>
              <ModalTitle>Reset Drift Ledger demo</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {resetError ? (
                  <SectionMessage appearance="error" title="Could not reset demo">
                    <Text>{resetError}</Text>
                  </SectionMessage>
                ) : null}

                <SectionMessage appearance="warning" title="This action deletes demo Jira issues">
                  <Text>
                    This deletes only the demo work items Drift Ledger created in {projectKey} that still carry the
                    &quot;drift-ledger-demo&quot; label. It then clears the Drift Ledger history (findings,
                    acknowledgements, scans) for this project. Your settings are kept. This cannot be undone.
                  </Text>
                </SectionMessage>

                <Stack space="space.050">
                  <Text weight="semibold">
                    Type {RESET_DEMO_CONFIRM_PHRASE} to confirm resetting the demo in {projectKey}:
                  </Text>
                  <Textfield
                    name="resetConfirmText"
                    value={resetConfirmText}
                    placeholder={RESET_DEMO_CONFIRM_PHRASE}
                    isDisabled={resetSubmitting}
                    onChange={(e) => {
                      setResetConfirmText(e.target.value);
                      if (resetError) setResetError(null);
                    }}
                  />
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={resetSubmitting} onClick={closeResetModal}>
                Cancel
              </Button>
              <Button
                appearance="danger"
                isDisabled={resetSubmitting || resetConfirmBlocked}
                onClick={handleResetDemo}
              >
                {resetSubmitting ? 'Resetting...' : 'Reset demo'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </Box>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <ProjectPageApp />
  </React.StrictMode>,
);
