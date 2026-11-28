import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBrowserUrl } from './browserUrl.ts';

test('address bar input becomes a URL', () => {
  assert.equal(normalizeBrowserUrl('example.com'), 'https://example.com/');
  assert.equal(normalizeBrowserUrl(' https://a.b/c?d=1 '), 'https://a.b/c?d=1');
  assert.equal(normalizeBrowserUrl('127.0.0.1:9090/api'), 'http://127.0.0.1:9090/api');
  assert.equal(normalizeBrowserUrl('localhost:5173'), 'http://localhost:5173/');
  assert.equal(normalizeBrowserUrl('192.168.1.2'), 'http://192.168.1.2/');
});

test('scripts, other schemes and plain words are refused', () => {
  assert.equal(normalizeBrowserUrl('javascript:alert(1)'), '');
  assert.equal(normalizeBrowserUrl('file:///etc/passwd'), '');
  assert.equal(normalizeBrowserUrl('two words'), '');
  assert.equal(normalizeBrowserUrl(''), '');
});
