/**
 * Drift Ledger — First-run Onboarding Hero with 3-second instant drift contrast card.
 * Created 2026-12-06.
 */
import React from 'react';
import {
  Box,
  Button,
  Grid,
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

const staleCardStyle = xcss({
  backgroundColor: 'color.background.danger',
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
});

const latestCardStyle = xcss({
  backgroundColor: 'color.background.success',
  borderColor: 'color.border.success',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
});

export function OnboardingHero({
  onboarding = {},
  heroPreviewLoading = false,
  scanning = false,
  onQuickDemoPreview,
  onOpenDemoModal,
}) {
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

        {/* 3-second visual proof card: instant stale vs latest diff preview */}
        <Box xcss={checklistBoxStyle}>
          <Stack space="space.150">
            <Inline space="space.075" alignBlock="center" shouldWrap>
              <Lozenge appearance="removed">HIGH</Lozenge>
              <Lozenge appearance="removed">Ship Gate: Blocked</Lozenge>
              <Text weight="semibold">Example catch — DL-14 [Done] · REQ-C01 Promo Discount Drift</Text>
            </Inline>
            <Grid templateColumns="1fr 1fr" columnGap="space.150">
              <Box xcss={staleCardStyle}>
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle" weight="semibold">
                    Built against (Jira baseline)
                  </Text>
                  <Heading size="small">Discount: 20%</Heading>
                </Stack>
              </Box>
              <Box xcss={latestCardStyle}>
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle" weight="semibold">
                    Now required (latest brief)
                  </Text>
                  <Heading size="small">Discount: 25%</Heading>
                </Stack>
              </Box>
            </Grid>
            <Text size="small" color="color.text.subtle">
              Discount (%) shifted by +5 percentage points (20% → 25%) after launch sign-off. Zero LLM guessing — every diff links to exact evidence.
            </Text>
          </Stack>
        </Box>

        {/* Two setup modes side by side */}
        <Grid templateColumns="1fr 1fr" columnGap="space.150">
          <Box xcss={checklistBoxStyle}>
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
          <Box xcss={checklistBoxStyle}>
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
        </Grid>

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
