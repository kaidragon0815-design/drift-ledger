/**
 * Drift Ledger — Jira Project Page UI Kit v12 frontend.
 * Created 2026-12-06.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  CodeBlock,
  DynamicTable,
  Form,
  Heading,
  HorizontalStackBarChart,
  Icon,
  Inline,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  ProgressBar,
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
  errorMessage,
  evidenceView,
  findingStatusAppearance,
  findingStatusLabel,
  formatAuditCsv,
  formatAuditMarkdown,
  formatAuthor,
  formatTimestamp,
  groupFindingsByRequirement,
  packLabel,
  packShortLabel,
  parseConfluenceIds,
  resetResultView,
  reworkRiskHint,
  scoreView,
  severityAppearance,
  severityLabel,
  severityRank,
  structuredEvidenceRows,
  toggleExpanded,
  trendText,
} from './helpers.jsx';
import { EvidenceCell } from './issueTrace.jsx';

/** Max loadDemo calls per click while the backend reports partial progress. */
const DEMO_MAX_ROUNDS = 5;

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
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
  minWidth: '150px',
  flexGrow: 1,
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

const diffBoxOldStyle = xcss({
  backgroundColor: 'color.background.danger',
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  flexGrow: 1,
});

const diffBoxNewStyle = xcss({
  backgroundColor: 'color.background.success',
  borderColor: 'color.border.success',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  flexGrow: 1,
});

