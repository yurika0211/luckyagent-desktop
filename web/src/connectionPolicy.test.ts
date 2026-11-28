import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySnapshotRefresh,
  beginRetry,
  checkLoopbackAddress,
  authHeader,
  checkServiceAddress,
  browserDevSocket,
  connectionActivity,
  connectionForHost,
  deriveWsUrl,
  isAuthFailure,
  needsRemoteBridge,
  pageMayAttachKey,
  reconnectDelayMs,
  classifyFailure,
  decideRetry,
  lhWritesEnabled,
  onDisconnect,
  isStalled,
  nextReplayCursor,
  reconnectFrame,
  STALL_AFTER_MS,
} from './connectionPolicy.ts';

test('unsent input survives disconnect and retry is offered', () => {
  const view = onDisconnect({ composer: '还没发出去', scrollTop: 42, generation: 3 });
  assert.equal(view.composer, '还没发出去');
  assert.equal(view.scrollTop, 42);
  assert.equal(view.connected, false);
  assert.equal(view.stale, true);
  assert.equal(view.lhDisabled, true);
  assert.equal(view.showRetry, true);
});

test('fetchRuntime stays off while lh is disabled', () => {
  const view = onDisconnect({ composer: '', scrollTop: 0, generation: 1 });
  assert.equal(lhWritesEnabled(true, view), false);
  assert.equal(lhWritesEnabled(false), false);
  assert.equal(lhWritesEnabled(true), true);
});

test('retry does not resend a prior chat frame', () => {
  const sent = ['{"type":"chat","id":"outbound-1"}'];
  const decision = decideRetry(sent);
  assert.equal(decision.action, 'probe');
  assert.equal(decision.replayChat, false);
  assert.deepEqual(decision.sentFrames, sent);
  decision.sentFrames.push('mutated');
  assert.deepEqual(sent, ['{"type":"chat","id":"outbound-1"}']);
});

test('a second retry does not start while one is in flight', () => {
  assert.deepEqual(beginRetry(false), { start: true });
  assert.deepEqual(beginRetry(true), { start: false });
});

test('stale in-flight refresh is dropped and drafts stay', () => {
  const dropped = applySnapshotRefresh({
    composer: '草稿',
    scrollTop: 18,
    draft: '未提交',
    generation: 4,
    responseGeneration: 3,
  });
  assert.equal(dropped.applied, false);
  assert.equal(dropped.composer, '草稿');
  assert.equal(dropped.scrollTop, 18);
  assert.equal(dropped.draft, '未提交');

  const fresh = applySnapshotRefresh({
    composer: '草稿',
    scrollTop: 18,
    draft: '未提交',
    generation: 4,
    responseGeneration: 4,
  });
  assert.equal(fresh.applied, true);
  assert.equal(fresh.composer, '草稿');
  assert.equal(fresh.scrollTop, 18);
});

test('the six failure classes stay distinct and HTTP 403 is not a bad key', () => {
  const cases = [
    classifyFailure({ transportError: true }),
    classifyFailure({ httpStatus: 503, errorCode: 'unavailable' }),
    classifyFailure({ httpStatus: 401, errorCode: 'authentication_required' }),
    classifyFailure({ httpStatus: 403, errorCode: 'access_denied' }),
    classifyFailure({ httpStatus: 400, errorCode: 'invalid_request' }),
    classifyFailure({ httpStatus: 418 }),
  ];
  const names = cases.map((item) => item.class);
  assert.deepEqual(names, [
    '网络异常',
    '服务不可用',
    '客户端鉴权失败',
    '业务权限不足',
    '业务执行失败',
    '未分类失败',
  ]);
  assert.equal(new Set(names).size, 6);
  const forbidden = classifyFailure({ httpStatus: 403 });
  assert.equal(forbidden.class, '业务权限不足');
  assert.equal(forbidden.promptApiKey, false);
  assert.equal(classifyFailure({ httpStatus: 401, errorCode: 'authentication_required' }).promptApiKey, true);
  assert.equal(classifyFailure({ errorCode: 'access_denied' }).promptApiKey, false);
});

