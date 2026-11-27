import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySnapshotRefresh,
  beginRetry,
  checkLoopbackAddress,
  checkServiceAddress,
  needsRemoteBridge,
  classifyFailure,
  decideRetry,
  onDisconnect,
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
  assert.equal(checkServiceAddress('https://gf.shiokou.asia/extra').ok, false);
});