const FINDINGS_HEAD = {
  cells: [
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

  // Evidence "Show more" state, keyed by finding id
  const [expandedEvidence, setExpandedEvidence] = useState({});
  const toggleEvidence = (id) => setExpandedEvidence((prev) => toggleExpanded(prev, id));

  // Finding side-by-side diff detail modal
  const [detailFinding, setDetailFinding] = useState(null);

  // Dry-run demo preview state (when set, displays preview without mutating live ledger)
  const [previewData, setPreviewData] = useState(null);
  const [heroPreviewLoading, setHeroPreviewLoading] = useState(false);

  // Settings form state
  const [confluenceIdsInput, setConfluenceIdsInput] = useState('');
  const [notionDbInput, setNotionDbInput] = useState('');
  const [watchedFieldsInput, setWatchedFieldsInput] = useState('');
  const [autoScanEnabled, setAutoScanEnabled] = useState(true);
  const [selectedPacks, setSelectedPacks] = useState(PACK_OPTIONS.map((p) => p.key));
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMessage, setConfigMessage] = useState(null);
  const [configError, setConfigError] = useState(null);

  // Requirement version timeline & audit export modal state
  const [historyItems, setHistoryItems] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [auditFormat, setAuditFormat] = useState('markdown');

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
  const [ackSubmitting, setAckSubmitting] = useState(false);
  const [ackError, setAckError] = useState(null);

  // Create fix task modal state
  const [fixTarget, setFixTarget] = useState(null);
  const [fixConfirmed, setFixConfirmed] = useState(false);
  const [fixSubmitting, setFixSubmitting] = useState(false);
  const [fixError, setFixError] = useState(null);

  const syncConfigFields = useCallback((cfg) => {
    if (!cfg) return;
    setConfluenceIdsInput(Array.isArray(cfg.confluencePageIds) ? cfg.confluencePageIds.join(', ') : '');
    setNotionDbInput(cfg.notionDatabaseId || '');
    setWatchedFieldsInput(Array.isArray(cfg.watchedFields) ? cfg.watchedFields.join(', ') : '');
    setAutoScanEnabled(cfg.autoScan !== false);
    setSelectedPacks(Array.isArray(cfg.packs) ? cfg.packs : PACK_OPTIONS.map((p) => p.key));
  }, []);

  const loadRequirementHistory = useCallback(async () => {
    if (!projectKey) return;
    setHistoryLoading(true);
    try {
      const res = await invoke('getRequirementHistory', { projectKey });
      setHistoryItems(Array.isArray(res?.items) ? res.items : []);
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
        loadRequirementHistory();
      } catch (err) {
        setError(errorMessage(err, 'Failed to load Drift Ledger overview.'));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [projectKey, syncConfigFields, loadRequirementHistory],
  );

  useEffect(() => {
    if (projectKey) {
      loadOverview();
    }
  }, [projectKey, loadOverview]);

  const handleRunScan = async () => {
    if (!projectKey || scanning) return;
    setScanning(true);
    setError(null);
    setBanner(null);
    try {
      const res = await invoke('runScan', { projectKey });
      setOverview(res);
      setPreviewData(null);
      setWarnings(Array.isArray(res?.warnings) ? res.warnings : []);
      syncConfigFields(res?.config);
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
    if (notionDemoConfirm.trim() !== JIRA_WRITE_CONFIRM_PHRASE) {
      setNotionDemoError(`Type ${JIRA_WRITE_CONFIRM_PHRASE} (in capital letters) to confirm.`);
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

  const openAckModal = (finding) => {
    setAckTarget(finding);
    setAckNote(finding.note || '');
    setAckError(null);
  };

  const closeAckModal = () => {
    if (ackSubmitting) return;
    setAckTarget(null);
    setAckNote('');
    setAckError(null);
  };

  const handleAcknowledge = async () => {
    if (!projectKey || !ackTarget || ackSubmitting) return;
    setAckSubmitting(true);
    setAckError(null);
    try {
      const res = await invoke('acknowledgeFinding', {
        projectKey,
        findingId: ackTarget.id,
        note: ackNote.trim(),
      });
      if (!res?.ok) {
        setAckError(res?.error || 'Could not acknowledge finding.');
        return;
      }
      const ackId = ackTarget.id;
      setAckTarget(null);
      setAckNote('');
      setBanner({
        appearance: 'success',
        title: 'Finding acknowledged',
        body: `Recorded acknowledgement for ${ackId} in the Drift Ledger history.`,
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
    setFixConfirmed(false);
    setFixError(null);
  };

  const closeFixModal = () => {
    if (fixSubmitting) return;
    setFixTarget(null);
    setFixConfirmed(false);
    setFixError(null);
  };

  const handleCreateFixTask = async () => {
    if (!projectKey || !fixTarget || !fixConfirmed || fixSubmitting) return;
    setFixSubmitting(true);
    setFixError(null);
    try {
      const res = await invoke('createFixTask', {
        projectKey,
        findingId: fixTarget.id,
      });
      const createdKey = res?.issueKey || '(unknown key)';
      const targetId = fixTarget.id;
      setFixTarget(null);
      setFixConfirmed(false);
      setBanner({
        appearance: 'success',
        title: `Fix task ${createdKey} created`,
        body: `Created Jira task ${createdKey} for finding ${targetId} and recorded it in Drift Ledger.`,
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
      const notionDatabaseId = notionDbInput.trim() || null;
      const watchedFields = parseConfluenceIds(watchedFieldsInput);
      const res = await invoke('saveConfig', {
        projectKey,
        confluencePageIds,
        notionDatabaseId,
        packs: selectedPacks,
        watchedFields,
        autoScan: autoScanEnabled,
      });
      if (res?.config) {
        syncConfigFields(res.config);
        setOverview((prev) => (prev ? { ...prev, config: res.config } : prev));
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
  const activeSummary = isPreviewMode
    ? previewData.summary
    : overview?.summary || { total: 0, bySeverity: { high: 0, medium: 0, low: 0 }, byPack: {} };
  const activeFindings = isPreviewMode
    ? previewData.findings
    : Array.isArray(overview?.findings)
      ? overview.findings
      : [];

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

  // The onboarding hero is only shown for a successfully loaded, never-scanned project (not after a load error).
  const isEmptyState = !loading && Boolean(overview) && !isPreviewMode && activeFindings.length === 0 && !onboarding.hasScan;

  const rawScore = isPreviewMode
    ? previewData.score || computeFallbackScore(activeFindings)
    : overview?.score || (onboarding.hasScan || activeFindings.length > 0 ? computeFallbackScore(activeFindings) : null);
  const scoreInfo = scoreView(rawScore);
  const trendLine = isPreviewMode ? null : trendText(overview?.trend);

  const packEntries = Object.entries(activeSummary.byPack || {}).sort((a, b) => b[1] - a[1]);
  const chartData = buildPackSeverityChartData(activeFindings);
  const requirementGroups = groupFindingsByRequirement(activeFindings);

  const rows = activeFindings.map((finding) => {
    const statusValue = finding.status || 'open';
    return {
      key: finding.id,
      cells: [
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
              <Text weight="medium">{finding.title || finding.ruleId}</Text>
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Lozenge appearance="default">{packShortLabel(finding.pack)}</Lozenge>
                <Text size="small" color="color.text.subtle">
                  {finding.ruleId}
                </Text>
              </Inline>
              {finding.note ? (
                <Text size="small" color="color.text.subtle">
                  Note: {finding.note}
                </Text>
              ) : null}
            </Stack>
          ),
        },
        {
          key: `${finding.requirementId || ''}-${finding.workItemKey || ''}-${finding.id}`,
          content: (
            <Stack space="space.025">
              <Text weight="medium">{finding.requirementId || '—'}</Text>
              <Text size="small" color="color.text.subtle">
                {finding.workItemKey ? `→ ${finding.workItemKey}` : 'Unlinked'}
              </Text>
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
                <Button
                  appearance="default"
                  spacing="compact"
                  isDisabled={isPreviewMode}
                  onClick={() => openFixModal(finding)}
                >
                  Fix
                </Button>
                <Button
                  appearance="subtle"
                  spacing="compact"
                  isDisabled={isPreviewMode}
                  onClick={() => openAckModal(finding)}
                >
                  Ack
                </Button>
              </ButtonGroup>
            </Stack>
          ),
        },
      ],
    };
  });

  const impactRadarRows = requirementGroups.map((group) => ({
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
              <Text weight="semibold">{group.requirementId}</Text>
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
          <Inline space="space.050" shouldWrap>
            {group.workItems.map((k) => (
              <Lozenge key={`${group.requirementId}-${k}`} appearance="inprogress">
                {k}
              </Lozenge>
            ))}
          </Inline>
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
        content: group.findings[0] ? (
          <Button appearance="subtle" spacing="compact" onClick={() => setDetailFinding(group.findings[0])}>
            Inspect top drift
          </Button>
        ) : null,
      },
    ],
  }));

  const demoWriteBlocked = !demoDryRun && demoConfirmText.trim().toUpperCase() !== JIRA_WRITE_CONFIRM_PHRASE;
  const resetConfirmBlocked = resetConfirmText.trim() !== RESET_DEMO_CONFIRM_PHRASE;
  // The Notion live demo card needs both a Notion connection (admin) and this project's Notion database id.
  const showNotionDemo = onboarding.notionConfigured && Boolean(overview?.config?.notionDatabaseId) && !isPreviewMode;
  const notionPlanToCreate = (notionDemoPlan || []).filter((p) => p.action === 'create' || p.action === 'repair');
  const notionDemoBlocked = notionDemoConfirm.trim() !== JIRA_WRITE_CONFIRM_PHRASE || notionDemoLoading || notionPlanToCreate.length === 0;

  return (
    <Box xcss={pageStyle}>
      <Stack space="space.300">
        {/* Header & primary actions */}
        <Inline spread="space-between" alignBlock="center" shouldWrap space="space.200">
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Heading size="large">Drift Ledger</Heading>
              <Lozenge appearance="inprogress">{projectKey}</Lozenge>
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
              appearance="primary"
              isDisabled={scanning || loading}
              onClick={handleRunScan}
            >
              {scanning ? 'Scanning...' : 'Run scan'}
            </Button>
            <Button appearance="default" isDisabled={loading || scanning} onClick={openDemoModal}>
              Load demo
            </Button>
            {onboarding.demoLoaded ? (
              <Button appearance="warning" isDisabled={loading || scanning} onClick={openResetModal}>
                Reset demo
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
            <Text>{banner.body}</Text>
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

        {/* Notion live demo (only with a Notion connection AND a Notion database id for this project) */}
        {!loading && showNotionDemo ? (
          <Box xcss={cardStyle}>
            <Stack space="space.100">
              <Heading size="small">Notion live demo</Heading>
              <Text>
                Create a few Jira work items that are built against the requirements in your Notion database, as they read
                today. Then change a requirement in Notion and see Drift Ledger catch it.
              </Text>
              <Box>
                <Button appearance="default" isDisabled={scanning || notionDemoSubmitting} onClick={openNotionDemoModal}>
                  Create work items for Notion requirements
                </Button>
              </Box>
              <Text size="small" color="color.text.subtle">
                Then edit a requirement in Notion and click Run scan.
              </Text>
            </Stack>
          </Box>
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
            ) : (
              <>
                {/* Header Drift Score card + summary counts */}
                <Stack space="space.150">
                  <Box xcss={cardStyle}>
                    <Stack space="space.100">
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
                          <Text size="small" color="color.text.subtle">
                            {scoreInfo.formula}
                          </Text>
                        </Stack>
                      </Inline>
                      {scoreInfo.available ? (
                        <ProgressBar
                          ariaLabel="Drift Score health indicator"
                          value={scoreInfo.value / 100}
                          appearance={scoreInfo.label === 'Healthy' ? 'success' : 'default'}
                        />
                      ) : null}
                    </Stack>
                  </Box>

                  <Inline space="space.200" shouldWrap>
                    <Box xcss={summaryCardStyle}>
                      <Stack space="space.100">
                        <Text size="small" weight="semibold">
                          Total findings
                        </Text>
                        <Inline space="space.100" alignBlock="center">
                          <Heading size="medium">{activeSummary.total ?? 0}</Heading>
                          <Badge appearance="primary" max={false}>
                            {activeSummary.total ?? 0}
                          </Badge>
                        </Inline>
                      </Stack>
                    </Box>

                    <Box xcss={summaryCardStyle}>
                      <Stack space="space.100">
                        <Lozenge appearance="removed">HIGH</Lozenge>
                        <Inline space="space.100" alignBlock="center">
                          <Heading size="medium">{activeSummary.bySeverity?.high ?? 0}</Heading>
                          <Badge appearance="removed" max={false}>
                            {activeSummary.bySeverity?.high ?? 0}
                          </Badge>
                        </Inline>
                      </Stack>
                    </Box>

                    <Box xcss={summaryCardStyle}>
                      <Stack space="space.100">
                        <Lozenge appearance="moved">MEDIUM</Lozenge>
                        <Inline space="space.100" alignBlock="center">
                          <Heading size="medium">{activeSummary.bySeverity?.medium ?? 0}</Heading>
                          <Badge appearance="important" max={false}>
                            {activeSummary.bySeverity?.medium ?? 0}
                          </Badge>
                        </Inline>
                      </Stack>
                    </Box>

                    <Box xcss={summaryCardStyle}>
                      <Stack space="space.100">
                        <Lozenge appearance="default">LOW</Lozenge>
                        <Inline space="space.100" alignBlock="center">
                          <Heading size="medium">{activeSummary.bySeverity?.low ?? 0}</Heading>
                          <Badge appearance="default" max={false}>
                            {activeSummary.bySeverity?.low ?? 0}
                          </Badge>
                        </Inline>
                      </Stack>
                    </Box>
                  </Inline>

                  {packEntries.length > 0 ? (
                    <Box xcss={cardStyle}>
                      <Stack space="space.150">
                        <Inline space="space.150" alignBlock="center" shouldWrap>
                          <Text size="small" weight="semibold">
                            By industry check:
                          </Text>
                          {packEntries.map(([packKey, count]) => (
                            <Inline key={`pack-stat-${packKey}`} space="space.075" alignBlock="center">
                              <Text size="small">{packLabel(packKey)}</Text>
                              <Badge appearance="default" max={false}>
                                {count}
                              </Badge>
                            </Inline>
                          ))}
                        </Inline>
                        {chartData.length > 0 ? (
                          <HorizontalStackBarChart
                            data={chartData}
                            xAccessor="pack"
                            yAccessor="count"
                            colorAccessor="severity"
                            title="Open drift by industry check & severity"
                            height={220}
                            showBorder={false}
                            hideMenu
                          />
                        ) : null}
                      </Stack>
                    </Box>
                  ) : null}
                </Stack>

                {/* Findings & Impact Radar Tabs */}
                <Box xcss={cardStyle}>
                  <Stack space="space.150">
                    <Inline spread="space-between" alignBlock="center" shouldWrap>
                      <Heading size="medium">
                        {isPreviewMode
                          ? `Demo preview findings (${previewData.scenario === 'all' ? 'all scenarios' : previewData.scenario}, phase ${previewData.phase})`
                          : 'Drift Ledger & impact radar'}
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

                    <Tabs id="drift-ledger-views">
                      <TabList>
                        <Tab>{`Drift findings (${activeFindings.length})`}</Tab>
                        <Tab>{`By requirement — Impact radar (${requirementGroups.length})`}</Tab>
                        <Tab>{`Version timeline (${historyItems.length})`}</Tab>
                      </TabList>
                      <TabPanel>
                        <Box paddingBlockStart="space.150">
                          <DynamicTable
                            head={FINDINGS_HEAD}
                            rows={rows}
                            rowsPerPage={15}
                            isLoading={scanning}
                            emptyView={
                              <Box padding="space.300">
                                <Stack space="space.100" alignInline="center">
                                  <Text weight="semibold">No drift found</Text>
                                  <Text size="small">
                                    Every scanned work item matches the current version of its requirement. Run scan again
                                    after a brief or spec changes.
                                  </Text>
                                </Stack>
                              </Box>
                            }
                          />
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
                                  <Text size="small">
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
                          {historyLoading ? (
                            <Inline space="space.100" alignBlock="center">
                              <Spinner size="small" />
                              <Text size="small">Loading Notion version history...</Text>
                            </Inline>
                          ) : historyItems.length === 0 ? (
                            <Box padding="space.300">
                              <Stack space="space.100" alignInline="center">
                                <Text weight="semibold">No observed Notion history yet</Text>
                                <Text size="small">
                                  Run a scan with a Notion database connected to start recording requirement versions (v1, v2, ...).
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
                                      {item.url ? (
                                        <Link href={item.url} openNewTab>
                                          Open in Notion
                                        </Link>
                                      ) : null}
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
                                            ? ver.changes.map((c) => `${c.field}: ${c.from ?? '(none)'} → ${c.to ?? '(none)'}`).join(' · ')
                                            : 'Baseline version recorded'}
                                        </Text>
                                      </Inline>
                                    ))}
                                  </Stack>
                                </Box>
                              ))}
                            </Stack>
                          )}
                        </Box>
                      </TabPanel>
                    </Tabs>
                  </Stack>
                </Box>
              </>
            )}

            {/* Settings section (only once the saved config is loaded, so defaults never overwrite it) */}
            {overview ? (
            <Box xcss={cardStyle}>
              <Stack space="space.200">
                <Stack space="space.050">
                  <Heading size="medium">Settings</Heading>
                  <Text size="small">
                    Choose where the requirements for {projectKey} live and which industry checks Drift Ledger runs.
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
                      <Text weight="semibold">Confluence page IDs (comma-separated)</Text>
                      <Textfield
                        name="confluencePageIds"
                        value={confluenceIdsInput}
                        placeholder="e.g. 12345678, 87654321"
                        onChange={(e) => setConfluenceIdsInput(e.target.value)}
                      />
                      <Text size="small">
                        The number at the end of the page address, for pages with a requirements table (up to 20).
                      </Text>
                    </Stack>

                    <Stack space="space.050">
                      <Inline space="space.100" alignBlock="center" shouldWrap>
                        <Text weight="semibold">Notion database ID (optional)</Text>
                        {onboarding.notionConfigured ? (
                          <Lozenge appearance="success">Notion token configured</Lozenge>
                        ) : null}
                      </Inline>
                      <Textfield
                        name="notionDatabaseId"
                        value={notionDbInput}
                        placeholder="e.g. 12345678-1234-1234-1234-1234567890ab"
                        onChange={(e) => setNotionDbInput(e.target.value)}
                      />
                      <Text size="small">
                        The 32-character ID from the Notion database link. A Jira admin saves the Notion connection in{' '}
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
                          onChange={(e) => handleTogglePack(pack.key, Boolean(e.target.checked))}
                        />
                      ))}
                    </Stack>

                    <Stack space="space.050">
                      <Text weight="semibold">Custom high-risk fields (optional, comma-separated)</Text>
                      <Textfield
                        name="watchedFields"
                        value={watchedFieldsInput}
                        placeholder="e.g. budgetCap, supplierCode, approvalLevel"
                        onChange={(e) => setWatchedFieldsInput(e.target.value)}
                      />
                      <Text size="small" color="color.text.subtle">
                        Any requirement field listed here always raises a HIGH drift alert when changed.
                      </Text>
                    </Stack>

                    <Stack space="space.050">
                      <Text weight="semibold">Automatic background monitoring</Text>
                      <Checkbox
                        name="autoScan"
                        label="Run hourly scheduled scan and check drift automatically when Jira work items are updated"
                        isChecked={autoScanEnabled}
                        onChange={(e) => setAutoScanEnabled(Boolean(e.target.checked))}
                      />
                    </Stack>

                    <Inline space="space.100" alignBlock="center">
                      <Button type="submit" appearance="primary" isDisabled={savingConfig}>
                        {savingConfig ? 'Saving...' : 'Save settings'}
                      </Button>
                      {savingConfig ? <Spinner size="small" /> : null}
                    </Inline>
                  </Stack>
                </Form>
              </Stack>
            </Box>
            ) : null}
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
                  label="Preview only (no Jira writes)"
                  isChecked={demoDryRun}
                  onChange={(e) => {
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
              <Button appearance="warning" isDisabled={notionDemoSubmitting || notionDemoBlocked} onClick={handleCreateNotionDemo}>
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
              <ModalTitle>Acknowledge drift finding</ModalTitle>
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
                  <Text weight="semibold">{ackTarget.ruleId}</Text>
                  <Text size="small">({ackTarget.id})</Text>
                </Inline>

                <Text>{ackTarget.title}</Text>

                <Stack space="space.050">
                  <Text weight="semibold">Acknowledgement note</Text>
                  <Textfield
                    name="ackNote"
                    value={ackNote}
                    maxLength={500}
                    placeholder="Add context or decision note (e.g. Approved exception until next sprint)"
                    onChange={(e) => setAckNote(e.target.value)}
                  />
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={ackSubmitting} onClick={closeAckModal}>
                Cancel
              </Button>
              <Button appearance="primary" isDisabled={ackSubmitting} onClick={handleAcknowledge}>
                {ackSubmitting ? 'Saving...' : 'Acknowledge finding'}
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
                    A new Jira work item titled &quot;Fix drift: {fixTarget.title}&quot; with label &quot;drift-ledger-fix&quot; will be created in project {projectKey}
                    {fixTarget.status === 'open' || !fixTarget.status
                      ? `, and finding ${fixTarget.id} will be marked as acknowledged in Drift Ledger.`
                      : '.'}
                  </Text>
                </SectionMessage>

                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance={severityAppearance(fixTarget.severity)}>
                      {severityLabel(fixTarget.severity)}
                    </Lozenge>
                    <Text weight="semibold">{fixTarget.ruleId}</Text>
                    <Lozenge appearance="default">{packLabel(fixTarget.pack)}</Lozenge>
                  </Inline>
                  <Text size="small">
                    Requirement: {fixTarget.requirementId || '—'} | Work item: {fixTarget.workItemKey || '—'}
                  </Text>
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

                <Checkbox
                  name="confirmCreateFixTask"
                  label={`I confirm creating a Jira fix task in project ${projectKey}.`}
                  isChecked={fixConfirmed}
                  onChange={(e) => setFixConfirmed(Boolean(e.target.checked))}
                />
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={fixSubmitting} onClick={closeFixModal}>
                Cancel
              </Button>
              <Button
                appearance="warning"
                isDisabled={!fixConfirmed || fixSubmitting}
                onClick={handleCreateFixTask}
              >
                {fixSubmitting ? 'Creating...' : 'Create fix task'}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Side-by-Side Diff Detail Modal */}
      <ModalTransition>
        {detailFinding ? (
          <Modal onClose={() => setDetailFinding(null)} width="large">
            <ModalHeader>
              <ModalTitle>{detailFinding.title || detailFinding.ruleId}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.200">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={severityAppearance(detailFinding.severity)}>
                    {severityLabel(detailFinding.severity)}
                  </Lozenge>
                  <Lozenge appearance={findingStatusAppearance(detailFinding.status || 'open')}>
                    {findingStatusLabel(detailFinding.status || 'open')}
                  </Lozenge>
                  <Lozenge appearance="default">{packShortLabel(detailFinding.pack)}</Lozenge>
                  <Text size="small" color="color.text.subtle">
                    {`${detailFinding.requirementId || '—'}${detailFinding.workItemKey ? ` → ${detailFinding.workItemKey}` : ''} · ${detailFinding.ruleId}`}
                  </Text>
                </Inline>

                <SectionMessage appearance="warning" title="Business rework risk">
                  <Text>{reworkRiskHint(detailFinding.pack, detailFinding.severity)}</Text>
                </SectionMessage>

                <Stack space="space.150">
                  <Heading size="xsmall">Evidence comparison (built against vs. now required)</Heading>
                  {structuredEvidenceRows(detailFinding.evidence).map((evRow, idx) => (
                    <Box key={`${detailFinding.id}-diff-${idx}`} xcss={checklistBoxStyle}>
                      <Stack space="space.100">
                        <Inline spread="space-between" alignBlock="center" shouldWrap>
                          <Text weight="semibold">{evRow.field}</Text>
                          <Inline space="space.100" alignBlock="center" shouldWrap>
                            {evRow.changedAt ? (
                              <Text size="small" color="color.text.subtle">
                                {`Changed ${evRow.changedAt}${evRow.changedBy ? ` by ${evRow.changedBy}` : ''}`}
                              </Text>
                            ) : null}
                            {evRow.link ? (
                              <Link href={evRow.link.url} openNewTab>
                                {evRow.link.label}
                              </Link>
                            ) : null}
                          </Inline>
                        </Inline>
                        <Inline space="space.150" shouldWrap>
                          <Box xcss={diffBoxOldStyle}>
                            <Stack space="space.050">
                              <Text size="small" weight="semibold">
                                Built against (stale)
                              </Text>
                              <Text>{evRow.builtAgainst}</Text>
                            </Stack>
                          </Box>
                          <Box xcss={diffBoxNewStyle}>
                            <Stack space="space.050">
                              <Text size="small" weight="semibold">
                                Now required (latest brief)
                              </Text>
                              <Text>{evRow.nowRequired}</Text>
                            </Stack>
                          </Box>
                        </Inline>
                      </Stack>
                    </Box>
                  ))}
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setDetailFinding(null)}>
                Close
              </Button>
              {!isPreviewMode ? (
                <>
                  <Button
                    appearance="subtle"
                    onClick={() => {
                      const f = detailFinding;
                      setDetailFinding(null);
                      openAckModal(f);
                    }}
                  >
                    Acknowledge
                  </Button>
                  <Button
                    appearance="primary"
                    onClick={() => {
                      const f = detailFinding;
                      setDetailFinding(null);
                      openFixModal(f);
                    }}
                  >
                    Create fix task
                  </Button>
                </>
              ) : null}
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      {/* Audit Report Export Modal (Markdown / CSV) */}
      <ModalTransition>
        {auditModalOpen ? (
          <Modal onClose={() => setAuditModalOpen(false)} width="x-large">
            <ModalHeader>
              <ModalTitle>{`Audit report export — ${projectKey || ''}`}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Inline space="space.100" alignBlock="center">
                  <Button
                    appearance={auditFormat === 'markdown' ? 'primary' : 'default'}
                    onClick={() => setAuditFormat('markdown')}
                  >
                    Markdown report
                  </Button>
                  <Button
                    appearance={auditFormat === 'csv' ? 'primary' : 'default'}
                    onClick={() => setAuditFormat('csv')}
                  >
                    CSV spreadsheet
                  </Button>
                </Inline>
                <CodeBlock
                  language={auditFormat === 'csv' ? 'text' : 'markdown'}
                  text={
                    auditFormat === 'csv'
                      ? formatAuditCsv(activeFindings)
                      : formatAuditMarkdown({
                          projectKey,
                          score: rawScore,
                          lastScanAt: overview?.lastScanAt,
                          findings: activeFindings,
                        })
                  }
                />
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
