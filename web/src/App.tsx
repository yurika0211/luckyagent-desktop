import { DASHBOARD_PATHS, dashboardFromLh } from './dashboardStats';
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type {
  ActivityNote,
  ChatMessage,
  CommandListResponse,
  CommandResult,
  CommandSpec,
  DashboardData,
  DashboardStatus,
  ProviderMessage,
  RuntimeAttachment,
  RuntimeSession,
  SearchTrace,
  SessionHistory,
  SessionsResponse,
  ToolStep,
  UploadResponse,
  WsPayload,
} from './types';
import { Markdown } from './components/Markdown';
import { Gateways } from './components/Gateways';
import { Settings } from './components/Settings';
import { BrowserPanel } from './components/BrowserPanel';
import { SessionDialog } from './components/SessionDialog';
import { EditorPanel } from './components/EditorPanel';
import { OpenUiTree, type OpenUiChartError } from './components/OpenUiTree';
import { asOpenUiTree, chartApplyErrorFor, historyOpenUi, isPresentUiResult, uiActionFrame, type OpenUiAction, type OpenUiTree as OpenUiTreeData } from './openui';
import { ConnectionSettings } from './components/ConnectionSettings';
import {
  activeEndpoint,
  cleanEndpoint,
  readEndpoints,
  removeEndpoint,
  serializeEndpoints,
  syncActiveEndpoint,
  upsertEndpoint,
  type RuntimeEndpoint,
} from './endpoints';
import { RuntimeConfig } from './components/RuntimeConfig';
import { Trajectory } from './components/Trajectory';
import { MemoryGraph } from './components/MemoryGraph';
import { Skills } from './components/Skills';
import { Cron } from './components/Cron';
import { Plugins } from './components/Plugins';
import { Tasks } from './components/Tasks';
import { Background } from './components/Background';
import { ModelSwitch } from './components/ModelSwitch';
import { ContextPanel, ContextUsageButton } from './components/ContextPanel';
import { MessageMeta } from './components/MessageMeta';
import { dayLabel, dayStarts, projectForSession, SESSION_GROUP_UNSORTED, sessionGroups, sessionProjects } from './messageMeta';
import {
  ackCronDelivery,
  compactSession,
  expandDraft,
  getModelEffort,
  getSoul,
  inspectContext,
  listApprovals,
  listModels,
  pendingCronResults,
  registerCronDevice,
  resolveApproval,
  type ContextInspect,
  type PendingApproval,
} from './lhApi';
import { compactResultLine, personaName } from './chatExtras';
import {
  FILE_ACCEPT,
  classifyDroppedFiles,
  formatDropRejections,
  hasFilePayload,
} from './fileAccept';
import { buildChatOutboundFrame, createChatRequestId } from './chatOutbound';
import {
  approvalFrame,
  buildOutboundMessage,
  composerAfterLuckyCommand,
  luckyComposerActions,
  modelEffortRequest,
  nextThinkingEffort,
  quoteFromBubble,
  restartPrompt,
  restartRequest,
  showsLuckyComposer,
  type MessageQuote,
  type RestartRight,
} from './surfaceOps';
import {
  beginRetry,
  authHeader,
  browserDevSocket,
  checkLoopbackAddress,
  checkServiceAddress,
  connectionActivity,
  connectionForHost,
  deriveWsUrl,
  isAuthFailure,
  reconnectDelayMs,
  HEARTBEAT_MS,
  isStalled,
  nextReplayCursor,
  reconnectFrame,
  type ReplayCursor,
  waitForBridge,
  classifyFailure,
  needsRemoteBridge,
  pageMayAttachKey,
  decideRetry,
  lhWritesEnabled,
  onDisconnect,
} from './connectionPolicy';
import { applyMigrationStep, keyInUse, planConflictChoice, planKeyMigration, redactKey, webCopyMayBeDeleted, type KeyConflictChoice } from './keyMigration';
import { fetchRuntimeRequest } from './runtimeAuth';
import { shellLayout } from './shellLayout';
import { loadAppearance, saveAppearance, type Appearance } from './appearance';
import { BrandMark } from './components/AppearanceSettings';
import {
  buildChatTimeline,
  processFoldLabel,
  thinkingPanelTitle,
  type TimelineItem,
} from './chatTimeline';

type ThemeMode = 'light' | 'dark';
type WorkspaceView =
  | 'chat'
  | 'trajectory'
  | 'gateways'
  | 'skills'
  | 'settings'
  | 'memory'
  | 'cron'
  | 'plugins'
  | 'tasks'
  | 'background'
  | 'runtime-config';

type Bubble = ChatMessage & {
  attachments?: Array<{ type: 'image' | 'file'; name: string; url: string }>;
  /** Correlates a `tool_call` with the `tool_result` that completes it. */
  stepId?: string;
  tool?: ToolStep;
  /** Round this step belongs to (role === 'reasoning'), used to merge in the real content once it arrives. */
  round?: number;
  /** False while the row is only the turn-status placeholder, before model text arrives. */
  reasoningHasContent?: boolean;
  /** OpenUI tree the server sent (`ui_delta`) or stored (`present_ui`) for this answer. */
  openUi?: OpenUiTreeData;
};

/**
 * A file the composer is holding. `url` is a local blob URL used only for the
 * thumbnail; `uploaded` is the descriptor the runtime actually consumes, and it
 * only exists once the bytes have reached the server.
 */
type Pending = {
  id: string;
  type: 'image' | 'file';
  name: string;
  url: string;
  status: 'uploading' | 'ready' | 'failed';
  error?: string;
  uploaded?: RuntimeAttachment;
};

const DEFAULT_API_BASE = 'http://127.0.0.1:9090';
const DEFAULT_SESSION = 'dashboard-main';
const API_BASE_STORAGE_KEY = 'lh-gui-api-base';
const SESSION_STORAGE_KEY = 'lh-gui-session';
const CRON_DEVICE_KEY = 'lh-gui-cron-device';
const API_KEY_STORAGE_KEY = 'lh-gui-api-key';
const USE_BEARER_STORAGE_KEY = 'lh-gui-use-bearer';
const WS_URL_STORAGE_KEY = 'lh-gui-ws-url';
const ENDPOINTS_STORAGE_KEY = 'lh-gui-endpoints';
const ACTIVE_ENDPOINT_STORAGE_KEY = 'lh-gui-active-endpoint';
const MAX_MESSAGES = 500;
const MAX_ACTIVITY = 48;
const HISTORY_PAGE = 60;
const COMPOSER_MAX_HEIGHT = 260;

/* ---------------------------------------------------------------- icons */

const stroke = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function IconPanel() {
  return (
    <svg {...stroke}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9.5 4v16" />
    </svg>
  );
}

function IconPlus() {
  return (
    <svg {...stroke}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function IconSpark() {
  return (
    <svg {...stroke}>
      <path d="M12 4l1.8 4.6L18.5 10l-4.7 1.6L12 16l-1.8-4.4L5.5 10l4.7-1.4z" />
      <path d="M18 16l.7 1.6 1.6.6-1.6.6L18 20.4l-.7-1.6-1.6-.6 1.6-.6z" />
    </svg>
  );
}

function IconCollect() {
  return (
    <svg {...stroke}>
      <path d="M4 7h16M4 12h10M4 17h7" />
      <path d="M17 14v6M14 17h6" />
    </svg>
  );
}

function IconBrain() {
  return (
    <svg {...stroke}>
      <path d="M9 4.5a3 3 0 0 0-3 3v.3A3 3 0 0 0 4.5 13a3 3 0 0 0 2 4.5A3 3 0 0 0 12 18V6a2 2 0 0 0-3-1.5z" />
      <path d="M15 4.5a3 3 0 0 1 3 3v.3a3 3 0 0 1 1.5 5.2 3 3 0 0 1-2 4.5A3 3 0 0 1 12 18" />
    </svg>
  );
}

function IconArrowDown() {
  return (
    <svg {...stroke}>
      <path d="M12 5v14M6 13l6 6 6-6" />
    </svg>
  );
}

function IconChat() {
  return (
    <svg {...stroke}>
      <path d="M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z" />
    </svg>
  );
}

function IconRoute() {
  return (
    <svg {...stroke}>
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <path d="M15.5 6H10a4 4 0 0 0 0 8h4a4 4 0 0 1 0 8H8.5" />
    </svg>
  );
}

function IconPlug() {
  return (
    <svg {...stroke}>
      <path d="M9 3v6M15 3v6M6 9h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6zM12 18v3" />
    </svg>
  );
}

function IconGear() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.5 12a7.5 7.5 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7.6 7.6 0 0 0-2.1-1.2L14.6 3h-4l-.4 2.6c-.8.3-1.5.7-2.1 1.2l-2.3-.9-2 3.4 2 1.5a7.5 7.5 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9c.6.5 1.3.9 2.1 1.2l.4 2.6h4l.4-2.6c.8-.3 1.5-.7 2.1-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z" />
    </svg>
  );
}

function IconSun() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

function IconMoon() {
  return (
    <svg {...stroke}>
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />
    </svg>
  );
}

function IconRefresh() {
  return (
    <svg {...stroke}>
      <path d="M20 11a8 8 0 1 0-.6 4M20 5v6h-6" />
    </svg>
  );
}

function IconClip() {
  return (
    <svg {...stroke}>
      <path d="M20 11.5 12 19.5a4.6 4.6 0 0 1-6.5-6.5l8.3-8.3a3 3 0 0 1 4.3 4.3l-8.3 8.3a1.5 1.5 0 0 1-2.2-2.2l7.6-7.6" />
    </svg>
  );
}

function IconArrowUp() {
  return (
    <svg {...stroke} strokeWidth={2}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </svg>
  );
}

function IconStop() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <rect x="7" y="7" width="10" height="10" rx="2" />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg {...stroke}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

function IconPencil() {
  return (
    <svg {...stroke}>
      <path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16z" />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg {...stroke} strokeWidth={2}>
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  );
}

function IconExpandLeft() {
  return (
    <svg {...stroke}>
      <path d="M11 6 5 12l6 6M19 6l-6 6 6 6" />
    </svg>
  );
}

function IconCollapseRight() {
  return (
    <svg {...stroke}>
      <path d="m5 6 6 6-6 6M13 6l6 6-6 6" />
    </svg>
  );
}

function IconClose() {
  return (
    <svg {...stroke}>
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

function IconCopy() {
  return (
    <svg {...stroke}>
      <rect x="9" y="9" width="11" height="11" rx="2.5" />
      <path d="M15 5.5A2.5 2.5 0 0 0 12.5 3h-7A2.5 2.5 0 0 0 3 5.5v7A2.5 2.5 0 0 0 5.5 15" />
    </svg>
  );
}

function IconThought() {
  return (
    <svg {...stroke}>
      <path d="M9 18h6M10 21h4" />
      <path d="M12 3a6 6 0 0 0-3.5 10.9c.5.4.8 1 .8 1.6v.5h5.4v-.5c0-.6.3-1.2.8-1.6A6 6 0 0 0 12 3z" />
    </svg>
  );
}

function IconTool() {
  return (
    <svg {...stroke}>
      <path d="M14.5 6.5a3.8 3.8 0 0 0 5 5l-8 8a2.6 2.6 0 0 1-3.7-3.7z" />
      <path d="M14.5 6.5 12 4l2-2 4 4-2 2z" />
    </svg>
  );
}

function IconSkill() {
  return (
    <svg {...stroke}>
      <path d="M12 3.2 4.8 7v10L12 20.8 19.2 17V7Z" />
      <path d="M12 3.2V20.8M4.8 7l7.2 4 7.2-4" />
    </svg>
  );
}

function IconGraph() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="5" r="2.2" />
      <circle cx="5" cy="17" r="2.2" />
      <circle cx="19" cy="17" r="2.2" />
      <path d="M10.6 6.8 6.4 15.2M13.4 6.8l4.2 8.4M7.2 17h9.6" />
    </svg>
  );
}

function IconFile() {
  return (
    <svg {...stroke}>
      <path d="M14 3v5h5" />
      <path d="M19 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7z" />
    </svg>
  );
}

function IconClock() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4.5l3 1.5" />
    </svg>
  );
}

function IconPuzzle() {
  return (
    <svg {...stroke}>
      <path d="M8 4h3a2 2 0 1 1 0 4H8v3a2 2 0 1 0-4 0H3v6h6a2 2 0 1 1 0 4h6v-3a2 2 0 1 1 4 0h1v-6h-3a2 2 0 1 1 0-4h3V4h-6a2 2 0 1 1-4 0H8z" />
    </svg>
  );
}

function IconList() {
  return (
    <svg {...stroke}>
      <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
    </svg>
  );
}

function IconLayers() {
  return (
    <svg {...stroke}>
      <path d="m4 8 8-4 8 4-8 4z" />
      <path d="m4 12 8 4 8-4" />
      <path d="m4 16 8 4 8-4" />
    </svg>
  );
}

function IconPin() {
  return (
    <svg {...stroke}>
      <path d="M9 4h6l-1 6h3l-5 8-5-8h3z" />
      <path d="M12 18v3" />
    </svg>
  );
}

function IconTrash() {
  return (
    <svg {...stroke}>
      <path d="M5 7h14M10 7V5h4v2M8 7l1 13h6l1-13" />
    </svg>
  );
}

function IconGlobe() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5s1.1-6.1 3.4-8.5Z" />
    </svg>
  );
}

function IconCode() {
  return (
    <svg {...stroke}>
      <path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13" />
    </svg>
  );
}

function IconOpen() {
  return (
    <svg {...stroke}>
      <path d="M14 5h5v5M19 5 10 14" />
      <path d="M18 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

/* ------------------------------------------------------------- helpers */

function readStored(key: string): string {
  try {
    return localStorage.getItem(key)?.trim() || '';
  } catch {
    return '';
  }
}

function writeStored(key: string, value: string) {
  try {
    const next = value.trim();
    if (next) localStorage.setItem(key, next);
    else localStorage.removeItem(key);
  } catch {
    // Private mode or a blocked storage API should not break the chat.
  }
}

function normalizeApiBase(value: string): string {
  const raw = value.trim();
  if (!raw) return '';
  const defaultHost = window.location.hostname || '127.0.0.1';
  const defaultScheme = window.location.protocol === 'https:' ? 'https://' : 'http://';
  let target = raw;
  if (/^\d+$/.test(target)) target = `${defaultHost}:${target}`;
  else if (/^:\d+$/.test(target)) target = `${defaultHost}${target}`;
  else if (/^\/\//.test(target)) target = `${window.location.protocol}${target}`;
  else if (/^wss?:\/\//i.test(target)) target = target.replace(/^ws/i, 'http');
  else if (!/^https?:\/\//i.test(target)) target = `${defaultScheme}${target}`;

  try {
    const url = new URL(target);
    if (!url.hostname || url.hostname === '0.0.0.0' || url.hostname === '::') {
      url.hostname = defaultHost;
    }
    return `${url.protocol}//${url.host}`.replace(/\/+$/, '');
  } catch {
    return target.replace(/\/+$/, '');
  }
}


function desktopBridge(): LuckyDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.luckyDesktop;
}

function preferredApiBase(): string {
  const stored = readStored(API_BASE_STORAGE_KEY);
  if (stored) return stored;
  const desktop = desktopBridge();
  if (desktop?.apiBase) return normalizeApiBase(desktop.apiBase) || desktop.apiBase;
  return DEFAULT_API_BASE;
}

async function probeApiHealth(base: string): Promise<boolean> {
  const target = normalizeApiBase(base) || base;
  if (!target) return false;
  const direct = `${target.replace(/\/+$/, '')}/api/v1/health/live`;
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1500);
    const response = await fetch(direct, { signal: controller.signal });
    window.clearTimeout(timer);
    if (response.ok) return true;
  } catch {
    // Fall through to the dashboard proxy path used by browser GUI mode.
  }
  try {
    const response = await fetch(`/lh-api/v1/health/live`);
    return response.ok;
  } catch {
    return false;
  }
}

function nowLabel(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'n/a';
  if (Array.isArray(value)) return value.length ? value.join(', ') : '[]';
  return String(value);
}

function preview(value: unknown, max = 260): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const clean = (text || '').trim();
  if (!clean) return '没有输出';
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

function sessionAge(value?: string): string {
  if (!value) return '时间未知';
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return '时间未知';
  const hours = Math.max(0, (Date.now() - time) / 36e5);
  if (hours < 1) return '刚刚';
  if (hours < 24) return `${Math.floor(hours)} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function roleTitle(role: Bubble['role'], name?: string): string {
  if (role === 'user') return '你';
  if (role === 'assistant') return 'LuckyAgent';
  if (role === 'tool') return name ? `工具：${name}` : '工具';
  if (role === 'error') return '运行出错';
  return '系统';
}

function normalizeBubbleRole(role?: string): Bubble['role'] {
  if (role === 'user' || role === 'assistant' || role === 'tool' || role === 'system') return role;
  return 'system';
}

function clipHistoryText(value: string, limit = 1200): string {
  const text = value.trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…`;
}

type BubbleAttachment = { type: 'image' | 'file'; name: string; url: string };

function attachmentURL(raw: string): string {
  if (raw.startsWith('/api/')) return `/lh-api${raw.slice(4)}`;
  return raw;
}

function bubbleAttachments(items?: RuntimeAttachment[] | unknown): BubbleAttachment[] | undefined {
  if (!Array.isArray(items)) return undefined;
  const result = items.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const value = item as RuntimeAttachment;
    const url = String(value.file_url || '').trim();
    if (!url) return [];
    return [{ type: value.type === 'image' ? 'image' : 'file', name: value.file_name || 'attachment', url: attachmentURL(url) } as BubbleAttachment];
  });
  return result.length ? result : undefined;
}

