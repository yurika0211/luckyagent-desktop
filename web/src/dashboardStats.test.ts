import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardFromLh } from './dashboardStats.ts';

test('dashboard fields come from /v1/stats, /v1/memory and /v1/tools', () => {
  const { status, data } = dashboardFromLh(
    { provider: 'openai', model: 'grok-4.7', version: 'v0.21.0', total_requests: 3 },
    { stats: { long: 185, medium: 2, short: 1 } },
    { count: 98 },
  );
  assert.equal(status.running, true);
  assert.equal(data.provider, 'openai');
  assert.equal(data.model, 'grok-4.7');
  assert.equal(data.memory_total, 188);
  assert.equal(data.tools_total, 98);
});

test('a failed section leaves its fields empty instead of failing the panel', () => {
  const { status, data } = dashboardFromLh(null, { stats: { total: 5 } }, null);
  assert.equal(status.running, false);
  assert.equal(data.model, undefined);
  assert.equal(data.memory_total, 5);
  assert.equal(data.tools_total, undefined);
});
