import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactResultLine, compactTokens, personaName } from './chatExtras.ts';

test('compact result line follows Android wording', () => {
  assert.equal(compactTokens(950), '950');
  assert.equal(compactTokens(1500), '1.5k');
  assert.equal(compactTokens(42000), '42k');
  assert.equal(
    compactResultLine('会话', { pre_token_estimate: 42000, post_token_estimate: 1500, dropped_messages: 12, summary_source: 'llm' }),
    '已压缩「会话」 · 42k → 1.5k · 去掉 12 条 · llm',
  );
  assert.equal(compactResultLine('会话', { display: { message: '已经很短' } }), '已压缩「会话」 · 已经很短');
  assert.equal(compactResultLine('会话', {}), '已压缩「会话」');
});

test('persona name falls back to the prompt like Android', () => {
  assert.equal(personaName(' 小幸 ', ''), '小幸');
  assert.equal(personaName('', '# Soul\n- Name: Lucky（幸运）\n'), 'Lucky');
  assert.equal(personaName(null, '你是 **Clover** 助手'), 'Clover');
  assert.equal(personaName(null, 'plain'), '');
});
