import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COLLECTION_ACTION_BUTTONS,
  DEFAULT_COLLECTION_STATUS,
  buildCollectionSourceRows,
  executeCollectionAction,
  fetchCollectionStatus,
  formatOwnFocusState,
  formatSessionLabel,
  type CollectionBridge,
  type CollectionStatusReport,
} from './collectionAuth.ts';

function makeMockBridge(session: 'x11' | 'wayland' = 'x11') {
  let generation = 0;
  let authorized = false;
  let paused = false;
  const calls: string[] = [];

  const snapshot = (): CollectionStatusReport => ({
    session,
    x11: {
      kind: 'foreground_app',
      available: false,
      reason: `foreground app collection is unavailable on ${session}`,
      authorized: false,
      paused: false,
      generation: 0,
    },
    wayland: {
      kind: 'window_title',
      available: false,
      reason: session === 'wayland' ? 'compositor does not expose window titles' : `session is ${session}`,
      authorized: false,
      paused: false,
      generation: 0,
    },
    own_focus: {
      kind: 'own_focus',
      available: true,
      reason: '',
      authorized: authorized && !paused && generation > 0,
      paused: paused && generation > 0,
      generation,
    },
  });

  const bridge: CollectionBridge = {
    async getCollectionStatus() {
      calls.push('status');
      return snapshot();
    },
    async authorizeOwnFocus() {
      calls.push('authorize');
      generation = generation === 0 ? 1 : generation + 1;
      authorized = true;
      paused = false;
      return generation;
    },
    async pauseOwnFocus() {
      calls.push('pause');
      if (!authorized || generation === 0) {
        throw new Error('not authorized');
      }
      paused = true;
      return generation;
    },
    async resumeOwnFocus() {
      calls.push('resume');
      if (!authorized || !paused || generation === 0) {
        throw new Error('not authorized');
      }
      paused = false;
      return generation;
    },
    async revokeOwnFocus() {
      calls.push('revoke');
      generation += 1;
      authorized = false;
      paused = false;
      return generation;
    },
  };

  return { bridge, calls };
}

test('default collection status starts all-off with explicit unavailable reasons', async () => {
  const status = await fetchCollectionStatus(undefined);
  assert.deepEqual(status, DEFAULT_COLLECTION_STATUS);
  assert.equal(formatSessionLabel(status.session), 'unknown');
  assert.equal(formatOwnFocusState(status.own_focus), '未授权');

  const rows = buildCollectionSourceRows(status);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].title, 'LuckyAgent 自身窗口焦点');
  assert.equal(rows[0].availabilityLabel, 'available');
  assert.equal(rows[0].stateLabel, '未授权');

  assert.equal(rows[1].title, 'X11 前台应用');
  assert.equal(rows[1].available, false);
  assert.equal(rows[1].availabilityLabel, 'unavailable');
  assert.ok(rows[1].reason.length > 0);

  assert.equal(rows[2].title, 'Wayland 窗口标题');
  assert.equal(rows[2].available, false);
  assert.equal(rows[2].availabilityLabel, 'unavailable');
  assert.ok(rows[2].reason.length > 0);
});

test('wayland unavailable title never fakes an empty reason as success', () => {
  const report: CollectionStatusReport = {
    session: 'wayland',
    x11: {
      kind: 'foreground_app',
      available: false,
      reason: '',
      authorized: false,
      paused: false,
      generation: 0,
    },
    wayland: {
      kind: 'window_title',
      available: false,
      reason: '',
      authorized: false,
      paused: false,
      generation: 0,
    },
    own_focus: {
      kind: 'own_focus',
      available: true,
      reason: '',
      authorized: false,
      paused: false,
      generation: 0,
    },
  };

  assert.equal(formatSessionLabel(report.session), 'Wayland');
  assert.equal(formatSessionLabel('x11'), 'X11');

  const rows = buildCollectionSourceRows(report);
  const x11Row = rows.find((row) => row.id === 'x11');
  const waylandRow = rows.find((row) => row.id === 'wayland');
  assert.ok(x11Row);
  assert.equal(x11Row.available, false);
  assert.equal(x11Row.availabilityLabel, 'unavailable');
  assert.ok(x11Row.reason.includes('unavailable'));

  assert.ok(waylandRow);
  assert.equal(waylandRow.available, false);
  assert.equal(waylandRow.availabilityLabel, 'unavailable');
  assert.ok(waylandRow.reason.includes('window titles'));
});

test('action buttons expose all four required Chinese labels', () => {
  assert.deepEqual(
    COLLECTION_ACTION_BUTTONS.map((btn) => btn.label),
    ['授权本窗口焦点', '暂停本窗口焦点', '恢复本窗口焦点', '撤销本窗口焦点'],
  );
});

test('authorize, pause, resume, and revoke update status and synchronize after each click', async () => {
  const { bridge, calls } = makeMockBridge('x11');

  const initial = await fetchCollectionStatus(bridge);
  assert.equal(formatSessionLabel(initial.session), 'X11');
  assert.equal(formatOwnFocusState(initial.own_focus), '未授权');

  const authorized = await executeCollectionAction(bridge, 'authorize', initial);
  assert.equal(authorized.ok, true);
  assert.equal(authorized.generation, 1);
  assert.equal(authorized.message, '本窗口焦点已授权，代次 1');
  assert.equal(formatOwnFocusState(authorized.status.own_focus), '已授权（代次 1）');

  const paused = await executeCollectionAction(bridge, 'pause', authorized.status);
  assert.equal(paused.ok, true);
  assert.equal(paused.generation, 1);
  assert.equal(paused.message, '本窗口焦点已暂停，代次 1');
  assert.equal(formatOwnFocusState(paused.status.own_focus), '已暂停（代次 1）');

  const resumed = await executeCollectionAction(bridge, 'resume', paused.status);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.generation, 1);
  assert.equal(resumed.message, '本窗口焦点已恢复，代次 1');
  assert.equal(formatOwnFocusState(resumed.status.own_focus), '已授权（代次 1）');

  const revoked = await executeCollectionAction(bridge, 'revoke', resumed.status);
  assert.equal(revoked.ok, true);
  assert.equal(revoked.generation, 2);
  assert.equal(revoked.message, '本窗口焦点已撤销，代次 2');
  assert.equal(formatOwnFocusState(revoked.status.own_focus), '未授权');

  assert.deepEqual(calls, [
    'status',
    'authorize',
    'status',
    'pause',
    'status',
    'resume',
    'status',
    'revoke',
    'status',
  ]);
});

test('failed pause while unauthorized reports failure and refreshes status', async () => {
  const { bridge } = makeMockBridge('wayland');
  const initial = await fetchCollectionStatus(bridge);
  const res = await executeCollectionAction(bridge, 'pause', initial);
  assert.equal(res.ok, false);
  assert.ok(res.message.includes('本窗口焦点暂停失败'));
  assert.equal(formatOwnFocusState(res.status.own_focus), '未授权');
});
