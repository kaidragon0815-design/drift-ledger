/**
 * Drift Ledger — Jira adapter: search work items, read/write the `drift-ledger.link` issue property,
 * create fix tasks and demo issues. Reads/writes as the current user (api.asUser()).
 * Created 2026-12-06.
 */
'use strict';

const { forgeApi, ensureOk, fetchWithRetry } = require('./forge');

const LINK_PROPERTY = 'drift-ledger.link';
const STATUS_PROPERTY = 'drift-ledger.status';
const SEARCH_FIELDS = ['summary', 'description', 'status', 'resolution', 'assignee', 'duedate', 'labels', 'statuscategorychangedate', 'created', 'security', 'attachment'];
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;

function assertProjectKey(projectKey) {
  if (!PROJECT_KEY_RE.test(String(projectKey || ''))) throw new Error(`Invalid project key "${clip(projectKey)}"`);
  return String(projectKey);
}

function assertIssueKey(issueKey) {
  const s = String(issueKey || '');
  // The project part must itself be a valid project key; cap the number part to keep keys bounded.
  const m = ISSUE_KEY_RE.test(s) ? /^(.+)-(\d+)$/.exec(s) : null;
  if (!m || !PROJECT_KEY_RE.test(m[1]) || m[2].length > 9) throw new Error(`Invalid issue key "${clip(issueKey)}"`);
  return s;
}

/** Bounded rendering of untrusted input inside error messages. */
function clip(v) {
  return String(v == null ? '' : v).replace(/[^\x20-\x7E]/g, '?').slice(0, 40);
}

function projectKeyOf(issueKey) {
  const m = /^([A-Z][A-Z0-9_]*)-\d+$/.exec(String(issueKey || ''));
  return m ? m[1] : null;
}

/** Bounded plain-text extractor for Jira ADF or raw string descriptions (max 1500 chars). */
function extractDescriptionText(desc) {
  if (!desc) return '';
  if (typeof desc === 'string') return desc.replace(/\s+/g, ' ').trim().slice(0, 1500);
  const parts = [];
  const walk = (node) => {
    if (!node || parts.length > 200) return;
    if (typeof node.text === 'string') parts.push(node.text);
    if (typeof node.attrs?.url === 'string') parts.push(node.attrs.url);
    if (Array.isArray(node.content)) {
      for (const child of node.content) walk(child);
    }
  };
  walk(desc);
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 1500);
}

/** Pure mapper: Jira issue JSON (with properties) → WorkItem. */
function issueToWorkItem(issue) {
  const f = (issue && issue.fields) || {};
  const link = (issue && issue.properties && issue.properties[LINK_PROPERTY]) || null;
  const cat = f.status && f.status.statusCategory ? f.status.statusCategory.key : 'new';
  return {
    key: issue.key,
    summary: f.summary || '',
    descriptionText: extractDescriptionText(f.description),
    status: f.status ? f.status.name : '',
    statusCategory: ['new', 'indeterminate', 'done'].includes(cat) ? cat : 'new',
    resolution: f.resolution && f.resolution.name ? f.resolution.name : null,
    statusChangedAt: f.statuscategorychangedate || f.created || null,
    assignee: f.assignee ? f.assignee.displayName || f.assignee.accountId : null,
    assigneeAccountId: (f.assignee && f.assignee.accountId) || null,
    dueDate: f.duedate || null,
    requirementId: link && link.requirementId ? link.requirementId : null,
    snapshot: link && link.snapshot ? link.snapshot : null,
    labels: Array.isArray(f.labels) ? f.labels : [],
    attachments: Array.isArray(f.attachment)
      ? f.attachment.slice(0, 50).map((a) => ({
          filename: (a && a.filename) || '',
          size: Number(a && a.size) || 0,
          mimeType: (a && a.mimeType) || null,
          created: (a && a.created) || null,
        }))
      : [],
  };
}

/** Pure helper: plain text → minimal ADF document. */
function textToAdf(text) {
  const paragraphs = String(text || '').split(/\n/);
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => (p ? { type: 'paragraph', content: [{ type: 'text', text: p }] } : { type: 'paragraph', content: [] })),
  };
}

