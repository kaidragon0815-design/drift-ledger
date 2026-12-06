/**
 * Drift Ledger — Jira adapter: search work items, read/write the `drift-ledger.link` issue property,
 * create fix tasks and demo issues. Reads/writes as the current user (api.asUser()).
 * Created 2026-12-06.
 */
'use strict';

const { forgeApi, ensureOk } = require('./forge');

const LINK_PROPERTY = 'drift-ledger.link';
const SEARCH_FIELDS = ['summary', 'status', 'assignee', 'duedate', 'labels', 'statuscategorychangedate', 'created'];
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,9}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,9}-\d{1,9}$/;

function assertProjectKey(projectKey) {
  if (!PROJECT_KEY_RE.test(String(projectKey || ''))) throw new Error(`Invalid project key "${projectKey}"`);
  return String(projectKey);
}

function assertIssueKey(issueKey) {
  if (!ISSUE_KEY_RE.test(String(issueKey || ''))) throw new Error(`Invalid issue key "${issueKey}"`);
  return String(issueKey);
}

function projectKeyOf(issueKey) {
  const m = /^([A-Z][A-Z0-9_]*)-\d+$/.exec(String(issueKey || ''));
  return m ? m[1] : null;
}

/** Pure mapper: Jira issue JSON (with properties) → WorkItem. */
function issueToWorkItem(issue) {
  const f = (issue && issue.fields) || {};
  const link = (issue && issue.properties && issue.properties[LINK_PROPERTY]) || null;
  const cat = f.status && f.status.statusCategory ? f.status.statusCategory.key : 'new';
  return {
    key: issue.key,
    summary: f.summary || '',
    status: f.status ? f.status.name : '',
    statusCategory: ['new', 'indeterminate', 'done'].includes(cat) ? cat : 'new',
    statusChangedAt: f.statuscategorychangedate || f.created || null,
    assignee: f.assignee ? f.assignee.displayName || f.assignee.accountId : null,
    dueDate: f.duedate || null,
    requirementId: link && link.requirementId ? link.requirementId : null,
    snapshot: link && link.snapshot ? link.snapshot : null,
    labels: Array.isArray(f.labels) ? f.labels : [],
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

function createJiraClient({ forge = forgeApi } = {}) {
  const asUser = () => forge().api.asUser();
  const route = (...args) => forge().route(...args);

  async function requestJson(r, init, what) {
    const res = await asUser().requestJira(r, {
      ...init,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...((init && init.headers) || {}) },
    });
    await ensureOk(res, what);
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  /** Search all issues in a project (capped by maxIssues) with the link property. */
  async function searchProjectIssues(projectKey, { maxIssues = 500 } = {}) {
    const key = assertProjectKey(projectKey);
    const items = [];
    let nextPageToken;
    do {
      const body = {
        jql: `project = "${key}" ORDER BY key ASC`,
        fields: SEARCH_FIELDS,
        properties: [LINK_PROPERTY],
        maxResults: 100,
      };
      if (nextPageToken) body.nextPageToken = nextPageToken;
      const json = await requestJson(route`/rest/api/3/search/jql`, { method: 'POST', body: JSON.stringify(body) }, 'Jira search');
      for (const issue of (json && json.issues) || []) items.push(issueToWorkItem(issue));
      nextPageToken = json && !json.isLast ? json.nextPageToken : undefined;
    } while (nextPageToken && items.length < maxIssues);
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

  async function getLink(issueKey) {
    const key = assertIssueKey(issueKey);
    const res = await asUser().requestJira(route`/rest/api/3/issue/${key}/properties/${LINK_PROPERTY}`, { headers: { Accept: 'application/json' } });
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

  async function getIssueTypes(projectKey) {
    const key = assertProjectKey(projectKey);
    const json = await requestJson(route`/rest/api/3/issue/createmeta/${key}/issuetypes`, { method: 'GET' }, 'Jira issue types');
    return (json && (json.issueTypes || json.values)) || [];
  }

  /** Create an issue and return its key. */
  async function createIssue({ projectKey, summary, descriptionText, labels = [] }) {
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
          },
        }),
      },
      'Jira create issue',
    );
    return json.key;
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

  return { searchProjectIssues, getWorkItem, getLink, setLink, createIssue, transitionToCategory, getIssueTypes };
}

module.exports = {
  LINK_PROPERTY,
  createJiraClient,
  issueToWorkItem,
  textToAdf,
  pickIssueType,
  assertProjectKey,
  assertIssueKey,
  projectKeyOf,
};
