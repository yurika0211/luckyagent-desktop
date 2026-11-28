import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activeEndpoint,
  authLabel,
  readEndpoints,
  removeEndpoint,
  serializeEndpoints,
  syncActiveEndpoint,
  upsertEndpoint,
} from './endpoints.ts';

const legacy = { apiBase: 'http://127.0.0.1:9090/', apiKey: ' k1 ', wsUrl: '', useBearer: true };

test('first read builds one 默认 endpoint from the legacy connection', () => {
  const list = readEndpoints(null, legacy);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { id: 'endpoint-default', name: '默认', apiBase: 'http://127.0.0.1:9090', apiKey: 'k1', wsUrl: '', useBearer: true });
  assert.equal(readEndpoints('not json', legacy).length, 1);
  assert.equal(readEndpoints('[]', legacy)[0].name, '默认');
});

test('saved list drops rows without id or address, and duplicates', () => {
  const raw = JSON.stringify([
    { id: 'a', name: 'Home', apiBase: 'http://10.0.0.2:9090', apiKey: 'x', useBearer: false },
    { id: 'a', name: 'dup', apiBase: 'http://dup' },
    { id: '', apiBase: 'http://no-id' },
    { id: 'b', name: '', apiBase: 'https://lh.example.com/' },
    { id: 'c', name: 'empty', apiBase: '  ' },
  ]);
  const list = readEndpoints(raw, legacy);
  assert.deepEqual(list.map((e) => [e.id, e.name, e.apiBase]), [['a', 'Home', 'http://10.0.0.2:9090'], ['b', 'lh.example.com', 'https://lh.example.com']]);
  assert.equal(list[0].useBearer, false);
  assert.equal(activeEndpoint(list, 'missing').id, 'a');
  assert.equal(activeEndpoint(list, 'b').id, 'b');
});

test('upsert replaces by id, remove keeps the last one', () => {
  let list = readEndpoints(null, legacy);
  list = upsertEndpoint(list, { id: 'x', name: 'Remote', apiBase: 'https://r', apiKey: 'k2', wsUrl: '', useBearer: true });
  assert.equal(list.length, 2);
  list = upsertEndpoint(list, { ...list[1], name: 'Remote 2' });
  assert.deepEqual(list.map((e) => e.name), ['默认', 'Remote 2']);
  list = removeEndpoint(list, 'endpoint-default');
  assert.deepEqual(list.map((e) => e.id), ['x']);
  assert.deepEqual(removeEndpoint(list, 'x').map((e) => e.id), ['x']);
});

test('editing the live connection rewrites only the active endpoint', () => {
  const list = upsertEndpoint(readEndpoints(null, legacy), { id: 'x', name: 'R', apiBase: 'https://r', apiKey: 'k2', wsUrl: '', useBearer: true });
  assert.equal(syncActiveEndpoint(list, 'x', { apiBase: 'https://r/', apiKey: 'k2', wsUrl: '', useBearer: true }), list);
  const next = syncActiveEndpoint(list, 'x', { apiBase: 'https://r2', apiKey: 'k3', wsUrl: '', useBearer: false });
  assert.deepEqual(next[1], { id: 'x', name: 'R', apiBase: 'https://r2', apiKey: 'k3', wsUrl: '', useBearer: false });
  assert.equal(next[0], list[0]);
  assert.equal(syncActiveEndpoint(list, 'x', { apiBase: '', apiKey: '', wsUrl: '', useBearer: true }), list);
});

test('keys stay out of storage when the shell owns them', () => {
  const list = readEndpoints(null, legacy);
  assert.equal(JSON.parse(serializeEndpoints(list, true))[0].apiKey, 'k1');
  assert.equal(JSON.parse(serializeEndpoints(list, false))[0].apiKey, '');
  assert.equal(authLabel({ apiKey: '', useBearer: true }), '没有密钥');
  assert.equal(authLabel({ apiKey: 'k', useBearer: false }), 'X-API-Key');
});