/** Pure helper: choose a standard (non sub-task) issue type, preferring Task. */
function pickIssueType(types) {
  const list = (types || []).filter((t) => !t.subtask);
  return list.find((t) => /^task$/i.test(t.name)) || list.find((t) => !/^epic$/i.test(t.name)) || list[0] || null;
}

function createJiraClient({ forge = forgeApi, asApp = false } = {}) {
  const actor = () => (asApp ? forge().api.asApp() : forge().api.asUser());
  const asUser = actor;
  const route = (...args) => forge().route(...args);

  async function requestJson(r, init, what) {
    const res = await fetchWithRetry(() =>
      asUser().requestJira(r, {
        ...init,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...((init && init.headers) || {}) },
      }),
    );
    await ensureOk(res, what);
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async function runPagedJql(jql, { maxIssues, maxPages, seenKeys, items }) {
    let nextPageToken;
    const seenTokens = new Set();
    let page = 0;
    let truncated = false;
    let skippedSecurity = 0;
    do {
      if (page >= maxPages) {
        truncated = true;
        break;
      }
      page += 1;
      const body = {
        jql,
        fields: SEARCH_FIELDS,
        properties: [LINK_PROPERTY],
        maxResults: 100,
      };
      if (nextPageToken) body.nextPageToken = nextPageToken;
      const json = await requestJson(route`/rest/api/3/search/jql`, { method: 'POST', body: JSON.stringify(body) }, 'Jira search');
      for (const issue of (json && json.issues) || []) {
        // Background app scans skip issues guarded by Jira Issue Security Levels to prevent cross-level leakage into shared KVS.
        if (asApp && issue && issue.fields && issue.fields.security) {
          skippedSecurity += 1;
          continue;
        }
        if (issue && issue.key && !seenKeys.has(issue.key)) {
          seenKeys.add(issue.key);
          items.push(issueToWorkItem(issue));
        }
      }
      const next = json && !json.isLast ? json.nextPageToken : undefined;
      if (next) {
        if (seenTokens.has(next)) {
          truncated = true;
          break;
        }
        seenTokens.add(next);
      }
      nextPageToken = next;
      if (nextPageToken && items.length >= maxIssues) truncated = true;
    } while (nextPageToken && items.length < maxIssues);
    return { truncated, skippedSecurity };
  }

  /** Search issues in a project; optional `twoPhase` fetches all drift-linked issues first so old Done/linked items never drop off the 500-issue window. */
  async function searchProjectIssues(projectKey, { maxIssues = 500, maxPages = 20, twoPhase = false } = {}) {
    const key = assertProjectKey(projectKey);
    const items = [];
    const seenKeys = new Set();
    let truncated = false;
    let skippedSecurity = 0;
    if (twoPhase) {
      const linkedMaxIssues = Math.max(maxIssues, 1500);
      const linkedMaxPages = Math.max(maxPages, 30);
      try {
        const s1 = await runPagedJql(`project = "${key}" AND issue.property["${LINK_PROPERTY}"].requirementId IS NOT EMPTY ORDER BY updated DESC`, {
          maxIssues: linkedMaxIssues,
          maxPages: linkedMaxPages,
          seenKeys,
          items,
        });
        if (s1.truncated) truncated = true;
        skippedSecurity += s1.skippedSecurity;
      } catch (e) {
        // Gracefully fall back if Jira site hasn't indexed entityProperty yet (HTTP 400).
        if (!e || e.status !== 400) throw e;
      }
    }
    if (!twoPhase && items.length < maxIssues) {
      const s2 = await runPagedJql(`project = "${key}" ORDER BY updated DESC`, {
        maxIssues,
        maxPages,
        seenKeys,
        items,
      });
      if (s2.truncated) truncated = true;
      skippedSecurity += s2.skippedSecurity;
    } else if (twoPhase) {
      const phase2Target = Math.max(maxIssues, items.length + 250);
      const s2 = await runPagedJql(`project = "${key}" ORDER BY updated DESC`, {
        maxIssues: phase2Target,
        maxPages,
        seenKeys,
        items,
      });
      if (s2.truncated) truncated = true;
      skippedSecurity += s2.skippedSecurity;
    }
    Object.defineProperty(items, 'hasMore', { value: Boolean(truncated), enumerable: false });
    Object.defineProperty(items, 'securitySkippedCount', { value: skippedSecurity, enumerable: false });
    return items;
  }

  async function getWorkItem(issueKey) {
    const key = assertIssueKey(issueKey);
    const json = await requestJson(
      route`/rest/api/3/issue/${key}?fields=${SEARCH_FIELDS.join(',')}&properties=${LINK_PROPERTY}`,
      { method: 'GET' },
      `Jira issue ${key}`,
    );
    return issueToWorkItem(json);
  }

  /**
   * Live status/summary/assignee for many issues in at most ceil(n/100) calls (Jira bulk fetch, as the calling user).
   * Keys the caller cannot see or that no longer exist are simply absent from the result (reported in `missing`).
   */
  async function getWorkItemsByKeys(issueKeys, { max = 200 } = {}) {
    const keys = [...new Set((issueKeys || []).map((k) => String(k || '').trim().toUpperCase()).filter((k) => ISSUE_KEY_RE.test(k)))].slice(0, max);
    const items = [];
    const missing = [];
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      const json = await requestJson(
        route`/rest/api/3/issue/bulkfetch`,
        { method: 'POST', body: JSON.stringify({ issueIdsOrKeys: chunk, fields: ['summary', 'status', 'assignee'] }) },
        'Jira bulk fetch',
      );
      for (const issue of (json && json.issues) || []) {
        if (issue && issue.key) items.push(issueToWorkItem(issue));
      }
      for (const err of (json && json.issueErrors) || []) {
        if (err && err.issueIdOrKey) missing.push(String(err.issueIdOrKey));
      }
    }
    Object.defineProperty(items, 'missing', { value: missing, enumerable: false });
    return items;
  }

  async function getLink(issueKey) {
    const key = assertIssueKey(issueKey);
    const res = await fetchWithRetry(() => asUser().requestJira(route`/rest/api/3/issue/${key}/properties/${LINK_PROPERTY}`, { headers: { Accept: 'application/json' } }));
    if (res.status === 404) return null;
    await ensureOk(res, `Read link of ${key}`);
    const json = await res.json();
    return json ? json.value : null;
  }

  async function setLink(issueKey, value) {
    const key = assertIssueKey(issueKey);
    await requestJson(route`/rest/api/3/issue/${key}/properties/${LINK_PROPERTY}`, { method: 'PUT', body: JSON.stringify(value) }, `Write link of ${key}`);
    return true;
  }

  async function deleteLinkProperty(issueKey) {
    const key = assertIssueKey(issueKey);
    const res = await fetchWithRetry(() => asUser().requestJira(route`/rest/api/3/issue/${key}/properties/${LINK_PROPERTY}`, { method: 'DELETE', headers: { Accept: 'application/json' } }));
    if (res && (res.status === 204 || res.status === 404 || res.ok)) return true;
    await ensureOk(res, `Delete link property of ${key}`);
    return true;
  }

  /** Write compact drift status summary to Jira Issue Property `drift-ledger.status` for workflow validators & automation. */
  async function setDriftStatus(issueKey, value) {
    const key = assertIssueKey(issueKey);
    await requestJson(route`/rest/api/3/issue/${key}/properties/${STATUS_PROPERTY}`, { method: 'PUT', body: JSON.stringify(value || {}) }, `Write drift status of ${key}`);
    return true;
  }

  async function deleteDriftStatus(issueKey) {
    const key = assertIssueKey(issueKey);
    const res = await fetchWithRetry(() => asUser().requestJira(route`/rest/api/3/issue/${key}/properties/${STATUS_PROPERTY}`, { method: 'DELETE', headers: { Accept: 'application/json' } }));
    if (res && (res.status === 204 || res.status === 404 || res.ok)) return true;
    await ensureOk(res, `Delete drift status of ${key}`);
    return true;
  }

  /** Incrementally add/remove Drift Ledger labels on a Jira issue when `syncLabels` is enabled. */
  async function syncDriftLabels(issueKey, { add = [], remove = [] } = {}) {
    const key = assertIssueKey(issueKey);
    const ops = [
      ...add.map((l) => ({ add: String(l) })),
      ...remove.map((l) => ({ remove: String(l) })),
    ];
    if (!ops.length) return false;
    await requestJson(
      route`/rest/api/3/issue/${key}`,
      { method: 'PUT', body: JSON.stringify({ update: { labels: ops } }) },
      `Sync labels on ${key}`,
    );
    return true;
  }

  // A client lives for one invocation, so issue types are fetched at most once per project per invocation
  // (concurrent createIssue calls share the in-flight request; a failed request is not cached).
  const issueTypesCache = new Map();
  async function getIssueTypes(projectKey) {
    const key = assertProjectKey(projectKey);
    if (!issueTypesCache.has(key)) {
      const p = requestJson(route`/rest/api/3/issue/createmeta/${key}/issuetypes`, { method: 'GET' }, 'Jira issue types').then(
        (json) => (json && (json.issueTypes || json.values)) || [],
      );
      issueTypesCache.set(key, p);
      p.catch(() => issueTypesCache.get(key) === p && issueTypesCache.delete(key));
    }
    return issueTypesCache.get(key);
  }

  /**
   * True if the current user can browse the project. GET /project/{key} requires BROWSE_PROJECTS
   * for the calling user (asUser) and returns 404 otherwise; no extra scope beyond read:jira-work.
   */
  async function canBrowseProject(projectKey) {
    const key = assertProjectKey(projectKey);
    const res = await fetchWithRetry(() => asUser().requestJira(route`/rest/api/3/project/${key}`, { method: 'GET', headers: { Accept: 'application/json' } }));
    if (res && res.ok) return true;
    if (res && (res.status === 401 || res.status === 403 || res.status === 404)) return false;
    await ensureOk(res, `Jira project ${key}`);
    return false;
  }

  /**
   * True only if the calling user holds the global ADMINISTER (Jira administrators) permission.
   * GET /rest/api/3/mypermissions?permissions=ADMINISTER as the user; classic scope read:jira-work.
   * Any failure (HTTP error, unexpected body) is treated as "not an admin".
   */
  async function isJiraAdmin() {
    let res;
    try {
      res = await fetchWithRetry(() => asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { method: 'GET', headers: { Accept: 'application/json' } }));
    } catch {
      return false;
    }
    if (!res || !res.ok) return false;
    const json = await res.json().catch(() => null);
    const p = json && json.permissions && json.permissions.ADMINISTER;
    return Boolean(p && p.havePermission === true);
  }

  /**
   * True only if the calling user holds project administration (ADMINISTER_PROJECTS) or global ADMINISTER.
   * Fail-closed on any HTTP / parse failure.
   */
  async function canAdministerProject(projectKey) {
    const key = assertProjectKey(projectKey);
    let res;
    try {
      res = await fetchWithRetry(() =>
        asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${key}&permissions=ADMINISTER_PROJECTS,ADMINISTER`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        }),
      );
    } catch {
      return false;
    }
    if (!res || !res.ok) return false;
    const json = await res.json().catch(() => null);
    const perms = (json && json.permissions) || {};
    return Boolean((perms.ADMINISTER_PROJECTS && perms.ADMINISTER_PROJECTS.havePermission === true) || (perms.ADMINISTER && perms.ADMINISTER.havePermission === true));
  }

  /**
   * True only if the calling user can edit issues in the project (EDIT_ISSUES / ADMINISTER_PROJECTS / ADMINISTER).
   * Fail-closed on any HTTP / parse failure.
   */
  async function canEditIssues(projectKey) {
    const key = assertProjectKey(projectKey);
    let res;
    try {
      res = await fetchWithRetry(() =>
        asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${key}&permissions=EDIT_ISSUES,ADMINISTER_PROJECTS,ADMINISTER`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        }),
      );
    } catch {
      return false;
    }
    if (!res || !res.ok) return false;
    const json = await res.json().catch(() => null);
    const perms = (json && json.permissions) || {};
    return Boolean(
      (perms.EDIT_ISSUES && perms.EDIT_ISSUES.havePermission === true) ||
        (perms.ADMINISTER_PROJECTS && perms.ADMINISTER_PROJECTS.havePermission === true) ||
        (perms.ADMINISTER && perms.ADMINISTER.havePermission === true),
    );
  }

  async function canCreateIssues(projectKey) {
    const key = assertProjectKey(projectKey);
    let res;
    try {
      res = await fetchWithRetry(() =>
        asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${key}&permissions=CREATE_ISSUES,ADMINISTER_PROJECTS,ADMINISTER`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        }),
      );
    } catch {
      return false;
    }
    if (!res || !res.ok) return false;
    const json = await res.json().catch(() => null);
    const perms = (json && json.permissions) || {};
    return Boolean(
      (perms.CREATE_ISSUES && perms.CREATE_ISSUES.havePermission === true) ||
        (perms.ADMINISTER_PROJECTS && perms.ADMINISTER_PROJECTS.havePermission === true) ||
        (perms.ADMINISTER && perms.ADMINISTER.havePermission === true),
    );
  }

  async function getProjectPermissions(projectKey) {
    const key = assertProjectKey(projectKey);
    let res;
    try {
      res = await fetchWithRetry(() =>
        asUser().requestJira(
          route`/rest/api/3/mypermissions?projectKey=${key}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS,ADMINISTER,EDIT_ISSUES,CREATE_ISSUES,DELETE_ISSUES`,
          { method: 'GET', headers: { Accept: 'application/json' } },
        ),
      );
    } catch {
      return null;
    }
    if (!res || !res.ok) return null;
    const json = await res.json().catch(() => null);
    const p = (json && json.permissions) || {};
    const has = (k) => Boolean(p[k] && p[k].havePermission === true);
    const isAdmin = has('ADMINISTER_PROJECTS') || has('ADMINISTER');
    return {
      browseProject: has('BROWSE_PROJECTS') || isAdmin,
      administerProject: isAdmin,
      editIssues: has('EDIT_ISSUES') || isAdmin,
      createIssues: has('CREATE_ISSUES') || isAdmin,
      deleteIssues: has('DELETE_ISSUES') || isAdmin,
    };
  }

  /**
   * True only if the calling user holds the Delete issues permission in the project.
   * GET /rest/api/3/mypermissions?projectKey=<key>&permissions=DELETE_ISSUES as the user (read:jira-work).
   * Fail-closed: any HTTP / network / parse failure means "no".
   */
  async function canDeleteIssues(projectKey) {
    const key = assertProjectKey(projectKey);
    let res;
    try {
      res = await fetchWithRetry(() =>
        asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${key}&permissions=DELETE_ISSUES`, { method: 'GET', headers: { Accept: 'application/json' } }),
      );
    } catch {
      return false;
    }
    if (!res || !res.ok) return false;
    const json = await res.json().catch(() => null);
    const p = json && json.permissions && json.permissions.DELETE_ISSUES;
    return Boolean(p && p.havePermission === true);
  }

  /**
   * Delete one issue as the calling user (needs the Delete issues project permission).
   * DELETE /rest/api/3/issue/{key}; classic scope write:jira-work. Returns 'deleted' | 'missing' | 'forbidden'.
   */
  async function deleteIssue(issueKey) {
    const key = assertIssueKey(issueKey);
    const res = await fetchWithRetry(() => asUser().requestJira(route`/rest/api/3/issue/${key}`, { method: 'DELETE', headers: { Accept: 'application/json' } }));
    if (res && (res.status === 204 || res.ok)) return 'deleted';
    if (res && res.status === 404) return 'missing';
    if (res && (res.status === 401 || res.status === 403)) return 'forbidden';
    await ensureOk(res, `Delete ${key}`);
    return 'deleted';
  }

  /** Intent-first deduplication query for existing drift fix tasks before creating a Jira issue. */
  async function findExistingFixTask(projectKey, findingId) {
    const key = assertProjectKey(projectKey);
    const cleanFid = String(findingId || '').replace(/[^A-Za-z0-9-]/g, '');
    if (!cleanFid) return null;
    try {
      const json = await requestJson(
        route`/rest/api/3/search/jql`,
        {
          method: 'POST',
          body: JSON.stringify({
            jql: `project = "${key}" AND labels = "drift-ledger-fix" AND text ~ "${cleanFid}" ORDER BY created DESC`,
            fields: ['summary', 'status'],
            maxResults: 1,
          }),
        },
        `Check existing fix task for ${cleanFid}`,
      );
      const first = json && Array.isArray(json.issues) ? json.issues[0] : null;
      return first && first.key ? { key: first.key, summary: (first.fields && first.fields.summary) || '' } : null;
    } catch {
      return null;
    }
  }

  /** Create an issue and return its key. Optional dueDate (YYYY-MM-DD) & assigneeAccountId are forwarded when provided. */
  async function createIssue({ projectKey, summary, descriptionText, labels = [], dueDate = null, assigneeAccountId = null }) {
    const key = assertProjectKey(projectKey);
    const type = pickIssueType(await getIssueTypes(key));
    if (!type) throw new Error(`No usable issue type in project ${key}`);
    const json = await requestJson(
      route`/rest/api/3/issue`,
      {
        method: 'POST',
        body: JSON.stringify({
          fields: {
            project: { key },
            issuetype: { id: type.id },
            summary: String(summary).slice(0, 250),
            description: textToAdf(descriptionText),
            labels: labels.map((l) => String(l).replace(/\s+/g, '-')),
            ...(dueDate && /^\d{4}-\d{2}-\d{2}$/.test(String(dueDate)) ? { duedate: String(dueDate) } : {}),
            ...(assigneeAccountId ? { assignee: { accountId: String(assigneeAccountId) } } : {}),
          },
        }),
      },
      'Jira create issue',
    );
    return json.key;
  }

  /** Add a plain ADF comment to an issue (used for opt-in Jira Audit Checkpoint anchors). */
  async function addIssueComment(issueKey, text) {
    const key = assertIssueKey(issueKey);
    await requestJson(
      route`/rest/api/3/issue/${key}/comment`,
      { method: 'POST', body: JSON.stringify({ body: textToAdf(String(text || '').slice(0, 2000)) }) },
      `Add comment to ${key}`,
    );
    return true;
  }

  /** Best-effort lookup of the current caller's accountId (`read:jira-work`). */
  async function getMyself() {
    try {
      const json = await requestJson(route`/rest/api/3/myself`, { method: 'GET' }, 'Jira current user');
      return json && json.accountId ? { accountId: String(json.accountId), displayName: json.displayName || null } : null;
    } catch {
      return null;
    }
  }

  /** Best effort: move an issue into the given status category via an available transition. */
  async function transitionToCategory(issueKey, category) {
    const key = assertIssueKey(issueKey);
    const json = await requestJson(route`/rest/api/3/issue/${key}/transitions`, { method: 'GET' }, `Transitions of ${key}`);
    const t = ((json && json.transitions) || []).find((tr) => tr.to && tr.to.statusCategory && tr.to.statusCategory.key === category);
    if (!t) return false;
    await requestJson(route`/rest/api/3/issue/${key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: t.id } }) }, `Transition ${key}`);
    return true;
  }

  /** Best-effort Jira issue link (e.g. link a newly created fix task to the drifted work item). */
  async function linkIssues({ inwardKey, outwardKey, linkType = 'Relates' }) {
    const inward = assertIssueKey(inwardKey);
    const outward = assertIssueKey(outwardKey);
    try {
      await requestJson(
        route`/rest/api/3/issueLink`,
        {
          method: 'POST',
          body: JSON.stringify({
            type: { name: linkType },
            inwardIssue: { key: inward },
            outwardIssue: { key: outward },
          }),
        },
        `Link ${inward} to ${outward}`,
      );
      return true;
    } catch {
      return false;
    }
  }

  return {
    searchProjectIssues,
    getWorkItem,
    getWorkItemsByKeys,
    getLink,
    setLink,
    deleteLinkProperty,
    setDriftStatus,
    deleteDriftStatus,
    syncDriftLabels,
    createIssue,
    findExistingFixTask,
    addIssueComment,
    getMyself,
    linkIssues,
    transitionToCategory,
    getIssueTypes,
    canBrowseProject,
    canAdministerProject,
    canEditIssues,
    canCreateIssues,
    getProjectPermissions,
    isJiraAdmin,
    canDeleteIssues,
    deleteIssue,
  };
}

module.exports = {
  LINK_PROPERTY,
  STATUS_PROPERTY,
  createJiraClient,
  issueToWorkItem,
  textToAdf,
  pickIssueType,
  assertProjectKey,
  assertIssueKey,
  projectKeyOf,
  PROJECT_KEY_RE,
  ISSUE_KEY_RE,
};
