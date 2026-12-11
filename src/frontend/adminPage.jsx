/**
 * Created 2026-12-06.
 * Drift Ledger — Jira Admin Page (jira:adminPage, UI Kit v12) for Notion integration settings.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  Form,
  Heading,
  Inline,
  Label,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { errorMessage, formatTimestamp, notionTestSummary } from './helpers.jsx';

const pageStyle = xcss({
  padding: 'space.300',
  maxWidth: '840px',
});

const cardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.250',
});

const subSectionStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

function tokenSourceLabel(source) {
  if (source === 'secret') return 'Encrypted storage';
  if (source === 'env') return 'Environment configuration';
  return 'Not configured';
}

function tokenSourceAppearance(source) {
  if (source === 'secret') return 'success';
  if (source === 'env') return 'inprogress';
  return 'default';
}

function AdminPageApp() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [notion, setNotion] = useState({ configured: false, last4: null, savedAt: null, savedBy: null, source: null });
  const [banner, setBanner] = useState(null);
  const [allowedProjectsInput, setAllowedProjectsInput] = useState('');
  const [strictAllowlist, setStrictAllowlist] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyError, setPolicyError] = useState(null);
  const [autoscanHealth, setAutoscanHealth] = useState(null);
  const [portfolio, setPortfolio] = useState(null);
  const [portfolioLoadingMore, setPortfolioLoadingMore] = useState(false);
  const [deletionAudit, setDeletionAudit] = useState([]);
  const [deletionVerification, setDeletionVerification] = useState(null);

  // Token input — intentionally never prefilled and always cleared after save.
  const [tokenInput, setTokenInput] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [tokenError, setTokenError] = useState(null);

  // Clear token confirm modal
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [clearingToken, setClearingToken] = useState(false);
  const [clearError, setClearError] = useState(null);

  // Test connection state
  const [databaseIdInput, setDatabaseIdInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState(null);
  const [testResult, setTestResult] = useState(null);

  const loadSettings = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const res = await invoke('getAdminSettings', {});
      const n = res?.notion || {};
      setNotion({
        configured: Boolean(n.configured),
        last4: typeof n.last4 === 'string' && n.last4 ? n.last4 : null,
        savedAt: n.savedAt || null,
        savedBy: n.savedBy || null,
        source: n.source || null,
      });
      if (res?.defaults?.notionDatabaseId) {
        setDatabaseIdInput((prev) => prev || String(res.defaults.notionDatabaseId));
      }
      setAllowedProjectsInput(Array.isArray(res?.defaults?.allowedProjects) ? res.defaults.allowedProjects.join(', ') : '');
      setStrictAllowlist(Boolean(res?.defaults?.strictAllowlist));
      setAutoscanHealth(res?.autoscanHealth || null);
      const [pRes, logRes] = await Promise.all([
        invoke('getPortfolioSummary', { limit: 50, offset: 0 }).catch(() => null),
        invoke('getSiteAuditLog', {}).catch(() => null),
      ]);
      if (pRes) setPortfolio(pRes);
      if (logRes && Array.isArray(logRes.deletions)) {
        setDeletionAudit(logRes.deletions);
        setDeletionVerification(logRes.verification || null);
      }
    } catch (err) {
      setLoadError(errorMessage(err, 'Failed to load Drift Ledger admin settings.'));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const handleLoadMorePortfolio = async () => {
    if (!portfolio || portfolioLoadingMore || !portfolio.hasMore) return;
    setPortfolioLoadingMore(true);
    try {
      const nextOffset = (portfolio.offset || 0) + (portfolio.limit || 50);
      const more = await invoke('getPortfolioSummary', { limit: 50, offset: nextOffset });
      if (more && Array.isArray(more.projects)) {
        setPortfolio((prev) => ({
          ...more,
          projects: [...((prev && prev.projects) || []), ...more.projects],
          totalProjects: ((prev && prev.projects) || []).length + more.projects.length,
          totalOpenHigh: (prev?.totalOpenHigh || 0) + (more.totalOpenHigh || 0),
          totalExpiringSoon: (prev?.totalExpiringSoon || 0) + (more.totalExpiringSoon || 0),
        }));
      }
    } finally {
      setPortfolioLoadingMore(false);
    }
  };

  const handleSaveToken = async () => {
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setTokenError('Paste a Notion internal integration token before saving.');
      return;
    }
    if (trimmed.length > 200) {
      setTokenError('Notion token must be at most 200 characters.');
      return;
    }
    if (savingToken) return;
    setSavingToken(true);
    setTokenError(null);
    setBanner(null);
    try {
      const res = await invoke('saveNotionToken', { token: trimmed });
      if (res && res.ok === false) {
        setTokenError(res.error || 'Could not save Notion token.');
        return;
      }
      setTokenInput('');
      if (res?.notion) {
        setNotion((prev) => ({
          configured: Boolean(res.notion.configured ?? true),
          last4: typeof res.notion.last4 === 'string' ? res.notion.last4 : prev.last4,
          savedAt: res.notion.savedAt || prev.savedAt,
          savedBy: res.notion.savedBy || prev.savedBy,
          source: res.notion.source || 'secret',
        }));
      }
      setBanner({
        appearance: 'success',
        title: 'Notion token saved',
        body: 'The Notion token was saved (encrypted). Use Test connection below to check a database.',
      });
      await loadSettings({ silent: true });
    } catch (err) {
      setTokenError(errorMessage(err, 'Failed to save Notion token.'));
    } finally {
      setTokenInput('');
      setTestResult(null);
      setSavingToken(false);
    }
  };

  const handleSavePolicy = async () => {
    if (savingPolicy) return;
    setSavingPolicy(true);
    setPolicyError(null);
    setBanner(null);
    try {
      const allowedProjects = allowedProjectsInput
        .split(/[\s,]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const res = await invoke('saveAdminPolicy', { allowedProjects, strictAllowlist });
      setAllowedProjectsInput(Array.isArray(res?.defaults?.allowedProjects) ? res.defaults.allowedProjects.join(', ') : '');
      setStrictAllowlist(Boolean(res?.defaults?.strictAllowlist));
      const strictOn = Boolean(res?.defaults?.strictAllowlist);
      setBanner({
        appearance: 'success',
        title: 'Project allowlist saved',
        body: allowedProjects.length
          ? `Shared Notion integration is now restricted to project(s): ${allowedProjects.join(', ')}.`
          : strictOn
            ? 'Strict allowlist active with empty list: all projects are blocked from Notion until allowlisted.'
            : 'Shared Notion integration is available to all Jira projects on this site.',
      });
      await loadSettings({ silent: true });
    } catch (err) {
      setPolicyError(errorMessage(err, 'Failed to save project allowlist.'));
    } finally {
      setSavingPolicy(false);
    }
  };

  const openClearModal = () => {
    setClearError(null);
    setClearModalOpen(true);
  };

  const closeClearModal = () => {
    if (clearingToken) return;
    setClearModalOpen(false);
    setClearError(null);
  };

  const handleClearToken = async () => {
    if (clearingToken) return;
    setClearingToken(true);
    setClearError(null);
    setBanner(null);
    try {
      const res = await invoke('clearNotionToken', {});
      if (res && res.ok === false) {
        setClearError(res.error || 'Could not clear Notion token.');
        return;
      }
      setClearModalOpen(false);
      setTokenInput('');
      setTestResult(null);
      setNotion({ configured: false, last4: null, savedAt: null, savedBy: null, source: null });
      setBanner({
        appearance: 'information',
        title: 'Stored Notion token cleared',
        body: 'Drift Ledger will skip Notion databases until a new token is saved.',
      });
      await loadSettings({ silent: true });
    } catch (err) {
      setClearError(errorMessage(err, 'Failed to clear Notion token.'));
    } finally {
      setClearingToken(false);
    }
  };

  const handleTestConnection = async () => {
    const dbId = databaseIdInput.trim();
    if (!dbId) {
      setTestError('Enter a Notion database ID to test the connection.');
      return;
    }
    if (testing) return;
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      const res = await invoke('testNotionConnection', { databaseId: dbId });
      setTestResult(res || { ok: false, warnings: [] });
    } catch (err) {
      setTestError(errorMessage(err, 'Failed to test Notion connection.'));
    } finally {
      setTesting(false);
    }
  };

  const sampleIds = Array.isArray(testResult?.sampleRequirementIds) ? testResult.sampleRequirementIds : [];
  const testWarnings = Array.isArray(testResult?.warnings) ? testResult.warnings : [];

  return (
    <Box xcss={pageStyle}>
      <Stack space="space.300">
        {/* Header */}
        <Inline spread="space-between" alignBlock="center" shouldWrap space="space.200">
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Heading size="large">Drift Ledger settings</Heading>
              <Lozenge appearance="inprogress">Admin</Lozenge>
            </Inline>
            <Text size="small" color="color.text.subtle">
              Connect Drift Ledger to Notion so project teams can check Jira work against Notion requirement databases.
            </Text>
          </Stack>
          <Button appearance="subtle" isDisabled={loading} onClick={() => loadSettings()}>
            Refresh
          </Button>
        </Inline>

        {loadError ? (
          <SectionMessage appearance="error" title="Could not load settings">
            <Text>{loadError}</Text>
          </SectionMessage>
        ) : null}

        {banner ? (
          <SectionMessage appearance={banner.appearance} title={banner.title}>
            <Text>{banner.body}</Text>
          </SectionMessage>
        ) : null}

        {loading ? (
          <Box xcss={cardStyle}>
            <Inline space="space.150" alignBlock="center">
              <Spinner size="medium" />
              <Text>Loading Drift Ledger settings...</Text>
            </Inline>
          </Box>
        ) : loadError ? null : (
          <Stack space="space.250">
            <Box xcss={cardStyle}>
              <Stack space="space.250">
                {/* Notion connection header & status */}
                <Stack space="space.100">
                  <Heading size="medium">Notion connection</Heading>

                  <Box xcss={subSectionStyle}>
                    <Stack space="space.075">
                      <Inline space="space.150" alignBlock="center" shouldWrap>
                        <Text size="small" weight="semibold">
                          Token status:
                        </Text>
                        <Lozenge appearance={notion.configured ? tokenSourceAppearance(notion.source) : 'default'}>
                          {notion.configured ? `Connected (${tokenSourceLabel(notion.source)})` : 'No token saved'}
                        </Lozenge>
                      </Inline>
                      <Inline space="space.200" alignBlock="center" shouldWrap>
                        <Text size="small" color="color.text.subtle">
                          Token ending: {notion.last4 ? `••••${notion.last4}` : '—'}
                        </Text>
                        <Text size="small" color="color.text.subtle">
                          Saved at: {notion.savedAt ? formatTimestamp(notion.savedAt) : '—'}
                        </Text>
                        {notion.savedBy ? (
                          <Text size="small" color="color.text.subtle">
                            Saved by: {notion.savedBy}
                          </Text>
                        ) : null}
                      </Inline>
                    </Stack>
                  </Box>

                  <SectionMessage appearance="warning" title="Site-wide token scope">
                    <Text size="small">
                      Any allowed Jira project can scan databases shared with this Notion integration token. Use the Project access allowlist below to restrict which projects may read Notion.
                    </Text>
                  </SectionMessage>

                  <SectionMessage appearance="information" title="How to connect Notion">
                    <Stack space="space.050">
                      <Text size="small">1. In Notion, create an internal integration with Read content capability and copy its token.</Text>
                      <Text size="small">2. Open your requirements database in Notion and add the integration under … → Connections.</Text>
                      <Text size="small">3. Paste the token below and save. Tokens are encrypted at rest and never displayed again (only the last 4 characters appear).</Text>
                    </Stack>
                  </SectionMessage>
                </Stack>

                {/* Save / Clear token form */}
                <Form onSubmit={handleSaveToken}>
                  <Stack space="space.150">
                    {tokenError ? (
                      <SectionMessage appearance="error" title="Could not save token">
                        <Text>{tokenError}</Text>
                      </SectionMessage>
                    ) : null}

                    <Stack space="space.050">
                      <Label labelFor="notion-token-input">Notion internal integration token</Label>
                      <Textfield
                        name="notionToken"
                        id="notion-token-input"
                        type="password"
                        value={tokenInput}
                        maxLength={200}
                        placeholder="Paste token (ntn_... or secret_...)"
                        isDisabled={savingToken}
                        onChange={(e) => {
                          setTokenInput(e.target.value);
                          if (tokenError) setTokenError(null);
                        }}
                      />
                      <Text size="small" color="color.text.subtle">
                        For security this field is always empty and clears after saving. Notion tokens start with ntn_ or
                        secret_.
                      </Text>
                    </Stack>

                    <Inline space="space.100" alignBlock="center">
                      <ButtonGroup>
                        <Button type="submit" appearance="primary" isDisabled={savingToken || !tokenInput.trim()}>
                          {savingToken ? 'Saving...' : 'Save token'}
                        </Button>
                        <Button
                          appearance="danger"
                          isDisabled={savingToken || clearingToken || notion.source !== 'secret'}
                          onClick={openClearModal}
                        >
                          Clear token
                        </Button>
                      </ButtonGroup>
                      {savingToken ? <Spinner size="small" /> : null}
                    </Inline>
                  </Stack>
                </Form>

                {/* Project access allowlist */}
                <Box xcss={subSectionStyle}>
                  <Stack space="space.150">
                    <Stack space="space.050">
                      <Inline space="space.100" alignBlock="center" shouldWrap>
                        <Heading size="small">Project access allowlist</Heading>
                        <Lozenge appearance={strictAllowlist || allowedProjectsInput.trim() ? 'success' : 'moved'}>
                          {strictAllowlist
                            ? 'Strict allowlist active'
                            : allowedProjectsInput.trim()
                              ? 'Allowlist restricted'
                              : 'Open to all projects'}
                        </Lozenge>
                      </Inline>
                      <Text size="small" color="color.text.subtle">
                        Restrict Notion scanning to specific Jira project keys (comma-separated, e.g. DL, MKT). Enable strict mode to deny all unlisted projects even when the list is empty.
                      </Text>
                    </Stack>
                    {policyError ? (
                      <SectionMessage appearance="error" title="Could not save allowlist">
                        <Text>{policyError}</Text>
                      </SectionMessage>
                    ) : null}
                    <Form onSubmit={handleSavePolicy}>
                      <Stack space="space.075">
                        <Label labelFor="allowed-projects-input">Allowed project keys</Label>
                        <Inline space="space.100" alignBlock="center">
                          <Textfield
                            id="allowed-projects-input"
                            name="allowedProjects"
                            value={allowedProjectsInput}
                            placeholder="e.g. DL, MKT (or leave empty)"
                            isDisabled={savingPolicy}
                            onChange={(e) => setAllowedProjectsInput(e.target.value)}
                          />
                          <Button type="submit" appearance="default" isDisabled={savingPolicy}>
                            {savingPolicy ? 'Saving...' : 'Save allowlist'}
                          </Button>
                        </Inline>
                        <Checkbox
                          name="strictAllowlist"
                          label="Strict allowlist mode (block all unlisted projects even if list is empty)"
                          isChecked={strictAllowlist}
                          isDisabled={savingPolicy}
                          onChange={(e) => setStrictAllowlist(Boolean(e.target.checked))}
                        />
                      </Stack>
                    </Form>
                  </Stack>
                </Box>

                {/* Test connection */}
                <Box xcss={subSectionStyle}>
                  <Stack space="space.150">
                    <Stack space="space.050">
                      <Heading size="small">Test connection</Heading>
                      <Text size="small" color="color.text.subtle">
                        Reads up to 10 rows from a Notion database (nothing is changed) to check that the token works and
                        the database is shared with it. When no default database ID is set yet, a successful test saves it as the initial suggestion.
                      </Text>
                    </Stack>

                  {testError ? (
                    <SectionMessage appearance="error" title="Connection test error">
                      <Text>{testError}</Text>
                    </SectionMessage>
                  ) : null}

                  <Form onSubmit={handleTestConnection}>
                    <Stack space="space.100">
                      <Label labelFor="test-notion-db-input">Notion database ID</Label>
                      <Inline space="space.100" alignBlock="center">
                        <Textfield
                          id="test-notion-db-input"
                          name="testNotionDatabaseId"
                          value={databaseIdInput}
                          placeholder="e.g. 12345678-1234-1234-1234-1234567890ab"
                          isDisabled={testing}
                          onChange={(e) => {
                            setDatabaseIdInput(e.target.value);
                            if (testError) setTestError(null);
                          }}
                        />
                        <Button type="submit" appearance="default" isDisabled={testing || !databaseIdInput.trim()}>
                          {testing ? 'Testing...' : 'Test connection'}
                        </Button>
                        {testing ? <Spinner size="small" /> : null}
                      </Inline>
                    </Stack>
                  </Form>

                  {testResult ? (
                    <Stack space="space.150">
                      <SectionMessage
                        appearance={testResult.ok ? 'success' : 'error'}
                        title={testResult.ok ? 'Connection succeeded' : 'Connection failed'}
                      >
                        <Stack space="space.075">
                          {testResult.ok ? (
                            <Text>{notionTestSummary(testResult)}</Text>
                          ) : (
                            <Text>{testResult.error || 'Notion did not accept the request.'}</Text>
                          )}
                          {!testResult.ok ? null : sampleIds.length > 0 ? (
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              <Text size="small" weight="semibold">
                                Requirement IDs found:
                              </Text>
                              {sampleIds.map((reqId, idx) => (
                                <Lozenge key={`sample-req-${idx}`} appearance="inprogress">
                                  {reqId}
                                </Lozenge>
                              ))}
                            </Inline>
                          ) : (
                            <Text size="small" color="color.text.subtle">
                              No requirement IDs (REQ-…) found in the rows read. Check the database has a REQ-ID column.
                            </Text>
                          )}
                        </Stack>
                      </SectionMessage>

                      {testWarnings.length > 0 ? (
                        <SectionMessage appearance="warning" title="Warnings">
                          <Stack space="space.050">
                            {testWarnings.map((w, idx) => (
                              <Text key={`test-warn-${idx}`} size="small">
                                {w}
                              </Text>
                            ))}
                          </Stack>
                        </SectionMessage>
                      ) : null}
                    </Stack>
                  ) : null}
                </Stack>
              </Box>
            </Stack>
          </Box>

          <Box xcss={cardStyle}>
            <Stack space="space.150">
              <Heading size="medium">Background auto-scan health</Heading>
              <Inline space="space.200" alignBlock="center" shouldWrap>
                <Text size="small">
                  Registered projects: {autoscanHealth?.registeredCount ?? 0}
                </Text>
                <Text size="small" color="color.text.subtle">
                  Last run: {autoscanHealth?.lastRunAt ? formatTimestamp(autoscanHealth.lastRunAt) : 'Not run yet'}
                </Text>
                {typeof autoscanHealth?.durationMs === 'number' ? (
                  <Text size="small" color="color.text.subtle">
                    Duration: {autoscanHealth.durationMs} ms
                  </Text>
                ) : null}
                {autoscanHealth?.timedOut ? <Lozenge appearance="moved">Timed out (resuming via cursor)</Lozenge> : null}
              </Inline>
              {Array.isArray(autoscanHealth?.failed) && autoscanHealth.failed.length > 0 ? (
                <SectionMessage appearance="warning" title="Projects with background scan errors">
                  <Stack space="space.050">
                    {autoscanHealth.failed.map((item, idx) => (
                      <Text key={`autoscan-err-${idx}`} size="small">
                        {`${item.projectKey}: ${item.error}`}
                      </Text>
                    ))}
                  </Stack>
                </SectionMessage>
              ) : (
                <Text size="small" color="color.text.subtle">
                  No background scan failures recorded.
                </Text>
              )}
            </Stack>
          </Box>
          <Box xcss={cardStyle}>
            <Stack space="space.150">
              <Inline spread="space-between" alignBlock="center" shouldWrap>
                <Heading size="medium">Cross-project portfolio risk &amp; MTTR</Heading>
                {portfolio ? (
                  <Inline space="space.075">
                    <Lozenge appearance={portfolio.totalOpenHigh > 0 ? 'removed' : 'success'}>
                      {`${portfolio.totalOpenHigh || 0} High risks across ${portfolio.totalProjects || 0} project(s)`}
                    </Lozenge>
                    {portfolio.totalExpiringSoon > 0 ? (
                      <Lozenge appearance="moved">{`${portfolio.totalExpiringSoon} Ack expiring ≤7d`}</Lozenge>
                    ) : null}
                  </Inline>
                ) : null}
              </Inline>
              {portfolio && Array.isArray(portfolio.projects) && portfolio.projects.length > 0 ? (
                <Stack space="space.100">
                  {portfolio.projects.map((p) => (
                    <Box key={`port-${p.projectKey}`} xcss={subSectionStyle}>
                      <Inline spread="space-between" alignBlock="center" shouldWrap>
                        <Inline space="space.100" alignBlock="center" shouldWrap>
                          <Lozenge appearance="inprogress">{p.projectKey}</Lozenge>
                          <Lozenge appearance={p.scoreValue >= 80 ? 'success' : p.scoreValue >= 50 ? 'moved' : 'removed'}>
                            {`${p.scoreValue}/100`}
                          </Lozenge>
                          <Text size="small">{`High: ${p.openHigh || 0} · Open: ${p.openTotal || 0} · Avg age: ${p.avgOpenDays || 0}d`}</Text>
                        </Inline>
                        <Text size="small" color="color.text.subtle">
                          {p.lastScanAt ? `Scanned ${formatTimestamp(p.lastScanAt)}` : '—'}
                        </Text>
                      </Inline>
                    </Box>
                  ))}
                  {portfolio.hasMore ? (
                    <Box>
                      <Button appearance="default" spacing="compact" isDisabled={portfolioLoadingMore} onClick={handleLoadMorePortfolio}>
                        {portfolioLoadingMore ? 'Loading more projects...' : `Load next projects (${portfolio.projects.length}/${portfolio.totalIndexed || '?'})`}
                      </Button>
                    </Box>
                  ) : null}
                </Stack>
              ) : (
                <Text size="small" color="color.text.subtle">
                  Run scans across projects to populate executive risk &amp; drift MTTR metrics.
                </Text>
              )}
            </Stack>
          </Box>

          <Box xcss={cardStyle}>
            <Stack space="space.150">
              <Inline spread="space-between" alignBlock="center" shouldWrap>
                <Heading size="medium">Immutable deletion audit log</Heading>
                {deletionVerification ? (
                  <Lozenge appearance={deletionVerification.verified ? 'success' : 'removed'}>
                    {deletionVerification.verified ? `Chain verified (${deletionVerification.count || 0})` : 'Chain mismatch'}
                  </Lozenge>
                ) : null}
              </Inline>
              {deletionAudit.length > 0 ? (
                <Stack space="space.075">
                  {deletionAudit.slice(0, 10).map((d, idx) => (
                    <Text key={`del-audit-${idx}`} size="small">
                      {`${formatTimestamp(d.at) || d.at} — ${d.projectKey} cleared (${d.deletedEntries || 0} entries, headHash: ${d.deletedHeadHash ? `${d.deletedHeadHash.slice(0, 12)}…` : 'none'}) by ${d.by || 'admin'}`}
                    </Text>
                  ))}
                </Stack>
              ) : (
                <Text size="small" color="color.text.subtle">
                  No project ledger deletions recorded on this site.
                </Text>
              )}
            </Stack>
          </Box>
        </Stack>
        )}
      </Stack>

      {/* Clear Token Confirmation Modal */}
      <ModalTransition>
        {clearModalOpen ? (
          <Modal onClose={closeClearModal} width="small">
            <ModalHeader>
              <ModalTitle>Clear stored Notion token</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {clearError ? (
                  <SectionMessage appearance="error" title="Could not clear token">
                    <Text>{clearError}</Text>
                  </SectionMessage>
                ) : null}

                <SectionMessage appearance="warning" title="Confirm token removal">
                  <Text>
                    This removes the saved Notion token. Drift Ledger scans will skip Notion databases until a new
                    token is saved{autoscanHealth?.registeredCount ? ` (${autoscanHealth.registeredCount} project(s) currently have background auto-scan enabled)` : ''}.
                  </Text>
                </SectionMessage>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={clearingToken} onClick={closeClearModal}>
                Cancel
              </Button>
              <Button appearance="danger" isDisabled={clearingToken} onClick={handleClearToken}>
                {clearingToken ? 'Clearing...' : 'Clear token'}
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
    <AdminPageApp />
  </React.StrictMode>,
);
