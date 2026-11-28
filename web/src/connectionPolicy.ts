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

/** One connection's address, key, header choice, and optional socket URL. */
export interface ClientConnection {
  apiBase: string;
  apiKey: string;
  /** Default true, matching the Android client. */
  useBearer: boolean;
  /** Empty means derive /api/v1/ws from apiBase. */
  wsUrl: string;
}

export interface AuthHeader {
  name: 'Authorization' | 'X-API-Key';
  value: string;
}

/** Trimmed empty key sends no auth header. Otherwise Bearer or X-API-Key, never both. */
export function authHeader(apiKey: string, useBearer: boolean): AuthHeader | null {
  const key = apiKey.trim();
  if (!key) return null;
  if (useBearer) return { name: 'Authorization', value: `Bearer ${key}` };
  return { name: 'X-API-Key', value: key };
}

/**
 * Android LuckyAgentWsClient.openSocket: https→wss, http→ws.
 * A non-empty wsUrl is used as-is. An empty one becomes {scheme}://host/api/v1/ws.
 */
export function deriveWsUrl(apiBase: string, wsUrl: string): string {
  const override = wsUrl.trim();
  if (override) return override;
  const base = apiBase.trim().replace(/\/+$/, '');
  let wsBase = '';
  if (base.startsWith('https://')) wsBase = `wss://${base.slice('https://'.length)}`;
  else if (base.startsWith('http://')) wsBase = `ws://${base.slice('http://'.length)}`;
  else if (base.startsWith('wss://') || base.startsWith('ws://')) wsBase = base;
  else if (base) wsBase = `wss://${base}`;
  if (!wsBase) return '';
  return `${wsBase}/api/v1/ws`;
}

/** Address, key, bearer flag, and wsUrl move together. A copied key does not follow a new host. */
export function connectionForHost(previous: ClientConnection, next: ClientConnection): ClientConnection {
  const prevBase = previous.apiBase.trim().replace(/\/+$/, '');
  const nextBase = next.apiBase.trim().replace(/\/+$/, '');
  let apiKey = next.apiKey.trim();
  if (prevBase !== nextBase && apiKey === previous.apiKey.trim()) apiKey = '';
  return {
    apiBase: nextBase,
    apiKey,
    useBearer: next.useBearer,
    wsUrl: next.wsUrl.trim(),
  };
}

/** Android RECONNECT_BASE_MS 500, RECONNECT_MAX_MS 10_000, delay = min(base * attempt, max). No attempt cap. */
export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 10_000;

export function reconnectDelayMs(attempt: number): number {
  if (attempt < 1) return RECONNECT_BASE_MS;
  return Math.min(RECONNECT_BASE_MS * attempt, RECONNECT_MAX_MS);
}

/** 401 and 403 are an auth failure. Android does not schedule a reconnect for those. */
export function isAuthFailure(status: number | undefined): boolean {
  return status === 401 || status === 403;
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

/** True when a desktop shell must dial this host. The page itself does not decide the runtime. */
export function needsRemoteBridge(raw: string): boolean {
  return !checkLoopbackAddress(raw).ok && checkServiceAddress(raw).ok;
}

/**
 * Desktop shell: only a loopback request may carry the page key. A public host
 * goes through the shell bridge, which adds the header.
 * Plain browser (no shell): any accepted http(s) origin may carry the page key.
 */
export function pageMayAttachKey(raw: string, inDesktopShell = false): boolean {
  if (!inDesktopShell) return checkServiceAddress(raw).ok;
  return checkLoopbackAddress(raw).ok;
}

/** Activity text is the socket address. A token that leaked into it is removed. */
export function connectionActivity(socketUrl: string, secret: string): string {
  const token = secret.trim();
  if (!token) return socketUrl;
  return socketUrl.split(token).join('');
}

/**
 * Dev-only same-origin socket. The token is not part of this URL.
 * Vite reads it from the `lh_browser_auth` cookie and adds the upstream header.
 * A built static page has no such hop. Chat sockets then need the lh to accept
 * the page Origin, which the current lh upgrade check does not.
 */
export function browserDevSocket(pageHttpOrigin: string, upstream: string, session: string): string {
  const wsOrigin = pageHttpOrigin.replace(/^http/i, 'ws').replace(/\/+$/, '');
  const url = new URL('/browser-ws', wsOrigin);
  url.searchParams.set('session', session);
  url.searchParams.set('upstream', upstream);
  return url.toString();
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

/** Issue #10: a closed socket disables lh queries until the next open. */
export function lhWritesEnabled(connected: boolean, view?: { lhDisabled: boolean }): boolean {
  if (view) return !view.lhDisabled;
  return connected;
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

/**
 * App-level keepalive. Browsers never see WebSocket ping frames, so the page
 * sends `{type:"ping"}` and the hub answers `pong`. A socket that stays silent
 * past STALL_AFTER_MS is half dead (common behind a tunnel) and gets replaced.
 */
export const HEARTBEAT_MS = 15_000;
export const STALL_AFTER_MS = 45_000;

export function isStalled(lastInboundAt: number, now: number): boolean {
  return now - lastInboundAt > STALL_AFTER_MS;
}

export type ReplayCursor = { session: string; id: string };

/**
 * Only persisted run events (they carry run_id) can be a replay cursor; pong and
 * reconnect status frames are not in the run store, so the hub would not find them.
 */
export function nextReplayCursor(
  current: ReplayCursor | null,
  session: string,
  msg: { id?: string; run_id?: string },
): ReplayCursor | null {
  if (!msg.id || !msg.run_id) return current;
  return { session, id: msg.id };
}

/** The hub replays events after the cursor. Only sent when the cursor is for this session. */
export function reconnectFrame(session: string, cursor: ReplayCursor | null): string | null {
  if (!cursor || cursor.session !== session) return null;
  return JSON.stringify({ type: 'reconnect', session_id: session, data: { last_message_id: cursor.id } });
}
