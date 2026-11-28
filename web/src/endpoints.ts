// Saved runtime endpoints, ported from Android SettingsRepository
// (RuntimeEndpoint, runtime_endpoints, active_runtime_endpoint).
// Each endpoint is one computer: address, key, optional WebSocket URL and
// auth header style. The active one feeds the single live connection.

export type RuntimeEndpoint = {
  id: string;
  name: string;
  apiBase: string;
  apiKey: string;
  wsUrl: string;
  useBearer: boolean;
};

export type EndpointConnection = Pick<RuntimeEndpoint, 'apiBase' | 'apiKey' | 'wsUrl' | 'useBearer'>;

export const DEFAULT_ENDPOINT_ID = 'endpoint-default';

export function newEndpointId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2);
  return `endpoint-${random}`;
}

export function cleanEndpoint(endpoint: RuntimeEndpoint): RuntimeEndpoint {
  const apiBase = endpoint.apiBase.trim().replace(/\/+$/, '');
  return {
    id: endpoint.id,
    name: endpoint.name.trim() || hostLabel(apiBase) || '未命名',
    apiBase,
    apiKey: endpoint.apiKey.trim(),
    wsUrl: endpoint.wsUrl.trim(),
    useBearer: endpoint.useBearer !== false,
  };
}

/** "lh.example.com" from "https://lh.example.com/api", or the raw text when it is not a URL. */
export function hostLabel(apiBase: string): string {
  try {
    return new URL(apiBase).host;
  } catch {
    return apiBase.trim();
  }
}

function parseList(raw: string | null): RuntimeEndpoint[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const list: RuntimeEndpoint[] = [];
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      const apiBase = typeof row.apiBase === 'string' ? row.apiBase : '';
      if (!id || seen.has(id) || !apiBase.trim()) continue;
      seen.add(id);
      list.push(cleanEndpoint({
        id,
        name: typeof row.name === 'string' ? row.name : '',
        apiBase,
        apiKey: typeof row.apiKey === 'string' ? row.apiKey : '',
        wsUrl: typeof row.wsUrl === 'string' ? row.wsUrl : '',
        useBearer: row.useBearer !== false,
      }));
    }
    return list;
  } catch {
    return [];
  }
}

/**
 * The saved list, or one "默认" endpoint built from the legacy single
 * connection, as Android does on first read. Never empty.
 */
export function readEndpoints(raw: string | null, legacy: EndpointConnection): RuntimeEndpoint[] {
  const list = parseList(raw);
  if (list.length) return list;
  return [cleanEndpoint({ id: DEFAULT_ENDPOINT_ID, name: '默认', ...legacy })];
}

export function activeEndpoint(list: RuntimeEndpoint[], activeId: string | null | undefined): RuntimeEndpoint {
  return list.find((endpoint) => endpoint.id === activeId) || list[0];
}

/** Replace by id, or append. */
export function upsertEndpoint(list: RuntimeEndpoint[], endpoint: RuntimeEndpoint): RuntimeEndpoint[] {
  const clean = cleanEndpoint(endpoint);
  const index = list.findIndex((item) => item.id === clean.id);
  if (index < 0) return [...list, clean];
  const next = list.slice();
  next[index] = clean;
  return next;
}

/** Removes one endpoint. The last one stays: there is always a connection to show. */
export function removeEndpoint(list: RuntimeEndpoint[], id: string): RuntimeEndpoint[] {
  if (list.length <= 1) return list;
  return list.filter((item) => item.id !== id);
}

/**
 * Android legacyConnectionChanged: editing the live address or key in place
 * rewrites the active endpoint. Returns the same list when nothing changed.
 */
export function syncActiveEndpoint(list: RuntimeEndpoint[], activeId: string, live: EndpointConnection): RuntimeEndpoint[] {
  const current = activeEndpoint(list, activeId);
  if (!current) return list;
  const next = cleanEndpoint({ ...current, ...live, name: current.name });
  if (
    next.apiBase === current.apiBase &&
    next.apiKey === current.apiKey &&
    next.wsUrl === current.wsUrl &&
    next.useBearer === current.useBearer
  ) {
    return list;
  }
  if (!next.apiBase) return list;
  return list.map((item) => (item.id === current.id ? next : item));
}

/**
 * The stored form. When a desktop shell keeps the key in its secret store,
 * keys stay out of page storage (keepKeys false).
 */
export function serializeEndpoints(list: RuntimeEndpoint[], keepKeys: boolean): string {
  return JSON.stringify(list.map((endpoint) => (keepKeys ? endpoint : { ...endpoint, apiKey: '' })));
}

export function authLabel(endpoint: Pick<RuntimeEndpoint, 'apiKey' | 'useBearer'>): string {
  if (!endpoint.apiKey.trim()) return '没有密钥';
  return endpoint.useBearer ? 'Bearer' : 'X-API-Key';
}