function historyToBubbles(history?: ProviderMessage[]): Bubble[] {
  const bubbles: Bubble[] = [];
  const messages = history || [];
  // `present_ui` carries a card tree, not work: hang it under the answer that
  // follows and keep its call and result out of the step list.
  const openUi = historyOpenUi(messages);
  for (const [index, msg] of messages.entries()) {
    const role = normalizeBubbleRole(msg.role);
    if (isPresentUiResult(msg, openUi.hiddenCallIds)) continue;
    const body = String(msg.content || '').trim();
    const reasoning = String(msg.reasoning_content || '').trim();
    const calls = (msg.tool_calls || []).filter((call) => call.name !== 'present_ui');
    if (reasoning) {
      bubbles.push({
        id: makeId('history-reasoning'),
        role: 'reasoning',
        title: '思考',
        body: reasoning,
        meta: 'history',
        reasoningHasContent: true,
      });
    }
    if (role === 'assistant' && calls.length) {
      calls.forEach((call, index) => {
        const name = call.name || 'tool';
        const args = clipHistoryText(String(call.arguments || ''));
        bubbles.push({
          id: makeId(`history-tool-${call.id || index}`),
          role: 'tool_call',
          title: name,
          body: '',
          meta: 'history',
          stepId: call.id,
          tool: {
            name,
            args: args || undefined,
            done: true,
          },
        });
      });
    }
    if (role === 'tool') {
      const output = clipHistoryText(body || '(empty tool result)');
      bubbles.push({
        id: makeId('history-tool-result'),
        role: 'tool_call',
        title: msg.name || 'tool',
        body: '',
        meta: 'history',
        stepId: msg.tool_call_id,
        tool: {
          name: msg.name || 'tool',
          output,
          done: true,
        },
        attachments: bubbleAttachments(msg.attachments),
      });
      continue;
    }
    if (!body && !calls.length) continue;
    if (!body) continue;
    bubbles.push({
      id: makeId(`history-${role}`),
      role,
      title: roleTitle(role, msg.name),
      body,
      meta: 'history',
      attachments: bubbleAttachments(msg.attachments),
      createdAt: msg.created_at,
      usage: msg.usage,
      openUi: openUi.trees.get(index),
    });
  }
  return bubbles;
}

const VIEW_TITLES: Record<WorkspaceView, string> = {
  chat: '聊天',
  trajectory: '本轮轨迹',
  gateways: '渠道',
  skills: '技能',
  settings: '基础设置',
  memory: '记忆',
  cron: '定时',
  plugins: '插件',
  tasks: '任务',
  background: '多 agent 画布',
  'runtime-config': '服务器配置',
};

const SESSION_PAGE = 200;
/** Rows a drawer group shows before 再显示; Worker groups can hold hundreds. */
const SESSION_GROUP_PAGE = 40;

