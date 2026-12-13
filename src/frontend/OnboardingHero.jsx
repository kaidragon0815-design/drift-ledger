/**
 * Drift Ledger — First-run Onboarding Hero with 4-industry instant 3-second drift contrast switcher.
 * Created 2026-12-06.
 */
import React, { useState } from 'react';
import {
  Box,
  Button,
  Heading,
  Icon,
  Inline,
  Link,
  Lozenge,
  Spinner,
  Stack,
  Text,
  xcss,
} from '@forge/react';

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

const setupModeCardStyle = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
  flexGrow: 1,
  width: '45%',
  minWidth: '240px',
});

const staleCardStyle = xcss({
  backgroundColor: 'color.background.danger',
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  flexGrow: 1,
  width: '45%',
  minWidth: '240px',
});

const latestCardStyle = xcss({
  backgroundColor: 'color.background.success',
  borderColor: 'color.border.success',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  flexGrow: 1,
  width: '45%',
  minWidth: '240px',
});

const EXAMPLE_CATCHES = [
  {
    key: 'campaign',
    label: 'Campaign',
    badge: 'Done & stale',
    headline: 'DL-14 [Done] · REQ-C01 Promo Discount Drift',
    builtLabel: 'Built against (Jira baseline)',
    builtValue: 'Discount: 20%',
    nowLabel: 'Now required (latest brief)',
    nowValue: 'Discount: 25%',
    impact: 'Discount (%) shifted by +5 percentage points (20% → 25%) after creative sign-off. Zero LLM guesswork — every diff links to exact evidence.',
  },
  {
    key: 'mold-eco',
    label: 'Mold ECO',
    badge: 'CNC scrap risk',
    headline: 'DL-22 [In Progress] · ECO-0417 Cavity Tolerance Drift',
    builtLabel: 'Built against (Rev C baseline)',
    builtValue: 'Rev C · ±0.08 mm',
    nowLabel: 'Now required (Rev D ECO)',
    nowValue: 'Rev D · ±0.05 mm',
    impact: 'Tolerance tightened by -37.5% (0.08mm → 0.05mm, metric/imperial & fullwidth equivalents normalized) — blocks tooling release before scrap.',
  },
  {
    key: 'print-proof',
    label: 'Print Proof',
    badge: 'Reprint risk',
    headline: 'DL-31 [In Progress] · REQ-P02 Approved Print Proof',
    builtLabel: 'Built against (attached file)',
    builtValue: 'box_draft_v3.ai',
    nowLabel: 'Now required (signed proof)',
    nowValue: 'box_approved_v4.ai',
    impact: 'Jira attachment cross-check flags unapproved draft proofs & Pantone spot color drift before plate-making.',
  },
  {
    key: 'insurance',
    label: 'Insurance',
    badge: 'Compliance gate',
    headline: 'DL-40 [In Progress] · REQ-I05 SME Policy Coverage',
    builtLabel: 'Built against (Terms 2026.1)',
    builtValue: 'Limit: TWD 5,000,000',
    nowLabel: 'Now required (Terms 2026.2)',
    nowValue: 'Limit: TWD 8,000,000',
    impact: 'Coverage limit variance +3,000,000 (+60.0%) caught against effective policy date; historical policies before effectiveDate never false-alarm.',
  },
];

