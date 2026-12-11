/**
 * Drift Ledger tests — manifest sanity (text checks, no YAML dependency) and repo hygiene. Created 2026-12-06.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const manifest = fs.readFileSync(path.join(ROOT, 'manifest.yml'), 'utf8');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('manifest declares the required app settings', () => {
  for (const s of [
    'id: ari:cloud:ecosystem::app/',
    'name: nodejs24.x',
    'architecture: arm64',
    'memoryMB: 512',
    'compatibility:',
  ]) assert.ok(manifest.includes(s), s);
  assert.match(manifest, /jira:\n\s+required: true/);
  assert.match(manifest, /confluence:\n\s+required: false/);
});

test('manifest declares modules, actions, functions and resources', () => {
  for (const s of ['jira:projectPage:', 'jira:issuePanel:', 'rovo:agent:', 'rovo:mcp:', 'action:', 'function:', 'resources:']) assert.ok(manifest.includes(s), s);
  for (const k of ['list-drift', 'explain-drift', 'trace-issue', 'portfolio-summary', 'link-requirement', 'create-fix-task', 'acknowledge-drift', 'run-scan']) assert.ok(manifest.includes(`- key: ${k}\n`), k);
  assert.match(manifest, /key: drift-ledger-mcp\n\s+name: Drift Ledger MCP/);
  assert.match(manifest, /key: drift-ledger-agent\n\s+name: Drift Ledger\n/);
  assert.ok(manifest.includes('prompt: resource:agent;prompt.txt'));
  assert.ok(manifest.includes('handler: index.handler'));
  assert.ok(manifest.includes('render: native'));
  assert.ok(manifest.includes('path: src/frontend/projectPage.jsx'));
  assert.ok(manifest.includes('path: src/frontend/issuePanel.jsx'));
  assert.ok(manifest.includes('path: src/frontend/issueContext.jsx'));
  assert.ok(manifest.includes('path: resource/agent'));
  assert.ok(manifest.includes('- address: https://api.notion.com'));
  for (const scope of ['read:jira-work', 'write:jira-work', 'storage:app', 'read:page:confluence']) assert.ok(manifest.includes(`- ${scope}`), scope);
  assert.ok(!/^\s+\w*context:\n/m.test(manifest.split('action:')[1].split('function:')[0]), 'no action input named context');
});

test('mcp exposes only GET actions', () => {
  const mcp = manifest.split('rovo:mcp:')[1].split('action:')[0];
  const tools = [...mcp.matchAll(/^\s+- ([a-z-]+)$/gm)].map((m) => m[1]);
  assert.deepEqual(tools, ['list-drift', 'explain-drift', 'trace-issue', 'portfolio-summary']);
  const actionsSection = manifest.split('\n  action:')[1].split('\n  function:')[0];
  for (const t of tools) {
    const block = actionsSection.split(`- key: ${t}\n`)[1].split('- key:')[0];
    assert.match(block, /actionVerb: GET/, t);
  }
});

test('function handlers exist in src/index.js', () => {
  const index = require('../src/index.js');
  for (const m of manifest.matchAll(/handler: index\.(\w+)/g)) assert.equal(typeof index[m[1]], 'function', m[1]);
});

test('every source file has a Created 2026-12-06 header; engine has no Forge imports; no Forge LLM', () => {
  const files = [
    ...walk(path.join(ROOT, 'src')),
    ...walk(path.join(ROOT, 'test')),
    ...walk(path.join(ROOT, 'scripts')),
    ...walk(path.join(ROOT, 'resource')),
    path.join(ROOT, 'manifest.yml'),
    path.join(ROOT, 'eslint.config.js'),
  ];
  for (const f of files) {
    const head = fs.readFileSync(f, 'utf8').split('\n').slice(0, 6).join('\n');
    assert.match(head, /Created 2026-12-06/, path.relative(ROOT, f));
  }
  for (const f of walk(path.join(ROOT, 'src', 'engine'))) {
    assert.ok(!/require\(['"]@forge\//.test(fs.readFileSync(f, 'utf8')), `${f} must not import @forge`);
  }
  for (const f of walk(path.join(ROOT, 'src'))) assert.ok(!fs.readFileSync(f, 'utf8').includes('@forge/llm'), f);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(!pkg.dependencies['@forge/llm']);
});

test('agent prompt enforces no-invention and confirmation rules', () => {
  const prompt = fs.readFileSync(path.join(ROOT, 'resource/agent/prompt.txt'), 'utf8');
  assert.match(prompt, /Never invent drift/);
  assert.match(prompt, /link-requirement or create-fix-task/);
  assert.match(prompt, /confirmation/);
});

test('issue context module: UI Kit, same resolver function, required title + label', () => {
  const block = manifest.split('jira:issueContext:')[1].split('rovo:agent:')[0];
  assert.match(block, /- key: drift-ledger-issue-context\n/);
  assert.match(block, /resource: issueContext\n/);
  assert.match(block, /resolver:\n\s+function: resolver\n/);
  assert.match(block, /render: native\n/);
  assert.match(block, /title: Drift Ledger\n/);
  assert.match(block, /label: Drift Ledger\n/);
  assert.match(manifest, /- key: issueContext\n\s+path: src\/frontend\/issueContext.jsx/);
});

test('admin page module: UI Kit, resolver, title, resource; no new scopes', () => {
  const block = manifest.split('jira:adminPage:')[1].split('rovo:agent:')[0];
  assert.match(block, /- key: drift-ledger-admin-page\n/);
  assert.match(block, /resource: adminPage\n/);
  assert.match(block, /resolver:\n\s+function: resolver\n/);
  assert.match(block, /render: native\n/);
  assert.match(block, /title: Drift Ledger settings\n/);
  assert.match(manifest, /- key: adminPage\n\s+path: src\/frontend\/adminPage.jsx/);
  const scopes = [...manifest.split('scopes:')[1].split('external:')[0].matchAll(/- ([\w:-]+)/g)].map((m) => m[1]);
  assert.deepEqual(scopes, ['read:jira-work', 'write:jira-work', 'storage:app', 'read:page:confluence']);
});

test('workflow validator modules declare both ship gates without new scopes or external egress', () => {
  assert.match(manifest, /jira:workflowValidator:/);
  assert.match(manifest, /- key: drift-ledger-ship-gate\n/);
  assert.match(manifest, /Drift Ledger — Block open high-risk drift/);
  assert.match(manifest, /issue\.properties\['drift-ledger\.status'\]\.openHigh == 0/);
  assert.match(manifest, /- key: drift-ledger-strict-gate\n/);
  assert.match(manifest, /Drift Ledger — Strict compliance gate/);
  assert.match(manifest, /issue\.properties\['drift-ledger\.status'\]\.openMedium == 0/);
  const egress = [...manifest.split('external:')[1].matchAll(/-\s+address:\s+(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(egress, ['https://api.notion.com']);
});
