// Pure helpers for the schema-driven 服务器配置 page (mirrors RuntimeSettingsPanel.kt).

export type RuntimeConfigField = { path: string; type: string; default?: unknown; secret?: boolean; apply?: string };
export type RuntimeConfigSchema = { version?: number; fields?: RuntimeConfigField[]; groups?: Record<string, string[]> };
/** Reads a dotted path such as `agent.auto_approve` out of a config object. */
export function readPath(config: Record<string, unknown> | null | undefined, path: string): unknown {
  let node: unknown = config;
  for (const key of path.split('.')) {
    if (!node || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** Builds a nested patch object from dotted paths. */
export function buildPatch(values: Record<string, unknown>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(values)) {
    const keys = path.split('.');
    let node = root;
    keys.slice(0, -1).forEach((key) => {
      if (!node[key] || typeof node[key] !== 'object') node[key] = {};
      node = node[key] as Record<string, unknown>;
    });
    node[keys[keys.length - 1]] = value;
  }
  return root;
}

/**
 * Groups schema fields the way the Android 服务器配置 page does: by
 * `schema.groups` (hot / restart / anything else → 其他), falling back to each
 * field's `apply` when the server sends no groups.
 */
export function groupConfigFields(schema: RuntimeConfigSchema): { key: string; label: string; fields: RuntimeConfigField[] }[] {
  const fields = schema.fields || [];
  const byPath = new Map(fields.map((field) => [field.path, field]));
  const buckets: Record<'hot' | 'restart' | 'other', RuntimeConfigField[]> = { hot: [], restart: [], other: [] };
  const groups = schema.groups || {};
  const seen = new Set<string>();
  const place = (group: string, field: RuntimeConfigField) => {
    if (seen.has(field.path)) return;
    seen.add(field.path);
    buckets[group === 'hot' || group === 'restart' ? group : 'other'].push(field);
  };
  for (const group of Object.keys(groups).sort()) {
    for (const path of groups[group] || []) {
      const field = byPath.get(path);
      if (field) place(group, field);
    }
  }
  for (const field of fields) place(field.apply || 'unknown', field);
  return [
    { key: 'hot', label: '即时生效', fields: buckets.hot },
    { key: 'restart', label: '重启后生效', fields: buckets.restart },
    { key: 'other', label: '其他', fields: buckets.other },
  ].filter((group) => group.fields.length);
}

/** Parses an edited text value back into the field's schema type. */
export function parseFieldValue(type: string, raw: string): unknown {
  const text = raw.trim();
  switch (type) {
    case 'bool':
    case 'boolean':
      return text === 'true';
    case 'int':
    case 'integer':
    case 'float':
    case 'number': {
      const n = Number(text);
      if (!text || Number.isNaN(n)) throw new Error(`不是数字：${raw}`);
      return n;
    }
    case 'string':
      return raw;
    default:
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch {
        return raw;
      }
  }
}

export function formatFieldValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}
