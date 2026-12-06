/**
 * Drift Ledger — shared issue-trace loading for the issue panel and the issue context module:
 * one getIssueTrace call per issue key (in-flight de-duplication survives React StrictMode double
 * effects), a skeleton that renders before the call returns, and the evidence cell with Show more/less.
 * Created 2026-12-06.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Heading, Inline, Link, Lozenge, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { errorMessage, evidenceView } from './helpers.jsx';

/** issueKey → in-flight getIssueTrace promise (removed once settled, so Refresh always re-fetches). */
const inflight = new Map();

export function requestTrace(issueKey, { force = false } = {}) {
  if (!force && inflight.has(issueKey)) return inflight.get(issueKey);
  const p = invoke('getIssueTrace', { issueKey });
  inflight.set(issueKey, p);
  const clear = () => {
    if (inflight.get(issueKey) === p) inflight.delete(issueKey);
  };
  p.then(clear, clear);
  return p;
}

/**
 * Loads the trace for `issueKey` (a string; re-runs only when the string changes, never on other
 * context updates). Ignores late responses for a previous key and updates after unmount.
 */
export function useIssueTrace(issueKey) {
  const [trace, setTrace] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const mounted = useRef(true);
  const currentKey = useRef(issueKey);
  currentKey.current = issueKey;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async ({ force = false, silent = false } = {}) => {
      if (!issueKey) return null;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await requestTrace(issueKey, { force });
        if (mounted.current && currentKey.current === issueKey) setTrace(res);
        return res;
      } catch (err) {
        if (mounted.current && currentKey.current === issueKey) setError(errorMessage(err, 'Failed to load issue drift trace.'));
        return null;
      } finally {
        if (!silent && mounted.current && currentKey.current === issueKey) setLoading(false);
      }
    },
    [issueKey],
  );

  useEffect(() => {
    if (issueKey) load();
  }, [issueKey, load]);

  return { trace, loading, error, reload: load };
}

/** Rendered immediately (before product context and before the resolver returns). */
export function TraceSkeleton({ issueKey, compact = false }) {
  return (
    <Stack space="space.100">
      {compact ? null : (
        <Inline space="space.100" alignBlock="center">
          <Heading size="small">Drift Ledger</Heading>
          {issueKey ? <Lozenge appearance="inprogress">{issueKey}</Lozenge> : null}
        </Inline>
      )}
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Loading" />
        <Text size="small">Checking requirement drift…</Text>
      </Inline>
    </Stack>
  );
}

/** Evidence lines for one finding: max 2 lines of ~90 chars collapsed, with a per-finding toggle and source links. */
export function EvidenceCell({ findingId, evidence, expanded, onToggle }) {
  const view = evidenceView(evidence, { expanded: Boolean(expanded) });
  return (
    <Stack space="space.050">
      {view.items.map((item, idx) => (
        <Text key={`${findingId}-ev-${idx}`} size="small">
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
      {view.canToggle ? (
        <Inline space="space.100" alignBlock="center">
          {view.hiddenCount > 0 ? <Text size="small" color="color.text.subtle">{`+${view.hiddenCount} more`}</Text> : null}
          <Button appearance="subtle" spacing="compact" onClick={() => onToggle(findingId)}>
            {expanded ? 'Show less' : 'Show more'}
          </Button>
        </Inline>
      ) : null}
    </Stack>
  );
}
