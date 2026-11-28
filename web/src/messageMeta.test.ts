import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactTokens,
  dayLabel,
  dayStarts,
  fixedSessionRole,
  formatMessageTime,
  messageDay,
  sessionGroups,
  usageSummary,
} from './messageMeta.ts';

test('compact token labels keep their unit (Android TokenFormat)', () => {
  assert.equal(compactTokens(999), '999');
  assert.equal(compactTokens(1000), '1k');
  assert.equal(compactTokens(674016), '674k');
  assert.equal(compactTokens(17260), '17.3k');
  assert.equal(compactTokens(1_500_000), '1.5M');
});

test('usage summary shows total and cache, nothing for empty usage', () => {
  assert.equal(usageSummary(null), null);
  assert.equal(usageSummary({ total_tokens: 0 }), null);
  assert.equal(usageSummary({ input_tokens: 16854, output_tokens: 406, total_tokens: 17260 }), '17.3k tokens');
  assert.equal(
    usageSummary({ total_tokens: 1603684, cached_input_tokens: 1508480 }),
    '1.6M tokens · 缓存 1.5M',
  );
  assert.equal(usageSummary({ input_tokens: 900, output_tokens: 100 }), '1k tokens');
});

test('message time is HH:mm today and MM-dd HH:mm before', () => {
  const now = new Date(2026, 10, 28, 15, 0);
  assert.equal(formatMessageTime(new Date(2026, 10, 28, 9, 5).toISOString(), now), '09:05');
  assert.equal(formatMessageTime(new Date(2026, 10, 27, 23, 41).toISOString(), now), '11-27 23:41');
  assert.equal(formatMessageTime('', now), '');
});

test('day rows start each new day and skip rows without time', () => {
  const at = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
  const starts = dayStarts([
    { id: 'a', createdAt: at(26, 10) },
    { id: 'b', createdAt: at(26, 12) },
    { id: 'live' },
    { id: 'c', createdAt: at(28, 8) },
  ]);
  assert.deepEqual([...starts.keys()], ['a', 'c']);
  const now = new Date(2026, 10, 28, 12);
  assert.equal(dayLabel(messageDay(at(28, 8)), now), '今天');
  assert.equal(dayLabel(messageDay(at(27, 8)), now), '昨天');
  assert.equal(dayLabel(messageDay(at(26, 8)), now), '2026-11-26');
});

test('agent_role decides the fixed groups, not project or title', () => {
  assert.equal(fixedSessionRole('subagent'), 'delegated');
  assert.equal(fixedSessionRole(' subagent:agent-9 '), 'delegated');
  assert.equal(fixedSessionRole('worker-long-lived'), 'worker');
  assert.equal(fixedSessionRole('workers'), null);
  assert.equal(fixedSessionRole('explore'), null);
  assert.equal(fixedSessionRole(undefined), null);
});

test('groups: pinned, Delegated, Worker, projects A–Z, 未分类 last; each session once', () => {
  const groups = sessionGroups([
    { id: 'plain' },
    { id: 'worker', agent_role: 'worker-task', project: 'alpha' },
    { id: 'alpha', project: 'Alpha' },
    { id: 'delegated', agent_role: 'subagent:child', pinned: true },
    { id: 'pinned', pinned: true, project: 'alpha' },
    { id: 'beta', project: 'beta' },
    { id: 'plain' },
  ]);
  assert.deepEqual(groups.map((g) => g.name), ['置顶', 'Delegated', 'Worker', 'Alpha', 'beta', '未分类']);
  assert.deepEqual(groups.map((g) => g.sessions.map((s) => s.id)), [['pinned'], ['delegated'], ['worker'], ['alpha'], ['beta'], ['plain']]);
  assert.equal(groups.at(-1)?.key, 'project:<unsorted>');
});

test('group picker: fixed names mean no project; projects listed once, A–Z', async () => {
  const { projectForSession, sessionProjects } = await import('./messageMeta.ts');
  assert.equal(projectForSession(' 未分类 '), '');
  assert.equal(projectForSession('Worker'), '');
  assert.equal(projectForSession('置顶'), '');
  assert.equal(projectForSession(' 工作 '), '工作');
  assert.deepEqual(sessionProjects([{ id: 'a', project: 'beta' }, { id: 'b', project: 'Alpha' }, { id: 'c', project: 'beta' }, { id: 'd' }, { id: 'e', project: '未分类' }]), ['Alpha', 'beta']);
});
