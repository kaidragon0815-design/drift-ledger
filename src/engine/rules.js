/**
 * Drift Ledger — core deterministic drift rules R1–R7 (pure JS, no Forge imports).
 * Created 2026-12-06.
 *
 * Each rule is a pure function (ctx) => Finding[] where ctx comes from context.buildContext().
 */
'use strict';

const { RULE_IDS, makeFinding, normalizeValue, valuesEqual, hashAcceptance, toTime, displayValue, labelForField } = require('./model');
const { linkedPairs, packFor, severityFor, fieldChange, isSet, toCamelKey, isFutureMoldEco, isHistoricalValidInsurance } = require('./context');

const hasOwn = (obj, k) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, k);

const FILE_PLACEHOLDER_RE = /^(?:none|n\/a|na|nil|null|tbd|pending|待補|待定|無|未定|無附件|-+|—+|–+|－+)(?:\s*[(（][^()（）]{0,40}[)）])?(?:\s*[/／]\s*(?:n\/a|tbd|待補|待定|無|pending))?$/i;
const VERSION_TOKEN_RE = /^(?:v|ver|rev)\.?\s*\d+(?:\.\d+){1,3}$/i;
const DELIVERABLE_EXTS = new Set([
  'pdf', 'ai', 'eps', 'psd', 'svg', 'png', 'jpg', 'jpeg', 'tif', 'tiff', 'webp',
  'step', 'stp', 'igs', 'iges', 'dwg', 'dxf', 'sldprt', 'sldasm', 'stl', '3mf', 'obj', 'prt', 'x_t',
  'zip', 'rar', '7z', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
]);

function isPlaceholderFileValue(val) {
  const s = String(val == null ? '' : val).trim();
  if (!s) return true;
  if (/^[(（]\s*(?:tbd|n\/a|na|none|pending|待補|待定|無)\s*[)）]$/i.test(s)) return true;
  return FILE_PLACEHOLDER_RE.test(s) || VERSION_TOKEN_RE.test(s);
}

function isFileField(fieldKey, val) {
  if (!fieldKey || typeof fieldKey !== 'string') return false;
  if (!/(file|attachment|dieline|cad|圖檔|附件)$/i.test(fieldKey)) return false;
  const list = Array.isArray(val) ? val : [val];
  return list.some((v) => {
    if (typeof v !== 'string') return false;
    const s = v.trim();
    if (!s || isPlaceholderFileValue(s)) return false;
    return /\.[a-z][a-z0-9]{0,7}(?:$|\?)/i.test(s) || /[a-z0-9_-]+\/[a-z0-9_.-]+/i.test(s);
  });
}

const REJECTED_FILE_TOKEN_RE = /(?:^|[-_.\s])(draft|wip|temp|old|rejected|unapproved)(?:$|[-_.\s])|(?:草稿|舊版|作廢|退回|待確認|打樣中|未核准|暫存|測試版)/i;

function normFileBase(val) {
  return String(val || '')
    .split('?')[0]
    .split('/')
    .pop()
    .trim()
    .toLowerCase();
}

