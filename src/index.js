/**
 * Drift Ledger — Forge function entry point: UI resolver handler + Rovo action handlers.
 * Created 2026-12-06.
 */
'use strict';

// Required first so its module-load timestamp marks the start of bundle evaluation (cold-start metric).
require('./timing');
const { handler } = require('./resolvers');
const actions = require('./actions');
const { createService } = require('./service');
const { withTiming } = require('./timing');

const scheduledScan = async () =>
  withTiming('scheduledScan', () => createService({ asApp: true }), (svc) => svc().runScheduledScans());

const onIssueUpdated = async (event) =>
  withTiming('onIssueUpdated', () => createService({ asApp: true }), (svc) => svc().handleIssueUpdatedEvent(event));

module.exports = {
  handler,
  listDrift: actions.listDrift,
  explainDrift: actions.explainDrift,
  traceIssue: actions.traceIssue,
  linkRequirement: actions.linkRequirement,
  createFixTask: actions.createFixTask,
  acknowledgeDrift: actions.acknowledgeDrift,
  portfolioSummary: actions.portfolioSummary,
  runScan: actions.runScan,
  scheduledScan,
  onIssueUpdated,
};
