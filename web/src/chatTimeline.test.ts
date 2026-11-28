import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildChatTimeline,
  exposedReasoning,
  processFoldLabel,
  thinkingPanelTitle,
  visibleProcessSteps,
  type TimelineMessage,
} from './chatTimeline.ts';

const reasoning = (id: string, body = '', round?: number): TimelineMessage => ({
  id,
  role: 'reasoning',
  body,
  reasoningHasContent: Boolean(body.trim()),
  round,
});

test('buildChatTimeline folds reasoning and tools between the user and the answer', () => {
  const timeline = buildChatTimeline([
    { id: 'u1', role: 'user', body: 'hi' },
    reasoning('r1', 'look'),
    { id: 't1', role: 'tool_call', tool: { name: 'file_read', done: true } },
    { id: 'a1', role: 'assistant', body: 'done' },
  ]);
  assert.deepEqual(timeline.map((item) => item.kind), ['message', 'process', 'message']);
  const fold = timeline[1];
  assert.equal(fold.kind, 'process');
  if (fold.kind === 'process') assert.deepEqual(fold.steps.map((step) => step.id), ['r1', 't1']);
});

test('a later user message starts a new fold', () => {
  const timeline = buildChatTimeline([
    { id: 'u1', role: 'user', body: 'one' },
    reasoning('r1', 'first'),
    { id: 'u2', role: 'user', body: 'two' },
    reasoning('r2', 'second'),
  ]);
  assert.equal(timeline.filter((item) => item.kind === 'process').length, 2);
});

test('visibleProcessSteps drops the placeholder once a real step exists', () => {
  const steps = [reasoning('placeholder'), reasoning('real', 'text')];
  assert.deepEqual(visibleProcessSteps(steps).map((step) => step.id), ['real']);
  assert.equal(processFoldLabel({ steps: [reasoning('placeholder')], responding: true }), '正在思考');
});

test('a running tool fold says 执行中 and a live summary wins', () => {
  const steps = [{ id: 't1', role: 'tool_call', tool: { name: 'file_read', done: false } }];
  assert.equal(processFoldLabel({ steps, responding: true }), '执行中');
  assert.equal(processFoldLabel({
    steps,
    responding: true,
    liveSummary: '正在读文件',
  }), '正在读文件');
});

test('a finished fold counts steps, and an end notice replaces the count', () => {
  const steps = [reasoning('r1', 'a'), reasoning('r2', 'b')];
  assert.equal(processFoldLabel({ steps, responding: false }), '思考了 2 步');
  assert.equal(processFoldLabel({ steps, responding: false, processNotice: '已取消' }), '已取消');
  assert.equal(processFoldLabel({ steps, responding: false, processNotice: '已取消', ownsTurn: false }), '思考了 2 步');
});

test('thinking panel title counts visible steps', () => {
  assert.equal(thinkingPanelTitle([reasoning('p'), reasoning('r', 'body')]), '思考了 1 步');
});

test('exposedReasoning yields once the answer arrives', () => {
  const steps = [reasoning('r1', 'body', 1)];
  assert.equal(exposedReasoning(steps, false)?.id, 'r1');
  assert.equal(exposedReasoning(steps, true), null);
});

test('assistant text followed by more steps folds; only the final answer stays out', () => {
  const items = buildChatTimeline([
    { id: 'u1', role: 'user', body: 'q' },
    { id: 'r1', role: 'reasoning', body: 'a', reasoningHasContent: true },
    { id: 'a1', role: 'assistant', body: '先看看' },
    { id: 't1', role: 'tool_call', tool: { name: 'terminal', done: true } },
    { id: 'a2', role: 'assistant', body: '再查一下' },
    { id: 't2', role: 'tool_call', tool: { name: 'file_read', done: true } },
    { id: 'a3', role: 'assistant', body: '结论' },
    { id: 'u2', role: 'user', body: 'next' },
    { id: 'a4', role: 'assistant', body: '直接回答' },
  ]);
  assert.deepEqual(
    items.map((item) => (item.kind === 'process' ? `fold:${item.steps.map((s) => s.id).join(',')}` : item.id)),
    ['u1', 'fold:r1,a1,t1,a2,t2', 'a3', 'u2', 'a4'],
  );
});

test('a still-running turn keeps its latest assistant text visible until a step follows', () => {
  const items = buildChatTimeline([
    { id: 'u1', role: 'user', body: 'q' },
    { id: 't1', role: 'tool_call', tool: { name: 'terminal', done: true } },
    { id: 'a1', role: 'assistant', body: '正在写' },
  ]);
  assert.deepEqual(items.map((item) => item.kind === 'process' ? 'fold' : item.id), ['u1', 'fold', 'a1']);
});