test('non-loopback addresses are rejected and loopback with a port is kept', () => {
  assert.equal(checkLoopbackAddress('http://192.0.2.10:9090').ok, false);
  assert.equal(checkLoopbackAddress('http://0.0.0.0:9090').ok, false);
  assert.equal(checkLoopbackAddress('http://example.com').ok, false);
  assert.equal(checkLoopbackAddress('http://127.0.0.1:9091').ok, true);
  assert.equal(checkLoopbackAddress('localhost:9090').ok, true);
  assert.equal(checkLoopbackAddress('http://[::1]:9090').ok, true);
  assert.equal(checkLoopbackAddress('http://127.0.0.1:9090/extra').ok, false);
  assert.equal(checkServiceAddress('https://gf.shiokou.asia').ok, true);
  assert.equal(checkServiceAddress('gf.shiokou.asia').host, 'gf.shiokou.asia');
  assert.equal(needsRemoteBridge('https://gf.shiokou.asia'), true);
  assert.equal(needsRemoteBridge('http://127.0.0.1:9090'), false);
  assert.equal(pageMayAttachKey('http://127.0.0.1:9090'), true);
  assert.equal(pageMayAttachKey('http://127.0.0.1:9090', true), true);
  assert.equal(pageMayAttachKey('https://gf.shiokou.asia'), true);
  assert.equal(pageMayAttachKey('https://gf.shiokou.asia', true), false);
  assert.equal(checkServiceAddress('https://gf.shiokou.asia/extra').ok, false);
});

test('browser mode attaches the key on a public host and the shell still bridges without it', () => {
  assert.equal(pageMayAttachKey('https://gf.shiokou.asia', false), true);
  assert.equal(needsRemoteBridge('https://gf.shiokou.asia'), true);
  assert.equal(pageMayAttachKey('https://gf.shiokou.asia', true), false);
});

test('connection activity does not contain the token', () => {
  const secret = 'desk-token-value';
  const leaked = `wss://gf.shiokou.asia/api/v1/ws?session=1&k=${secret}`;
  const line = connectionActivity(leaked, secret);
  assert.equal(line.includes(secret), false);
  const socket = browserDevSocket('http://127.0.0.1:5173', 'https://gf.shiokou.asia', 'main');
  assert.equal(socket.includes(secret), false);
  assert.equal(connectionActivity(socket, secret).includes(secret), false);
});

test('auth header trims, skips an empty key, and picks Bearer or X-API-Key', () => {
  assert.equal(authHeader('  ', true), null);
  assert.equal(authHeader('', false), null);
  assert.deepEqual(authHeader('  desk-key  ', true), { name: 'Authorization', value: 'Bearer desk-key' });
  assert.deepEqual(authHeader(' desk-key ', false), { name: 'X-API-Key', value: 'desk-key' });
});

test('ws url follows the android scheme map and an override wins', () => {
  assert.equal(deriveWsUrl('https://gf.example', ''), 'wss://gf.example/api/v1/ws');
  assert.equal(deriveWsUrl('http://127.0.0.1:9090/', ''), 'ws://127.0.0.1:9090/api/v1/ws');
  assert.equal(deriveWsUrl('gf.example', ''), 'wss://gf.example/api/v1/ws');
  assert.equal(deriveWsUrl('https://gf.example', 'wss://other.example/socket'), 'wss://other.example/socket');
});

test('a host change drops a copied key and keeps a newly typed one', () => {
  const previous = { apiBase: 'https://old.example', apiKey: 'old-key', useBearer: true, wsUrl: '' };
  const copied = connectionForHost(previous, { ...previous, apiBase: 'https://new.example' });
  assert.equal(copied.apiKey, '');
  const typed = connectionForHost(previous, {
    apiBase: 'https://new.example',
    apiKey: 'new-key',
    useBearer: false,
    wsUrl: 'wss://new.example/ws',
  });
  assert.equal(typed.apiKey, 'new-key');
  assert.equal(typed.useBearer, false);
  const same = connectionForHost(previous, { ...previous, apiKey: ' kept ' });
  assert.equal(same.apiKey, 'kept');
});

test('reconnect delay matches android and auth status is not a transport error', () => {
  assert.equal(reconnectDelayMs(1), 500);
  assert.equal(reconnectDelayMs(2), 1000);
  assert.equal(reconnectDelayMs(40), 10_000);
  assert.equal(isAuthFailure(401), true);
  assert.equal(isAuthFailure(403), true);
  assert.equal(isAuthFailure(undefined), false);
  assert.equal(isAuthFailure(500), false);
});

test('heartbeat stall and replay cursor', () => {
  assert.equal(isStalled(0, STALL_AFTER_MS), false);
  assert.equal(isStalled(0, STALL_AFTER_MS + 1), true);
  let cursor = nextReplayCursor(null, 's1', { id: 'pong-1' });
  assert.equal(cursor, null);
  cursor = nextReplayCursor(cursor, 's1', { id: 'e1', run_id: 'r1' });
  assert.deepEqual(cursor, { session: 's1', id: 'e1' });
  assert.equal(nextReplayCursor(cursor, 's1', { id: '', run_id: 'r1' }), cursor);
  assert.equal(reconnectFrame('s2', cursor), null);
  assert.deepEqual(JSON.parse(reconnectFrame('s1', cursor) || ''), { type: 'reconnect', session_id: 's1', data: { last_message_id: 'e1' } });
});