function fileStem(base) {
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

function fileExt(base) {
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

const EQUIVALENT_EXT_GROUPS = [
  new Set(['step', 'stp']),
  new Set(['igs', 'iges']),
  new Set(['jpg', 'jpeg']),
  new Set(['tif', 'tiff']),
  new Set(['doc', 'docx']),
];

function fileMatchesExpected(attBase, expectedBase) {
  if (!attBase || !expectedBase) return false;
  if (attBase === expectedBase) return true;
  const expExt = fileExt(expectedBase);
  const attExt = fileExt(attBase);
  if (!expExt) {
    if (fileStem(attBase) !== fileStem(expectedBase)) return false;
    return !attExt || DELIVERABLE_EXTS.has(attExt);
  }
  if (fileStem(attBase) !== fileStem(expectedBase)) return false;
  if (attExt === expExt) return true;
  return EQUIVALENT_EXT_GROUPS.some((grp) => grp.has(expExt) && grp.has(attExt));
}

/** R1 REQ_CHANGED_AFTER_START: requirement re-versioned after work started/finished. */
function reqChangedAfterStart(ctx) {
  const ruleId = RULE_IDS.R1;
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (item.statusCategory !== 'indeterminate' && item.statusCategory !== 'done') continue;
    if (isFutureMoldEco(req, ctx.now).isFuture) continue;
    if (isHistoricalValidInsurance(req, item, ctx.now)) continue;
    const snapVersion = item.snapshot ? item.snapshot.requirementVersion : 0;
    if (!(req.version > snapVersion)) continue;
    const reqT = toTime(req.updatedAt);
    const capT = item.snapshot ? toTime(item.snapshot.capturedAt) : NaN;
    const statusT = toTime(item.statusChangedAt);
    // For Done items, statusChangedAt reflects completion rather than start; take the earlier of
    // snapshot capture vs. statusChangedAt so changing a spec after work started never hides behind Done.
    // For In Progress items, statusChangedAt is the actual start timestamp.
    const workT =
      item.statusCategory === 'done'
        ? !Number.isNaN(capT) && !Number.isNaN(statusT)
          ? Math.min(capT, statusT)
          : !Number.isNaN(capT)
            ? capT
            : statusT
        : statusT;
    if (!(reqT > workT)) continue;
    const usedSnapshotCapture = item.statusCategory === 'done' && !Number.isNaN(capT) && workT === capT;
    const workAt = usedSnapshotCapture ? item.snapshot.capturedAt : item.statusChangedAt;
    const fallback = item.statusCategory === 'done' ? 'high' : 'medium';
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(pack, ruleId, null, fallback),
        requirementId: req.id,
        workItemKey: item.key,
        pack: req.pack,
        title: `${req.id} changed to v${req.version} after ${item.key} was ${item.statusCategory === 'done' ? 'completed' : 'started'} against v${snapVersion}`,
        evidenceKey: `v${req.version}`,
        detectedAt: ctx.now,
        evidence: [
          {
            field: 'requirementVersion',
            expected: req.version,
            actual: snapVersion,
            changedAt: req.updatedAt,
            changedBy: req.updatedBy,
            source: req.source,
          },
          {
            field: usedSnapshotCapture ? 'snapshotCapturedAt' : 'statusChangedAt',
            expected: `before ${req.updatedAt}`,
            actual: workAt,
            changedAt: workAt,
            changedBy: item.assignee,
            source: 'jira',
          },
        ],
      }),
    );
  }
  return out;
}

