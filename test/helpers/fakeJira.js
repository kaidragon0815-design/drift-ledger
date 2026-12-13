/**
 * Drift Ledger tests — in-memory fake Jira client and clock. Created 2026-12-06.
 */
'use strict';

function makeClock(start = '2026-12-06T00:00:00.000Z', stepMs = 60000) {
  let t = Date.parse(start);
  return () => {
    t += stepMs;
    return new Date(t).toISOString();
  };
}

/**
 * `denied`: project keys the fake current user cannot browse. `admin`: result of the ADMINISTER check.
 * `cannotDelete`: issue keys whose deletion is forbidden for the fake user.
 * `noDeletePermission`: project keys where the DELETE_ISSUES permission check says no.
 * `moved`: Map old key → new key (GET of the old key returns the moved issue under its new key).
 */
function createFakeJira(clock, { denied = [], admin = false, cannotDelete = [], noDeletePermission = [], noAdminPermission = [], noEditPermission = [], noCreatePermission = [] } = {}) {
  const issues = new Map();
  const counters = {};
  const calls = [];
  const deniedSet = new Set(denied);
  const noDeleteSet = new Set(noDeletePermission);
  const noAdminSet = new Set(noAdminPermission);
  const noEditSet = new Set(noEditPermission);
  const noCreateSet = new Set(noCreatePermission);
  const moved = new Map();
  return {
    issues,
    calls,
    deniedSet,
    noDeleteSet,
    moved,
    async canDeleteIssues(pk) {
      calls.push(['canDelete', pk]);
      return !noDeleteSet.has(pk);
    },
    async canBrowseProject(pk) {
      calls.push(['browse', pk]);
      return !deniedSet.has(pk);
    },
    async canAdministerProject(pk) {
      calls.push(['canAdminProject', pk]);
      return !deniedSet.has(pk) && !noAdminSet.has(pk);
    },
    async canEditIssues(pk) {
      calls.push(['canEdit', pk]);
      return !deniedSet.has(pk) && !noEditSet.has(pk);
    },
    async canCreateIssues(pk) {
      calls.push(['canCreate', pk]);
      return !deniedSet.has(pk) && !noCreateSet.has(pk);
    },
    async getProjectPermissions(pk) {
      const browse = !deniedSet.has(pk);
      return {
        browseProject: browse,
        administerProject: browse && !noAdminSet.has(pk),
        editIssues: browse && !noEditSet.has(pk),
        createIssues: browse && !noCreateSet.has(pk),
        deleteIssues: browse && !noDeleteSet.has(pk),
      };
    },
    async searchProjectIssues(pk) {
      calls.push(['search', pk]);
      return [...issues.values()].filter((w) => w.key.startsWith(pk + '-')).map((w) => structuredClone(w));
    },
    async getWorkItem(key) {
      calls.push(['get', key]);
      if (moved.has(key)) key = moved.get(key);
      if (!issues.has(key)) throw Object.assign(new Error(`Jira issue ${key} failed: HTTP 404`), { status: 404 });
      return structuredClone(issues.get(key));
    },
    async getWorkItemsByKeys(keys) {
      calls.push(['bulk', [...keys]]);
      const items = keys.filter((k) => issues.has(k)).map((k) => structuredClone(issues.get(k)));
      Object.defineProperty(items, 'missing', { value: keys.filter((k) => !issues.has(k)), enumerable: false });
      return items;
    },
    async setLink(key, value) {
      calls.push(['setLink', key, value.requirementId]);
      const w = issues.get(key);
      w.requirementId = value.requirementId;
      w.snapshot = value.snapshot;
      return true;
    },
    async deleteLinkProperty(key) {
      calls.push(['deleteLink', key]);
      const w = issues.get(key);
      if (w) {
        w.requirementId = null;
        w.snapshot = null;
      }
      return true;
    },
    async linkIssues({ inwardKey, outwardKey }) {
      calls.push(['linkIssues', inwardKey, outwardKey]);
      return true;
    },
    async createIssue({ projectKey, summary, labels = [], dueDate = null }) {
      counters[projectKey] = (counters[projectKey] || 0) + 1;
      const key = `${projectKey}-${counters[projectKey]}`;
      calls.push(['create', key, summary]);
      issues.set(key, { key, summary, status: 'To Do', statusCategory: 'new', statusChangedAt: clock(), assignee: null, dueDate: dueDate || null, requirementId: null, snapshot: null, labels });
      return key;
    },
    admin,
    async isJiraAdmin() {
      calls.push(['admin']);
      return this.admin === true;
    },
    async deleteIssue(key) {
      calls.push(['delete', key]);
      if (cannotDelete.includes(key)) return 'forbidden';
      if (moved.has(key)) key = moved.get(key);
      if (!issues.has(key)) return 'missing';
      issues.delete(key);
      return 'deleted';
    },
    async transitionToCategory(key, cat) {
      calls.push(['transition', key, cat]);
      const w = issues.get(key);
      w.statusCategory = cat;
      w.status = cat === 'done' ? 'Done' : 'In Progress';
      w.statusChangedAt = clock();
      return true;
    },
  };
}

module.exports = { createFakeJira, makeClock };
