import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shellLayout } from './shellLayout.ts';

test('wide windows keep the rail and the fixed session pane', () => {
  assert.deepEqual(shellLayout(1440), { rail: true, sessionPane: true });
  assert.deepEqual(shellLayout(900), { rail: true, sessionPane: true });
});

test('between 700px and 900px only the rail stays fixed', () => {
  assert.deepEqual(shellLayout(899), { rail: true, sessionPane: false });
  assert.deepEqual(shellLayout(700), { rail: true, sessionPane: false });
});

test('below 700px navigation and sessions open as full pages', () => {
  assert.deepEqual(shellLayout(699), { rail: false, sessionPane: false });
  assert.deepEqual(shellLayout(390), { rail: false, sessionPane: false });
});
