import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const docs = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs');

function cells(line: string): string[] {
  return line.split('|').slice(1, -1).map((cell) => cell.trim());
}

function matrixRows(text: string): Map<number, string> {
  const rows = new Map<number, string>();
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue;
    const [id, , action] = cells(line);
    if (!/^\d+$/.test(id)) continue;
    rows.set(Number(id), action);
  }
  return rows;
}

function expand(body: string): number[] {
  const match = body.match(/^(\d+)[–-](\d+)$/);
  if (!match) return [Number(body)];
  const out: number[] = [];
  for (let n = Number(match[1]); n <= Number(match[2]); n += 1) out.push(n);
  return out;
}

test('alignment cites matrix ids and the operation name matches', () => {
  const rows = matrixRows(readFileSync(resolve(docs, 'issue-10-matrix.md'), 'utf8'));
  assert.equal(rows.size, 52);
  assert.equal(rows.get(15), '语音输入');
  assert.equal(rows.get(51), '聊天进行中重启前明示中断风险');
  assert.equal(rows.get(52), '附着实例只提示用户自行重启');

  const alignment = readFileSync(resolve(docs, 'issue-alignment.md'), 'utf8');
  const cites = [...alignment.matchAll(/矩阵 #(\d+(?:[–-]\d+)?)(?:\s+([^。，|]+))?/g)];
  assert.ok(cites.length >= 4, `found ${cites.length} cites`);
  for (const cite of cites) {
    const ids = expand(cite[1]);
    const hint = (cite[2] || '').trim();
    for (const id of ids) {
      const action = rows.get(id);
      assert.ok(action, `矩阵 #${id} 不存在`);
      if (ids.length > 1) {
        assert.ok(action.length > 0, `矩阵 #${id} 没有操作名`);
        continue;
      }
      if (!hint) continue;
      const keywords = hint.split(/[、/]/).map((part) => part.trim()).filter(Boolean);
      assert.ok(
        keywords.some((word) => action.includes(word)),
        `矩阵 #${id}「${action}」对不上「${hint}」`,
      );
    }
  }
});
