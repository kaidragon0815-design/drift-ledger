/**
 * Created 2026-12-06.
 * Drift Ledger — Jira Admin Page (jira:adminPage, UI Kit v12) for Notion integration settings.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Form,
  Heading,
  Inline,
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
import { errorMessage, formatTimestamp } from './helpers.jsx';

const pageStyle = xcss({
  padding: 'space.300',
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
  if (source === 'secret') return 'Stored secret (Forge KVS)';
  if (source === 'env') return 'Environment variable (NOTION_TOKEN)';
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
  const [notion, setNotion] = useState({ configured: false, last4: null, savedAt: null, source: null });
  const [banner, setBanner] = useState(null);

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
        source: n.source || null,
      });
      if (res?.defaults?.notionDatabaseId) {
        setDatabaseIdInput((prev) => prev || String(res.defaults.notionDatabaseId));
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
          source: res.notion.source || 'secret',
        }));
      }
      setBanner({
        appearance: 'success',
        title: 'Notion token saved',
        body: 'The Notion internal integration token was saved to encrypted Forge secret storage.',
      });
      await loadSettings({ silent: true });
    } catch (err) {
      setTokenError(errorMessage(err, 'Failed to save Notion token.'));
    } finally {
      setSavingToken(false);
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
      setBanner({
        appearance: 'information',
        title: 'Stored Notion token cleared',
        body: 'Removed the stored Notion token from Forge secret storage.',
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
              Manage global requirement source connections for Drift Ledger across Jira projects.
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
        ) : (
          <Box xcss={cardStyle}>
            <Stack space="space.250">
              {/* Notion connection header & status */}
              <Stack space="space.100">
                <Inline spread="space-between" alignBlock="center" shouldWrap space="space.100">
                  <Heading size="medium">Notion connection</Heading>
                  <Lozenge appearance={notion.configured ? 'success' : 'default'}>
                    {notion.configured ? 'Configured' : 'Not configured'}
                  </Lozenge>
                </Inline>

                <Box xcss={subSectionStyle}>
                  <Stack space="space.075">
                    <Inline space="space.150" alignBlock="center" shouldWrap>
                      <Text size="small" weight="semibold">
                        Status:
                      </Text>
                      <Lozenge appearance={notion.configured ? 'success' : 'default'}>
                        {notion.configured ? 'Connected token available' : 'No token stored'}
                      </Lozenge>
                      <Text size="small" weight="semibold">
                        Source:
                      </Text>
                      <Lozenge appearance={tokenSourceAppearance(notion.source)}>
                        {tokenSourceLabel(notion.source)}
                      </Lozenge>
                    </Inline>
                    <Inline space="space.200" alignBlock="center" shouldWrap>
                      <Text size="small" color="color.text.subtle">
                        Token ending: {notion.last4 ? `••••${notion.last4}` : '—'}
                      </Text>
                      <Text size="small" color="color.text.subtle">
                        Saved at: {notion.savedAt ? formatTimestamp(notion.savedAt) : '—'}
                      </Text>
                    </Inline>
                  </Stack>
                </Box>

                <SectionMessage appearance="information" title="How to connect Notion">
                  <Text>
                    Create a Notion internal integration in Notion settings, share your requirements database with that
                    integration (Connect to integration), and paste the integration token below. The token is stored in
                    Forge encrypted secret storage and is never shown back in the UI.
                  </Text>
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
                    <Text weight="semibold">Notion internal integration token</Text>
                    <Textfield
                      name="notionToken"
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
                      Never prefilled; the field clears immediately after saving. Expected format starts with ntn_ or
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
                        isDisabled={savingToken || clearingToken || !notion.configured}
                        onClick={openClearModal}
                      >
                        Clear token
                      </Button>
                    </ButtonGroup>
                    {savingToken ? <Spinner size="small" /> : null}
                  </Inline>
                </Stack>
              </Form>

              {/* Test connection */}
              <Box xcss={subSectionStyle}>
                <Stack space="space.150">
                  <Stack space="space.050">
                    <Heading size="small">Test connection</Heading>
                    <Text size="small" color="color.text.subtle">
                      Run a read-only query (up to 10 rows) against a shared Notion database to verify credentials and
                      schema before scanning a project.
                    </Text>
                  </Stack>

                  {testError ? (
                    <SectionMessage appearance="error" title="Connection test error">
                      <Text>{testError}</Text>
                    </SectionMessage>
                  ) : null}

                  <Form onSubmit={handleTestConnection}>
                    <Stack space="space.100">
                      <Text weight="semibold">Notion database ID</Text>
                      <Inline space="space.100" alignBlock="center">
                        <Textfield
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
                          <Text>
                            Database: {testResult.databaseTitle || '(untitled database)'} | Rows checked:{' '}
                            {testResult.rowCount ?? 0}
                          </Text>
                          {sampleIds.length > 0 ? (
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              <Text size="small" weight="semibold">
                                Sample REQ IDs:
                              </Text>
                              {sampleIds.map((reqId, idx) => (
                                <Lozenge key={`sample-req-${idx}`} appearance="inprogress">
                                  {reqId}
                                </Lozenge>
                              ))}
                            </Inline>
                          ) : (
                            <Text size="small" color="color.text.subtle">
                              Sample REQ IDs: none detected in checked rows.
                            </Text>
                          )}
                          {!testResult.ok && testResult.error ? <Text>{testResult.error}</Text> : null}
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
                    This removes the Notion token saved in Forge secret storage. Projects relying on Notion databases
                    will skip Notion during scans until a new token is saved (unless a NOTION_TOKEN environment
                    variable is set).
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
