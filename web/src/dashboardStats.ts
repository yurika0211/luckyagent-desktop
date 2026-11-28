// The old dashboard read /api/status and /api/data, which lh no longer serves
// (401 without a key, 404 with one). These are the lh endpoints that replace them.
import type { DashboardData, DashboardStatus } from './types';

export const DASHBOARD_PATHS = { stats: '/v1/stats', memory: '/v1/memory', tools: '/v1/tools' } as const;

type StatsBody = {
  provider?: string;
  model?: string;
  version?: string;
  total_requests?: number;
  start_time?: string;
};
type MemoryBody = { stats?: Record<string, number | null | undefined> | null };
type ToolsBody = { count?: number; tools?: unknown[] };

function memoryTotal(body: MemoryBody | null): number | undefined {
  const stats = body?.stats;
  if (!stats) return undefined;
  if (typeof stats.total === 'number') return stats.total;
  const tiers = ['short', 'medium', 'long'].map((key) => stats[key]).filter((n): n is number => typeof n === 'number');
  return tiers.length ? tiers.reduce((a, b) => a + b, 0) : undefined;
}

/** Any section may be null when its request failed; the rest still render. */
export function dashboardFromLh(
  stats: StatsBody | null,
  memory: MemoryBody | null,
  tools: ToolsBody | null,
): { status: DashboardStatus; data: DashboardData } {
  const toolCount = typeof tools?.count === 'number' ? tools.count : tools?.tools?.length;
  const status: DashboardStatus = {
    running: stats !== null,
    version: stats?.version,
    provider: stats?.provider,
    model: stats?.model,
    total_requests: stats?.total_requests,
    memory_total: memoryTotal(memory),
    tools_builtin_total: toolCount,
  };
  const data: DashboardData = {
    provider: stats?.provider,
    model: stats?.model,
    total_requests: stats?.total_requests,
    memory_total: status.memory_total,
    tools_total: toolCount,
  };
  return { status, data };
}
