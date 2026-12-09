// Typed calls for the lh endpoints the Android client uses and the desktop
// client used to skip. Shapes follow the Android models (LuckyAgentApi.kt,
// Models.kt, TaskModels.kt, CronModels.kt, RuntimeConfigModels.kt @1d3b991).
import { errorFrom, type FetchRuntime } from './api';
import type { RuntimeConfigSchema } from './runtimeConfigFields';
import type { AutonomyTaskSummary, AutonomyWorker, TaskRecord } from './types';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function call<T>(fetchRuntime: FetchRuntime, path: string, label: string, init?: RequestInit): Promise<T> {
  const response = await fetchRuntime(path, init);
  if (!response.ok) throw new Error(await errorFrom(response, label));
  const text = await response.text();
  return (text ? JSON.parse(text) : {}) as T;
}

function post(body: unknown, method = 'POST'): RequestInit {
  return { method, headers: JSON_HEADERS, body: JSON.stringify(body ?? {}) };
}

function seg(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error('id required');
  return encodeURIComponent(trimmed);
}

// ---------- chat ----------

export type ContextBucketUsage = { tokens?: number; messages?: number; budget?: number };
export type ContextUsage = {
  session_id?: string | null;
  message_count?: number;
  total_tokens?: number;
  available_tokens?: number;
  ratio?: number;
  headroom_tokens?: number;
  estimate?: string | null;
  buckets?: Record<string, ContextBucketUsage>;
};
export type ContextSection = {
  index?: number;
  role?: string;
  bucket?: string;
  label?: string;
  tokens?: number;
  chars?: number;
  preview?: string;
  content?: string;
};
export type ContextInspect = {
  max_tokens?: number;
  reserved_tokens?: number;
  available_tokens?: number;
  sliding_window_size?: number | null;
  max_conversation_turns?: number | null;
  memory_budget?: number | null;
  summarize_threshold?: number | null;
  strategy?: string | null;
  compact_trace?: Record<string, unknown> | null;
  usage?: ContextUsage | null;
  sections?: ContextSection[];
};

export function inspectContext(fetchRuntime: FetchRuntime, sessionId: string) {
  const q = new URLSearchParams({ session_id: sessionId.trim(), inspect: '1', include_messages: '1' });
  if (!sessionId.trim()) return Promise.reject(new Error('session id required'));
  return call<ContextInspect>(fetchRuntime, `/v1/context?${q}`, 'context');
}

export type ApprovalOption = { id: string; label: string; kind?: string | null };
export type PendingApproval = {
  provider: string;
  id: string;
  method?: string | null;
  thread_id?: string | null;
  session_id?: string | null;
  turn_id?: string | null;
  reason?: string | null;
  summary?: string | null;
  params?: unknown;
  options?: ApprovalOption[];
  created_at?: string | null;
};

export async function listApprovals(fetchRuntime: FetchRuntime): Promise<PendingApproval[]> {
  const body = await call<{ approvals?: PendingApproval[] | null }>(fetchRuntime, '/v1/approvals', 'approvals');
  return body.approvals || [];
}

export async function resolveApproval(
  fetchRuntime: FetchRuntime,
  approval: Pick<PendingApproval, 'provider' | 'id'>,
  decision: string,
  input = '',
): Promise<void> {
  await call(fetchRuntime, '/v1/approvals', 'resolve approval', post({
    provider: approval.provider,
    approval_id: approval.id,
    decision,
    input,
  }));
}

export type SoulInfo = { name?: string | null; system_prompt?: string | null };
export function getSoul(fetchRuntime: FetchRuntime) {
  return call<SoulInfo>(fetchRuntime, '/v1/soul', 'soul');
}

/** Rewrites a composer draft without opening a session; the server owns the instruction. */
export async function expandDraft(fetchRuntime: FetchRuntime, draft: string): Promise<string> {
  const message = draft.trim();
  if (!message) throw new Error('草稿是空的');
  const body = await call<{ response?: string; error?: string | null }>(
    fetchRuntime,
    '/v1/chat/complete',
    'expand',
    post({ message, intent: 'expand' }),
  );
  if (body.error?.trim()) throw new Error(body.error);
  const text = (body.response || '').trim();
  if (!text) throw new Error('扩写没有返回文字');
  return text;
}

