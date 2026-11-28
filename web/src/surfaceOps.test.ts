import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  approvalFrame,
  buildOutboundMessage,
  composerAfterLuckyCommand,
  luckyComposerActions,
  modelEffortRequest,
  nextThinkingEffort,
  quoteFromBubble,
  restartPrompt,
  restartRequest,
  showsLuckyComposer,
  voiceInputAvailable,
} from './surfaceOps.ts';

test('a quote is prefixed and an empty quote is ignored', () => {
  const quote = quoteFromBubble('m1', 'assistant', '上一句');
  assert.equal(buildOutboundMessage('接着说', quote).startsWith('> [引用-assistant]'), true);
  assert.equal(buildOutboundMessage('接着说', quote).endsWith('接着说'), true);
  assert.equal(buildOutboundMessage('  纯文字  ', null), '纯文字');
  assert.equal(quoteFromBubble('', 'user', '空 id'), null);
  assert.equal(quoteFromBubble('m2', 'tool_call', '调用了工具')?.role, 'tool');
});

test('lucky commands keep the draft and only show while connected', () => {
  assert.equal(composerAfterLuckyCommand('还没发出去'), '还没发出去');
  assert.deepEqual(luckyComposerActions(false).map((item) => item.command), ['/lucky on']);
  assert.deepEqual(luckyComposerActions(true).map((item) => item.label), ['查看', '提交', '放弃']);
  assert.equal(showsLuckyComposer(false), false);
  assert.equal(showsLuckyComposer(true), true);
});

test('thinking effort cycles and approval needs an id', () => {
  assert.equal(nextThinkingEffort('auto'), 'low');
  assert.equal(nextThinkingEffort('high'), 'auto');
  assert.equal(nextThinkingEffort('nope'), 'low');
  assert.deepEqual(modelEffortRequest('low'), { path: '/v1/models/effort', body: '{"effort":"low"}' });
  assert.equal(modelEffortRequest('nope'), null);
  assert.deepEqual(approvalFrame('a1', 'approve'), {
    type: 'approval_response',
    approval_id: 'a1',
    decision: 'approve',
  });
  assert.equal(approvalFrame('  ', 'reject'), null);
});

test('voice input stays unavailable on the desktop page', () => {
  assert.equal(voiceInputAvailable(), false);
});

test('restart warns while work is running and an attached lh cannot be restarted here', () => {
  const owned = restartPrompt('owned', true);
  assert.equal(owned.canRestart, true);
  assert.equal(owned.interrupts, true);
  assert.equal(owned.body.includes('会停'), true);
  const idle = restartPrompt('owned', false);
  assert.equal(idle.interrupts, false);
  assert.equal(idle.canRestart, true);
  const attached = restartPrompt('attached', true);
  assert.equal(attached.canRestart, false);
  assert.equal(attached.body.includes('自己'), true);
  assert.equal(restartPrompt('none', false).open, false);
  assert.deepEqual(restartRequest(true, 'owned'), { send: true });
  assert.deepEqual(restartRequest(true, 'attached'), { send: false });
  assert.deepEqual(restartRequest(false, 'owned'), { send: false });
});