/* ----------------------------------------------------------------- app */

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const current = typeof document !== 'undefined' ? document.documentElement.dataset.theme : '';
    return current === 'dark' ? 'dark' : 'light';
  });
  const [view, setView] = useState<WorkspaceView>('chat');
  const [apiBase, setApiBase] = useState(() => preferredApiBase());
  const [remoteHttpBase, setRemoteHttpBase] = useState('');
  const [session, setSession] = useState(() => readStored(SESSION_STORAGE_KEY) || DEFAULT_SESSION);
  const [apiKey, setApiKey] = useState(() => readStored(API_KEY_STORAGE_KEY));
  const [useBearer, setUseBearer] = useState(() => readStored(USE_BEARER_STORAGE_KEY) !== '0');
  const [wsUrlOverride, setWsUrlOverride] = useState(() => readStored(WS_URL_STORAGE_KEY));
  // Android runtime_endpoints: saved computers, each with its own address and key.
  const [endpoints, setEndpoints] = useState<RuntimeEndpoint[]>(() =>
    readEndpoints(readStored(ENDPOINTS_STORAGE_KEY), {
      apiBase: preferredApiBase(),
      apiKey: readStored(API_KEY_STORAGE_KEY),
      wsUrl: readStored(WS_URL_STORAGE_KEY),
      useBearer: readStored(USE_BEARER_STORAGE_KEY) !== '0',
    }),
  );
  const [activeEndpointId, setActiveEndpointId] = useState(() => readStored(ACTIVE_ENDPOINT_STORAGE_KEY));
  const endpointSwitchRef = useRef(false);
  const reloadHistoryOnConnectRef = useRef(false);
  // Bumped once a switched connection is up, so the settings page rereads that computer's config.
  const [settingsEpoch, setSettingsEpoch] = useState(0);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef(0);
  const heartbeatTimerRef = useRef(0);
  const lastInboundAtRef = useRef(0);
  const replayCursorRef = useRef<ReplayCursor | null>(null);
  const appliedConnectionRef = useRef({ apiBase: '', apiKey: '', useBearer: true, wsUrl: '' });
  const apiBaseTouchedRef = useRef(Boolean(readStored(API_BASE_STORAGE_KEY)));
  const userDisconnectedRef = useRef(false);
  const socketSessionRef = useRef('');
  const [status, setStatus] = useState<DashboardStatus>({});
  const [data, setData] = useState<DashboardData>({});
  const [connected, setConnected] = useState(false);
  const [staleSnapshot, setStaleSnapshot] = useState(false);
  const [lhDisabled, setLhDisabled] = useState(false);
  const [failureHint, setFailureHint] = useState('');
  const [keyConflict, setKeyConflict] = useState<{ stored: string; web: string } | null>(null);
  const [socketState, setSocketState] = useState<'idle' | 'connecting' | 'connected' | 'running' | 'error'>('idle');
  const [messages, setMessages] = useState<Bubble[]>([]);
  const [activity, setActivity] = useState<ActivityNote[]>([]);
  // Lifted here (not local to MemoryGraph) because the Memory tab fully
  // unmounts on view switch — live traces must survive that.
  const [memoryTraces, setMemoryTraces] = useState<Array<SearchTrace & { _receivedAt: number }>>([]);
  const [feed, setFeed] = useState<string[]>([]);
  const [sessions, setSessions] = useState<RuntimeSession[]>([]);
  const [sessionQuery, setSessionQuery] = useState('');
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState('');
  const [composer, setComposer] = useState('');
  const [rawLog, setRawLog] = useState('Waiting for runtime data...');
  const [loadingDashboard, setLoadingDashboard] = useState(false);
  // Android tablet logic: a fixed rail from 700px, a fixed session pane from 900px.
  // Narrower windows open navigation or sessions as one full page at a time.
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [sessionPaneExpanded, setSessionPaneExpanded] = useState(true);
  const [compactPage, setCompactPage] = useState<'nav' | 'sessions' | null>(null);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCompactPage(null);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  const [appearance, setAppearance] = useState<Appearance>(() => loadAppearance());
  // Latest error, shown once above the composer instead of in a debug panel.
  const [errorNotice, setErrorNotice] = useState<{ title: string; body: string } | null>(null);
  const [thinkingOpen, setThinkingOpen] = useState<TimelineItem | null>(null);
  const [thinkingWide, setThinkingWide] = useState(false);
  const [liveSummary, setLiveSummary] = useState('');
  const [processNotice, setProcessNotice] = useState('');
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [plusOpen, setPlusOpen] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const [commands, setCommands] = useState<CommandSpec[]>([]);
  const [commandIndex, setCommandIndex] = useState(0);
  const [historyLoaded, setHistoryLoaded] = useState(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [attachments, setAttachments] = useState<Pending[]>([]);
  const [dropActive, setDropActive] = useState(false);
  const [dropNotice, setDropNotice] = useState('');
  const [renamingSession, setRenamingSession] = useState<string | null>(null);
  const [sessionDialog, setSessionDialog] = useState<
    { mode: 'create'; group: string } | { mode: 'move'; id: string; title: string; group: string } | null
  >(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteSession, setConfirmDeleteSession] = useState<string | null>(null);
  const [pendingQuote, setPendingQuote] = useState<MessageQuote | null>(null);
  const [luckyActive, setLuckyActive] = useState(false);
  const [thinkingEffort, setThinkingEffort] = useState('auto');
  const [pendingApproval, setPendingApproval] = useState<{ id: string; title: string } | null>(null);
  const [restApprovals, setRestApprovals] = useState<PendingApproval[]>([]);
  const [resolvingApproval, setResolvingApproval] = useState('');
  const [modelLabel, setModelLabel] = useState('');
  const [modelSwitchOpen, setModelSwitchOpen] = useState(false);
  const [contextInspect, setContextInspect] = useState<ContextInspect | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState('');
  const [contextOpen, setContextOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(() => readStored('lh-gui-browser-open') === '1');
  const [browserWide, setBrowserWide] = useState(true);
  const [editorOpen, setEditorOpen] = useState(() => readStored('lh-gui-editor-open') === '1' && readStored('lh-gui-browser-open') !== '1');
  const [editorWide, setEditorWide] = useState(true);
  useEffect(() => {
    writeStored('lh-gui-editor-open', editorOpen ? '1' : '0');
  }, [editorOpen]);
  useEffect(() => {
    writeStored('lh-gui-browser-open', browserOpen ? '1' : '0');
  }, [browserOpen]);
  const [compacting, setCompacting] = useState(false);
  const [expanding, setExpanding] = useState(false);
  const [persona, setPersona] = useState('');
  const [restartOpen, setRestartOpen] = useState(false);
  // Android drawer: groups start collapsed; the active session's group opens once.
  const [openSessionGroups, setOpenSessionGroups] = useState<Set<string>>(() => new Set());
  const [sessionGroupLimits, setSessionGroupLimits] = useState<Record<string, number>>({});
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const assistantDraftRef = useRef('');
  const assistantBubbleRef = useRef<string | null>(null);
  /** A tree that arrived before this turn's answer bubble existed. */
  const pendingOpenUiRef = useRef<OpenUiTreeData | null>(null);
  /** Which live answer bubble shows each tree id. */
  const openUiHostRef = useRef(new Map<string, string>());
  /** The chart Apply waiting for an answer: its action id and widget. */
  const chartApplyRef = useRef<{ actionId: string; widgetId: string } | null>(null);
  const [openUiSelection, setOpenUiSelection] = useState<Record<string, string>>({});
  const [openUiChartError, setOpenUiChartError] = useState<OpenUiChartError | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const dragDepthRef = useRef(0);
  const streamFrameRef = useRef<number | null>(null);
  const keepScrollRef = useRef<number | null>(null);
  const connectionGenRef = useRef(0);
  const retryingRef = useRef(false);
  const sentFramesRef = useRef<string[]>([]);
  const messageCapRef = useRef(MAX_MESSAGES);
  const commandDismissedRef = useRef(false);

  const effectiveBase = useMemo(() => normalizeApiBase(apiBase) || DEFAULT_API_BASE, [apiBase]);
  const keysInShell = Boolean(desktopBridge()?.saveKey);
  const currentEndpoint = activeEndpoint(endpoints, activeEndpointId);

  // Android legacyConnectionChanged: editing the live address or key rewrites the active endpoint.
  useEffect(() => {
    setEndpoints((previous) => syncActiveEndpoint(previous, currentEndpoint.id, { apiBase, apiKey, wsUrl: wsUrlOverride, useBearer }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, apiKey, wsUrlOverride, useBearer, currentEndpoint.id]);

  useEffect(() => {
    writeStored(ENDPOINTS_STORAGE_KEY, serializeEndpoints(endpoints, !keysInShell));
    writeStored(ACTIVE_ENDPOINT_STORAGE_KEY, currentEndpoint.id);
  }, [endpoints, currentEndpoint.id, keysInShell]);

  // After a switch renders the new address and key, reconnect with them.
  useEffect(() => {
    if (!endpointSwitchRef.current) return;
    endpointSwitchRef.current = false;
    // The key belongs to this endpoint, so connectionForHost must not clear it as a host change.
    appliedConnectionRef.current = { apiBase: effectiveBase, apiKey, useBearer, wsUrl: wsUrlOverride };
    reloadHistoryOnConnectRef.current = true;
    disconnect(false);
    void connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEndpoint.id, effectiveBase, apiKey, useBearer, wsUrlOverride]);

  function applyEndpoint(endpoint: RuntimeEndpoint) {
    apiBaseTouchedRef.current = true;
    setApiBase(endpoint.apiBase);
    writeStored(API_BASE_STORAGE_KEY, endpoint.apiBase);
    if (!keysInShell) {
      setApiKey(endpoint.apiKey);
      writeStored(API_KEY_STORAGE_KEY, endpoint.apiKey);
    }
    setUseBearer(endpoint.useBearer);
    writeStored(USE_BEARER_STORAGE_KEY, endpoint.useBearer ? '1' : '0');
    setWsUrlOverride(endpoint.wsUrl);
    writeStored(WS_URL_STORAGE_KEY, endpoint.wsUrl);
    endpointSwitchRef.current = true;
  }

  function activateEndpoint(id: string, list = endpoints) {
    const target = list.find((item) => item.id === id);
    if (!target) return;
    setActiveEndpointId(target.id);
    applyEndpoint(target);
    pushActivity('socket', '切换连接', `${target.name} · ${target.apiBase}`);
  }

  function saveEndpoint(endpoint: RuntimeEndpoint) {
    const clean = cleanEndpoint(endpoint);
    setEndpoints((previous) => upsertEndpoint(previous, clean));
    if (clean.id !== currentEndpoint.id) return;
    const changed =
      clean.apiBase !== currentEndpoint.apiBase ||
      (!keysInShell && clean.apiKey !== currentEndpoint.apiKey) ||
      clean.wsUrl !== currentEndpoint.wsUrl ||
      clean.useBearer !== currentEndpoint.useBearer;
    if (changed) applyEndpoint(keysInShell ? { ...clean, apiKey: apiKey } : clean);
  }

  function deleteEndpoint(id: string) {
    const next = removeEndpoint(endpoints, id);
    if (next === endpoints) return;
    setEndpoints(next);
    if (id === currentEndpoint.id) activateEndpoint(next[0].id, next);
  }
  useEffect(() => {
    const next = session.trim();
    if (next) localStorage.setItem(SESSION_STORAGE_KEY, next);
  }, [session]);
  const busy = socketState === 'running';
  const uploading = attachments.some((item) => item.status === 'uploading');

  // Issue #10: after (re)connecting, refetch the session list. The mount-time
  // fetch may have run against another address or key and stayed failed.
  useEffect(() => {
    if (!connected || lhDisabled) return;
    void loadSessions('');
    void loadDashboard();
    if (reloadHistoryOnConnectRef.current) {
      reloadHistoryOnConnectRef.current = false;
      setSettingsEpoch((value) => value + 1);
      void loadSessionHistory(session, { keepView: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, lhDisabled, effectiveBase]);

  // Android AppViewModel.loadContextInspect: refresh on session change and after each turn.
  useEffect(() => {
    if (!connected || lhDisabled) return;
    void refreshContext();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, session, lhDisabled]);

  // Persona name from /soul and the current thinking effort, read once per connection.
  useEffect(() => {
    if (!connected || lhDisabled) return;
    let cancelled = false;
    getSoul(fetchRuntime)
      .then((soul) => !cancelled && setPersona(personaName(soul.name, soul.system_prompt)))
      .catch(() => undefined);
    getModelEffort(fetchRuntime)
      .then((effort) => !cancelled && effort.effort && setThinkingEffort(effort.effort))
      .catch(() => undefined);
    // The composer names the chat model the server actually uses, like Android's model chip.
    listModels(fetchRuntime, 'chat')
      .then((payload) => {
        const current = payload.models?.find((model) => model.current);
        if (!cancelled && current) setModelLabel(current.display_name || current.id);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, lhDisabled]);

  // Android polls GET /v1/approvals every 1.5s so approvals raised outside this socket still show.
  useEffect(() => {
    if (!connected || lhDisabled) {
      setRestApprovals([]);
      return;
    }
    let cancelled = false;
    const poll = () =>
      listApprovals(fetchRuntime)
        .then((items) => !cancelled && setRestApprovals(items))
        .catch(() => undefined);
    void poll();
    const timer = window.setInterval(poll, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, lhDisabled]);

  // Cron results: register this desktop as its own delivery channel ('desktop'), then
  // pull and ack pending results. Using the 'android' channel would steal the phone's deliveries.
  useEffect(() => {
    if (!connected || lhDisabled) return;
    let cancelled = false;
    let deviceId = '';
    try {
      deviceId = localStorage.getItem(CRON_DEVICE_KEY) || '';
      if (!deviceId) {
        deviceId = `desktop-${makeId('device')}`;
        localStorage.setItem(CRON_DEVICE_KEY, deviceId);
      }
    } catch {
      deviceId = 'desktop-web';
    }
    const poll = async () => {
      try {
        const items = await pendingCronResults(fetchRuntime, deviceId, 10);
        for (const item of items) {
          if (cancelled) return;
          const name = item.task?.name || item.task?.description || '定时任务';
          const body = item.execution?.error || item.execution?.result || item.execution?.status || '';
          pushActivity(item.execution?.error ? 'error' : 'status', `定时任务结果 · ${name}`, preview(body));
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              new Notification(name, { body: String(body).slice(0, 160) });
            } catch {
              // Notifications are best effort.
            }
          }
          if (item.delivery?.id) await ackCronDelivery(fetchRuntime, item.delivery.id, deviceId);
        }
      } catch {
        // The next tick retries.
      }
    };
    registerCronDevice(fetchRuntime, deviceId, 'desktop')
      .then(() => (cancelled ? undefined : poll()))
      .catch((error) => pushActivity('error', '定时任务结果没有注册', String(error)));
    const timer = window.setInterval(() => void poll(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, lhDisabled]);

  // The palette shows while the composer holds a bare `/name` prefix.
  const commandQuery = /^\/[a-z_-]*$/i.test(composer) ? composer.slice(1).toLowerCase() : null;
  const commandMatches = useMemo(() => {
    if (commandQuery === null || commandDismissedRef.current) return [];
    return commands.filter((spec) => spec.name.startsWith(commandQuery)).slice(0, 8);
  }, [commandQuery, commands]);
  const activeSession = sessions.find((item) => item.id === session);
  const chatTitle = activeSession?.title || session || DEFAULT_SESSION;

  function pushBubble(role: Bubble['role'], title: string, body: string, meta?: string, attachments?: Bubble['attachments']): string {
    const next: Bubble = { id: makeId(role), role, title, body, meta: meta || nowLabel(), attachments, createdAt: new Date().toISOString() };
    setMessages((prev) => [...prev, next].slice(-messageCapRef.current));
    return next.id;
  }

  function updateBubble(id: string, body: string, meta?: string, nextAttachments?: BubbleAttachment[]) {
    setMessages((prev) => prev.map((item) => (item.id === id ? { ...item, body, meta: meta ?? item.meta, attachments: nextAttachments || item.attachments } : item)));
  }

  function appendAssistantAttachments(next?: BubbleAttachment[]) {
    if (!next?.length) return;
    const id = ensureAssistantBubble();
    setMessages((prev) => prev.map((item) => {
      if (item.id !== id) return item;
      const seen = new Set((item.attachments || []).map((att) => att.url));
      return { ...item, attachments: [...(item.attachments || []), ...next.filter((att) => !seen.has(att.url))] };
    }));
  }

  /**
   * Places a turn step (reasoning or tool call) directly before the assistant
   * bubble it belongs to. The bubble is created the moment a message is sent,
   * so appending would show the agent's steps *after* its answer.
   */
  function insertStep(step: Bubble) {
    setMessages((prev) => {
      const anchor = assistantBubbleRef.current;
      const at = anchor ? prev.findIndex((item) => item.id === anchor) : -1;
      const next = at >= 0 ? [...prev.slice(0, at), step, ...prev.slice(at)] : [...prev, step];
      return next.slice(-messageCapRef.current);
    });
  }

  /** Merges a tool_call and its later tool_result into one step in the thread. */
  function upsertToolStep(stepId: string, name: string, build: (prev?: ToolStep) => ToolStep) {
    setMessages((prev) => {
      const matches = (item: Bubble) =>
        item.role === 'tool_call' &&
        (stepId ? item.stepId === stepId : item.tool?.name === name && !item.tool?.done);
      // Without a step_id, fall back to the newest unfinished call of the same
      // tool, which is the one a result can only belong to.
      let index = -1;
      for (let i = prev.length - 1; i >= 0; i -= 1) {
        if (matches(prev[i])) {
          index = i;
          break;
        }
      }
      if (index >= 0) {
        const existing = prev[index];
        const tool = build(existing.tool);
        const updated: Bubble = { ...existing, tool, title: tool.name, meta: tool.done ? 'done' : 'running' };
        return prev.map((item, i) => (i === index ? updated : item));
      }
      const tool = build(undefined);
      const step: Bubble = {
        id: makeId('tool'),
        role: 'tool_call',
        title: tool.name,
        body: '',
        meta: tool.done ? 'done' : 'running',
        stepId: stepId || undefined,
        tool,
      };
      const anchor = assistantBubbleRef.current;
      const at = anchor ? prev.findIndex((item) => item.id === anchor) : -1;
      const next = at >= 0 ? [...prev.slice(0, at), step, ...prev.slice(at)] : [...prev, step];
      return next.slice(-messageCapRef.current);
    });
  }

  /**
   * Replaces a reasoning step's placeholder body ("Analyzing the request") with
   * the model's real reasoning text once it arrives, in place, instead of
   * inserting a second card for the same round.
   */
  function upsertReasoningStep(round: number, body: string) {
    setMessages((prev) => {
      let index = -1;
      for (let i = prev.length - 1; i >= 0; i -= 1) {
        if (prev[i].role === 'reasoning' && prev[i].round === round) {
          index = i;
          break;
        }
      }
      if (index < 0) return prev;
      const updated: Bubble = { ...prev[index], body, meta: nowLabel() };
      return prev.map((item, i) => (i === index ? updated : item));
    });
  }

  function pushActivity(kind: ActivityNote['kind'], title: string, body: string, meta?: string) {
    const next: ActivityNote = { id: makeId(kind), kind, title, body, meta: meta || nowLabel() };
    setActivity((prev) => [next, ...prev].slice(0, MAX_ACTIVITY));
    if (kind === 'error') setErrorNotice({ title, body });
  }

  function changeAppearance(next: Appearance) {
    try {
      saveAppearance(next);
      setAppearance(next);
    } catch (error) {
      pushActivity('error', '外观没有保存', `浏览器存储已满或不可用：${String(error)}`);
    }
  }

  function pushFeed(text: string) {
    setFeed((prev) => [text, ...prev.filter((item) => item !== text)].slice(0, 5));
  }

  function runtimeProxyPath(path: string): string {
    return `/lh-api${path.startsWith('/') ? path : `/${path}`}`;
  }

  function runtimeDirectPath(path: string): string {
    return `${effectiveBase.replace(/\/+$/, '')}/api${path.startsWith('/') ? path : `/${path}`}`;
  }

  function activeApiKey(): string {
    return keyInUse(
      { stored: desktopBridge()?.apiKey ?? null, web: apiKey || null },
      keyConflict !== null,
    );
  }

  function noteFailure(status: number | undefined, errorCode: string | undefined, transportError = false) {
    const classified = classifyFailure({ httpStatus: status, errorCode, transportError });
    setFailureHint(classified.promptApiKey ? `${classified.class}：请修改客户端 API key` : classified.class);
    setSocketState('error');
  }

  function fetchRuntime(path: string, init?: RequestInit): Promise<Response> {
    return fetchRuntimeRequest({
      path,
      init,
      lhDisabled,
      apiKey: activeApiKey(),
      pageMayAttachKey: pageMayAttachKey(effectiveBase, Boolean(desktopBridge())),
      preferDirect: !desktopBridge() && needsRemoteBridge(effectiveBase),
      remoteHttpBase,
      proxyPath: runtimeProxyPath(path),
      directPath: runtimeDirectPath(path),
    });
  }

  async function loadDashboard() {
    setLoadingDashboard(true);
    const read = async <T,>(path: string): Promise<T | null> => {
      try {
        const response = await fetchRuntime(path);
        return response.ok ? ((await response.json()) as T) : null;
      } catch {
        return null;
      }
    };
    try {
      const [stats, memory, tools] = await Promise.all([
        read<Parameters<typeof dashboardFromLh>[0]>(DASHBOARD_PATHS.stats),
        read<Parameters<typeof dashboardFromLh>[1]>(DASHBOARD_PATHS.memory),
        read<Parameters<typeof dashboardFromLh>[2]>(DASHBOARD_PATHS.tools),
      ]);
      const next = dashboardFromLh(stats, memory, tools);
      setStatus(next.status);
      setData(next.data);
      setRawLog(JSON.stringify({ stats, memory, tools: tools ? { count: next.data.tools_total } : null }, null, 2));
    } finally {
      setLoadingDashboard(false);
    }
  }

  async function loadSessions(query = sessionQuery) {
    setSessionsLoading(true);
    setSessionsError('');
    try {
      const q = query.trim();
      const collected: RuntimeSession[] = [];
      let offset = 0;
      let hasMore = true;
      while (hasMore) {
        const params = new URLSearchParams();
        if (q) params.set('q', q);
        params.set('limit', String(SESSION_PAGE));
        params.set('offset', String(offset));
        const response = await fetchRuntime(`/v1/sessions?${params.toString()}`);
        if (!response.ok) throw new Error(`sessions ${response.status}`);
        const payload = (await response.json()) as SessionsResponse;
        const page = payload.sessions || [];
        collected.push(...page);
        if (typeof payload.has_more === 'boolean') {
          hasMore = payload.has_more && page.length > 0;
        } else {
          hasMore = page.length >= SESSION_PAGE;
        }
        offset += page.length;
        if (!page.length) break;
      }
      const byID = new Map<string, RuntimeSession>();
      collected.forEach((item) => {
        if (item.id) byID.set(item.id, item);
      });
      const next = Array.from(byID.values()).sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
      setSessions(next);
    } catch (error) {
      setSessionsError(String(error));
      pushActivity('error', '会话列表读不到', String(error));
    } finally {
      setSessionsLoading(false);
    }
  }

  // Only the newest page is fetched: a long session runs to thousands of
  // messages and megabytes of JSON, and rendering all of it blocks the thread.
  async function loadSessionHistory(id = session, options: { keepView?: boolean } = {}) {
    const target = id.trim();
    if (!target) return;
    try {
      const response = await fetchRuntime(`/v1/sessions/${encodeURIComponent(target)}?limit=${HISTORY_PAGE}`);
      if (!response.ok) throw new Error(`session ${response.status}`);
      const payload = (await response.json()) as SessionHistory;
      const page = payload.messages || [];
      const switching = target !== session.trim() || (socketSessionRef.current !== '' && socketSessionRef.current !== target);
      setSession(target);
      if (!options.keepView) setView('chat');
      messageCapRef.current = MAX_MESSAGES;
      setMessages(historyToBubbles(page));
      if (switching && (wsRef.current || socketSessionRef.current)) {
        reconnect(target);
      }
      setHistoryLoaded(page.length);
      setHistoryHasMore(Boolean(payload.has_more));
      assistantDraftRef.current = '';
      assistantBubbleRef.current = null;
      const total = payload.message_count ?? page.length;
      pushActivity(
        'socket',
        '会话已打开',
        `${payload.title || target} · 显示 ${page.length} / ${total} 条消息`,
      );
    } catch (error) {
      pushActivity('error', '打开会话失败', String(error));
    }
  }

  async function loadEarlierMessages() {
    const target = session.trim();
    if (!target || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const response = await fetchRuntime(
        `/v1/sessions/${encodeURIComponent(target)}?limit=${HISTORY_PAGE}&offset=${historyLoaded}`,
      );
      if (!response.ok) throw new Error(`session ${response.status}`);
      const payload = (await response.json()) as SessionHistory;
      const older = historyToBubbles(payload.messages);
      if (!older.length) {
        setHistoryHasMore(false);
        return;
      }
      // Hold the reading position: prepending grows the scroll height, so
      // remember the distance to the bottom and restore it after paint.
      const node = streamRef.current;
      keepScrollRef.current = node ? node.scrollHeight - node.scrollTop : null;
      setMessages((prev) => {
        const next = [...older, ...prev];
        // Pages the reader asked for are never trimmed away by later replies.
        messageCapRef.current = Math.max(messageCapRef.current, next.length);
        return next;
      });
      setHistoryLoaded((prev) => prev + older.length);
      setHistoryHasMore(Boolean(payload.has_more));
    } catch (error) {
      pushActivity('error', '读取更早的消息失败', String(error));
    } finally {
      setLoadingEarlier(false);
    }
  }

  async function createSession(title = '', group = '') {
    try {
      const response = await fetchRuntime('/v1/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim() || '桌面会话' }),
      });
      if (!response.ok) throw new Error(`create session ${response.status}`);
      const next = (await response.json()) as RuntimeSession;
      if (!next.id) throw new Error('runtime did not return a session id');
      const project = projectForSession(group);
      if (project) {
        const moved = await fetchRuntime(`/v1/sessions/${encodeURIComponent(next.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ project }),
        });
        if (!moved.ok) pushActivity('error', '放进分组失败', `${project} · ${moved.status}`);
      }
      setSession(next.id);
      setView('chat');
      messageCapRef.current = MAX_MESSAGES;
      setMessages([]);
      setHistoryLoaded(0);
      setHistoryHasMore(false);
      setActivity([]);
      pushActivity('socket', '新建会话', next.id);
      reconnect(next.id);
      await loadSessions('');
    } catch (error) {
      pushActivity('error', '新建会话失败', String(error));
    }
  }

  async function renameSession(id: string, newTitle: string) {
    try {
      const response = await fetchRuntime(`/v1/sessions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: newTitle }),
      });
      if (!response.ok) throw new Error(`rename session ${response.status}`);
      pushActivity('socket', '会话已改名', `${id} → ${newTitle}`);
      await loadSessions('');
    } catch (error) {
      pushActivity('error', '改名失败', String(error));
    } finally {
      setRenamingSession(null);
      setRenameValue('');
    }
  }

  async function moveSession(id: string, group: string) {
    const project = projectForSession(group);
    try {
      const response = await fetchRuntime(`/v1/sessions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project }),
      });
      if (!response.ok) throw new Error(`move session ${response.status}`);
      setSessions((prev) => prev.map((item) => (item.id === id ? { ...item, project } : item)));
      pushActivity('socket', '已移动分组', `${id} → ${project || SESSION_GROUP_UNSORTED}`);
    } catch (error) {
      pushActivity('error', '移动分组失败', String(error));
    }
  }

  async function pinSession(id: string, pinned: boolean) {
    try {
      const response = await fetchRuntime(`/v1/sessions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned }),
      });
      if (!response.ok) throw new Error(`pin session ${response.status}`);
      setSessions((prev) =>
        prev
          .map((item) => (item.id === id ? { ...item, pinned } : item))
          .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
      );
      pushActivity('socket', pinned ? '已置顶' : '已取消置顶', id);
    } catch (error) {
      pushActivity('error', '置顶失败', String(error));
    }
  }

  async function deleteSession(id: string) {
    try {
      const response = await fetchRuntime(`/v1/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(`delete session ${response.status}`);
      setSessions((prev) => prev.filter((item) => item.id !== id));
      if (session === id) {
        setSession(DEFAULT_SESSION);
        setMessages([]);
        setHistoryLoaded(0);
        setHistoryHasMore(false);
      }
      pushActivity('socket', '会话已删除', id);
    } catch (error) {
      pushActivity('error', '删除会话失败', String(error));
    } finally {
      setConfirmDeleteSession(null);
    }
  }

  async function loadCommands() {
    try {
      const response = await fetchRuntime('/v1/commands');
      if (!response.ok) throw new Error(`commands ${response.status}`);
      const payload = (await response.json()) as CommandListResponse;
      setCommands(payload.commands || []);
    } catch {
      // A runtime without the endpoint simply has no slash commands.
      setCommands([]);
    }
  }

  /**
   * Runs a slash command against the runtime instead of sending it to the
   * model. The transcript keeps both the typed command and its output so the
   * conversation stays a readable record of what was done.
   */
  async function runCommand(raw: string) {
    const body = raw.slice(1);
    const [name, ...rest] = body.split(/\s+/);
    const args = body.slice(name.length).trim();

    pushBubble('user', 'You', raw);
    setComposer('');
    try {
      const response = await fetchRuntime('/v1/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: name, args, session_id: session.trim() }),
      });
      if (!response.ok) throw new Error(`command ${response.status}`);
      const payload = (await response.json()) as CommandResult;
      pushBubble(payload.ok ? 'system' : 'error', `/${payload.command}`, payload.output || '(no output)');
      if (payload.ok && (name === 'rename' || name === 'new')) void loadSessions('');
    } catch (error) {
      pushBubble('error', `/${name}`, String(error));
    }
    void rest;
  }

  async function copyMessage(id: string, body: string) {
    try {
      await navigator.clipboard.writeText(body);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((current) => (current === id ? '' : current)), 1500);
    } catch {
      pushActivity('error', '复制失败', '剪贴板被拦住了。');
    }
  }

  // Files are uploaded as soon as they are picked. The runtime needs the bytes
  // on disk — the chat socket caps frames at 64 KiB, and document extraction
  // reads from a real path — so a blob URL alone is invisible to the agent.
  async function uploadAttachment(id: string, file: File) {
    try {
      const form = new FormData();
      form.append('file', file);
      const response = await fetchRuntime('/v1/uploads', { method: 'POST', body: form });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(detail ? `${response.status}: ${detail}` : `upload ${response.status}`);
      }
      const payload = (await response.json()) as UploadResponse;
      const uploaded = payload.attachments?.[0];
      if (!uploaded) throw new Error('runtime returned no attachment descriptor');
      setAttachments((prev) =>
        prev.map((item) => (item.id === id ? { ...item, status: 'ready', uploaded } : item)),
      );
    } catch (error) {
      const message = String(error);
      setAttachments((prev) =>
        prev.map((item) => (item.id === id ? { ...item, status: 'failed', error: message } : item)),
      );
      pushActivity('error', '上传失败', message);
    }
  }

  function queueAttachments(files: File[]) {
    if (files.length === 0) return;
    const picked: Pending[] = files.map((file) => ({
      id: makeId('att'),
      type: file.type.startsWith('image/') ? 'image' : 'file',
      name: file.name,
      url: URL.createObjectURL(file),
      status: 'uploading',
    }));
    setAttachments((prev) => [...prev, ...picked]);
    picked.forEach((item, index) => void uploadAttachment(item.id, files[index]));
  }

  function handleFileSelect(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (!files) return;
    queueAttachments(Array.from(files));
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function handleChatDragEnter(event: React.DragEvent<HTMLDivElement>) {
    if (!hasFilePayload(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDropActive(true);
  }

  function handleChatDragOver(event: React.DragEvent<HTMLDivElement>) {
    if (!hasFilePayload(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleChatDragLeave(event: React.DragEvent<HTMLDivElement>) {
    if (!hasFilePayload(event.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDropActive(false);
  }

  function handleChatDrop(event: React.DragEvent<HTMLDivElement>) {
    if (!hasFilePayload(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDropActive(false);
    const { files, rejected } = classifyDroppedFiles(event.dataTransfer);
    queueAttachments(files);
    if (rejected.length === 0) {
      setDropNotice('');
      return;
    }
    const detail = formatDropRejections(rejected);
    setDropNotice(detail);
    pushActivity('error', '附件已跳过', detail);
  }

  function removeAttachment(index: number) {
    setAttachments((prev) => {
      const item = prev[index];
      if (item.url.startsWith('blob:')) URL.revokeObjectURL(item.url);
      return prev.filter((_, i) => i !== index);
    });
  }

  async function connect(sessionID = session) {
    const target = sessionID.trim() || DEFAULT_SESSION;
    const address = checkServiceAddress(effectiveBase);
    if (!address.ok) {
      noteFailure(undefined, undefined, true);
      pushActivity('error', '服务地址无效', effectiveBase);
      return;
    }
    userDisconnectedRef.current = false;
    if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
    writeStored(API_BASE_STORAGE_KEY, effectiveBase);
    writeStored(API_KEY_STORAGE_KEY, apiKey);
    writeStored(USE_BEARER_STORAGE_KEY, useBearer ? '1' : '0');
    writeStored(WS_URL_STORAGE_KEY, wsUrlOverride);
    const previous = appliedConnectionRef.current;
    const nextConnection = connectionForHost(previous, {
      apiBase: effectiveBase,
      apiKey,
      useBearer,
      wsUrl: wsUrlOverride,
    });
    appliedConnectionRef.current = nextConnection;
    if (nextConnection.apiKey !== apiKey.trim()) {
      setApiKey(nextConnection.apiKey);
      writeStored(API_KEY_STORAGE_KEY, nextConnection.apiKey);
    }
    const generation = connectionGenRef.current + 1;
    connectionGenRef.current = generation;
    let socketBase = effectiveBase;
    const derived = deriveWsUrl(nextConnection.apiBase, nextConnection.wsUrl);
    const inShell = Boolean(desktopBridge());
    const browserPublic = !inShell && needsRemoteBridge(effectiveBase);
    if (inShell && needsRemoteBridge(effectiveBase)) {
      socketBase = 'ws://127.0.0.1:19091';
      setRemoteHttpBase('http://127.0.0.1:19091');
      const up = await waitForBridge('http://127.0.0.1:19091/api/v1/health/live');
      if (!up) {
        noteFailure(undefined, undefined, true);
        pushActivity('error', '网络异常', '到公网的转发还没听');
        return;
      }
    } else if (browserPublic) {
      setRemoteHttpBase('');
    } else if (!checkLoopbackAddress(effectiveBase).ok) {
      noteFailure(undefined, undefined, true);
      pushActivity('error', '服务地址无效', '只接受 127.0.0.1、localhost 或 ::1');
      return;
    } else {
      setRemoteHttpBase('');
    }
    let wsUrl: URL;
    try {
      wsUrl = new URL(socketBase);
    } catch {
      noteFailure(undefined, undefined, true);
      pushActivity('error', '服务地址无效', socketBase);
      return;
    }
    if (!(inShell && needsRemoteBridge(effectiveBase))) {
      if (derived) {
        try {
          const derivedUrl = new URL(derived);
          wsUrl.protocol = derivedUrl.protocol;
          wsUrl.pathname = derivedUrl.pathname || '/api/v1/ws';
        } catch {
          wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
          wsUrl.pathname = '/api/v1/ws';
        }
      } else {
        wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
        wsUrl.pathname = '/api/v1/ws';
      }
    } else {
      wsUrl.protocol = 'ws:';
      wsUrl.pathname = '/api/v1/ws';
    }
    wsUrl.search = new URLSearchParams({ session: target }).toString();
    let socketHref = wsUrl.toString();
    // A browser cannot put the key on a WebSocket, so in dev any keyed socket (public
    // or loopback) goes through Vite's /browser-ws hop, which adds the header.
    if (!inShell && window.location.port && (browserPublic || nextConnection.apiKey.trim())) {
      const header = authHeader(nextConnection.apiKey, nextConnection.useBearer);
      document.cookie = header
        ? `lh_browser_auth=${encodeURIComponent(`${header.name}|${header.value}`)}; Path=/; SameSite=Strict`
        : 'lh_browser_auth=; Path=/; Max-Age=0; SameSite=Strict';
      socketHref = browserDevSocket(window.location.origin, nextConnection.apiBase, target);
    }

    if (wsRef.current) wsRef.current.close();

    setSocketState('connecting');
    const socket = new WebSocket(socketHref);
    wsRef.current = socket;
    socketSessionRef.current = target;

    socket.addEventListener('open', () => {
      if (wsRef.current !== socket || connectionGenRef.current !== generation) return;
      reconnectAttemptRef.current = 0;
      setConnected(true);
      setStaleSnapshot(false);
      setLhDisabled(false);
      setFailureHint('');
      setSocketState('connected');
      pushActivity('socket', '已连接', `${target} · ${connectionActivity(socketHref, nextConnection.apiKey)}`);
      pushFeed(`connected ${target}`);
      // Ask the hub for run events missed while the socket was down.
      const replay = reconnectFrame(target, replayCursorRef.current);
      if (replay) {
        socket.send(replay);
        pushFeed('reconnect: replay requested');
      }
      lastInboundAtRef.current = Date.now();
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = window.setInterval(() => {
        if (wsRef.current !== socket || connectionGenRef.current !== generation) {
          window.clearInterval(heartbeatTimerRef.current);
          return;
        }
        if (isStalled(lastInboundAtRef.current, Date.now())) {
          window.clearInterval(heartbeatTimerRef.current);
          pushActivity('error', '连接卡住了', '很久没收到服务端消息，正在重新连接');
          reconnect(target);
          return;
        }
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping', session_id: target }));
      }, HEARTBEAT_MS);
      // The session list and dashboard refetch in the `connected` effect, which sees fresh state.
    });

    socket.addEventListener('close', () => {
      if (wsRef.current === socket) {
        wsRef.current = null;
        window.clearInterval(heartbeatTimerRef.current);
      }
      if (connectionGenRef.current !== generation) return;
      const view = onDisconnect({
        composer,
        scrollTop: streamRef.current?.scrollTop ?? 0,
        generation,
      });
      setConnected(view.connected);
      setStaleSnapshot(view.stale);
      setLhDisabled(!lhWritesEnabled(view.connected, view));
      setSocketState('idle');
      if (streamRef.current) streamRef.current.scrollTop = view.scrollTop;
      pushFeed('disconnected');
      if (userDisconnectedRef.current) return;
      if (!needsRemoteBridge(effectiveBase)) return;
      void (async () => {
        const status = await probeBridgeAuth();
        if (connectionGenRef.current !== generation || userDisconnectedRef.current) return;
        if (isAuthFailure(status)) {
          if (status === 401) noteFailure(401, 'authentication_required');
          else noteFailure(403, 'access_denied');
          return;
        }
        const attempt = reconnectAttemptRef.current + 1;
        reconnectAttemptRef.current = attempt;
        noteFailure(undefined, undefined, true);
        reconnectTimerRef.current = window.setTimeout(() => {
          if (userDisconnectedRef.current || connectionGenRef.current !== generation) return;
          void connect(target);
        }, reconnectDelayMs(attempt));
      })();
    });

    socket.addEventListener('error', () => {
      if (connectionGenRef.current !== generation) return;
      pushFeed('socket error');
    });

    socket.addEventListener('message', (event) => {
      if (connectionGenRef.current !== generation) return;
      let payload: WsPayload;
      try {
        payload = JSON.parse(event.data) as WsPayload;
      } catch {
        pushActivity('error', '消息解析失败', String(event.data));
        return;
      }
      lastInboundAtRef.current = Date.now();
      replayCursorRef.current = nextReplayCursor(replayCursorRef.current, target, payload);
      handleWsMessage(payload);
    });
  }

  function dropWebKey(nextKey: string) {
    try {
      localStorage.removeItem(API_KEY_STORAGE_KEY);
    } catch {
      /* keep the in-memory key even if storage is blocked */
    }
    setApiKey(nextKey);
  }

  async function commitStoreWrite(secret: string): Promise<boolean> {
    const save = desktopBridge()?.saveKey;
    if (!save) return false;
    let readBack: string | null = null;
    try {
      readBack = await save(secret);
    } catch {
      return false;
    }
    if (!webCopyMayBeDeleted(secret, { wrote: true, readBack })) return false;
    const desktop = desktopBridge();
    // The shell keeps the bytes. The page only remembers that a key exists.
    if (desktop) desktop.apiKey = '';
    dropWebKey('');
    return true;
  }

  async function migrateDesktopKey() {
    const desktop = desktopBridge();
    if (!desktop) return;
    let web: string | null = null;
    try {
      web = localStorage.getItem(API_KEY_STORAGE_KEY);
    } catch {
      web = null;
    }
    const material = { stored: desktop.apiKey ?? null, web };
    const step = planKeyMigration(material);
    const action = applyMigrationStep(step, material, Boolean(desktop.saveKey));
    if (action.pause) {
      setKeyConflict(action.pause);
      return;
    }
    if (action.writeSecret) {
      const ok = await commitStoreWrite(action.writeSecret);
      if (!ok) pushActivity('error', '密钥还在网页里', '安全存储没有读回同一份密钥，网页副本保留。');
      return;
    }
    if (action.dropWeb) dropWebKey(action.use);
  }

  function chooseKeyConflict(choice: KeyConflictChoice) {
    if (!keyConflict) return;
    const material = { stored: keyConflict.stored, web: keyConflict.web };
    const step = planConflictChoice(choice, material);
    const action = applyMigrationStep(step, material, Boolean(desktopBridge()?.saveKey));
    if (action.dropWeb) {
      dropWebKey(keyConflict.stored);
      setKeyConflict(null);
      return;
    }
    if (!action.writeSecret) return;
    void (async () => {
      const ok = await commitStoreWrite(action.writeSecret as string);
      if (!ok) {
        pushActivity('error', '没有改用旧网页密钥', '安全存储没有读回，两份都还在。解决前只用安全存储里的密钥。');
        return;
      }
      setKeyConflict(null);
    })();
  }

  function retryConnection() {
    const gate = beginRetry(retryingRef.current);
    if (!gate.start) return;
    const decision = decideRetry(sentFramesRef.current);
    if (decision.replayChat) return;
    retryingRef.current = true;
    userDisconnectedRef.current = false;
    setFailureHint('');
    connect();
    retryingRef.current = false;
  }

  async function probeBridgeAuth(): Promise<number | undefined> {
    try {
      const response = await fetch('http://127.0.0.1:19091/api/v1/sessions');
      return response.status;
    } catch {
      return undefined;
    }
  }

  function disconnect(log = true) {
    if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
    window.clearInterval(heartbeatTimerRef.current);
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    socketSessionRef.current = '';
    cancelStreamFlush();
    setConnected(false);
    setSocketState('idle');
    assistantDraftRef.current = '';
    assistantBubbleRef.current = null;
    if (log) {
      userDisconnectedRef.current = true;
      pushActivity('socket', '已断开', session);
    }
  }

  function reconnect(sessionID: string) {
    const target = sessionID.trim() || DEFAULT_SESSION;
    if (wsRef.current) wsRef.current.close();
    wsRef.current = null;
    socketSessionRef.current = '';
    connect(target);
  }

  function stopRun() {
    const target = socketSessionRef.current || session.trim() || DEFAULT_SESSION;
    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        type: 'cancel',
        session_id: target,
        data: { session_id: target },
      }));
      pushActivity('socket', '已请求停止', `已让服务停掉 ${target} 上这一轮。`);
      pushFeed('cancel requested');
      setLiveSummary('');
      setProcessNotice('已取消');
      return;
    }
    disconnect(false);
    pushActivity('socket', '已在本地停止', '没有可取消的连接，已关掉本地这一侧。');
    pushFeed('stopped');
  }

  /**
   * Live frames carry no token usage; the runtime stores it on the final
   * assistant message. Read the tail of the history once the turn ends and
   * copy usage and time onto the bubble, as Android's history reload does.
   */
  async function attachTurnUsage(bubbleId: string) {
    const target = socketSessionRef.current || session.trim();
    if (!target || lhDisabled) return;
    try {
      const response = await fetchRuntime(`/v1/sessions/${encodeURIComponent(target)}?limit=6`);
      if (!response.ok) return;
      const history = (await response.json()) as SessionHistory;
      const last = [...(history.messages || [])].reverse().find((item) => item.role === 'assistant' && String(item.content || '').trim());
      if (!last || (!last.usage && !last.created_at)) return;
      setMessages((prev) => prev.map((item) => (
        item.id === bubbleId ? { ...item, usage: last.usage || item.usage, createdAt: last.created_at || item.createdAt } : item
      )));
    } catch {
      /* usage is decoration; the reply is already shown */
    }
  }

  function ensureAssistantBubble() {
    if (assistantBubbleRef.current) return assistantBubbleRef.current;
    const id = pushBubble('assistant', 'LuckyAgent', '', 'streaming');
    assistantBubbleRef.current = id;
    const pending = pendingOpenUiRef.current;
    if (pending) {
      pendingOpenUiRef.current = null;
      setBubbleTree(id, pending);
    }
    return id;
  }

  function setBubbleTree(id: string, tree: OpenUiTreeData) {
    openUiHostRef.current.set(tree.treeId, id);
    setMessages((prev) => prev.map((item) => (item.id === id ? { ...item, openUi: tree } : item)));
  }

  /**
   * A tree belongs to the answer being streamed, not to a card of its own.
   * Before that answer exists it waits; a later frame for a tree already on
   * screen replaces it where it hangs.
   */
  function attachOpenUi(tree: OpenUiTreeData) {
    const host = assistantBubbleRef.current || openUiHostRef.current.get(tree.treeId);
    if (host) setBubbleTree(host, tree);
    else pendingOpenUiRef.current = tree;
  }

  function sendOpenUiFrame(action: OpenUiAction): boolean {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN || lhDisabled) return false;
    const target = socketSessionRef.current || session.trim() || DEFAULT_SESSION;
    socket.send(uiActionFrame(target, createChatRequestId(), action));
    return true;
  }

  function sendOpenUiAction(treeId: string, widgetId: string, label: string): boolean {
    if (!treeId || !widgetId) return false;
    const previous = openUiSelection[treeId];
    setOpenUiSelection((prev) => ({ ...prev, [treeId]: widgetId }));
    const sent = sendOpenUiFrame({ tree_id: treeId, widget_id: widgetId, values: label ? { label } : {} });
    if (!sent) {
      setOpenUiSelection((prev) => {
        const next = { ...prev };
        if (previous === undefined) delete next[treeId];
        else next[treeId] = previous;
        return next;
      });
      pushActivity('error', '选项没有发出', '无法发送选项，请检查连接。');
      return false;
    }
    pendingOpenUiRef.current = null;
    pushActivity('socket', '已选择', label || widgetId);
    return true;
  }

  function sendOpenUiChartApply(action: OpenUiAction): boolean {
    if (!action.tree_id || !action.widget_id) return false;
    if (!sendOpenUiFrame(action)) {
      pushActivity('error', '图表参数没有发出', '无法发给模型，请检查连接。');
      return false;
    }
    chartApplyRef.current = action.action_id ? { actionId: action.action_id, widgetId: action.widget_id } : null;
    pendingOpenUiRef.current = null;
    pushActivity('socket', '已应用图表参数', action.widget_id);
    return true;
  }

  // Chunks arrive far faster than the screen refreshes. Accumulate into the
  // draft ref and commit at most once per frame, so a burst of tokens costs one
  // render instead of one per token.
  function scheduleStreamFlush() {
    if (streamFrameRef.current !== null) return;
    streamFrameRef.current = window.requestAnimationFrame(() => {
      streamFrameRef.current = null;
      const id = assistantBubbleRef.current;
      if (id) updateBubble(id, assistantDraftRef.current, 'streaming');
    });
  }

  function cancelStreamFlush() {
    if (streamFrameRef.current === null) return;
    window.cancelAnimationFrame(streamFrameRef.current);
    streamFrameRef.current = null;
  }

  function handleWsMessage(msg: WsPayload) {
    const payload = (msg.data || {}) as Record<string, unknown>;
    switch (msg.type) {
      case 'ui_delta': {
        if (msg.session_id && socketSessionRef.current && msg.session_id !== socketSessionRef.current) break;
        const tree = asOpenUiTree(payload);
        if (!tree || !tree.nodes.length) break;
        attachOpenUi(tree);
        break;
      }
      case 'status': {
        const state = String(payload.state || 'status');
        const message = String(payload.message || '');
        // "connected" (hub greeting or reconnect ack) says nothing about a run; keep the current state.
        if (state !== 'connected') setSocketState(state === 'idle' ? 'connected' : state === 'error' ? 'error' : 'running');
        pushFeed(message ? `${state}: ${message}` : state);
        if (message || state === 'error') pushActivity(state === 'error' ? 'error' : 'status', state, message || '状态变了');
        break;
      }
      case 'reasoning': {
        const roundNum = Number(payload.round) || undefined;
        if (payload.stage === 'content') {
          const content = String(payload.content || '').trim();
          if (!content || !roundNum) break;
          pushActivity('reasoning', `Reasoning round ${roundNum}`, content);
          upsertReasoningStep(roundNum, content);
          break;
        }
        const summary = String(payload.summary || '').trim();
        if (!summary) break;
        const round = payload.round ? ` round ${payload.round}` : '';
        pushActivity('reasoning', `Reasoning${round}`, summary);
        // The assistant bubble is created up-front when a message is sent, so
        // steps must be spliced in before it to stay in causal order.
        setLiveSummary(summary);
        setProcessNotice('');
        insertStep({
          id: makeId('reasoning'),
          role: 'reasoning',
          title: `Thought${round}`,
          body: summary,
          meta: nowLabel(),
          round: roundNum,
          reasoningHasContent: true,
        });
        break;
      }
      case 'tool_call': {
        const name = String(payload.name || 'tool');
        // The tree reaches the page as `ui_delta`; the raw call is not a step.
        if (name === 'present_ui') break;
        const stepId = String(payload.step_id || '');
        // `display` is the compact one-line label the drawer uses and it is
        // capped server-side; the step card wants the untruncated payload.
        const args = String(
          payload.args || (payload.params ? JSON.stringify(payload.params, null, 2) : '') || payload.display || '',
        );
        pushActivity('tool', `Calling ${name}`, preview(payload.display || payload.args || payload.params), String(payload.phase || 'start'));
        upsertToolStep(stepId, name, (prev) => ({
          name,
          args: args || prev?.args,
          output: prev?.output,
          success: prev?.success,
          round: typeof payload.round === 'number' ? payload.round : prev?.round,
          done: prev?.done ?? false,
        }));
        break;
      }
      case 'tool_result': {
        const name = String(payload.name || 'tool');
        if (name === '__memory_trace') {
          try {
            const trace = JSON.parse(String(payload.output || '')) as SearchTrace;
            setMemoryTraces((prev) => [{ ...trace, _receivedAt: Date.now() }, ...prev].slice(0, 20));
            pushActivity('tool', '记忆检索', trace.query, `${trace.results?.length ?? 0} 条`);
          } catch {
            // Malformed trace payload: drop it silently, the underlying tool
            // result was already reported through its own tool_result event.
          }
          break;
        }
        if (name === 'present_ui') break;
        const stepId = String(payload.step_id || '');
        // Same here: `output` carries the whole result, `display` is truncated
        // to ~160 characters for compact surfaces.
        const output = String(payload.output || payload.display || '');
        appendAssistantAttachments(bubbleAttachments(payload.attachments));
        pushActivity(payload.success === false ? 'error' : 'tool', `Result ${name}`, preview(payload.display || payload.output), 'done');
        upsertToolStep(stepId, name, (prev) => ({
          name,
          args: prev?.args,
          output,
          success: payload.success !== false,
          round: typeof payload.round === 'number' ? payload.round : prev?.round,
          done: true,
        }));
        break;
      }
      case 'stream_chunk': {
        const chunk = String(payload.content || '');
        if (!chunk) break;
        assistantDraftRef.current += chunk;
        ensureAssistantBubble();
        scheduleStreamFlush();
        break;
      }
      case 'stream_end': {
        cancelStreamFlush();
        setLiveSummary('');
        const finalText = String(payload.full_response || assistantDraftRef.current || '').trim() || 'Done.';
        const finalId = ensureAssistantBubble();
        updateBubble(finalId, finalText, 'done', bubbleAttachments(payload.attachments));
        chartApplyRef.current = null;
        void attachTurnUsage(finalId);
        assistantDraftRef.current = '';
        assistantBubbleRef.current = null;
        setSocketState('connected');
        pushFeed('done');
        void loadSessions('');
        void refreshContext();
        break;
      }
      case 'approval': {
        const id = String(payload.id || payload.approval_id || '');
        const title = String(payload.title || payload.message || '需要你确认');
        if (id) setPendingApproval({ id, title });
        pushActivity('status', '等待批准', title);
        break;
      }
      case 'error': {
        cancelStreamFlush();
        setLiveSummary('');
        setProcessNotice('请求失败');
        const message = String(payload.message || 'unknown error');
        const code = String(payload.code || '');
        const apply = chartApplyRef.current;
        const requestId = String(payload.request_id || msg.parent_id || '') || undefined;
        if (apply && chartApplyErrorFor(requestId, apply.actionId, message)) {
          setOpenUiChartError((prev) => ({ widgetId: apply.widgetId, message, seq: (prev?.seq || 0) + 1 }));
          chartApplyRef.current = null;
        }
        const classified = classifyFailure({ errorCode: code });
        setFailureHint(classified.promptApiKey ? `${classified.class}：请修改客户端 API key` : classified.class);
        pushBubble('error', classified.class, message);
        pushActivity('error', classified.class, message);
        assistantDraftRef.current = '';
        assistantBubbleRef.current = null;
        setSocketState('error');
        break;
      }
      case 'pong':
        // Heartbeat answer; lastInboundAt already moved. Kept out of the feed every 15s.
        break;
      default:
        pushActivity('status', msg.type, preview(payload));
        break;
    }
  }

  function quoteBubble(id: string, role: string, body: string) {
    const quote = quoteFromBubble(id, role, body);
    if (!quote) return;
    setPendingQuote(quote);
  }

  function sendLucky(command: string) {
    const draft = composerAfterLuckyCommand(composer);
    setComposer(draft);
    void runCommand(command);
    if (command === '/lucky on') setLuckyActive(true);
    if (command === '/lucky off' || command === '/lucky cancel') setLuckyActive(false);
  }

  async function refreshContext(id = session) {
    const target = id.trim();
    if (!target || lhDisabled) return;
    setContextLoading(true);
    try {
      setContextInspect(await inspectContext(fetchRuntime, target));
      setContextError('');
    } catch (error) {
      setContextError(String(error));
    } finally {
      setContextLoading(false);
    }
  }

  // Android AppViewModel.compactSession: progress bubble, result line, reload history and context.
  async function runCompact() {
    const target = session.trim();
    if (!target || compacting || lhDisabled) return;
    setCompacting(true);
    const title = chatTitle;
    const bubble = pushBubble('system', '压缩', `正在压缩「${title}」`);
    try {
      const result = await compactSession(fetchRuntime, target);
      // Reloading history replaces the progress bubble, so the result line goes in after it.
      await loadSessionHistory(target);
      pushBubble('system', '压缩', compactResultLine(title, result));
      void refreshContext(target);
    } catch (error) {
      updateBubble(bubble, `压缩失败：${String(error)}`, 'failed');
    } finally {
      setCompacting(false);
    }
  }

  // Android 扩写: POST /v1/chat/complete with intent=expand replaces the draft.
  async function expandComposer() {
    if (!composer.trim() || expanding || lhDisabled) return;
    setExpanding(true);
    try {
      setComposer(await expandDraft(fetchRuntime, composer));
      composerRef.current?.focus();
    } catch (error) {
      pushActivity('error', '扩写失败', String(error));
    } finally {
      setExpanding(false);
    }
  }

  // Socket first when this approval came over it, REST otherwise; drop the card right away like Android.
  async function decideApproval(approval: PendingApproval, decision: string) {
    setResolvingApproval(approval.id);
    setRestApprovals((prev) => prev.filter((item) => item.id !== approval.id));
    const socket = wsRef.current;
    if (
      pendingApproval?.id === approval.id &&
      (decision === 'approve' || decision === 'reject') &&
      socket?.readyState === WebSocket.OPEN
    ) {
      sendApproval(decision);
      setResolvingApproval('');
      return;
    }
    try {
      await resolveApproval(fetchRuntime, approval, decision);
      if (pendingApproval?.id === approval.id) setPendingApproval(null);
      pushActivity('status', '已处理批准', `${approval.summary || approval.method || approval.id} → ${decision}`);
    } catch (error) {
      pushActivity('error', '批准没有发出', String(error));
    } finally {
      setResolvingApproval('');
    }
  }

  function sendApproval(decision: 'approve' | 'reject') {
    const frame = approvalFrame(pendingApproval?.id || '', decision);
    const socket = wsRef.current;
    if (!frame || !socket || socket.readyState !== WebSocket.OPEN || lhDisabled) {
      pushActivity('error', '批准没有发出', '连接已断开，或这一条没有编号。');
      return;
    }
    socket.send(JSON.stringify(frame));
    pushActivity('socket', decision === 'approve' ? '已批准' : '已拒绝', frame.approval_id);
    setPendingApproval(null);
  }

  function askRestart() {
    setRestartOpen(true);
  }

  async function confirmRestart() {
    const right = (desktopBridge()?.restartRight || 'none') as RestartRight;
    const decision = restartRequest(true, right);
    if (!decision.send) {
      pushActivity('status', '没有重启', '这个窗口没有停止权。请你自己重启服务。');
      setRestartOpen(false);
      return;
    }
    const restart = desktopBridge()?.restartOwned;
    const ok = restart ? await restart() : false;
    pushActivity(ok ? 'status' : 'error', ok ? '已重启本次拉起的服务' : '重启没有完成', ok ? '页面会重新连接。' : '服务还是刚才那一份。');
    setRestartOpen(false);
    if (ok) connect();
  }

  function sendMessage() {
    const text = composer.trim();
    if (!text && attachments.length === 0 && !pendingQuote) return;
    // Slash commands run against the runtime and never reach the model, so they
    // work whether or not the chat socket is connected.
    if (text.startsWith('/') && attachments.length === 0) {
      void runCommand(text);
      return;
    }
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN || lhDisabled) {
      pushActivity('error', '已断开', '未发送的文字还在输入框。点重试只重新连接，不会重发上一句。');
      return;
    }
    if (attachments.some((item) => item.status === 'uploading')) {
      pushActivity('status', '正在上传', '等附件传完再发送。');
      return;
    }

    const ready: RuntimeAttachment[] = attachments
      .map((item) => item.uploaded)
      .filter((item): item is RuntimeAttachment => Boolean(item));
    const dropped = attachments.length - ready.length;
    if (dropped > 0) {
      pushActivity('error', '附件已跳过', `${dropped} 个文件没传上，没有发出去。`);
    }

    // Thumbnails keep the local blob URL; the runtime gets the descriptors.
    const preview = attachments.length > 0 ? attachments.map(({ type, name, url }) => ({ type, name, url })) : undefined;
    pushBubble('user', '你', text || '[附件]', undefined, preview);

    setComposer('');
    setAttachments([]);
    setLiveSummary('');
    setProcessNotice('');
    assistantDraftRef.current = '';
    pendingOpenUiRef.current = null;
    assistantBubbleRef.current = pushBubble('assistant', 'LuckyAgent', '', 'streaming');
    setSocketState('running');
    pushFeed('sent');
    const outbound = buildOutboundMessage(text, pendingQuote);
    const frame = JSON.stringify(buildChatOutboundFrame(
      outbound,
      createChatRequestId(),
      ready.length > 0 ? ready : undefined,
    ));
    setPendingQuote(null);
    sentFramesRef.current = [...sentFramesRef.current, frame];
    wsRef.current.send(frame);
  }

  // Enter sends, Shift+Enter inserts a newline — the same shortcut the Claude web chat uses.
  function handleComposerKey(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (commandMatches.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setCommandIndex((prev) => (prev + 1) % commandMatches.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setCommandIndex((prev) => (prev - 1 + commandMatches.length) % commandMatches.length);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing)) {
        event.preventDefault();
        applyCommand(commandMatches[Math.min(commandIndex, commandMatches.length - 1)]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setCommands((prev) => prev);
        setComposer((prev) => prev);
        commandDismissedRef.current = true;
        return;
      }
    }
    if (event.key !== 'Enter') return;
    if (event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    sendMessage();
  }

  function applyCommand(spec: CommandSpec) {
    // Commands that take an argument keep the caret going; the rest are ready
    // to send immediately.
    const needsArgs = /<|\[/.test(spec.usage.replace(`/${spec.name}`, ''));
    setComposer(`/${spec.name}${needsArgs ? ' ' : ''}`);
    setCommandIndex(0);
    commandDismissedRef.current = !needsArgs ? false : false;
    composerRef.current?.focus();
  }

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('lh-gui-theme', theme);
    } catch {
      /* localStorage unavailable */
    }
  }, [theme]);

  useEffect(() => {
    const desktop = desktopBridge();
    if (desktop?.apiBase && !apiBaseTouchedRef.current) {
      const preferred = normalizeApiBase(desktop.apiBase) || desktop.apiBase;
      if (preferred && preferred !== apiBase) setApiBase(preferred);
    }
    const onDesktopReady = () => {
      void migrateDesktopKey();
    };
    window.addEventListener('lucky-desktop-ready', onDesktopReady);
    void migrateDesktopKey();

    void loadDashboard();
    void loadSessions('');
    void loadCommands();

    let cancelled = false;
    const startedAt = Date.now();
    const budgetMs = desktop?.isElectron ? 25000 : 10000;

    const tick = async () => {
      if (cancelled || userDisconnectedRef.current) return;
      const socket = wsRef.current;
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const healthy = await probeApiHealth(effectiveBase);
      if (cancelled || userDisconnectedRef.current) return;
      if (healthy) {
        connect(session);
        return;
      }
      if (Date.now() - startedAt >= budgetMs) {
        if (desktop?.isElectron) {
          pushActivity(
            'status',
            '服务还没就绪',
            `桌面试过在 ${effectiveBase} 启动本机服务，现在还没健康。准备好后再点连接。`,
          );
        }
        return;
      }
      window.setTimeout(() => {
        void tick();
      }, 400);
    };
    void tick();

    return () => {
      cancelled = true;
      window.removeEventListener('lucky-desktop-ready', onDesktopReady);
      if (wsRef.current) wsRef.current.close();
      if (streamFrameRef.current !== null) window.cancelAnimationFrame(streamFrameRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const node = streamRef.current;
    if (!node) return;

    // A page of older messages was just prepended: restore the previous
    // distance to the bottom instead of jumping anywhere.
    if (keepScrollRef.current !== null) {
      node.scrollTop = node.scrollHeight - keepScrollRef.current;
      keepScrollRef.current = null;
      return;
    }

    if (!autoScroll) return;
    // Smooth scrolling can't keep up with streamed chunks, and queuing an
    // animation per frame is what makes a long reply feel sluggish.
    node.scrollTo({ top: node.scrollHeight, behavior: busy ? 'auto' : 'smooth' });
  }, [messages, autoScroll, busy]);

  // Grow the composer with its content instead of scrolling a fixed box.
  useEffect(() => {
    const node = composerRef.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, COMPOSER_MAX_HEIGHT)}px`;
  }, [composer, attachments.length]);

  const stats: Array<[string, string]> = [
    ['运行', status.running ? '运行中' : '未知'],
    ['提供方', data.provider || status.provider || '无'],
    ['模型', data.model || status.model || '无'],
    ['会话', String(data.sessions_total ?? status.sessions_total ?? sessions.length)],
    ['记忆', String(data.memory_total ?? status.memory_total ?? 0)],
    ['工具', String(data.tools_total ?? data.tools_enabled ?? status.tools_builtin_total ?? 0)],
    ['服务地址', effectiveBase],
    ['连接', socketSessionRef.current ? `${socketState} · ${socketSessionRef.current}` : socketState],
  ];

  const connectionLabel = connected
    ? busy ? `处理中 · ${socketSessionRef.current || session}` : `已连接 · ${socketSessionRef.current || session}`
    : socketState === 'connecting' ? '连接中' : staleSnapshot ? '已断开' : socketState === 'error' ? (failureHint || '出错') : '离线';
  const connectionTone = connected ? 'ok' : socketState === 'error' ? 'err' : 'idle';
  const chatTimeline = useMemo(() => buildChatTimeline(messages), [messages]);
  // Follow the live item so a running turn keeps updating in the side pane.
  const thinkingItem = thinkingOpen ? chatTimeline.find((item) => item.id === thinkingOpen.id) ?? thinkingOpen : null;
  const latestProcessId = [...chatTimeline].reverse().find((item) => item.kind === 'process')?.id;
  const sessionGroupList = useMemo(() => sessionGroups(sessions), [sessions]);
  const activeGroupKey = sessionGroupList.find((group) => group.sessions.some((item) => item.id === session))?.key;
  useEffect(() => {
    if (!activeGroupKey) return;
    setOpenSessionGroups((prev) => (prev.has(activeGroupKey) ? prev : new Set(prev).add(activeGroupKey)));
  }, [activeGroupKey]);
  const dayMarks = useMemo(
    () => dayStarts(chatTimeline.flatMap((item) => (item.kind === 'message' ? [{ id: item.id, createdAt: item.message.createdAt }] : []))),
    [chatTimeline],
  );
  const withDay = (id: string, node: ReactNode) => {
    const day = dayMarks.get(id);
    if (!day) return node;
    return (
      <Fragment key={id}>
        <div className="day-divider" role="separator"><span>{dayLabel(day)}</span></div>
        {node}
      </Fragment>
    );
  };

  const composerBox = (
    <div className="composer">
      {commandMatches.length > 0 ? (
        <div className="command-palette" role="listbox" aria-label="Commands">
          {commandMatches.map((spec, index) => (
            <button
              type="button"
              role="option"
              aria-selected={index === Math.min(commandIndex, commandMatches.length - 1)}
              className={`command-option ${index === Math.min(commandIndex, commandMatches.length - 1) ? 'active' : ''}`}
              key={spec.name}
              onMouseEnter={() => setCommandIndex(index)}
              onClick={() => applyCommand(spec)}
            >
              <span className="command-usage">{spec.usage}</span>
              <span className="command-desc">{spec.description}</span>
            </button>
          ))}
        </div>
      ) : null}
      {pendingQuote ? (
        <div className="composer-notice" role="status">
          <span>引用 {pendingQuote.role}：{pendingQuote.content.slice(0, 72)}</span>
          <button className="text-button" type="button" onClick={() => setPendingQuote(null)}>取消引用</button>
        </div>
      ) : null}
      {showsLuckyComposer(connected) && luckyActive ? (
        <div className="composer-actions lucky-row" role="group" aria-label="正在收集">
          <span className="lucky-label">正在收集</span>
          {luckyComposerActions(true).map((item) => (
            <button className="text-button" type="button" key={item.command} onClick={() => sendLucky(item.command)}>{item.label}</button>
          ))}
        </div>
      ) : null}
      {pendingApproval ? (
        <div className="composer-notice" role="status">
          <span>等待批准：{pendingApproval.title}</span>
          <button className="ghost" type="button" onClick={() => sendApproval('approve')}>批准</button>
          <button className="ghost" type="button" onClick={() => sendApproval('reject')}>拒绝</button>
        </div>
      ) : null}
      {restApprovals
        .filter((item) => item.id !== pendingApproval?.id)
        .map((item) => {
          const options = item.options?.length
            ? item.options
            : [{ id: 'approve', label: '批准' }, { id: 'reject', label: '拒绝' }];
          return (
            <div className="approval-card" role="group" aria-label="等待批准" key={`${item.provider}:${item.id}`}>
              <div className="approval-card-text">
                <strong>{item.summary || item.method || '需要你确认'}</strong>
                {item.reason ? <span className="muted">{item.reason}</span> : null}
                <span className="approval-card-meta">{[item.provider, item.method].filter(Boolean).join(' · ')}</span>
              </div>
              <div className="approval-card-actions">
                {options.map((option) => (
                  <button
                    className={option.kind === 'reject' || option.id === 'reject' ? 'ghost' : 'primary'}
                    type="button"
                    key={option.id}
                    disabled={resolvingApproval === item.id}
                    onClick={() => void decideApproval(item, option.id)}
                  >
                    {option.label || option.id}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      {attachments.length > 0 && (
        <div className="attachments-preview">
          {attachments.map((item, index) => (
            <div className={`attachment-item ${item.status}`} key={item.id}>
              {item.type === 'image' ? <img src={item.url} alt={item.name} /> : <div className="file-icon"><IconFile /></div>}
              <span className="attachment-name">{item.name}</span>
              <span className="attachment-status" title={item.error || ''}>
                {item.status === 'uploading' ? 'uploading…' : item.status === 'failed' ? 'failed' : ''}
              </span>
              <button type="button" className="remove-attachment" onClick={() => removeAttachment(index)} title="Remove">
                <IconClose />
              </button>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={composerRef}
        value={composer}
        onChange={(event) => {
          commandDismissedRef.current = false;
          setCommandIndex(0);
          setComposer(event.target.value);
        }}
        onKeyDown={handleComposerKey}
        placeholder={connected ? `问 ${persona || 'LuckyAgent'}` : '先连上电脑上的服务'}
        rows={1}
        spellCheck={false}
      />
      <div className="composer-row">
        <div className="composer-actions">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={FILE_ACCEPT}
            style={{ display: 'none' }}
            onChange={handleFileSelect}
          />
          <div className="plus-menu-anchor">
            <button
              className={`icon-button plus-button ${plusOpen ? 'is-open' : ''}`}
              type="button"
              title={plusOpen ? '收起' : '更多'}
              aria-expanded={plusOpen}
              aria-haspopup="menu"
              onClick={() => setPlusOpen((open) => !open)}
            >
              <IconPlus />
            </button>
            {plusOpen ? (
              <>
                <div className="plus-menu-scrim" onClick={() => setPlusOpen(false)} />
                <div className="plus-menu" role="menu" onKeyDown={(event) => event.key === 'Escape' && setPlusOpen(false)}>
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setPlusOpen(false);
                      fileInputRef.current?.click();
                    }}
                  >
                    <IconClip />
                    <span>文件和图片</span>
                  </button>
                  {connected ? (
                    <button
                      role="menuitem"
                      type="button"
                      disabled={!composer.trim() || expanding || lhDisabled}
                      title={composer.trim() ? '让模型把草稿扩写完整' : '先写点草稿'}
                      onClick={() => {
                        setPlusOpen(false);
                        void expandComposer();
                      }}
                    >
                      <IconSpark />
                      <span>{expanding ? '正在扩写…' : '扩写'}</span>
                    </button>
                  ) : null}
                  {showsLuckyComposer(connected) && !luckyActive ? (
                    <button
                      role="menuitem"
                      type="button"
                      onClick={() => {
                        setPlusOpen(false);
                        sendLucky('/lucky on');
                      }}
                    >
                      <IconCollect />
                      <span>开始收集</span>
                    </button>
                  ) : null}
                  {connected ? (
                    <button
                      role="menuitem"
                      type="button"
                      disabled={lhDisabled}
                      onClick={() => {
                        const next = nextThinkingEffort(thinkingEffort);
                        const request = modelEffortRequest(next);
                        if (!request || lhDisabled) return;
                        setThinkingEffort(next);
                        void fetchRuntime(request.path, {
                          method: 'PUT',
                          headers: { 'Content-Type': 'application/json' },
                          body: request.body,
                        }).catch((error) => pushActivity('error', '思维强度没有保存', String(error)));
                      }}
                    >
                      <IconBrain />
                      <span>思维强度</span>
                      <em>{thinkingEffort}</em>
                    </button>
                  ) : null}
                  <label className="plus-menu-toggle" role="menuitemcheckbox" aria-checked={autoScroll}>
                    <IconArrowDown />
                    <span>自动滚动</span>
                    <input type="checkbox" checked={autoScroll} onChange={(event) => setAutoScroll(event.target.checked)} />
                  </label>
                </div>
              </>
            ) : null}
          </div>
        </div>
        <div className="composer-trailing">
          {connected ? (
            <ContextUsageButton
              inspect={contextInspect}
              loading={contextLoading}
              error={contextError}
              onClick={() => {
                if (contextOpen && !thinkingOpen) {
                  setContextOpen(false);
                  return;
                }
                setThinkingOpen(null);
                setBrowserOpen(false);
                setEditorOpen(false);
                setContextOpen(true);
                void refreshContext();
              }}
            />
          ) : null}
          <button
            className="composer-model"
            type="button"
            title="选择功能模型"
            disabled={!connected || lhDisabled}
            onClick={() => setModelSwitchOpen(true)}
          >
            {modelLabel || data.model || status.model || '服务默认模型'}
          </button>
          {busy ? (
            <button className="send-button stop" type="button" onClick={stopRun} title="停止这一轮">
              <IconStop />
            </button>
          ) : (
            <button
              className="send-button"
              type="button"
              onClick={connected ? sendMessage : () => connect()}
              disabled={connected && (uploading || (!composer.trim() && attachments.length === 0 && !pendingQuote))}
              title={connected ? (uploading ? '等附件传完' : '发送') : '连接'}
            >
              {connected ? <IconArrowUp /> : <IconPlug />}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const layout = shellLayout(windowWidth);
  const sessionsFixed = view === 'chat' && layout.sessionPane && sessionPaneExpanded;
  const sessionsOverlay = view === 'chat' && !sessionsFixed && compactPage === 'sessions';
  const navOverlay = !layout.rail && compactPage === 'nav';
  const chatBadge = connected ? '' : socketState === 'connecting' ? 'warn' : 'err';
  const goTo = (next: WorkspaceView) => {
    setView(next);
    setCompactPage(null);
  };
  const navButton = (item: { view: WorkspaceView | null; label: string; icon: ReactNode; badge?: string; disabledTitle?: string }) => (
    <button
      key={item.label}
      className={`nav-item ${item.view && view === item.view ? 'active' : ''}`}
      type="button"
      title={item.disabledTitle || item.label}
      aria-current={item.view && view === item.view ? 'page' : undefined}
      disabled={!item.view}
      onClick={() => item.view && goTo(item.view)}
    >
      <span className="nav-icon">
        {item.icon}
        {item.badge ? <i className={`nav-badge ${item.badge}`} aria-label={item.badge === 'warn' ? '连接中' : '未连接'} /> : null}
      </span>
      <span className="nav-label">{item.label}</span>
    </button>
  );

  return (
    <div
      className={[
        'app',
        layout.rail ? 'wide' : 'compact',
        sessionsFixed ? 'sessions-fixed' : '',
        sessionsOverlay ? 'sessions-overlay' : '',
        navOverlay ? 'nav-open' : '',
        appearance.background ? 'has-wallpaper' : '',
      ].filter(Boolean).join(' ')}
      style={
        appearance.background
          ? ({
              '--wallpaper': `url(${appearance.background})`,
              '--wallpaper-dim': `${appearance.dim}%`,
              '--op-composer': `${appearance.opacity.composer}%`,
              '--op-bubble': `${appearance.opacity.bubble}%`,
              '--op-chrome': `${appearance.opacity.chrome}%`,
              '--op-card': `${appearance.opacity.card}%`,
              '--op-drawer': `${appearance.opacity.drawer}%`,
            } as CSSProperties)
          : undefined
      }
    >
      <aside className="sidebar" aria-label="导航" aria-hidden={!layout.rail && !navOverlay}>
        <div className="sidebar-head">
          <div className="brand">
            <BrandMark avatar={appearance.avatar} className="brand-mark" />
            <span className="brand-text">
              <span className="brand-name">LuckyAgent</span>
              <span className="brand-sub">本地客户端</span>
            </span>
          </div>
          {!layout.rail ? (
            <button className="icon-button" type="button" title="关闭导航" onClick={() => setCompactPage(null)}>
              <IconClose />
            </button>
          ) : null}
        </div>

        {!layout.rail ? (
          <button className={`nav-status ${connectionTone}`} type="button" onClick={() => setConnectionOpen(true)}>
            <span className="status-dot" />
            <span className="nav-status-text">
              <strong>{connectionLabel}</strong>
              <small>{effectiveBase}</small>
            </span>
          </button>
        ) : null}

        <nav className="nav">
          {navButton({ view: 'chat', label: '聊天', icon: <IconChat />, badge: chatBadge })}
          <div className="nav-group">这台电脑</div>
          {navButton({ view: 'cron', label: '定时', icon: <IconClock /> })}
          {navButton({ view: 'gateways', label: '渠道', icon: <IconPlug /> })}
          {navButton({ view: 'plugins', label: '插件', icon: <IconPuzzle /> })}
          {navButton({ view: 'skills', label: '技能', icon: <IconSkill /> })}
          {navButton({ view: 'runtime-config', label: '服务器配置', icon: <IconGear /> })}
          <div className="nav-group">更多</div>
          {navButton({ view: 'tasks', label: '任务', icon: <IconList /> })}
          {navButton({ view: 'background', label: '多 agent 画布', icon: <IconLayers /> })}
          {navButton({ view: 'trajectory', label: '本轮轨迹', icon: <IconRoute /> })}
          {navButton({ view: 'memory', label: '记忆', icon: <IconGraph /> })}
        </nav>

        <div className="sidebar-foot">
          {navButton({ view: 'settings', label: '基础设置', icon: <IconGear /> })}
          <div className="sidebar-tools">
            {!connected && socketState !== 'connecting' ? (
              <button className="ghost" type="button" onClick={retryConnection}>重试</button>
            ) : null}
            {layout.rail ? (
              <button className="icon-button" type="button" title="重启服务" onClick={askRestart}>
                <IconRefresh />
              </button>
            ) : (
              <button className="ghost" type="button" onClick={askRestart}>重启服务</button>
            )}
            <button
              className="icon-button"
              type="button"
              title={theme === 'dark' ? '浅色' : '深色'}
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <IconSun /> : <IconMoon />}
            </button>
          </div>
        </div>
      </aside>

      <aside className="session-pane" aria-label="会话" aria-hidden={!sessionsFixed && !sessionsOverlay}>
        <div className="sidebar-head">
          <span className="brand-name">会话</span>
          <span className="pane-head-actions">
          <button
            className="icon-button"
            type="button"
            title="新建会话"
            onClick={() => {
              setCompactPage(null);
              setSessionDialog({ mode: 'create', group: '' });
            }}
          >
            <IconPlus />
          </button>
          {sessionsFixed ? (
            <button className="icon-button" type="button" title="收起会话" onClick={() => setSessionPaneExpanded(false)}>
              <IconPanel />
            </button>
          ) : (
            <button className="icon-button" type="button" title="回到聊天" onClick={() => setCompactPage(null)}>
              <IconClose />
            </button>
          )}
          </span>
        </div>
        <div className="sidebar-search">
          <IconSearch />
          <input
            value={sessionQuery}
            onChange={(event) => setSessionQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void loadSessions();
            }}
            placeholder="搜索会话"
            spellCheck={false}
          />
        </div>

        <div className="sidebar-label">
          <span>分类</span>
          <button className="text-button" type="button" onClick={() => void loadSessions()}>
            {sessionsLoading ? '同步中' : '同步'}
          </button>
        </div>

        <div
          className="chat-list"
          ref={chatListRef}
        >
          {sessionsError ? <div className="empty-line error-text">{sessionsError}</div> : null}
          {!sessionsLoading && !sessions.length ? <div className="empty-line">还没有会话</div> : null}
          {sessionGroupList.map((group) => {
            const open = sessionQuery.trim() !== '' || openSessionGroups.has(group.key);
            const limit = sessionGroupLimits[group.key] ?? SESSION_GROUP_PAGE;
            const shown = open ? group.sessions.slice(0, limit) : [];
            return (
              <section className="session-group" key={group.key}>
                <button
                  className="session-group-head"
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpenSessionGroups((prev) => {
                    const next = new Set(prev);
                    if (next.has(group.key)) next.delete(group.key);
                    else next.add(group.key);
                    return next;
                  })}
                >
                  <span className="session-group-chevron" aria-hidden="true">›</span>
                  <span className="session-group-name">{group.name}</span>
                  <span className="session-group-count">{group.sessions.length}</span>
                </button>
                {shown.map((item) => (
            <div className={`chat-item ${item.id === session ? 'active' : ''} ${item.pinned ? 'pinned' : ''}`} key={item.id}>
              {renamingSession === item.id ? (
                <div className="chat-rename">
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void renameSession(item.id, renameValue);
                      else if (event.key === 'Escape') {
                        setRenamingSession(null);
                        setRenameValue('');
                      }
                    }}
                    autoFocus
                    placeholder="New name"
                  />
                  <button className="icon-button tiny" type="button" title="Save" onClick={() => void renameSession(item.id, renameValue)}>
                    <IconCheck />
                  </button>
                  <button
                    className="icon-button tiny"
                    type="button"
                    title="Cancel"
                    onClick={() => {
                      setRenamingSession(null);
                      setRenameValue('');
                    }}
                  >
                    <IconClose />
                  </button>
                </div>
              ) : (
                <>
                  <button
                    className="chat-main"
                    type="button"
                    onClick={() => {
                      setCompactPage(null);
                      void loadSessionHistory(item.id);
                    }}
                  >
                    <span className="chat-title">
                      {item.pinned ? <span className="pin-mark" aria-label="已置顶"><IconPin /></span> : null}
                      <span className="chat-title-text">{item.title || item.id}</span>
                    </span>
                    <span className="chat-meta">
                      {item.message_count ?? 0} 条 · {sessionAge(item.updated_at || item.created_at)}
                    </span>
                  </button>
                  <button
                    className="icon-button tiny chat-rename-button"
                    type="button"
                    title={item.pinned ? 'Unpin chat' : 'Pin chat'}
                    onClick={() => void pinSession(item.id, !item.pinned)}
                  >
                    <IconPin />
                  </button>
                  <button
                    className="icon-button tiny chat-rename-button"
                    type="button"
                    title="移动到分组"
                    onClick={() => setSessionDialog({ mode: 'move', id: item.id, title: item.title || item.id, group: projectForSession(item.project) })}
                  >
                    <IconLayers />
                  </button>
                  <button
                    className="icon-button tiny chat-rename-button"
                    type="button"
                    title="Rename chat"
                    onClick={() => {
                      setRenamingSession(item.id);
                      setRenameValue(item.title || item.id);
                    }}
                  >
                    <IconPencil />
                  </button>
                  {confirmDeleteSession === item.id ? (
                    <>
                      <button
                        className="icon-button tiny chat-rename-button visible"
                        type="button"
                        title="Confirm delete"
                        onClick={() => void deleteSession(item.id)}
                      >
                        <IconCheck />
                      </button>
                      <button
                        className="icon-button tiny chat-rename-button visible"
                        type="button"
                        title="Cancel delete"
                        onClick={() => setConfirmDeleteSession(null)}
                      >
                        <IconClose />
                      </button>
                    </>
                  ) : (
                    <button
                      className="icon-button tiny chat-rename-button"
                      type="button"
                      title="Delete chat"
                      onClick={() => setConfirmDeleteSession(item.id)}
                    >
                      <IconTrash />
                    </button>
                  )}
                </>
              )}
            </div>
                ))}
                {open && group.sessions.length > shown.length ? (
                  <button
                    className="text-button session-group-more"
                    type="button"
                    onClick={() => setSessionGroupLimits((prev) => ({ ...prev, [group.key]: limit + SESSION_GROUP_PAGE }))}
                  >
                    再显示 {Math.min(SESSION_GROUP_PAGE, group.sessions.length - shown.length)} 个
                  </button>
                ) : null}
              </section>
            );
          })}
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="topbar-left">
            {!layout.rail ? (
              <button className="icon-button" type="button" title="打开导航" onClick={() => setCompactPage('nav')}>
                <IconPanel />
              </button>
            ) : null}
            {view === 'chat' && !sessionsFixed ? (
              <button
                className="icon-button"
                type="button"
                title="打开会话"
                onClick={() => {
                  if (layout.sessionPane) setSessionPaneExpanded(true);
                  else setCompactPage('sessions');
                }}
              >
                <IconList />
              </button>
            ) : null}
            <div className="topbar-title">
              <h1>{view === 'chat' ? chatTitle : VIEW_TITLES[view]}</h1>
            </div>
          </div>
          <div className="topbar-right">
            <button
              className={`icon-button ${browserOpen ? 'is-on' : ''}`}
              type="button"
              title={browserOpen ? '关闭浏览器' : '打开浏览器'}
              aria-pressed={browserOpen}
              onClick={() => {
                if (!browserOpen) {
                  setContextOpen(false);
                  setThinkingOpen(null);
                  setEditorOpen(false);
                }
                setBrowserOpen(!browserOpen);
              }}
            >
              <IconGlobe />
            </button>
            <button
              className={`icon-button ${editorOpen ? 'is-on' : ''}`}
              type="button"
              title={editorOpen ? '关闭文件' : '打开文件（编辑器）'}
              aria-pressed={editorOpen}
              onClick={() => {
                if (!editorOpen) {
                  setContextOpen(false);
                  setThinkingOpen(null);
                  setBrowserOpen(false);
                }
                setEditorOpen(!editorOpen);
              }}
            >
              <IconCode />
            </button>
          </div>
        </header>
        {staleSnapshot ? <p className="stale-note main-stale-note">已加载内容不是最新状态。依赖服务的查询和写入已停用。</p> : null}

        {modelSwitchOpen ? (
          <ModelSwitch
            fetchRuntime={fetchRuntime}
            pushActivity={pushActivity}
            onClose={() => setModelSwitchOpen(false)}
            onChanged={(change) => {
              if (change.model) setModelLabel(change.model);
              if (change.effort) setThinkingEffort(change.effort);
            }}
          />
        ) : null}
        {restartOpen ? (
          <div className="popover connection-popover" role="dialog" aria-label="重启服务">
            {(() => {
              const right = (desktopBridge()?.restartRight || 'none') as RestartRight;
              const prompt = restartPrompt(right, busy);
              return (
                <>
                  <div className="popover-head"><strong>{prompt.title || '重启服务'}</strong></div>
                  <p>{prompt.body}</p>
                  <div className="popover-actions">
                    <button className="ghost" type="button" onClick={() => setRestartOpen(false)}>取消</button>
                    {prompt.canRestart ? (
                      <button className="primary" type="button" onClick={() => void confirmRestart()}>确认重启</button>
                    ) : null}
                  </div>
                </>
              );
            })()}
          </div>
        ) : null}
        {keyConflict ? (
          <div className="popover connection-popover" role="dialog" aria-label="密钥冲突">
            <div className="popover-head"><strong>密钥冲突</strong></div>
            <p>安全存储与网页副本不一致。解决前只用安全存储里的密钥。</p>
            <p>现有 {redactKey(keyConflict.stored)}</p>
            <p>旧网页 {redactKey(keyConflict.web)}</p>
            <div className="popover-actions">
              <button className="ghost" type="button" onClick={() => chooseKeyConflict('保留现有')}>保留现有</button>
              <button className="ghost" type="button" onClick={() => chooseKeyConflict('改用旧网页密钥')}>改用旧网页密钥</button>
            </div>
          </div>
        ) : null}
        {connectionOpen ? (
          <>
            <div className="popover-backdrop" onClick={() => setConnectionOpen(false)} />
            <div className="popover connection-popover">
              <div className="popover-head">
                <strong>连接</strong>
                <button className="icon-button tiny" type="button" title="关闭" onClick={() => setConnectionOpen(false)}>
                  <IconClose />
                </button>
              </div>
              <label className="field">
                <span>服务地址</span>
                <input
                  value={apiBase}
                  onChange={(event) => {
                    apiBaseTouchedRef.current = true;
                    setApiBase(event.target.value);
                    writeStored(API_BASE_STORAGE_KEY, event.target.value);
                  }}
                  spellCheck={false}
                />
              </label>
              <label className="field">
                <span>会话 ID</span>
                <input value={session} onChange={(event) => setSession(event.target.value)} spellCheck={false} />
              </label>
              <label className="field">
                <span>密钥</span>
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="空则不带密钥"
                  value={apiKey}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    writeStored(API_KEY_STORAGE_KEY, event.target.value);
                  }}
                />
              </label>
              <label className="field">
                <span>WebSocket URL（可选）</span>
                <input
                  value={wsUrlOverride}
                  placeholder="留空则按服务地址推导"
                  spellCheck={false}
                  onChange={(event) => {
                    setWsUrlOverride(event.target.value);
                    writeStored(WS_URL_STORAGE_KEY, event.target.value);
                  }}
                />
              </label>
              <label className="field">
                <span>按 Bearer 发送</span>
                <input
                  type="checkbox"
                  checked={useBearer}
                  onChange={(event) => {
                    setUseBearer(event.target.checked);
                    writeStored(USE_BEARER_STORAGE_KEY, event.target.checked ? '1' : '0');
                  }}
                />
                <span className="muted">关闭则用 X-API-Key</span>
              </label>
              {desktopBridge() ? null : (
                <p className="settings-desc" style={{ marginTop: 0 }}>
                  浏览器模式下 token 保存在本浏览器。
                </p>
              )}
              <div className="popover-actions">
                <button className="ghost" type="button" onClick={() => void loadSessionHistory()}>读取历史</button>
                <button className="ghost" type="button" onClick={() => setSessionDialog({ mode: 'create', group: '' })}>新建会话</button>
                {desktopBridge()?.isElectron ? (
                  <p className="settings-desc" style={{ marginTop: 0 }}>
                    Desktop starts `lh serve` locally and auto-connects when healthy.
                  </p>
                ) : null}
                <button className="primary" type="button" onClick={connected ? () => disconnect() : () => connect()}>
                  {connected ? '断开' : '连接'}
                </button>
              </div>
              <div className="popover-feed">
                {feed.length ? feed.map((item) => <span key={item}>{item}</span>) : <span className="muted">还没有连接事件</span>}
              </div>
            </div>
          </>
        ) : null}

        {view === 'chat' ? (
          <div
            className={`chat-drop-target ${dropActive ? 'is-drop-target' : ''}`}
            onDragEnter={handleChatDragEnter}
            onDragOver={handleChatDragOver}
            onDragLeave={handleChatDragLeave}
            onDrop={handleChatDrop}
          >
            <div
              className="thread"
              ref={streamRef}
              onClick={(event) => {
                // One delegated handler covers both attachment thumbnails and
                // images inside rendered Markdown.
                const target = event.target as HTMLElement;
                if (target.tagName !== 'IMG') return;
                const image = target as HTMLImageElement;
                if (!image.src) return;
                event.preventDefault();
                setLightbox({ src: image.src, alt: image.alt || 'image' });
              }}
            >
              {messages.length === 0 ? (
                <div className="thread-empty" aria-hidden="true">
                  <BrandMark avatar={appearance.avatar} className="empty-mark" />
                </div>
              ) : (
                <div className="thread-inner">
                  {historyHasMore ? (
                    <div className="thread-more">
                      <button className="ghost" type="button" onClick={() => void loadEarlierMessages()} disabled={loadingEarlier}>
                        {loadingEarlier ? '读取中…' : `再读 ${HISTORY_PAGE} 条更早的消息`}
                      </button>
                    </div>
                  ) : null}
                  {chatTimeline.map((item) => withDay(item.id, (() => {
                    if (item.kind === 'process') {
                      const responding = busy && item.id === latestProcessId;
                      const label = processFoldLabel({
                        steps: item.steps,
                        responding,
                        liveSummary,
                        processNotice,
                        ownsTurn: item.id === latestProcessId,
                      });
                      return (
                        <button
                          className={`process-fold ${responding ? 'running' : ''}`}
                          type="button"
                          key={item.id}
                          onClick={() => {
                            setContextOpen(false);
                            setBrowserOpen(false);
                            setEditorOpen(false);
                            setThinkingOpen(item);
                          }}
                        >
                          <span className="process-pulse" />
                          <span>{label}</span>
                          <span className="process-chevron" aria-hidden="true">›</span>
                        </button>
                      );
                    }
                    const msg = item.message;
                    if (msg.role === 'user') {
                      return (
                        <div className="turn user" key={msg.id}>
                          <div className="user-bubble">
                            <Markdown source={msg.body || ''} />
                            {msg.attachments?.length ? (
                              <div className="message-attachments">
                                {msg.attachments.map((att, index) => (
                                  <div className="message-attachment" key={`${att.name}-${index}`}>
                                    {att.type === 'image' ? (
                                      <img src={att.url} alt={att.name} />
                                    ) : (
                                      <span className="file-attachment-row">
                                        <a href={att.url} download={att.name} className="file-attachment">
                                          <IconFile />
                                          {att.name}
                                        </a>
                                        <a href={att.url} target="_blank" rel="noreferrer" className="icon-button tiny" title="Open">
                                          <IconOpen />
                                        </a>
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                          <MessageMeta createdAt={msg.createdAt} align="end" />
                        </div>
                      );
                    }

                    if (msg.role === 'assistant') {
                      const streaming = msg.meta === 'streaming';
                      return (
                        <div className="turn assistant" key={msg.id}>
                          <BrandMark avatar={appearance.avatar} className="assistant-avatar" />
                          <div className="assistant-body">
                            {msg.body ? <Markdown source={msg.body || ''} /> : <span className="typing"><i /><i /><i /></span>}
                            {msg.openUi?.nodes.length ? (
                              <OpenUiTree
                                tree={msg.openUi}
                                interactive={!streaming}
                                selectedWidgetId={openUiSelection[msg.openUi.treeId]}
                                onAction={sendOpenUiAction}
                                onChartApply={sendOpenUiChartApply}
                                chartError={openUiChartError}
                                resolveApiPath={attachmentURL}
                              />
                            ) : null}
                            {msg.attachments?.length ? (
                              <div className="message-attachments">
                                {msg.attachments.map((att, index) => (
                                  <div className="message-attachment" key={`${att.name}-${index}`}>
                                    {att.type === 'image' ? <img src={att.url} alt={att.name} /> : (
                                      <span className="file-attachment-row">
                                        <a href={att.url} download={att.name} className="file-attachment"><IconFile />{att.name}</a>
                                        <a href={att.url} target="_blank" rel="noreferrer" className="icon-button tiny" title="Open"><IconOpen /></a>
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ) : null}
                            {msg.body && !streaming ? (
                              <div className="turn-actions">
                                <button className="icon-button tiny" type="button" title="引用" onClick={() => quoteBubble(msg.id, msg.role, msg.body || '')}>
                                  <IconClip />
                                </button>
                                <button className="icon-button tiny" type="button" title="Copy" onClick={() => void copyMessage(msg.id, msg.body || '')}>
                                  {copiedId === msg.id ? <IconCheck /> : <IconCopy />}
                                </button>
                              </div>
                            ) : null}
                            {!streaming ? <MessageMeta createdAt={msg.createdAt} usage={msg.usage} /> : null}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div className={`turn note ${msg.role}`} key={msg.id}>
                        <div className="note-card">
                          <div className="note-head">
                            <span>{msg.title}</span>
                            <small>{msg.meta}</small>
                          </div>
                          <div className="note-body">
                            <Markdown source={msg.body || ''} />
                          </div>
                        </div>
                      </div>
                    );
                  })()))}
                </div>
              )}
            </div>

            <div className="composer-dock">
              {!connected ? (
                <div className="composer-notice">
                  <span>{desktopBridge()?.isElectron ? '正在启动并连接本机服务…' : '还没连上电脑上的服务。'}</span>
                  <button className="text-button" type="button" onClick={() => connect()}>{desktopBridge()?.isElectron ? '重试连接' : '现在连接'}</button>
                </div>
              ) : null}
              {errorNotice ? (
                <div className="composer-notice error-notice" role="alert">
                  <span><strong>{errorNotice.title}</strong>{errorNotice.body ? ` · ${errorNotice.body}` : ''}</span>
                  <button className="text-button" type="button" onClick={() => setErrorNotice(null)}>关闭</button>
                </div>
              ) : null}
              {composerBox}
              {dropNotice ? (
                <div className="composer-notice drop-reject" role="status">
                  <span>{dropNotice}</span>
                  <button className="text-button" type="button" onClick={() => setDropNotice('')}>知道了</button>
                </div>
              ) : null}
            </div>
            <div className="chat-drop-overlay" role="status" aria-hidden={!dropActive}>
              <span>松开即可添加附件</span>
            </div>
          </div>
        ) : (
          <div className="view-scroll">
            <div className="view-inner">
              {view === 'settings' ? (
                <Settings
                  key={settingsEpoch}
                  connection={
                    <ConnectionSettings
                      endpoints={endpoints}
                      activeId={currentEndpoint.id}
                      linkLabel={connectionLabel}
                      linkTone={connectionTone}
                      keysInShell={keysInShell}
                      session={session}
                      onSession={setSession}
                      onActivate={(id) => activateEndpoint(id)}
                      onSave={saveEndpoint}
                      onDelete={deleteEndpoint}
                      onReconnect={() => reconnect(session)}
                    />
                  }
                  fetchRuntime={fetchRuntime}
                  pushActivity={pushActivity}
                  appearance={appearance}
                  onAppearance={changeAppearance}
                  diagnostics={
                    <section className="settings-section" aria-labelledby="diagnostics-heading">
                      <div className="section-head">
                        <div>
                          <h3 id="diagnostics-heading">诊断</h3>
                          <p className="settings-desc">排查问题时看这里：运行状态、最近事件和原始数据。</p>
                        </div>
                        <div className="panel-actions">
                          <button className="ghost" type="button" onClick={() => setActivity([])}>清空事件</button>
                          <button className="ghost" type="button" onClick={() => void loadDashboard()} disabled={loadingDashboard || lhDisabled}>刷新</button>
                        </div>
                      </div>
                      <div className="settings-card">
                        {stats.map(([key, value]) => (
                          <div className="context-row" key={key}><span>{key}</span><span>{formatValue(value)}</span></div>
                        ))}
                        {data.timeout_last_error ? (
                          <div className="context-row">
                            <span>最近一次超时</span>
                            <span>{data.timeout_last_error.layer || '未知'} · {data.timeout_last_error.config_path || '无'}</span>
                          </div>
                        ) : null}
                      </div>
                      <details className="settings-card">
                        <summary>最近事件（{activity.length}）</summary>
                        <div className="activity-list">
                          {activity.length === 0 ? <div className="empty-line">还没有事件</div> : null}
                          {activity.map((item) => (
                            <article className={`activity ${item.kind}`} key={item.id}>
                              <div className="activity-head">
                                <span>{item.title}</span>
                                <small>{item.meta}</small>
                              </div>
                              <p>{item.body}</p>
                            </article>
                          ))}
                        </div>
                      </details>
                      <details className="settings-card">
                        <summary>原始数据</summary>
                        <pre className="raw">{rawLog}</pre>
                      </details>
                    </section>
                  }
                />
              ) : view === 'memory' ? (
                <MemoryGraph fetchRuntime={fetchRuntime} pushActivity={pushActivity} liveTraces={memoryTraces} />
              ) : view === 'gateways' ? (
                <Gateways fetchRuntime={fetchRuntime} pushActivity={pushActivity} pushFeed={pushFeed} />
              ) : view === 'skills' ? (
                <Skills fetchRuntime={fetchRuntime} pushActivity={pushActivity} />
              ) : view === 'cron' ? (
                <Cron fetchRuntime={fetchRuntime} pushActivity={pushActivity} sessionId={session} />
              ) : view === 'plugins' ? (
                <Plugins fetchRuntime={fetchRuntime} pushActivity={pushActivity} />
              ) : view === 'tasks' ? (
                <Tasks fetchRuntime={fetchRuntime} pushActivity={pushActivity} />
              ) : view === 'background' ? (
                <Background fetchRuntime={fetchRuntime} pushActivity={pushActivity} />
              ) : view === 'runtime-config' ? (
                <RuntimeConfig fetchRuntime={fetchRuntime} pushActivity={pushActivity} />
              ) : (
                <Trajectory
                  session={session}
                  fetchRuntime={fetchRuntime}
                  pushActivity={pushActivity}
                  onOpenChat={() => setView('chat')}
                />
              )}
            </div>
          </div>
        )}
      </main>
          {sessionDialog ? (
            <SessionDialog
              mode={sessionDialog.mode}
              title={sessionDialog.mode === 'move' ? sessionDialog.title : undefined}
              initialGroup={sessionDialog.group}
              projects={sessionProjects(sessions)}
              onCancel={() => setSessionDialog(null)}
              onSubmit={({ title, project }) => {
                const dialog = sessionDialog;
                setSessionDialog(null);
                if (dialog.mode === 'create') void createSession(title, project);
                else void moveSession(dialog.id, project);
              }}
            />
          ) : null}
          {browserOpen ? (
            <BrowserPanel
              wide={browserWide}
              onToggleWide={() => setBrowserWide((prev) => !prev)}
              onClose={() => setBrowserOpen(false)}
              icons={{ expand: <IconExpandLeft />, collapse: <IconCollapseRight />, close: <IconClose />, refresh: <IconRefresh />, open: <IconOpen /> }}
            />
          ) : null}
          {editorOpen && !browserOpen ? (
            <EditorPanel
              fetchRuntime={fetchRuntime}
              enabled={connected && !lhDisabled}
              wide={editorWide}
              onToggleWide={() => setEditorWide((prev) => !prev)}
              onClose={() => setEditorOpen(false)}
              icons={{ expand: <IconExpandLeft />, collapse: <IconCollapseRight />, close: <IconClose />, refresh: <IconRefresh /> }}
            />
          ) : null}
          {view === 'chat' && contextOpen && !thinkingItem && !browserOpen && !editorOpen ? (
            <ContextPanel
              inspect={contextInspect}
              loading={contextLoading}
              error={contextError}
              compacting={compacting}
              wide={thinkingWide}
              onToggleWide={() => setThinkingWide((prev) => !prev)}
              onRefresh={() => void refreshContext()}
              onCompact={() => void runCompact()}
              onClose={() => setContextOpen(false)}
              icons={{ expand: <IconExpandLeft />, collapse: <IconCollapseRight />, close: <IconClose />, refresh: <IconRefresh /> }}
            />
          ) : null}
          {view === 'chat' && thinkingItem && thinkingItem.kind === 'process' && !browserOpen && !editorOpen ? (
            <aside className={`thinking-pane ${thinkingWide ? 'is-wide' : ''}`} aria-label="思考过程">
              <div className="thinking-head">
                <strong>{thinkingPanelTitle(thinkingItem.steps)}</strong>
                <span className="pane-head-actions">
                  <button
                    className="icon-button"
                    type="button"
                    title={thinkingWide ? '收窄' : '展开'}
                    aria-pressed={thinkingWide}
                    onClick={() => setThinkingWide((prev) => !prev)}
                  >
                    {thinkingWide ? <IconCollapseRight /> : <IconExpandLeft />}
                  </button>
                  <button className="icon-button" type="button" title="关闭" onClick={() => setThinkingOpen(null)}>
                    <IconClose />
                  </button>
                </span>
              </div>
              <div className="thinking-body">
                {thinkingItem.steps.map((step) => {
                  if (step.role === 'reasoning' || step.role === 'assistant') {
                    return (
                      <div className={`thinking-step ${step.role === 'assistant' ? 'interim-reply' : ''}`} key={step.id}>
                        {step.round && step.round > 1 ? <div className="thinking-round">第 {step.round} 轮</div> : null}
                        <Markdown source={step.body || ''} />
                      </div>
                    );
                  }
                  const tool = step.tool;
                  const state = !tool?.done ? 'running' : tool?.success === false ? 'failed' : 'done';
                  return (
                    <details className="thinking-step tool-step" key={step.id}>
                      <summary>
                        <span>{tool?.name || step.title || '工具'}</span>
                        <span className={`step-state ${state}`}>{state === 'running' ? '运行中' : state === 'failed' ? '失败' : '完成'}</span>
                      </summary>
                      {tool?.args ? <pre>{tool.args}</pre> : null}
                      {tool?.output ? <pre>{tool.output}</pre> : null}
                    </details>
                  );
                })}
              </div>
            </aside>
          ) : null}

      {lightbox ? (
        <div className="lightbox" role="dialog" aria-modal="true" aria-label={lightbox.alt} onClick={() => setLightbox(null)}>
          <img src={lightbox.src} alt={lightbox.alt} onClick={(event) => event.stopPropagation()} />
          <button className="lightbox-close" type="button" title="关闭" onClick={() => setLightbox(null)}>
            <IconClose />
          </button>
        </div>
      ) : null}

    </div>
  );
}
