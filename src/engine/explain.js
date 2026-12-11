/**
 * Drift Ledger — deterministic plain-English explanations (no LLM).
 * Created 2026-12-06.
 */
'use strict';

const { displayValue } = require('./model');

const FIELD_LABELS = {
  offerPrice: 'Offer price',
  discountPct: 'Discount (%)',
  launchDate: 'Launch date',
  skuList: 'SKU list',
  channels: 'Channels',
  claimCopy: 'Claim copy',
  drawingRev: 'Drawing revision',
  ecoNumber: 'ECO number',
  material: 'Material spec',
  tolerance: 'Tolerance',
  approvedProofVersion: 'Approved proof version',
  spotColor: 'Spot color',
  dieline: 'Dieline',
  quantity: 'Quantity',
  termsVersion: 'Policy terms version',
  effectiveDate: 'Effective date',
  expiryDate: 'Expiry date',
  coverageLimit: 'Coverage limit',
  deductible: 'Deductible',
  requirementVersion: 'Requirement version',
  statusChangedAt: 'Work status changed',
  snapshotCapturedAt: 'Baseline captured',
  dueDate: 'Due date',
  assignee: 'Assignee',
  requirementId: 'Linked requirement',
  requirementStatus: 'Requirement status',
  linkedWorkItems: 'Linked work items',
  acceptance: 'Acceptance criteria',
};

function labelForField(field) {
  if (!field || typeof field !== 'string') return '';
  if (FIELD_LABELS[field]) return FIELD_LABELS[field];
  return field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
}

function fmtWhen(e) {
  const parts = [];
  if (e.changedAt) parts.push(`on ${e.changedAt}`);
  if (e.changedBy) parts.push(`by ${e.changedBy}`);
  if (e.source) parts.push(`(source: ${e.source})`);
  return parts.length ? ' ' + parts.join(' ') : '';
}

function evidenceLines(finding) {
  return (finding.evidence || [])
    .filter((e) => e && typeof e === 'object')
    .map((e) => {
      const f = labelForField(e.field);
      const prefix = f ? `${f}: ` : '';
      return `- ${prefix}built against ${displayValue(e.actual)} → now required ${displayValue(e.expected)}${fmtWhen(e)}`;
    });
}

