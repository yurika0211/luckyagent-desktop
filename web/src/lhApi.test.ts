import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ANDROID_ENDPOINTS, WIRED_CALLS } from './apiCoverage.ts';
import { buildPatch, formatFieldValue, groupConfigFields, parseFieldValue, readPath } from './runtimeConfigFields.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(resolve(here, file), 'utf8');

// Every distinct `/api/v1/...` path LuckyAgentApi.kt @1d3b991 calls, with ids written as {id}.
const ANDROID_PATHS = [
  '/v1/agents/blackboard', '/v1/agents/cancel', '/v1/agents/messages', '/v1/agents/task', '/v1/agents/tasks',
  '/v1/approvals', '/v1/autonomy/dashboard', '/v1/autonomy/tasks/{id}', '/v1/chat/complete', '/v1/commands',
  '/v1/config', '/v1/config/reload', '/v1/config/schema', '/v1/context', '/v1/cron', '/v1/cron/{id}',
  '/v1/cron/results/deliveries/{id}/ack', '/v1/cron/results/devices', '/v1/cron/results/pending',
  '/v1/cron/results/tasks/{id}/executions', '/v1/diagnostics/perf', '/v1/gateways', '/v1/gateways/{name}/start',
  '/v1/gateways/{name}/stop', '/v1/health/detail', '/v1/health/live', '/v1/memory', '/v1/memory/graph',
  '/v1/memory/recall', '/v1/memory/recall/trace', '/v1/models', '/v1/models/effort', '/v1/models/switch',
  '/v1/plugins', '/v1/plugins/{name}', '/v1/sessions', '/v1/sessions/{id}', '/v1/sessions/{id}/tools',
  '/v1/sessions/{id}/compact', '/v1/skills', '/v1/soul', '/v1/tasks', '/v1/tasks/{id}', '/v1/tasks/{id}/cancel',
  '/v1/tasks/{id}/events', '/v1/tasks/{id}/result', '/v1/tasks/{id}/trace', '/v1/tasks/{id}/tree', '/v1/uploads',
];

function pathPattern(path: string): RegExp {
  const escaped = path
    .split(/\{[a-z]+\}/)
    .map((part) => part.replace(/[.*+?^$()|[\]\\]/g, '\\$&'))
    .join('(?:\\$\\{[^}]*\\}|[A-Za-z0-9_-]+)');
  return new RegExp(`${escaped}(?![A-Za-z0-9_/-])`);
}

test('every Android endpoint is listed in the coverage table', () => {
  const listed = new Set(ANDROID_ENDPOINTS.map((entry) => entry.path));
  for (const path of ANDROID_PATHS) assert.ok(listed.has(path), `missing coverage row for ${path}`);
});

test('each covered endpoint is really called from the named file', () => {
  for (const entry of ANDROID_ENDPOINTS) {
    if (entry.excluded) {
      assert.ok(entry.excluded.length > 8, `${entry.path} needs a real exclusion reason`);
      continue;
    }
    assert.ok(entry.file, `${entry.method} ${entry.path} has neither file nor exclusion`);
    assert.match(read(entry.file), pathPattern(entry.path), `${entry.path} not found in ${entry.file}`);
  }
});

test('each lhApi call is wired into a page', () => {
  const api = read('lhApi.ts');
  for (const [name, file] of Object.entries(WIRED_CALLS)) {
    assert.match(api, new RegExp(`export (async )?function ${name}\\(`), `lhApi.ts lacks ${name}`);
    assert.match(read(file), new RegExp(`\\b${name}\\(`), `${file} never calls ${name}`);
  }
});

test('config helpers read and build dotted paths', () => {
  assert.equal(readPath({ agent: { auto_approve: true } }, 'agent.auto_approve'), true);
  assert.equal(readPath({ agent: 1 }, 'agent.auto_approve'), undefined);
  assert.deepEqual(buildPatch({ 'agent.auto_approve': false, 'agent.name': 'x', port: 1 }), {
    agent: { auto_approve: false, name: 'x' },
    port: 1,
  });
});

test('config fields group like the Android page and parse by type', () => {
  const groups = groupConfigFields({
    fields: [
      { path: 'a', type: 'bool', apply: 'hot' },
      { path: 'b', type: 'int', apply: 'restart' },
      { path: 'c', type: 'string' },
    ],
  });
  assert.deepEqual(groups.map((g) => [g.label, g.fields.map((f) => f.path)]), [
    ['即时生效', ['a']],
    ['重启后生效', ['b']],
    ['其他', ['c']],
  ]);
  assert.equal(parseFieldValue('bool', 'true'), true);
  assert.equal(parseFieldValue('int', ' 42 '), 42);
  assert.throws(() => parseFieldValue('int', 'x'));
  assert.deepEqual(parseFieldValue('list', '["a"]'), ['a']);
  assert.equal(formatFieldValue(['a']), '["a"]');
  assert.equal(formatFieldValue(null), '');
});

test('server groups win over per-field apply, like RuntimeSettingsPanel.kt', () => {
  const groups = groupConfigFields({
    fields: [
      { path: 'a', type: 'boolean', apply: 'restart' },
      { path: 'b', type: 'integer', apply: 'hot' },
    ],
    groups: { hot: ['a'], validate_only: ['b'] },
  });
  assert.deepEqual(groups.map((g) => [g.key, g.fields.map((f) => f.path)]), [
    ['hot', ['a']],
    ['other', ['b']],
  ]);
});