export function OnboardingHero({
  onboarding = {},
  heroPreviewLoading = false,
  scanning = false,
  onQuickDemoPreview,
  onOpenDemoModal,
}) {
  const [selectedExample, setSelectedExample] = useState(0);
  const example = EXAMPLE_CATCHES[selectedExample] || EXAMPLE_CATCHES[0];

  return (
    <Box xcss={heroCardStyle}>
      <Stack space="space.250">
        <Stack space="space.100">
          <Heading size="xlarge">See where work drifted from the brief</Heading>
          <Text>
            Specs and terms change after Jira work starts—or even after an item is marked Done. Drift Ledger
            deterministically checks every Jira work item against Confluence or Notion and blocks risky releases before launch.
          </Text>
          <Inline space="space.150" alignBlock="center" shouldWrap>
            <Button
              appearance="primary"
              isDisabled={heroPreviewLoading || scanning}
              onClick={onQuickDemoPreview}
            >
              {heroPreviewLoading ? 'Loading demo preview...' : 'Load demo (preview)'}
            </Button>
            <Button appearance="subtle" isDisabled={heroPreviewLoading || scanning} onClick={onOpenDemoModal}>
              Demo options
            </Button>
            {heroPreviewLoading ? <Spinner size="small" /> : null}
          </Inline>
        </Stack>

        {/* 3-second visual proof card with 4-industry instant switcher */}
        <Box xcss={checklistBoxStyle}>
          <Stack space="space.150">
            <Inline spread="space-between" alignBlock="center" shouldWrap>
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Lozenge appearance="removed">HIGH</Lozenge>
                <Lozenge appearance="removed">Ship Gate: Blocked</Lozenge>
                <Lozenge appearance="moved">{example.badge}</Lozenge>
                <Text weight="semibold">{example.headline}</Text>
              </Inline>
              <Inline space="space.050" alignBlock="center" shouldWrap>
                {EXAMPLE_CATCHES.map((ex, idx) => (
                  <Button
                    key={ex.key}
                    appearance={idx === selectedExample ? 'default' : 'subtle'}
                    spacing="compact"
                    onClick={() => setSelectedExample(idx)}
                  >
                    {ex.label}
                  </Button>
                ))}
              </Inline>
            </Inline>
            <Inline space="space.150" alignBlock="stretch" grow="fill" shouldWrap>
              <Box xcss={staleCardStyle}>
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle" weight="semibold">
                    {example.builtLabel}
                  </Text>
                  <Heading size="small">{example.builtValue}</Heading>
                </Stack>
              </Box>
              <Box xcss={latestCardStyle}>
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle" weight="semibold">
                    {example.nowLabel}
                  </Text>
                  <Heading size="small">{example.nowValue}</Heading>
                </Stack>
              </Box>
            </Inline>
            <Text size="small" color="color.text.subtle">
              {example.impact}
            </Text>
          </Stack>
        </Box>

        {/* Two setup modes side by side */}
        <Inline space="space.150" alignBlock="stretch" grow="fill" shouldWrap>
          <Box xcss={setupModeCardStyle}>
            <Stack space="space.050">
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Text weight="semibold">Confluence Native (Zero-Egress)</Text>
                <Lozenge appearance="success">0 external calls</Lozenge>
              </Inline>
              <Text size="small" color="color.text.subtle">
                Paste Confluence page IDs or URLs in Settings below. Works immediately with zero tokens and zero external network traffic.
              </Text>
            </Stack>
          </Box>
          <Box xcss={setupModeCardStyle}>
            <Stack space="space.050">
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Text weight="semibold">Notion Read-Only (Opt-in)</Text>
                <Lozenge appearance="default">Single read-only egress</Lozenge>
              </Inline>
              <Text size="small" color="color.text.subtle">
                Connect a Notion database ID after an admin saves a read-only integration token in{' '}
                <Link href="/jira/settings/apps" openNewTab>
                  Jira settings &gt; Apps &gt; Drift Ledger settings
                </Link>
                .
              </Text>
            </Stack>
          </Box>
        </Inline>

        {/* 3-step onboarding checklist */}
        <Box xcss={checklistBoxStyle}>
          <Stack space="space.100">
            <Text weight="semibold">Quick 3-step setup</Text>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Icon glyph="status-success" color="color.icon.success" size="small" label="Completed" />
              <Text weight="semibold">1. Project navigation enabled</Text>
              <Lozenge appearance="success">Ready</Lozenge>
            </Inline>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Icon
                glyph={onboarding.sourcesConfigured ? 'status-success' : 'check-circle-unchecked'}
                color={onboarding.sourcesConfigured ? 'color.icon.success' : 'color.icon.subtle'}
                size="small"
                label={onboarding.sourcesConfigured ? 'Completed' : 'Pending'}
              />
              <Text weight="semibold">2. Connect Confluence page or Notion DB below</Text>
              <Lozenge appearance={onboarding.sourcesConfigured ? 'success' : 'default'}>
                {onboarding.sourcesConfigured ? 'Done' : 'To do'}
              </Lozenge>
              {onboarding.notionConfigured ? <Lozenge appearance="success">Notion token configured</Lozenge> : null}
            </Inline>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Icon
                glyph={onboarding.hasScan ? 'status-success' : 'check-circle-unchecked'}
                color={onboarding.hasScan ? 'color.icon.success' : 'color.icon.subtle'}
                size="small"
                label={onboarding.hasScan ? 'Completed' : 'Pending'}
              />
              <Text weight="semibold">3. Click Run scan above to compute your first Drift Score</Text>
              <Lozenge appearance={onboarding.hasScan ? 'success' : 'default'}>
                {onboarding.hasScan ? 'Done' : 'To do'}
              </Lozenge>
            </Inline>
          </Stack>
        </Box>
      </Stack>
    </Box>
  );
}
