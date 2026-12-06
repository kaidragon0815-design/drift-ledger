/**
 * Drift Ledger tests — shared builders. Created 2026-12-06.
 */
'use strict';

const { buildSnapshot } = require('../../src/engine/model');

const NOW = '2026-12-06T01:00:00.000Z';

function req(over = {}) {
  return {
    id: 'REQ-1',
    source: 'confluence',
    sourceRef: 'confluence:123#REQ-1',
    title: 'Test requirement',
    version: 1,
    status: 'active',
    updatedAt: '2026-11-01T00:00:00.000Z',
    updatedBy: 'pm',
    pack: 'core',
    fields: { color: 'red' },
    acceptance: ['works'],
    ...over,
  };
}

/** Work item linked to `linkedReq` (snapshot captured from it). */
function item(over = {}, linkedReq = req()) {
  return {
    key: 'DL-1',
    summary: 'Do the thing',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    statusChangedAt: '2026-11-10T00:00:00.000Z',
    assignee: 'dev',
    dueDate: null,
    requirementId: linkedReq ? linkedReq.id : null,
    snapshot: linkedReq ? buildSnapshot(linkedReq, '2026-11-02T00:00:00.000Z') : null,
    labels: [],
    ...over,
  };
}

module.exports = { NOW, req, item };
