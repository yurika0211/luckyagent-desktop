// Message time, token usage and drawer groups, ported from the Android client:
// ChatScreen.kt MessageMetadata / formatMessageTime, util/TokenFormat.kt,
// util/ChatDay.kt and UiSafety.kt sessionGroups.

export type TokenUsage = {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cached_input_tokens?: number;
  model?: string;
};

/** 999 → "999", 1000 → "1k", 674016 → "674k", 1_500_000 → "1.5M". Never drops the unit. */
export function compactTokens(tokens: number): string {
  const n = Math.max(0, Math.round(tokens || 0));
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const tenths = Math.floor((n + 50) / 100);
    const whole = Math.floor(tenths / 10);
    const frac = tenths % 10;
    return frac === 0 ? `${whole}k` : `${whole}.${frac}k`;
  }
  const tenths = Math.floor((n + 50_000) / 100_000);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  return frac === 0 ? `${whole}M` : `${whole}.${frac}M`;
}

export function fullTokens(tokens?: number | null): string {
  return Number(tokens || 0).toLocaleString('en-US');
}

/** "17.3k tokens · 缓存 1.5M", or null when the usage carries nothing. */
export function usageSummary(usage?: TokenUsage | null): string | null {
  if (!usage) return null;
  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;
  const cached = usage.cached_input_tokens || 0;
  const total = usage.total_tokens || 0;
  if (total <= 0 && input <= 0 && output <= 0 && cached <= 0) return null;
  const shown = total > 0 ? total : input + output;
  const parts: string[] = [];
  if (shown > 0) parts.push(`${compactTokens(shown)} tokens`);
  if (cached > 0) parts.push(`缓存 ${compactTokens(cached)}`);
  return parts.length ? parts.join(' · ') : null;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** HH:mm today, MM-dd HH:mm otherwise (local time). */
export function formatMessageTime(raw?: string | null, now = new Date()): string {
  if (!raw) return '';
  const time = new Date(raw);
  if (Number.isNaN(time.getTime())) return raw.slice(0, 16).replace('T', ' ');
  const hm = `${pad(time.getHours())}:${pad(time.getMinutes())}`;
  return sameDay(time, now) ? hm : `${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${hm}`;
}

/** Local calendar day as YYYY-MM-DD, or '' when unknown. */
export function messageDay(raw?: string | null): string {
  if (!raw) return '';
  const time = new Date(raw);
  if (Number.isNaN(time.getTime())) return '';
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
}

/** 今天 / 昨天 / YYYY-MM-DD, as Android floatingDateLabel. */
export function dayLabel(day: string, now = new Date()): string {
  if (!day) return '';
  const today = messageDay(now.toISOString());
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (day === today) return '今天';
  if (day === messageDay(y.toISOString())) return '昨天';
  return day;
}

/**
 * Ids of rows that start a new day. Rows with no time never start one and do
 * not reset the running day, so a live bubble without a timestamp adds nothing.
 */
export function dayStarts(rows: Array<{ id: string; createdAt?: string }>): Map<string, string> {
  const starts = new Map<string, string>();
  let current = '';
  for (const row of rows) {
    const day = messageDay(row.createdAt);
    if (!day) continue;
    if (day !== current) starts.set(row.id, day);
    current = day;
  }
  return starts;
}

// ---- Session drawer groups (UiSafety.kt) ----

export const SESSION_GROUP_PINNED = '置顶';
export const SESSION_GROUP_DELEGATED = 'Delegated';
export const SESSION_GROUP_WORKER = 'Worker';
export const SESSION_GROUP_UNSORTED = '未分类';

export type GroupableSession = { id: string; pinned?: boolean; project?: string; agent_role?: string };
export type SessionGroup<T extends GroupableSession> = { key: string; name: string; sessions: T[] };

/** Delegated is `subagent` or `subagent:<id>`; Worker is `worker`, `worker-task` or `worker-…`. */
export function fixedSessionRole(agentRole?: string | null): 'delegated' | 'worker' | null {
  const role = (agentRole || '').trim();
  if (!role) return null;
  if (role === 'subagent' || role.startsWith('subagent:')) return 'delegated';
  if (role === 'worker' || role === 'worker-task' || role.startsWith('worker-')) return 'worker';
  return null;
}

/**
 * One session, one group: pinned ordinary sessions, Delegated, Worker, then
 * projects A–Z with 未分类 last. Empty groups are omitted. Order inside a
 * group follows the input (the server's recency order).
 */
export function sessionGroups<T extends GroupableSession>(sessions: T[]): SessionGroup<T>[] {
  const pinned: T[] = [];
  const delegated: T[] = [];
  const worker: T[] = [];
  const projects = new Map<string, T[]>();
  const seen = new Set<string>();
  for (const session of sessions) {
    if (!session.id || seen.has(session.id)) continue;
    seen.add(session.id);
    const role = fixedSessionRole(session.agent_role);
    if (role === 'delegated') delegated.push(session);
    else if (role === 'worker') worker.push(session);
    else if (session.pinned) pinned.push(session);
    else {
      const project = (session.project || '').trim();
      const rows = projects.get(project) || [];
      rows.push(session);
      projects.set(project, rows);
    }
  }
  const groups: SessionGroup<T>[] = [];
  if (pinned.length) groups.push({ key: 'fixed:pinned', name: SESSION_GROUP_PINNED, sessions: pinned });
  if (delegated.length) groups.push({ key: 'fixed:delegated', name: SESSION_GROUP_DELEGATED, sessions: delegated });
  if (worker.length) groups.push({ key: 'fixed:worker', name: SESSION_GROUP_WORKER, sessions: worker });
  const names = [...projects.keys()].sort((a, b) => {
    if (!a) return 1;
    if (!b) return -1;
    return a.toLowerCase().localeCompare(b.toLowerCase());
  });
  for (const name of names) {
    groups.push({
      key: `project:${name || '<unsorted>'}`,
      name: name || SESSION_GROUP_UNSORTED,
      sessions: projects.get(name) || [],
    });
  }
  return groups;
}

/**
 * UiSafety.projectForNewSession: blank, 未分类 and the fixed group names mean
 * "no project". Anything else is a user project name.
 */
export function projectForSession(groupName?: string | null): string {
  const name = (groupName || '').trim();
  if (!name || name === SESSION_GROUP_UNSORTED || name === SESSION_GROUP_PINNED || name === SESSION_GROUP_DELEGATED || name === SESSION_GROUP_WORKER) return '';
  return name;
}

/** User project names A–Z, for the group picker. */
export function sessionProjects(sessions: GroupableSession[]): string[] {
  const names = new Set<string>();
  for (const session of sessions) {
    const name = projectForSession(session.project);
    if (name) names.add(name);
  }
  return [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}
