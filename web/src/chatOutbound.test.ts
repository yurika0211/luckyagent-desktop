import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildChatOutboundFrame, createChatRequestId } from './chatOutbound.ts';

test('plain text frame carries the input, a stable id, and max_iterations 0', () => {
  const id = createChatRequestId();
  const first = buildChatOutboundFrame('你好', id);
  const second = buildChatOutboundFrame('你好', id);
  assert.equal(first.type, 'chat');
  assert.equal(first.id, id);
  assert.equal(first.data.message, '你好');
  assert.equal(first.data.stream, true);
  assert.equal(first.data.max_iterations, 0);
  assert.equal(first.data.attachments, undefined);
  assert.deepEqual(second, first);
});

test('a new send action gets a new non-empty id', () => {
  const left = createChatRequestId();
  const right = createChatRequestId();
  assert.ok(left.length > 0);
  assert.ok(right.length > 0);
  assert.notEqual(left, right);
  assert.equal(buildChatOutboundFrame('下一句', right).id, right);
  assert.equal(buildChatOutboundFrame('下一句', right).data.message, '下一句');
});

test('empty id is rejected and attachments stay on the same frame', () => {
  assert.throws(() => buildChatOutboundFrame('你好', '   '), /chat request id is empty/);
  const frame = buildChatOutboundFrame('看附件', 'outbound-fixed', [{ file_id: 'f1' }]);
  assert.equal(frame.id, 'outbound-fixed');
  assert.equal(frame.data.message, '看附件');
  assert.equal(frame.data.max_iterations, 0);
  assert.deepEqual(frame.data.attachments, [{ file_id: 'f1' }]);
});
