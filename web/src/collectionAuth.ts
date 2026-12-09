export type CollectionSourceKind = 'foreground_app' | 'window_title' | 'own_focus';

export type CollectionSourceStatus = {
  kind: CollectionSourceKind;
  available: boolean;
  reason: string;
  authorized: boolean;
  paused: boolean;
  generation: number;
};

export type CollectionStatusReport = {
  session: string;
  x11: CollectionSourceStatus;
  wayland: CollectionSourceStatus;
  own_focus: CollectionSourceStatus;
};

export type CollectionAction = 'authorize' | 'pause' | 'resume' | 'revoke';

export type CollectionBridge = {
  getCollectionStatus?: () => Promise<CollectionStatusReport>;
  authorizeOwnFocus?: () => Promise<number>;
  pauseOwnFocus?: () => Promise<number>;
  resumeOwnFocus?: () => Promise<number>;
  revokeOwnFocus?: () => Promise<number>;
};

export type CollectionSourceRow = {
  id: 'own_focus' | 'x11' | 'wayland';
  title: string;
  available: boolean;
  availabilityLabel: 'available' | 'unavailable';
  stateLabel: string;
  reason: string;
};

export type CollectionActionButton = {
  action: CollectionAction;
  label: string;
};

export type CollectionActionResult = {
  ok: boolean;
  action: CollectionAction;
  generation?: number;
  message: string;
  status: CollectionStatusReport;
};

export const DEFAULT_COLLECTION_STATUS: CollectionStatusReport = {
  session: 'unknown',
  x11: {
    kind: 'foreground_app',
    available: false,
    reason: 'foreground app collection is unavailable on unknown',
    authorized: false,
    paused: false,
    generation: 0,
  },
  wayland: {
    kind: 'window_title',
    available: false,
    reason: 'compositor does not expose window titles',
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

export const COLLECTION_ACTION_BUTTONS: readonly CollectionActionButton[] = [
  { action: 'authorize', label: '授权本窗口焦点' },
  { action: 'pause', label: '暂停本窗口焦点' },
  { action: 'resume', label: '恢复本窗口焦点' },
  { action: 'revoke', label: '撤销本窗口焦点' },
];

export function formatSessionLabel(session?: string): 'X11' | 'Wayland' | 'unknown' {
  const normalized = (session || '').trim().toLowerCase();
  if (normalized === 'x11') return 'X11';
  if (normalized === 'wayland') return 'Wayland';
  return 'unknown';
}

export function formatOwnFocusState(status: CollectionSourceStatus): string {
  if (status.paused && status.generation > 0) {
    return `已暂停（代次 ${status.generation}）`;
  }
  if (status.authorized && status.generation > 0) {
    return `已授权（代次 ${status.generation}）`;
  }
  return '未授权';
}

export function buildCollectionSourceRows(report: CollectionStatusReport): CollectionSourceRow[] {
  const x11Available = report.x11.available === true;
  const waylandAvailable = report.wayland.available === true;
  const ownAvailable = report.own_focus.available !== false;
  return [
    {
      id: 'own_focus',
      title: 'LuckyAgent 自身窗口焦点',
      available: ownAvailable,
      availabilityLabel: ownAvailable ? 'available' : 'unavailable',
      stateLabel: formatOwnFocusState(report.own_focus),
      reason: report.own_focus.reason.trim(),
    },
    {
      id: 'x11',
      title: 'X11 前台应用',
      available: x11Available,
      availabilityLabel: x11Available ? 'available' : 'unavailable',
      stateLabel: x11Available ? 'available' : 'unavailable',
      reason: x11Available
        ? report.x11.reason.trim()
        : report.x11.reason.trim() || `foreground app collection is unavailable on ${report.session || 'unknown'}`,
    },
    {
      id: 'wayland',
      title: 'Wayland 窗口标题',
      available: waylandAvailable,
      availabilityLabel: waylandAvailable ? 'available' : 'unavailable',
      stateLabel: waylandAvailable ? 'available' : 'unavailable',
      reason: waylandAvailable
        ? report.wayland.reason.trim()
        : report.wayland.reason.trim() || 'compositor does not expose window titles',
    },
  ];
}

export async function fetchCollectionStatus(
  bridge?: CollectionBridge,
  fallback: CollectionStatusReport = DEFAULT_COLLECTION_STATUS,
): Promise<CollectionStatusReport> {
  if (!bridge?.getCollectionStatus) {
    return fallback;
  }
  try {
    const status = await bridge.getCollectionStatus();
    if (!status || !status.own_focus || !status.x11 || !status.wayland) {
      return fallback;
    }
    return status;
  } catch {
    return fallback;
  }
}

function applyActionFallback(
  current: CollectionStatusReport,
  action: CollectionAction,
  generation: number,
): CollectionStatusReport {
  const nextOwnFocus: CollectionSourceStatus = {
    ...current.own_focus,
    generation,
    authorized: action === 'authorize' || action === 'resume',
    paused: action === 'pause',
  };
  return {
    ...current,
    own_focus: nextOwnFocus,
  };
}

function actionLabelZh(action: CollectionAction): string {
  switch (action) {
    case 'authorize':
      return '授权';
    case 'pause':
      return '暂停';
    case 'resume':
      return '恢复';
    case 'revoke':
      return '撤销';
  }
}

export async function executeCollectionAction(
  bridge: CollectionBridge | undefined,
  action: CollectionAction,
  current: CollectionStatusReport = DEFAULT_COLLECTION_STATUS,
): Promise<CollectionActionResult> {
  const label = actionLabelZh(action);
  const runner =
    action === 'authorize'
      ? bridge?.authorizeOwnFocus
      : action === 'pause'
        ? bridge?.pauseOwnFocus
        : action === 'resume'
          ? bridge?.resumeOwnFocus
          : bridge?.revokeOwnFocus;
  if (!runner) {
    return {
      ok: false,
      action,
      message: `本窗口焦点${label}失败: 桌面壳未就绪`,
      status: current,
    };
  }
  try {
    const generation = await runner();
    const optimistic = applyActionFallback(current, action, generation);
    const refreshed = await fetchCollectionStatus(bridge, optimistic);
    return {
      ok: true,
      action,
      generation,
      message: `本窗口焦点已${label}，代次 ${generation}`,
      status: refreshed,
    };
  } catch (err: unknown) {
    const refreshed = await fetchCollectionStatus(bridge, current);
    return {
      ok: false,
      action,
      message: `本窗口焦点${label}失败: ${String(err)}`,
      status: refreshed,
    };
  }
}
