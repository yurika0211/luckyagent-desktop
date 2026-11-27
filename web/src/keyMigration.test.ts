import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  keyInUse,
  planConflictChoice,
  planKeyMigration,
  redactKey,
  webCopyMayBeDeleted,
} from './keyMigration.ts';

test('web key is deleted only after a matching read-back', () => {
  assert.equal(webCopyMayBeDeleted('secret', { wrote: true, readBack: 'secret' }), true);
  assert.equal(webCopyMayBeDeleted('secret', { wrote: true, readBack: 'other' }), false);
  assert.equal(webCopyMayBeDeleted('secret', { wrote: false, readBack: 'secret' }), false);
  assert.equal(webCopyMayBeDeleted('secret', { wrote: false, readBack: null }), false);
});

test('a conflict uses only the stored key until the user chooses', () => {
  const material = { stored: 'stored-key', web: 'web-key' };
  assert.deepEqual(planKeyMigration(material), { kind: 'pause' });
  assert.equal(keyInUse(material, true), 'stored-key');
  assert.notEqual(keyInUse(material, true), 'web-key');

  assert.deepEqual(planConflictChoice('保留现有', material), { kind: 'drop-web' });
  assert.deepEqual(planConflictChoice('改用旧网页密钥', material), { kind: 'write-choice', secret: 'web-key' });
});

test('equal copies drop the web copy and an empty store moves the web key', () => {
  assert.deepEqual(planKeyMigration({ stored: 'same', web: 'same' }), { kind: 'drop-web' });
  assert.deepEqual(planKeyMigration({ stored: null, web: 'from-web' }), { kind: 'move', secret: 'from-web' });
  assert.deepEqual(planKeyMigration({ stored: '', web: 'from-web' }), { kind: 'move', secret: 'from-web' });
  assert.deepEqual(planKeyMigration({ stored: 'kept', web: null }), { kind: 'noop' });
  assert.equal(keyInUse({ stored: null, web: 'from-web' }, false), 'from-web');
});

test('redaction never returns the secret', () => {
  const secret = 'super-secret-value';
  const shown = redactKey(secret);
  assert.equal(shown.endsWith('ue'), true);
  assert.equal(shown.includes('super'), false);
  assert.equal(shown.includes(secret), false);
});
