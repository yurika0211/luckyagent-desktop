// Connection policy for the desktop GUI. Pure data in, decisions out.
// The page renders the result. It does not invent a second lh protocol.

export type FailureClass =
  | '网络异常'
  | '服务不可用'
  | '客户端鉴权失败'
  | '业务权限不足'
  | '业务执行失败'
  | '未分类失败';

export interface FailureInput {
  transportError?: boolean;
  httpStatus?: number;
  errorCode?: string;
}

export interface ClassifiedFailure {
  class: FailureClass;
  /** Only an explicit client-credential error may ask the user to edit the API key. */
  promptApiKey: boolean;
}

const CREDENTIAL_CODES = new Set([
  'authentication_required',
  'invalid api key',
  'invalid_api_key',
]);

const PERMISSION_CODES = new Set([
  'access_denied',
  'forbidden',
  'permission_denied',
]);

const EXECUTION_CODES = new Set([
  'invalid_request',
  'invalid_data',
  'request_conflict',
  'persist_failed',
  'conflict',
  'request_too_large',
  'unsupported_media_type',
]);

export function classifyFailure(input: FailureInput): ClassifiedFailure {
  if (input.transportError) {
    return { class: '网络异常', promptApiKey: false };
  }
  const code = (input.errorCode || '').trim().toLowerCase();
  if (CREDENTIAL_CODES.has(code)) {
    return { class: '客户端鉴权失败', promptApiKey: true };
  }
  if (PERMISSION_CODES.has(code)) {
    return { class: '业务权限不足', promptApiKey: false };
  }
  if (EXECUTION_CODES.has(code)) {
    return { class: '业务执行失败', promptApiKey: false };
  }
  const status = input.httpStatus;
  if (status === undefined) {
    return { class: '未分类失败', promptApiKey: false };
  }
  if (status === 401 && code === '') {
    // lh uses 401 for a missing credential (authentication_required). A bare
    // 401 without that code is still a client credential problem.
    return { class: '客户端鉴权失败', promptApiKey: true };
  }
  if (status === 403) {
    // Issue #10: HTTP 403 is not a bad key. lh's wrong-key response is 403
    // with error_code access_denied, which is a permission failure.
    return { class: '业务权限不足', promptApiKey: false };
  }
  if (status === 408 || status === 429 || status >= 500) {
    return { class: '服务不可用', promptApiKey: false };
  }
  if (status === 0) {
    return { class: '网络异常', promptApiKey: false };
  }
  if (status === 400 || status === 409 || status === 413 || status === 415 || status === 422) {
    return { class: '业务执行失败', promptApiKey: false };
  }
  return { class: '未分类失败', promptApiKey: false };
}

export interface LoopbackCheck {
  ok: boolean;
  host: string;
  port: string;
}

/** Poll the local bridge until it answers, or the budget runs out. */
export async function waitForBridge(url: string, budgetMs = 4000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < budgetMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      /* listener not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

/** True when the page must ask the shell to add X-API-Key. */
export function needsRemoteBridge(raw: string): boolean {
  return !checkLoopbackAddress(raw).ok && checkServiceAddress(raw).ok;
}

/** Loopback stays as-is. A public host is allowed only as an origin. */
export function checkServiceAddress(raw: string): LoopbackCheck {
  const text = raw.trim();
  if (!text) return { ok: false, host: '', port: '' };
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
    const url = new URL(withScheme);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host || url.username || url.password || (url.pathname && url.pathname !== '/') || url.search || url.hash) {
      return { ok: false, host, port: url.port };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, host, port: url.port };
    }
    return { ok: true, host, port: url.port };
  } catch {
    return { ok: false, host: '', port: '' };
  }
}

/** Accept only 127.0.0.1, localhost, and ::1, with an optional port. */
export function checkLoopbackAddress(raw: string): LoopbackCheck {
  const text = raw.trim();
  if (!text) return { ok: false, host: '', port: '' };
  let host = '';
  let port = '';
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
    const url = new URL(withScheme);
    host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    port = url.port;
    if (url.username || url.password || (url.pathname && url.pathname !== '/') || url.search || url.hash) {
      return { ok: false, host, port };
    }
  } catch {
    return { ok: false, host: '', port: '' };
  }
  const ok = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  return { ok, host, port };
}

export interface ConnectionSnapshot {
  composer: string;
  scrollTop: number;
  generation: number;
}

export interface DisconnectView {
  composer: string;
  scrollTop: number;
  connected: false;
  stale: true;
  /** Queries and writes that need lh stay off. */
  lhDisabled: true;
  showRetry: true;
}

export function onDisconnect(snapshot: ConnectionSnapshot): DisconnectView {
  return {
    composer: snapshot.composer,
    scrollTop: snapshot.scrollTop,
    connected: false,
    stale: true,
    lhDisabled: true,
    showRetry: true,
  };
}

export interface RefreshInput {
  composer: string;
  scrollTop: number;
  draft: string;
  generation: number;
  responseGeneration: number;
}

export interface RefreshResult {
  composer: string;
  scrollTop: number;
  draft: string;
  applied: boolean;
}

/** A snapshot from an older connection must not replace drafts or scroll. */
export function applySnapshotRefresh(input: RefreshInput): RefreshResult {
  const kept = {
    composer: input.composer,
    scrollTop: input.scrollTop,
    draft: input.draft,
  };
  if (input.responseGeneration !== input.generation) {
    return { ...kept, applied: false };
  }
  return { ...kept, applied: true };
}

export interface RetryDecision {
  action: 'probe';
  replayChat: false;
  sentFrames: string[];
}

/** Retry re-probes. It never resends a chat frame that already left. */
export function decideRetry(sentFrames: string[]): RetryDecision {
  return { action: 'probe', replayChat: false, sentFrames: [...sentFrames] };
}

export function beginRetry(inflight: boolean): { start: boolean } {
  return { start: !inflight };
}