/** R2 KEY_FIELD_MISMATCH: a pack key field (or dueDate / owner) differs from what the item was built against. */
function keyFieldMismatch(ctx) {
  const ruleId = RULE_IDS.R2;
  const out = [];
  const watched = Array.isArray(ctx.watchedFields) ? ctx.watchedFields : [];
  const watchedLower = new Set();
  for (const w of watched) {
    watchedLower.add(String(w).toLowerCase());
    const camel = toCamelKey(w);
    if (camel) watchedLower.add(camel.toLowerCase());
  }
  const isWatched = (f) => Boolean(f) && (watchedLower.has(String(f).toLowerCase()) || watchedLower.has(toCamelKey(f).toLowerCase()));

  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (!item.snapshot) continue;
    const snapFields = item.snapshot.fields || {};
    const lowerKeyToActual = new Map();
    for (const k of [...Object.keys(snapFields), ...Object.keys(req.fields)]) {
      const kl = k.toLowerCase();
      if (!lowerKeyToActual.has(kl)) lowerKeyToActual.set(kl, k);
      const ck = toCamelKey(k).toLowerCase();
      if (ck && !lowerKeyToActual.has(ck)) lowerKeyToActual.set(ck, k);
    }
    const matchedWatchedKeys = [];
    for (const w of watched) {
      const wl = String(w).toLowerCase();
      const wc = toCamelKey(w).toLowerCase();
      const actual =
        (hasOwn(req.fields, w) || hasOwn(snapFields, w) ? w : null) ||
        lowerKeyToActual.get(wl) ||
        (wc && lowerKeyToActual.get(wc)) ||
        null;
      if (actual) matchedWatchedKeys.push(actual);
    }
    const baseFields = Array.isArray(pack.keyFields)
      ? pack.keyFields
      : [...new Set([...Object.keys(req.fields), ...Object.keys(snapFields)])];
    const keyFields = [...new Set([...baseFields, ...matchedWatchedKeys])];

    // Effective-date suppression for mold-eco (future revEffectiveDate) & insurance (case before effectiveDate).
    const skipFields = new Set();
    const ecoDate = isFutureMoldEco(req, ctx.now);
    if (ecoDate.isFuture) {
      skipFields.add('drawingRev');
      skipFields.add('drawingFile');
      skipFields.add('ecoNumber');
      skipFields.add('material');
      skipFields.add('tolerance');
      skipFields.add('revEffectiveDate');
      for (const f of Object.keys(req.fields || {})) {
        if (isFileField(f, req.fields[f])) skipFields.add(f);
      }
      for (const wk of matchedWatchedKeys) skipFields.add(wk);
    }
    if (isHistoricalValidInsurance(req, item, ctx.now)) {
      skipFields.add('termsVersion');
      skipFields.add('effectiveDate');
      skipFields.add('coverageLimit');
      skipFields.add('deductible');
    }

    const checks = [];
    for (const field of keyFields) {
      if (field === 'dueDate' || field === (pack.ownerField || '') || skipFields.has(field)) continue;
      // Avoid duplicate finding with UNAPPROVED_PROOF_IN_PRODUCTION on started/done print-proof items.
      if (req.pack === 'print-proof' && field === 'approvedProofVersion' && item.statusCategory !== 'new') continue;
      // Skip only when the field is absent on BOTH sides; a missing side compares as null (added/removed field).
      if (!hasOwn(req.fields, field) && !hasOwn(snapFields, field)) continue;
      const expected = hasOwn(req.fields, field) ? req.fields[field] : null;
      const actual = hasOwn(snapFields, field) ? snapFields[field] : null;
      if (!valuesEqual(expected, actual)) {
        checks.push({ field, expected, actual, source: req.source, watched: isWatched(field), ...fieldChange(req, field) });
      }
    }
    // A requirement-mandated due date / owner must be set on the Jira item; an empty Jira field is a mismatch.
    if (!skipFields.has('dueDate') && isSet(req.fields.dueDate) && !valuesEqual(req.fields.dueDate, item.dueDate)) {
      checks.push({ field: 'dueDate', expected: req.fields.dueDate, actual: item.dueDate || null, source: 'jira', watched: isWatched('dueDate'), ...fieldChange(req, 'dueDate') });
    }
    if (pack.ownerField && !skipFields.has(pack.ownerField) && isSet(req.fields[pack.ownerField]) && !valuesEqual(req.fields[pack.ownerField], item.assignee)) {
      checks.push({ field: 'assignee', expected: req.fields[pack.ownerField], actual: item.assignee || null, source: 'jira', watched: isWatched(pack.ownerField), ...fieldChange(req, pack.ownerField) });
    }
    // Cross-check Jira work-item attachments against required file references (including missing attachments on started/done work).
    const itemAttachments = Array.isArray(item.attachments) ? item.attachments.filter((a) => a && a.filename) : [];
    const dynamicFileFields = Object.keys(req.fields || {}).filter((k) => isSet(req.fields[k]) && isFileField(k, req.fields[k]));
    const requiredFileFields = [...new Set([...['proofFile', 'drawingFile'].filter((f) => isSet(req.fields[f])), ...dynamicFileFields])];
    for (const fileField of requiredFileFields) {
      if (skipFields.has(fileField) || !isSet(req.fields[fileField])) continue;
      if (checks.some((c) => c.field === fileField)) continue;
      const expectedList = (Array.isArray(req.fields[fileField]) ? req.fields[fileField] : [req.fields[fileField]])
        .map((x) => (x == null ? '' : String(x).trim()))
        .filter((x) => !isPlaceholderFileValue(x) && normFileBase(x));
      if (!expectedList.length) continue;
      if (itemAttachments.length === 0) {
        if (item.statusCategory !== 'new') {
          checks.push({
            field: fileField,
            expected: expectedList.join(', '),
            actual: '(no attachments)',
            source: 'jira',
            watched: true,
            ...fieldChange(req, fileField),
          });
        }
        continue;
      }
      const missingFiles = [];
      for (const expRaw of expectedList) {
        const expectedBase = normFileBase(expRaw);
        const expectedHasRejectWord = REJECTED_FILE_TOKEN_RE.test(expectedBase);
        const matched = itemAttachments.some((a) => {
          if (a.size !== undefined && a.size !== null && Number(a.size) === 0) return false;
          const attBase = normFileBase(a.filename);
          if (!attBase) return false;
          if (!expectedHasRejectWord && REJECTED_FILE_TOKEN_RE.test(attBase)) return false;
          return fileMatchesExpected(attBase, expectedBase);
        });
        if (!matched) missingFiles.push(expRaw);
      }
      if (missingFiles.length) {
        checks.push({
          field: fileField,
          expected: missingFiles.length === expectedList.length ? expectedList.join(', ') : `Missing: ${missingFiles.join(', ')}`,
          actual: itemAttachments.map((a) => (Number(a.size) === 0 ? `${a.filename} (0 bytes)` : a.filename)).slice(0, 5).join(', '),
          source: 'jira',
          watched: true,
          ...fieldChange(req, fileField),
        });
      }
    }
    for (const c of checks) {
      const elevated = c.watched || isWatched(c.field) || (c.field === 'assignee' && isWatched(pack.ownerField));
      const sev = elevated ? 'high' : severityFor(pack, ruleId, c.field, 'medium');
      out.push(
        makeFinding({
          ruleId,
          severity: sev,
          requirementId: req.id,
          workItemKey: item.key,
          pack: req.pack,
          title: `${item.key} ${labelForField(c.field) || c.field} is ${displayValue(c.actual)} but ${req.id} now says ${displayValue(c.expected)}`,
          evidenceKey: `${c.field}=${normalizeValue(c.expected)}`,
          detectedAt: ctx.now,
          evidence: [c],
          ...(elevated ? { watched: true } : {}),
        }),
      );
    }
  }
  return out;
}