const TEMPLATES = {
  REQ_CHANGED_AFTER_START: {
    what: (f) => `Requirement ${f.requirementId} was revised after work item ${f.workItemKey} had already started or finished, so the work was built against an older version.`,
    fix: (f) => `Review the diff between the versions of ${f.requirementId}, update ${f.workItemKey} (or re-link it to update its linked brief baseline) and re-open it if rework is needed.`,
  },
  KEY_FIELD_MISMATCH: {
    what: (f) => `A key field of requirement ${f.requirementId} no longer matches the value work item ${f.workItemKey} was built against.`,
    fix: (f) => `Align ${f.workItemKey} with the current value in ${f.requirementId}, then re-link the requirement to capture a fresh linked brief baseline.`,
  },
  DONE_BUT_DEPRECATED: {
    what: (f) => `Work item ${f.workItemKey} is built against requirement ${f.requirementId}, which has since been deprecated.`,
    fix: (f) => `Confirm whether the output of ${f.workItemKey} should be paused/withdrawn or re-linked to the requirement that replaced ${f.requirementId}.`,
  },
  ORPHAN_WORK_ITEM: {
    what: (f) => `Work item ${f.workItemKey} is not linked to any requirement, so drift cannot be tracked for it.`,
    fix: (f) => `Link ${f.workItemKey} to its requirement, or add the Jira label "no-req" if this item does not require brief tracking.`,
  },
  UNCOVERED_REQUIREMENT: {
    what: (f) => `Active requirement ${f.requirementId} has no linked work items, so nobody is tracked as delivering it.`,
    fix: (f) => `Create or link a work item for ${f.requirementId}, or mark the requirement deprecated if it is no longer needed.`,
  },
  ACCEPTANCE_CHANGED: {
    what: (f) => `The acceptance criteria of requirement ${f.requirementId} changed after work item ${f.workItemKey} was linked.`,
    fix: (f) => `Re-check ${f.workItemKey} against the new acceptance criteria and re-link to update the linked brief baseline.`,
  },
  DANGLING_LINK: {
    what: (f) => `Work item ${f.workItemKey} is linked to requirement ${f.requirementId}, but no configured source contains that requirement any more, so its drift cannot be checked.`,
    fix: (f) => `Restore ${f.requirementId} in its Confluence page / Notion database, or re-link ${f.workItemKey} to the requirement that replaced it.`,
  },
  CAMPAIGN_CREATIVE_STALE: {
    what: (f) => `Creative/asset item ${f.workItemKey} is marked done, but the offer or claim copy in campaign brief ${f.requirementId} changed afterwards, so the published creative shows outdated terms.`,
    fix: (f) => `Pull or update the creative from ${f.workItemKey} before launch and get the new claim copy re-approved.`,
  },
  SUPERSEDED_REVISION: {
    what: (f) => `Work item ${f.workItemKey} is based on a drawing revision that has been superseded by the revision now effective in ${f.requirementId}.`,
    fix: (f) => `Stop work on ${f.workItemKey}, quarantine parts made to the old revision, and re-issue the job against the effective revision and ECO.`,
  },
  UNAPPROVED_PROOF_IN_PRODUCTION: {
    what: (f) => `Work item ${f.workItemKey} is in production (or done) using a proof version that is not the approved proof in ${f.requirementId}.`,
    fix: (f) => `Hold production for ${f.workItemKey}, remake plates/dies from the approved proof, and record the customer approval.`,
  },
  TERMS_NOT_EFFECTIVE: {
    what: (f) => `Case ${f.workItemKey} uses policy terms that were not the effective terms of ${f.requirementId} on the case date.`,
    fix: (f) => `Re-issue the document for ${f.workItemKey} on the terms effective on the case date and inform the client of the differences.`,
  },
};

function suggestFix(finding) {
  const t = TEMPLATES[finding && finding.ruleId];
  return t ? t.fix(finding) : 'Review the evidence and align the work item with its requirement.';
}

/** Plain-English deterministic explanation including evidence and a suggested fix. */
function explain(finding) {
  if (!finding || !finding.ruleId) return 'No finding supplied.';
  const t = TEMPLATES[finding.ruleId];
  const what = t ? t.what(finding) : `Rule ${finding.ruleId} detected drift.`;
  const lines = [
    `[${String(finding.severity || 'medium').toUpperCase()}] ${finding.ruleId}: ${finding.title}`,
    what,
  ];
  const ev = evidenceLines(finding);
  if (ev.length) lines.push('Evidence:', ...ev);
  lines.push(`Suggested fix: ${suggestFix(finding)}`);
  return lines.join('\n');
}

/** Structured deterministic proof chain for Rovo/MCP and audit traceability (zero LLM). */
function proofChain(finding) {
  if (!finding || !finding.ruleId) return null;
  const t = TEMPLATES[finding.ruleId];
  return {
    proofMode: 'deterministic',
    ruleId: finding.ruleId,
    pack: finding.pack || 'core',
    severity: finding.severity || 'medium',
    requirementId: finding.requirementId || null,
    workItemKey: finding.workItemKey || null,
    what: t ? t.what(finding) : `Rule ${finding.ruleId} detected drift.`,
    facts: (finding.evidence || [])
      .filter((e) => e && typeof e === 'object')
      .map((e) => ({
        field: e.field || null,
        fieldLabel: labelForField(e.field) || null,
        builtAgainst: displayValue(e.actual),
        nowRequired: displayValue(e.expected),
        changedAt: e.changedAt || null,
        changedBy: e.changedBy || null,
        source: e.source || null,
        url: e.url || null,
      })),
    suggestedFix: suggestFix(finding),
  };
}

module.exports = { explain, suggestFix, proofChain, TEMPLATES };
