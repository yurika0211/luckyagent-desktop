import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const docs = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs');

const REQUIRED = ['安卓位置', '接口', '网页', '桌面', '缺失原因', '目标仓库', '验收条件'];

function cells(line: string): string[] {
  return line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());
}

function matrixRows(text: string): Map<number, string> {
  const rows = new Map<number, string>();
  let actionAt = -1;
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue;
    const row = cells(line);
    if (row[0] === '#') {
      actionAt = row.indexOf('用户操作');
      continue;
    }
    if (!/^\d+$/.test(row[0] || '')) continue;
    rows.set(Number(row[0]), row[actionAt]);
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

test('matrix rows have ten cells when split on unescaped pipes', () => {
  const lines = readFileSync(resolve(docs, 'issue-10-matrix.md'), 'utf8').split('\n');
  const table = lines.filter((line) => line.startsWith('|'));
  assert.equal(table.length, 54);
  const header = cells(table[0]);
  assert.equal(header.length, 10);
  assert.deepEqual(header.slice(0, 3), ['#', '目的地', '用户操作']);
  const requiredAt = REQUIRED.map((name) => {
    const index = header.indexOf(name);
    assert.ok(index >= 0, name);
    return index;
  });
  const data = table.filter((line) => /^\| \d+ \|/.test(line));
  assert.equal(data.length, 52);
  for (const line of data) {
    const row = cells(line);
    assert.equal(row.length, 10, line);
    for (const index of requiredAt) assert.notEqual(row[index], '', line);
  }
});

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