export type CompactSessionResult = {
  boundary_id?: string | null;
  trigger?: string | null;
  summary?: string | null;
  from_message?: number | null;
  to_message?: number | null;
  pre_token_estimate?: number | null;
  post_token_estimate?: number | null;
  summary_tokens?: number | null;
  dropped_messages?: number | null;
  retained_messages?: number | null;
  restored_attachments?: number | null;
  summary_source?: string | null;
  dry_run?: boolean | null;
  display?: { title?: string | null; subtitle?: string | null; message?: string | null } | null;
};
export function compactSession(fetchRuntime: FetchRuntime, sessionId: string, dryRun = false, forceLocal = false) {
  return call<CompactSessionResult>(
    fetchRuntime,
    `/v1/sessions/${seg(sessionId)}/compact`,
    'compact session',
    post({ dry_run: dryRun, force_local: forceLocal }),
  );
}

// ---------- health ----------

export type HealthReading = { body: Record<string, unknown>; rttMs: number };
export async function healthDetail(fetchRuntime: FetchRuntime): Promise<HealthReading> {
  const started = performance.now();
  const body = await call<Record<string, unknown>>(fetchRuntime, '/v1/health/detail', 'health detail');
  return { body, rttMs: Math.round(performance.now() - started) };
}
export function healthLive(fetchRuntime: FetchRuntime) {
  return call<Record<string, unknown>>(fetchRuntime, '/v1/health/live', 'health live');
}

// ---------- models ----------

export type ModelRef = {
  id: string;
  kind: string;
  provider?: string | null;
  display_name?: string | null;
  api_base?: string | null;
  protocol?: string | null;
  capabilities?: unknown;
  current?: boolean;
};
export type ModelsResponse = { models?: ModelRef[]; count?: number; source?: string | null; error?: string | null };
export function listModels(fetchRuntime: FetchRuntime, kind = '', refresh = false) {
  const q = new URLSearchParams();
  if (kind.trim()) q.set('kind', kind.trim());
  if (refresh) q.set('refresh', '1');
  const qs = q.toString();
  return call<ModelsResponse>(fetchRuntime, `/v1/models${qs ? `?${qs}` : ''}`, 'models');
}
export async function switchModel(fetchRuntime: FetchRuntime, kind: string, model: string, provider?: string | null) {
  if (!kind.trim()) throw new Error('model kind required');
  if (!model.trim()) throw new Error('model id required');
  const body: Record<string, string> = { kind, model };
  if (provider?.trim()) body.provider = provider;
  await call(fetchRuntime, '/v1/models/switch', 'model switch', post(body));
}

export type ModelEffort = {
  model?: string;
  provider?: string;
  protocol?: string;
  effort?: string;
  options?: string[];
  supported?: boolean;
  description?: string | null;
};
export function getModelEffort(fetchRuntime: FetchRuntime) {
  return call<ModelEffort>(fetchRuntime, '/v1/models/effort', 'model effort');
}
export function setModelEffort(fetchRuntime: FetchRuntime, effort: string) {
  return call<ModelEffort>(fetchRuntime, '/v1/models/effort', 'model effort', post({ effort }, 'PUT'));
}

// ---------- runtime config ----------

export type { RuntimeConfigField, RuntimeConfigSchema } from './runtimeConfigFields';

export type RuntimeConfigSnapshot = { config: Record<string, unknown>; etag: string | null };
export type RuntimeConfigPatchResult = {
  config?: Record<string, unknown> | null;
  changed?: string[];
  hot_reloaded?: string[];
  restart_required?: string[];
  applied?: boolean;
  persisted?: boolean;
  dry_run?: boolean;
  version?: string;
};

export async function getRuntimeConfig(fetchRuntime: FetchRuntime): Promise<RuntimeConfigSnapshot> {
  const response = await fetchRuntime('/v1/config');
  if (!response.ok) throw new Error(await errorFrom(response, 'config'));
  return { config: (await response.json()) as Record<string, unknown>, etag: response.headers.get('ETag') };
}
export function getRuntimeConfigSchema(fetchRuntime: FetchRuntime) {
  return call<RuntimeConfigSchema>(fetchRuntime, '/v1/config/schema', 'config schema');
}
export function patchRuntimeConfig(
  fetchRuntime: FetchRuntime,
  patch: Record<string, unknown>,
  opts: { clearSecrets?: string[]; ifMatch?: string | null; dryRun?: boolean } = {},
) {
  return call<RuntimeConfigPatchResult>(fetchRuntime, '/v1/config', 'config patch', post({
    patch,
    clear_secrets: opts.clearSecrets || [],
    if_match: opts.ifMatch || null,
    dry_run: Boolean(opts.dryRun),
  }, 'PATCH'));
}
export function reloadRuntimeConfig(fetchRuntime: FetchRuntime) {
  return call<Record<string, unknown>>(fetchRuntime, '/v1/config/reload', 'config reload', post({}));
}

// ---------- memory ----------