/** R3 DONE_BUT_DEPRECATED: item completed (or in-progress for industry packs) against a deprecated requirement. */
function doneButDeprecated(ctx) {
  const ruleId = RULE_IDS.R3;
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (req.status !== 'deprecated') continue;
    const isIndustryInProgress = req.pack !== 'core' && item.statusCategory === 'indeterminate';
    if (item.statusCategory !== 'done' && !isIndustryInProgress) continue;
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(pack, ruleId, null, 'medium'),
        requirementId: req.id,
        workItemKey: item.key,
        pack: req.pack,
        title:
          item.statusCategory === 'done'
            ? `${item.key} is done but ${req.id} is deprecated`
            : `${item.key} is in progress against deprecated ${req.id}`,
        evidenceKey: 'deprecated',
        detectedAt: ctx.now,
        evidence: [
          { field: 'requirementStatus', expected: 'active', actual: 'deprecated', changedAt: req.updatedAt, changedBy: req.updatedBy, source: req.source },
        ],
      }),
    );
  }
  return out;
}

/** R4 ORPHAN_WORK_ITEM: item with no requirement link (label `no-req` opts out). */
function orphanWorkItem(ctx) {
  if (ctx && ctx.ignoreOrphans) return [];
  const ruleId = RULE_IDS.R4;
  const out = [];
  for (const item of ctx.workItems) {
    if (item.requirementId) continue;
    if (item.labels.some((l) => l.toLowerCase() === 'no-req')) continue;
    // Our own fix tasks are intentionally unlinked.
    if (item.labels.some((l) => l.toLowerCase() === 'drift-ledger-fix')) continue;
    const core = packFor(ctx, null);
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(core, ruleId, null, 'low'),
        requirementId: null,
        workItemKey: item.key,
        pack: 'core',
        title: `${item.key} is not linked to any requirement`,
        evidenceKey: 'orphan',
        detectedAt: ctx.now,
        evidence: [
          { field: 'requirementId', expected: 'a linked requirement (or label no-req)', actual: null, changedAt: item.statusChangedAt, changedBy: item.assignee, source: 'jira' },
        ],
      }),
    );
  }
  return out;
}

