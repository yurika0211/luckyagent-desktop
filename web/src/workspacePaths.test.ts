import test from 'node:test';
import assert from 'node:assert/strict';
import { baseName, childPath, formatSize, languageFor, parentPath } from './workspacePaths.ts';

test('path helpers stay inside the folder', () => {
  assert.equal(parentPath('a/b/c.go'), 'a/b');
  assert.equal(parentPath('c.go'), '');
  assert.equal(baseName('a/b/c.go'), 'c.go');
  assert.equal(childPath('', 'new.txt'), 'new.txt');
  assert.equal(childPath('src', ' lib/x.ts '), 'src/lib/x.ts');
  assert.equal(childPath('src', '../x'), '');
  assert.equal(childPath('src', 'a//b'), '');
  assert.equal(childPath('src', '  '), '');
});

test('language and size labels', () => {
  assert.equal(languageFor('web/App.tsx'), 'tsx');
  assert.equal(languageFor('main.GO'), 'go');
  assert.equal(languageFor('config.yml'), 'yaml');
  assert.equal(languageFor('Makefile'), 'text');
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(2048), '2.0 KB');
});