export type MemoryStats = {
  total?: number | null;
  active?: number | null;
  categories?: number | null;
  short?: number | null;
  medium?: number | null;
  long?: number | null;
  long_term?: number | null;
};
export type MemoryEntry = {
  id?: string | null;
  content?: string | null;
  category?: string | null;
  tier?: string | null;
  importance?: number | null;
  tags?: string[];
  access_count?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  state_key?: string | null;
  state_value?: string | null;
};
type MemoryListResponse = { entries?: MemoryEntry[]; results?: MemoryEntry[]; stats?: MemoryStats | null };

export async function memoryStats(fetchRuntime: FetchRuntime): Promise<MemoryStats> {
  const body = await call<MemoryListResponse>(fetchRuntime, '/v1/memory', 'memory stats');
  return body.stats || {};
}
export async function recallMemory(fetchRuntime: FetchRuntime, query: string, limit = 50): Promise<MemoryEntry[]> {
  const q = new URLSearchParams({ q: query.trim() || 'project', limit: String(limit) });
  const body = await call<MemoryListResponse>(fetchRuntime, `/v1/memory/recall?${q}`, 'memory recall');
  if (body.results?.length) return body.results;
  return body.entries || [];
}

// ---------- tasks ----------

export type TaskObservation = Record<string, unknown>;
export type TaskTreeNode = {
  task?: TaskRecord;
  observation?: TaskObservation;
  children?: TaskTreeNode[];
  result?: string | null;
};
export type TaskEvent = {
  type?: string;
  task_id?: string;
  parent_id?: string | null;
  session_id?: string | null;
  role?: string | null;
  time?: string | null;
  message?: string | null;
  status?: string | null;
  mode?: string | null;
  progress?: number | null;
  child_id?: string | null;
  error?: string | null;
  evidence?: string[];
  files?: string[];
};
export type AgentMessage = {
  id?: string;
  type?: string;
  from?: string;
  to?: string;
  priority?: number;
  payload?: Record<string, unknown>;
  timestamp?: string | null;
  correlation?: string;
};
export type LegacyCollabTask = {
  id: string;
  session_id?: string | null;
  mode?: string;
  description?: string;
  input?: string;
  sub_tasks?: { id?: string; description?: string; state?: string; result?: string | null }[];
  state?: string;
  result?: string | null;
  created_at?: string | null;
  completed_at?: string | null;
};

export function getTask(fetchRuntime: FetchRuntime, id: string) {
  return call<TaskRecord>(fetchRuntime, `/v1/tasks/${seg(id)}`, 'task');
}
export function getTaskTree(fetchRuntime: FetchRuntime, id: string) {
  return call<TaskTreeNode>(fetchRuntime, `/v1/tasks/${seg(id)}/tree`, 'task tree');
}
export async function getTaskEvents(fetchRuntime: FetchRuntime, id: string): Promise<TaskEvent[]> {
  const body = await call<{ events?: TaskEvent[] }>(fetchRuntime, `/v1/tasks/${seg(id)}/events`, 'task events');
  return body.events || [];
}
export async function getTaskResult(fetchRuntime: FetchRuntime, id: string): Promise<string> {
  const body = await call<{ result?: string }>(fetchRuntime, `/v1/tasks/${seg(id)}/result`, 'task result');
  return body.result || '';
}
/** Planner trace; older tasks legitimately answer 404. */
export function getTaskTrace(fetchRuntime: FetchRuntime, id: string) {
  return call<unknown>(fetchRuntime, `/v1/tasks/${seg(id)}/trace`, 'task trace');
}
export async function listAgentMessages(fetchRuntime: FetchRuntime, taskId: string, limit = 50): Promise<AgentMessage[]> {
  const q = new URLSearchParams({ task_id: taskId.trim(), limit: String(Math.min(200, Math.max(1, limit))) });
  const body = await call<{ messages?: AgentMessage[] }>(fetchRuntime, `/v1/agents/messages?${q}`, 'agent messages');
  return body.messages || [];
}
export async function listLegacyTasks(fetchRuntime: FetchRuntime): Promise<LegacyCollabTask[]> {
  const body = await call<{ tasks?: LegacyCollabTask[] }>(fetchRuntime, '/v1/agents/tasks', 'legacy tasks');
  return body.tasks || [];
}
export function getLegacyTask(fetchRuntime: FetchRuntime, id: string) {
  return call<LegacyCollabTask>(fetchRuntime, `/v1/agents/task?id=${seg(id)}`, 'legacy task');
}
export async function cancelTask(fetchRuntime: FetchRuntime, id: string, legacy = false, reason = 'cancelled by user') {
  if (legacy) {
    await call(fetchRuntime, `/v1/agents/cancel?id=${seg(id)}`, 'cancel task', post({}));
    return;
  }
  await call(fetchRuntime, `/v1/tasks/${seg(id)}/cancel`, 'cancel task', post({ reason }));
}