/** R5 UNCOVERED_REQUIREMENT: active requirement with zero linked work items (guarded when Jira list truncated). */
function uncoveredRequirement(ctx) {
  if (ctx && ctx.jiraTruncated) return [];
  const ruleId = RULE_IDS.R5;
  const out = [];
  for (const req of ctx.requirements) {
    if (req.status !== 'active') continue;
    if ((ctx.itemsByReq.get(req.id) || []).length > 0) continue;
    const pack = packFor(ctx, req);
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(pack, ruleId, null, 'medium'),
        requirementId: req.id,
        workItemKey: null,
        pack: req.pack,
        title: `${req.id} "${req.title}" has no linked work items`,
        evidenceKey: 'uncovered',
        detectedAt: ctx.now,
        evidence: [
          { field: 'linkedWorkItems', expected: '>= 1', actual: 0, changedAt: req.updatedAt, changedBy: req.updatedBy, source: req.source },
        ],
      }),
    );
  }
  return out;
}

/** R6 ACCEPTANCE_CHANGED: acceptance criteria differ from the snapshot the item was built against. */
function acceptanceChanged(ctx) {
  const ruleId = RULE_IDS.R6;
  const out = [];
  for (const { item, req, pack } of linkedPairs(ctx)) {
    if (!item.snapshot || !item.snapshot.acceptanceHash) continue;
    if (isFutureMoldEco(req, ctx.now).isFuture) continue;
    if (isHistoricalValidInsurance(req, item, ctx.now)) continue;
    const current = hashAcceptance(req.acceptance);
    if (current === item.snapshot.acceptanceHash) continue;
    const fallback = item.statusCategory === 'done' ? 'high' : 'medium';
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(pack, ruleId, null, fallback),
        requirementId: req.id,
        workItemKey: item.key,
        pack: req.pack,
        title: `Acceptance criteria of ${req.id} changed since ${item.key} was linked`,
        evidenceKey: current,
        detectedAt: ctx.now,
        evidence: [
          {
            field: 'acceptance',
            expected: req.acceptance.join(' | '),
            actual: item.snapshot.acceptance ? item.snapshot.acceptance.join(' | ') : 'Previous brief version (text not captured)',
            changedAt: req.updatedAt,
            changedBy: req.updatedBy,
            source: req.source,
          },
        ],
      }),
    );
  }
  return out;
}

/**
 * R7 DANGLING_LINK: item links to a requirementId that no configured source returns any more
 * (deleted row/page, or wrong id). Skipped when sources were only partially loaded (ctx.sourcesComplete
 * === false), so a transient Confluence/Notion outage does not flag every linked item.
 */
function danglingLink(ctx) {
  const ruleId = RULE_IDS.R7;
  if (ctx.sourcesComplete === false) return [];
  const out = [];
  for (const item of ctx.workItems) {
    if (!item.requirementId || ctx.reqById.has(item.requirementId)) continue;
    const core = packFor(ctx, null);
    out.push(
      makeFinding({
        ruleId,
        severity: severityFor(core, ruleId, null, 'medium'),
        requirementId: item.requirementId,
        workItemKey: item.key,
        pack: 'core',
        title: `${item.key} links to ${item.requirementId}, which no configured source contains`,
        evidenceKey: 'dangling',
        detectedAt: ctx.now,
        evidence: [
          {
            field: 'requirementId',
            expected: 'a requirement present in a configured source',
            actual: item.requirementId,
            changedAt: item.snapshot ? item.snapshot.capturedAt : null,
            changedBy: null,
            source: 'jira',
          },
        ],
      }),
    );
  }
  return out;
}

const CORE_RULES = Object.freeze([
  reqChangedAfterStart,
  keyFieldMismatch,
  doneButDeprecated,
  orphanWorkItem,
  uncoveredRequirement,
  acceptanceChanged,
  danglingLink,
]);

module.exports = {
  CORE_RULES,
  reqChangedAfterStart,
  keyFieldMismatch,
  doneButDeprecated,
  orphanWorkItem,
  uncoveredRequirement,
  acceptanceChanged,
  danglingLink,
};
