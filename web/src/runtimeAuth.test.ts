import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeRuntimeInit, runtimeAuthHeaders } from './runtimeAuth.ts';

test('blank key adds no auth header', () => {
  assert.deepEqual(runtimeAuthHeaders(''), {});
  assert.deepEqual(runtimeAuthHeaders('   '), {});
});

test('raw key is sent as X-API-Key', () => {
  assert.deepEqual(runtimeAuthHeaders('  local-key  '), { 'X-API-Key': 'local-key' });
});

test('Bearer prefix is sent as Authorization and extra spaces collapse', () => {
  assert.deepEqual(runtimeAuthHeaders('Bearer x'), { Authorization: 'Bearer x' });
  assert.deepEqual(runtimeAuthHeaders('bearer   x'), { Authorization: 'Bearer x' });
  assert.deepEqual(runtimeAuthHeaders('Bearer   token  extra'), { Authorization: 'Bearer token extra' });
});

test('mergeRuntimeInit keeps a caller Content-Type', () => {
  const next = mergeRuntimeInit(
    { method: 'POST', headers: { 'Content-Type': 'application/json' } },
    'local-key',
  );
  const headers = new Headers(next.headers);
  assert.equal(headers.get('Content-Type'), 'application/json');
  assert.equal(headers.get('X-API-Key'), 'local-key');
  assert.equal(next.method, 'POST');
});

test('FormData init does not gain a Content-Type', () => {
  const form = new FormData();
  form.append('file', new Blob(['a']), 'a.txt');
  const next = mergeRuntimeInit({ method: 'POST', body: form }, 'local-key');
  const headers = new Headers(next.headers);
  assert.equal(headers.get('Content-Type'), null);
  assert.equal(headers.get('X-API-Key'), 'local-key');
  assert.equal(next.body, form);
});