export type AutonomyTaskDetail = AutonomyTaskSummary & {
  tags?: string[];
  execution_session_id?: string | null;
  parent_session_id?: string | null;
  role?: string | null;
  attempts?: number;
  retries?: number;
  continuations?: number;
  verified?: boolean;
  verification?: string | null;
  block_reason?: string | null;
};
export function getAutonomyTask(fetchRuntime: FetchRuntime, id: string) {
  return call<{ task?: AutonomyTaskDetail; worker?: AutonomyWorker | null }>(
    fetchRuntime,
    `/v1/autonomy/tasks/${seg(id)}`,
    'background task',
  );
}

// ---------- cron results ----------

export type CronExecution = {
  id?: string;
  task_id?: string;
  scheduled_at?: string;
  started_at?: string;
  finished_at?: string | null;
  status?: string;
  result?: string;
  error?: string;
};
export type CronResultTask = { id?: string; name?: string; description?: string; schedule?: string; status?: string };
export type CronDelivery = { id?: string; execution_id?: string; channel?: string; status?: string };
export type CronPendingItem = { execution: CronExecution; task: CronResultTask; delivery: CronDelivery };

export function cronExecutions(fetchRuntime: FetchRuntime, taskId: string) {
  return call<{ task?: CronResultTask; executions?: CronExecution[] }>(
    fetchRuntime,
    `/v1/cron/results/tasks/${seg(taskId)}/executions`,
    'cron executions',
  );
}
export function registerCronDevice(fetchRuntime: FetchRuntime, deviceId: string, channel = 'desktop') {
  return call<{ id?: string; channel?: string; registered_at?: string | null }>(
    fetchRuntime,
    '/v1/cron/results/devices',
    'register cron device',
    post({ id: deviceId, channel, notifications_enabled: true, channel_enabled: true }),
  );
}
export async function pendingCronResults(fetchRuntime: FetchRuntime, deviceId: string, limit = 1): Promise<CronPendingItem[]> {
  const q = new URLSearchParams({ device_id: deviceId, limit: String(Math.min(10, Math.max(1, limit))) });
  const body = await call<{ items?: CronPendingItem[] }>(fetchRuntime, `/v1/cron/results/pending?${q}`, 'cron pending');
  return body.items || [];
}
export async function ackCronDelivery(fetchRuntime: FetchRuntime, deliveryId: string, deviceId: string) {
  await call(fetchRuntime, `/v1/cron/results/deliveries/${seg(deliveryId)}/ack`, 'ack cron delivery', post({ device_id: deviceId }));
}

// ---------- proactive behavior recommendations ----------

export type ProactiveRecommendationItem = {
  RecommendationID: string;
  ScopeID: string;
  TaskID: string;
  SessionID: string;
  ResultRef: string;
  SafeTitle: string;
  SafeSummary: string;
  State: string;
};

export type ProactiveDeliveryClaimItem = {
  RecommendationID: string;
  ScopeID: string;
  DeviceID: string;
  ClaimToken: string;
  State: string;
};

export function fetchProactiveRecommendations(fetchRuntime: FetchRuntime, deviceId: string) {
  const q = new URLSearchParams({ device_id: deviceId });
  return call<{ scope_id?: string; recommendations?: ProactiveRecommendationItem[]; claims?: ProactiveDeliveryClaimItem[] }>(
    fetchRuntime,
    `/v1/proactive/recommendations?${q}`,
    'proactive recommendations',
  );
}

export function claimProactiveRecommendation(fetchRuntime: FetchRuntime, recommendationId: string, deviceId: string) {
  return call<{ claimed: boolean; claim: ProactiveDeliveryClaimItem }>(
    fetchRuntime,
    '/v1/proactive/recommendations/claim',
    'claim proactive recommendation',
    post({ recommendation_id: recommendationId, device_id: deviceId }),
  );
}

export function ackProactiveRecommendation(fetchRuntime: FetchRuntime, recommendationId: string, deviceId: string, claimToken: string) {
  return call<{ acked: boolean; already_acked: boolean }>(
    fetchRuntime,
    '/v1/proactive/recommendations/ack',
    'ack proactive recommendation',
    post({ recommendation_id: recommendationId, device_id: deviceId, claim_token: claimToken }),
  );
}

export function markSessionViewed(fetchRuntime: FetchRuntime, sessionId: string) {
  return call<{ session_id: string; viewed: boolean }>(
    fetchRuntime,
    `/v1/sessions/${seg(sessionId)}/viewed`,
    'mark session viewed',
    post({}),
  );
}

