/**
 * Drift Ledger — Forge function entry point: UI resolver handler + Rovo action handlers.
 * Created 2026-12-06.
 */
'use strict';

// Required first so its module-load timestamp marks the start of bundle evaluation (cold-start metric).
require('./timing');
const { handler } = require('./resolvers');
const actions = require('./actions');

module.exports = {
  handler,
  listDrift: actions.listDrift,
  explainDrift: actions.explainDrift,
  traceIssue: actions.traceIssue,
  linkRequirement: actions.linkRequirement,
  createFixTask: actions.createFixTask,
};
