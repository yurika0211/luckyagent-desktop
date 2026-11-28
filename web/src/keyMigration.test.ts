import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  keyInUse,
  planConflictChoice,
  applyMigrationStep,
  planKeyMigration,
  redactKey,
  storedKeyPresent,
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
  assert.deepEqual(planKeyMigration({ stored: '', web: 'from-web' }), { kind: 'pause' });
  assert.deepEqual(planKeyMigration({ stored: 'kept', web: null }), { kind: 'noop' });
  assert.deepEqual(planKeyMigration({ stored: null, web: '' }), { kind: 'noop' });
  assert.equal(keyInUse({ stored: null, web: 'from-web' }, false), 'from-web');
});

test('an empty shell marker means a stored key exists and still conflicts', () => {
  assert.equal(storedKeyPresent(''), true);
  assert.equal(storedKeyPresent(null), false);
  assert.equal(storedKeyPresent(undefined), false);
  const material = { stored: '', web: 'from-web' };
  assert.deepEqual(planKeyMigration(material), { kind: 'pause' });
  assert.equal(keyInUse(material, true), '');
});

test('a move asks the shell to write and a browser keeps the web copy', () => {
  const step = planKeyMigration({ stored: null, web: 'from-web' });
  const shell = applyMigrationStep(step, { stored: null, web: 'from-web' }, true);
  assert.equal(shell.writeSecret, 'from-web');
  assert.equal(shell.dropWeb, false);
  const browser = applyMigrationStep(step, { stored: null, web: 'from-web' }, false);
  assert.equal(browser.writeSecret, null);
  assert.equal(browser.dropWeb, false);
  assert.equal(browser.use, 'from-web');
});

test('a conflict pauses and an equal copy drops the web key without a write', () => {
  const paused = applyMigrationStep(
    planKeyMigration({ stored: 'stored-key', web: 'web-key' }),
    { stored: 'stored-key', web: 'web-key' },
    true,
  );
  assert.deepEqual(paused.pause, { stored: 'stored-key', web: 'web-key' });
  assert.equal(paused.dropWeb, false);
  assert.equal(paused.use, 'stored-key');
  const same = applyMigrationStep(
    planKeyMigration({ stored: 'same', web: 'same' }),
    { stored: 'same', web: 'same' },
    true,
  );
  assert.equal(same.dropWeb, true);
  assert.equal(same.writeSecret, null);
});

test('redaction never returns the secret', () => {
  const secret = 'super-secret-value';
  const shown = redactKey(secret);
  assert.equal(shown.endsWith('ue'), true);
  assert.equal(shown.includes('super'), false);
  assert.equal(shown.includes(secret), false);
});
