/**
 * OpenUI (Intelligent UI) trees, ported from the Android client's
 * OpenUiCatalog.kt. The server owns the protocol: it sends `ui_delta` frames
 * and stores `present_ui` calls in history. This module only validates and
 * reshapes what arrived; it never invents a tree.
 */

export type OpenUiNode = {
  id: string;
  type: string;
  policy: string;
  props: Record<string, unknown>;
  children: string[];
};

export type OpenUiTree = {
  treeId: string;
  state: string;
  nodes: OpenUiNode[];
  patch: boolean;
};

const CATALOG = new Set(['Table', 'Chart', 'List', 'Actions', 'Image', 'Svg', 'Citation', 'Map', 'Markdown']);
const CLOSED_STATES = new Set(['complete', 'waiting_input']);

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** A JSON primitive as text, like kotlinx `contentOrNull`. Objects and arrays are not text. */
function primitive(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return undefined;
}

/** Non-blank primitive text under [key]. */
export function propString(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  if (!obj) return undefined;
  const text = primitive(obj[key]);
  return text !== undefined && text.trim() ? text : undefined;
}

export function propStringList(obj: Record<string, unknown> | undefined, key: string): string[] {
  const value = obj?.[key];
  if (Array.isArray(value)) return value.flatMap((item) => (primitive(item) === undefined ? [] : [primitive(item) as string]));
  const one = primitive(value);
  return one === undefined ? [] : [one];
}

function propNumber(obj: Record<string, unknown> | undefined, key: string): number | undefined {
  const text = primitive(obj?.[key]);
  if (text === undefined || !text.trim()) return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

function propBool(obj: Record<string, unknown> | undefined, key: string): boolean | undefined {
  const text = primitive(obj?.[key])?.trim().toLowerCase();
  if (text === 'true') return true;
  if (text === 'false') return false;
  return undefined;
}

/** Validates a `ui_delta` payload. Null without a tree_id; unknown node types are dropped. */
export function asOpenUiTree(value: unknown): OpenUiTree | null {
  if (!isObject(value)) return null;
  const treeId = propString(value, 'tree_id');
  if (!treeId) return null;
  const rawNodes = Array.isArray(value.nodes) ? value.nodes : [];
  const nodes = rawNodes.flatMap((item): OpenUiNode[] => {
    if (!isObject(item)) return [];
    const node: OpenUiNode = {
      id: propString(item, 'id') || '',
      type: propString(item, 'type') || '',
      policy: propString(item, 'policy') || 'inspect',
      props: isObject(item.props) ? item.props : {},
      children: propStringList(item, 'children'),
    };
    return node.id.trim() && CATALOG.has(node.type) ? [node] : [];
  });
  return {
    treeId,
    state: propString(value, 'state') || 'streaming',
    nodes,
    patch: primitive(value.patch) === 'true',
  };
}

/**
 * Rebuilds a closed tree from a stored `present_ui` call. A half-streamed tree
 * stays out: history only restores `complete` and `waiting_input`.
 */
export function openUiTreeFromToolArguments(args?: string): OpenUiTree | null {
  const raw = String(args || '').trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const inner = isObject(parsed) && parsed.tree !== undefined ? parsed.tree : parsed;
  const tree = asOpenUiTree(inner);
  if (!tree || !tree.nodes.length) return null;
  return CLOSED_STATES.has(tree.state) ? tree : null;
}

export const LIST_COLLAPSED = 12;
export const LIST_EXPANDED = 40;
export const TABLE_COLLAPSED = 8;
export const TABLE_EXPANDED = 40;
export const ACTIONS_COLLAPSED = 4;
export const ACTIONS_EXPANDED = 40;

export function heading(node: OpenUiNode): string | undefined {
  return propString(node.props, 'title') || propString(node.props, 'heading') || propString(node.props, 'name');
}

export function caption(node: OpenUiNode): string | undefined {
  return propString(node.props, 'caption') || propString(node.props, 'description') || propString(node.props, 'subtitle');
}

/** Only Actions send; every other node is local inspect. */
export function canSendAction(node: OpenUiNode): boolean {
  return node.type === 'Actions';
}

/** Shown items plus how many were left out. */
export function clip<T>(items: T[], max: number): [T[], number] {
  const limit = Math.max(0, max);
  return [items.slice(0, limit), Math.max(0, items.length - limit)];
}

function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2329 && code <= 0x232a) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f200 && code <= 0x1f251) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

/** Latin counts 1, CJK and fullwidth count 2. */
export function displayUnits(text: string): number {
  let units = 0;
  for (const ch of text) units += isWide(ch.codePointAt(0) || 0) ? 2 : 1;
  return units;
}

export function columnWidth(grid: string[][], column: number, cap = 280): number {
  const units = grid.reduce((max, row) => Math.max(max, displayUnits(row[column] || '')), 0);
  return Math.min(cap, Math.max(64, units * 8 + 16));
}

export type ListItem = { label: string; detail?: string };

export function listItems(node: OpenUiNode): ListItem[] {
  const raw = node.props.items;
  if (!Array.isArray(raw)) return propStringList(node.props, 'items').map((label) => ({ label }));
  return raw.flatMap((item): ListItem[] => {
    if (isObject(item)) {
      const label = propString(item, 'label') || propString(item, 'text');
      if (!label) return [];
      return [{ label, detail: listDetail(item, label) }];
    }
    const text = primitive(item);
    return text === undefined ? [] : [{ label: text }];
  });
}

/** A copy of the label is not a detail. */
export function listDetail(item: unknown, label: string): string | undefined {
  if (!isObject(item)) return undefined;
  const text = propString(item, 'text');
  return propString(item, 'detail') || propString(item, 'description') || (text !== label ? text : undefined);
}

/** Header (when present) plus every body row as text. */
export function tableData(node: OpenUiNode): { columns: string[]; rows: string[][] } {
  const columns = propStringList(node.props, 'columns');
  const raw = Array.isArray(node.props.rows) ? node.props.rows : [];
  const rows = raw.map((row) => {
    if (Array.isArray(row) && row.every((cell) => primitive(cell) !== undefined || cell === null)) {
      return row.map((cell) => primitive(cell) ?? 'null');
    }
    return [JSON.stringify(row)];
  });
  return { columns, rows };
}

export type SortMode = 'none' | 'asc' | 'desc';

export function sortCycle(mode: SortMode): SortMode {
  return mode === 'none' ? 'asc' : mode === 'asc' ? 'desc' : 'none';
}

function asFloat(text: string | undefined): number | null {
  const t = (text ?? '').trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const zhCollator = new Intl.Collator('zh-CN');

/** Numeric when at least half the rows parse; otherwise Chinese collation. */
export function sortRows(rows: string[][], column: number, mode: SortMode): string[][] {
  if (mode === 'none' || !rows.length || column < 0) return rows;
  const numeric = rows.filter((row) => asFloat(row[column]) !== null).length >= Math.max(1, Math.floor(rows.length / 2));
  const sorted = [...rows].sort((left, right) => {
    const a = left[column] ?? '';
    const b = right[column] ?? '';
    let cmp: number;
    if (numeric) {
      const fa = asFloat(a);
      const fb = asFloat(b);
      if (fa === null && fb === null) cmp = a < b ? -1 : a > b ? 1 : 0;
      else if (fa === null) cmp = 1;
      else if (fb === null) cmp = -1;
      else cmp = fa - fb;
    } else {
      cmp = zhCollator.compare(a, b);
    }
    return mode === 'desc' ? -cmp : cmp;
  });
  return sorted;
}

// --- Map --------------------------------------------------------------------

export type MapPoint = { name: string; lat?: number; lng?: number };
export type MapTile = { x: number; y: number; z: number; url: string };

const TILE_HOST = 'https://tile.openstreetmap.org';

export function lonToTileX(lon: number, z: number): number {
  const n = 2 ** Math.min(22, Math.max(0, z));
  return ((lon + 180) / 360) * n;
}

export function latToTileY(lat: number, z: number): number {
  const n = 2 ** Math.min(22, Math.max(0, z));
  const clamped = Math.min(85.05112878, Math.max(-85.05112878, lat));
  const rad = (clamped * Math.PI) / 180;
  const raw = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return Math.min(n - 1, Math.max(0, raw));
}

function located(points: MapPoint[]): Array<Required<MapPoint>> {
  return points.filter((p): p is Required<MapPoint> => p.lat !== undefined && p.lng !== undefined);
}

/** z in 2..16; a single point stays at 12. */
export function mapZoom(points: MapPoint[]): number {
  const list = located(points);
  if (list.length <= 1) return 12;
  const lats = list.map((p) => p.lat);
  const lngs = list.map((p) => p.lng);
  const span = Math.max(1e-6, Math.max(Math.max(...lats) - Math.min(...lats), Math.max(...lngs) - Math.min(...lngs)));
  for (let zoom = 16; zoom > 2; zoom -= 1) {
    if (span / (360 / 2 ** zoom) <= 3.5) return zoom;
  }
  return 2;
}

/** OSM tiles covering the located points, padded by one and capped at 4×4. */
export function mapTiles(points: MapPoint[], z = 0, pad = 1): MapTile[] {
  const list = located(points);
  if (!list.length) return [];
  const zoom = z > 0 ? Math.min(16, Math.max(2, z)) : mapZoom(list);
  const n = 2 ** zoom;
  const xs = list.map((p) => lonToTileX(p.lng, zoom));
  const ys = list.map((p) => latToTileY(p.lat, zoom));
  let minX = Math.trunc(Math.min(...xs)) - pad;
  let maxX = Math.trunc(Math.max(...xs)) + pad;
  let minY = Math.trunc(Math.min(...ys)) - pad;
  let maxY = Math.trunc(Math.max(...ys)) + pad;
  if (maxX - minX > 3) {
    const mid = Math.trunc((minX + maxX) / 2);
    minX = mid - 1;
    maxX = mid + 2;
  }
  if (maxY - minY > 3) {
    const mid = Math.trunc((minY + maxY) / 2);
    minY = mid - 1;
    maxY = mid + 2;
  }
  const fit = (v: number) => Math.min(n - 1, Math.max(0, v));
  minX = fit(minX);
  maxX = fit(maxX);
  minY = fit(minY);
  maxY = fit(maxY);
  const tiles: MapTile[] = [];
  for (let ty = minY; ty <= maxY; ty += 1) {
    for (let tx = minX; tx <= maxX; tx += 1) tiles.push({ x: tx, y: ty, z: zoom, url: `${TILE_HOST}/${zoom}/${tx}/${ty}.png` });
  }
  return tiles;
}

export function mapPoints(node: OpenUiNode): MapPoint[] {
  const raw = node.props.points;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): MapPoint[] => {
    if (isObject(item)) {
      const lat = propNumber(item, 'lat') ?? propNumber(item, 'latitude');
      const lng = propNumber(item, 'lng') ?? propNumber(item, 'lon') ?? propNumber(item, 'longitude');
      const coords = [lat, lng].filter((v) => v !== undefined).join(', ');
      const name = propString(item, 'name') || propString(item, 'label') || propString(item, 'title') || coords;
      return [{ name, lat, lng }];
    }
    const text = primitive(item);
    return text === undefined ? [] : [{ name: text }];
  });
}

// --- Citation, image, svg ---------------------------------------------------

/** http(s) links only; anything else is plain text. */
export function safeLink(source: string | undefined): string | undefined {
  const text = String(source || '').trim();
  if (!/^https?:\/\//i.test(text)) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function sourceHost(source: string | undefined): string | undefined {
  const link = safeLink(source);
  return link ? new URL(link).host || undefined : undefined;
}

/**
 * Image sources the card may load: web images, inline raster data, and the
 * runtime's own `/api/...` files (mapped by [mapApiPath]). Everything else is dropped.
 */
export function imageSource(src: string | undefined, mapApiPath: (path: string) => string): string | undefined {
  const text = String(src || '').trim();
  if (!text) return undefined;
  if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(text)) return text;
  if (text.startsWith('/api/')) return mapApiPath(text);
  return safeLink(text);
}

const SVG_MAX = 200_000;

/**
 * The markup as a data URL for an <img>. An SVG loaded as an image runs no
 * script and fetches nothing, so it stays a static picture.
 */
export function svgDataUrl(markup: string | undefined): string | undefined {
  const text = String(markup || '').trim();
  if (!text || text.length > SVG_MAX || !/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)) return undefined;
  const withNs = /xmlns=/.test(text.slice(0, text.indexOf('>') + 1)) ? text : text.replace(/^(<\?xml[^>]*>\s*)?<svg/i, '$1<svg xmlns="http://www.w3.org/2000/svg"');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withNs)}`;
}

// --- Chart ------------------------------------------------------------------

export const CHART_KINDS = ['bar', 'line', 'area', 'pie', 'scatter'] as const;
const CHART_KIND_SET = new Set<string>(CHART_KINDS);

export const CHART_KIND_CHIPS: Array<[string, string]> = [
  ['bar', '柱'],
  ['line', '折'],
  ['area', '面积'],
  ['pie', '饼'],
  ['scatter', '散点'],
  ['mix', '混'],
];

export type ChartSeries = {
  name: string;
  values: number[];
  xs: number[];
  /** Whitelisted draw kind, or undefined to follow the chip. */
  kind?: string;
  yAxis: 'left' | 'right';
};

/** Unknown kinds draw as bars; a pie over six slices or with a non-positive sum does too. */
export function chartKind(kind: string, sliceCount: number, sum: number): string {
  const normalized = kind.trim().toLowerCase();
  const resolved = CHART_KIND_SET.has(normalized) ? normalized : 'bar';
  if (resolved === 'pie' && (sliceCount > 6 || !(sum > 0))) return 'bar';
  return resolved;
}

export function seriesKind(kind: string | undefined): string | undefined {
  const normalized = String(kind || '').trim().toLowerCase();
  return CHART_KIND_SET.has(normalized) ? normalized : undefined;
}

export function seriesYAxis(yAxis: string | undefined): 'left' | 'right' {
  return String(yAxis || '').trim().toLowerCase() === 'right' ? 'right' : 'left';
}

/** Per-series draw kinds. A pie anywhere isolates to one pie. */
export function mixKinds(chosenKind: string, resolvedKind: string, kinds: Array<string | undefined>): string[] {
  const fallback = seriesKind(resolvedKind) || 'bar';
  const chip = chosenKind.trim().toLowerCase();
  if (chip === 'pie') return ['pie'];
  const usingMix = chip === 'mix';
  const out = kinds.map((raw) => (usingMix ? seriesKind(raw) || fallback : seriesKind(chip) || fallback));
  if (usingMix && out.includes('pie')) return ['pie'];
  return out;
}

function numbers(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const n = asFloat(primitive(item));
    return n === null ? [] : [n];
  });
}

export function chartSeries(node: OpenUiNode): ChartSeries[] {
  const raw = node.props.series;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, i): ChartSeries[] => {
    if (isObject(item)) {
      const name = propString(item, 'name') || propString(item, 'label') || `系列 ${i + 1}`;
      const points = Array.isArray(item.points)
        ? item.points.flatMap((p): Array<[number, number]> => {
            if (!isObject(p)) return [];
            const x = propNumber(p, 'x');
            const y = propNumber(p, 'y') ?? propNumber(p, 'value');
            return x === undefined || y === undefined ? [] : [[x, y]];
          })
        : [];
      const values = points.length ? points.map((p) => p[1]) : numbers(item.values ?? item.data ?? item.y);
      const xs = points.length ? points.map((p) => p[0]) : numbers(item.x);
      return [{
        name,
        values,
        xs,
        kind: seriesKind(propString(item, 'kind')),
        yAxis: seriesYAxis(propString(item, 'yAxis') || propString(item, 'y_axis')),
      }];
    }
    const n = asFloat(primitive(item));
    return n === null ? [] : [{ name: '系列 1', values: [n], xs: [], yAxis: 'left' }];
  });
}

export function chartLabels(node: OpenUiNode): string[] {
  const labels = propStringList(node.props, 'labels');
  return labels.length ? labels : propStringList(node.props, 'categories');
}

export type ChartRange = { id: string; min: number; max: number; step: number; value: number };

/** First range/slider control the node carries. */
export function chartRange(node: OpenUiNode): ChartRange | null {
  const raw = node.props.controls ?? node.props.control;
  let obj: Record<string, unknown> | undefined;
  if (Array.isArray(raw)) {
    obj = raw.find((item): item is Record<string, unknown> => {
      if (!isObject(item)) return false;
      const type = (propString(item, 'type') || 'range').toLowerCase();
      return type === 'range' || type === 'slider';
    });
  } else if (isObject(raw)) {
    obj = raw;
  }
  if (!obj) return null;
  const type = propString(obj, 'type')?.toLowerCase();
  if (type && type !== 'range' && type !== 'slider') return null;
  const min = propNumber(obj, 'min') ?? 1;
  const max = propNumber(obj, 'max');
  if (max === undefined || max < min) return null;
  const rawStep = propNumber(obj, 'step') ?? 1;
  const step = rawStep > 0 ? rawStep : 1;
  const value = Math.min(max, Math.max(min, propNumber(obj, 'value') ?? max));
  return { id: propString(obj, 'id') || '', min, max, step, value };
}

/** Last [window] points; a non-positive window keeps everything. */
export function chartWindow(values: number[], labels: string[], window: number): [number[], string[]] {
  if (window <= 0 || values.length <= window) return [values, values.map((_, i) => labels[i] ?? '')];
  const start = values.length - window;
  return [values.slice(start), Array.from({ length: window }, (_, i) => labels[start + i] ?? '')];
}

export function chartApplyValues(window: number, kind: string, start?: number): Record<string, string> {
  const values: Record<string, string> = { window: String(Math.max(0, Math.trunc(window))), kind: kind.trim().toLowerCase() };
  if (start !== undefined) values.start = String(Math.max(0, Math.trunc(start)));
  return values;
}

/** Local inspect line. Chart taps never become ui_action. */
export function chartReadout(label: string, seriesName: string, value: number, unit: string): string {
  const number = Number.isNaN(value) ? '—' : Number.isInteger(value) ? String(value) : value.toFixed(1);
  const amount = [seriesName.trim(), number, unit.trim()].filter(Boolean).join(' ');
  return [label.trim(), amount].filter(Boolean).join(' · ');
}

export type ChartField = {
  id: string;
  label: string;
  role: string;
  type: string;
  value: string;
  agentFilled: boolean;
  options: string[];
};

export type ChartContract = {
  chartId: string;
  schemaVersion: number;
  dataVersion: number;
  mode: '' | 'data' | 'teaching';
  dataSource: string;
  editable: boolean;
  fields: ChartField[];
  note: string;
};

const CHART_ROLES = new Set(['x', 'y', 'group', 'aggregate']);

export function chartRoleLabel(role: string): string {
  return ({ x: '横轴', y: '纵轴', group: '分组', aggregate: '统计方式' } as Record<string, string>)[role] || role;
}

export function chartFields(node: OpenUiNode): ChartField[] {
  const raw = node.props.fields;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): ChartField[] => {
    if (!isObject(item)) return [];
    const role = (propString(item, 'role') || '').trim().toLowerCase();
    if (!CHART_ROLES.has(role)) return [];
    return [{
      id: (propString(item, 'id') || '').trim() || role,
      label: (propString(item, 'label') || '').trim() || chartRoleLabel(role),
      role,
      type: (propString(item, 'type') || '').trim().toLowerCase(),
      value: propString(item, 'value') || '',
      agentFilled: propBool(item, 'agent_filled') === true,
      options: propStringList(item, 'options'),
    }];
  });
}

/**
 * The lifecycle the server declared. No mode is a legacy, editable chart; `data`
 * is read-only and needs a source; `teaching` must be editable.
 */
export function chartContract(node: OpenUiNode): ChartContract | null {
  if (node.type.toLowerCase() !== 'chart') return null;
  const mode = (propString(node.props, 'mode') || '').trim().toLowerCase();
  if (mode && mode !== 'data' && mode !== 'teaching') return null;
  const schema = Math.trunc(propNumber(node.props, 'schema_version') ?? 1);
  const dataVersion = Math.trunc(propNumber(node.props, 'data_version') ?? 1);
  if (mode && (schema < 1 || dataVersion < 1)) return null;
  const source = propString(node.props, 'data_source') || '';
  if (mode === 'data' && !source) return null;
  const editable = mode === 'data' ? false : propBool(node.props, 'editable') !== false;
  if (mode === 'teaching' && !editable) return null;
  return {
    chartId: (propString(node.props, 'chart_id') || '').trim() || node.id,
    schemaVersion: schema,
    dataVersion,
    mode: mode as ChartContract['mode'],
    dataSource: source,
    editable,
    fields: chartFields(node),
    note: propString(node.props, 'binding_note') || propString(node.props, 'note') || '',
  };
}

export type ChartDraft = {
  chartId: string;
  schemaVersion: number;
  dataVersion: number;
  mode: string;
  fields: Record<string, string>;
};

export function chartDraft(contract: ChartContract, base: Record<string, string> = {}): ChartDraft {
  const seeded: Record<string, string> = {};
  for (const field of contract.fields) seeded[field.id] = field.value;
  return {
    chartId: contract.chartId,
    schemaVersion: contract.schemaVersion,
    dataVersion: contract.dataVersion,
    mode: contract.mode,
    fields: { ...seeded, ...base },
  };
}

export function draftValues(draft: ChartDraft): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(draft.fields)) if (value.trim()) values[key] = value;
  return values;
}

/** What goes into `ui_action.data`. Only ids and the widget's own values. */
export type OpenUiAction = {
  tree_id: string;
  widget_id: string;
  values: Record<string, string>;
  action_id?: string;
  chart_id?: string;
  schema_version?: number;
  data_version?: number;
  operation?: string;
};

/** Apply from the parameter form. Null unless the chart is versioned. */
export function draftAction(draft: ChartDraft, treeId: string, widgetId: string, actionId: string): OpenUiAction | null {
  if (!draft.chartId || draft.schemaVersion < 1 || draft.dataVersion < 1) return null;
  return {
    tree_id: treeId,
    widget_id: widgetId,
    values: draftValues(draft),
    action_id: actionId,
    chart_id: draft.chartId,
    schema_version: draft.schemaVersion,
    data_version: draft.dataVersion,
    operation: draft.mode === 'data' ? 'observe' : 'apply',
  };
}

/** Apply from the range slider and kind chips. */
export function windowAction(
  contract: ChartContract | null,
  treeId: string,
  widgetId: string,
  values: Record<string, string>,
  actionId: string,
): OpenUiAction {
  if (!contract) return { tree_id: treeId, widget_id: widgetId, values };
  return {
    tree_id: treeId,
    widget_id: widgetId,
    values,
    action_id: actionId,
    chart_id: contract.chartId,
    schema_version: contract.schemaVersion,
    data_version: contract.dataVersion,
    operation: 'apply',
  };
}

/** A server error belongs to the in-flight Apply when its request id matches or is missing. */
export function chartApplyErrorFor(requestId: string | undefined, chartActionId: string | undefined, message: string): string | null {
  const text = message.trim();
  const action = String(chartActionId || '').trim();
  if (!text || !action) return null;
  const request = String(requestId || '').trim();
  if (request && request !== action) return null;
  return text;
}

/**
 * The outbound frame. Built only from ids and widget values, so no key,
 * token or URL from the page can ride along.
 */
export function uiActionFrame(sessionId: string, id: string, action: OpenUiAction): string {
  const data: OpenUiAction = { tree_id: action.tree_id, widget_id: action.widget_id, values: { ...action.values } };
  if (action.action_id) data.action_id = action.action_id;
  if (action.chart_id) data.chart_id = action.chart_id;
  if (action.schema_version) data.schema_version = action.schema_version;
  if (action.data_version) data.data_version = action.data_version;
  if (action.operation) data.operation = action.operation;
  return JSON.stringify({ type: 'ui_action', id: action.action_id || id, session_id: sessionId, data });
}

type HistoryMessage = {
  role?: string;
  content?: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: Array<{ id?: string; name?: string; arguments?: string }>;
};

/**
 * History placement, as on Android: a stored `present_ui` call belongs to the
 * answer that follows it, usually the next assistant row with text. A user
 * turn in between drops it. Returns the index of that answer and the call ids
 * whose rows should not show as tool steps.
 */
export function historyOpenUi(messages: HistoryMessage[]): { trees: Map<number, OpenUiTree>; hiddenCallIds: Set<string> } {
  const trees = new Map<number, OpenUiTree>();
  const hiddenCallIds = new Set<string>();
  let pending: OpenUiTree | null = null;
  messages.forEach((msg, index) => {
    if (msg.role === 'user') pending = null;
    for (const call of msg.tool_calls || []) {
      if (call.name !== 'present_ui') continue;
      if (call.id) hiddenCallIds.add(call.id);
      const tree = openUiTreeFromToolArguments(call.arguments);
      if (tree) pending = tree;
    }
    if (pending && msg.role === 'assistant' && String(msg.content || '').trim()) {
      trees.set(index, pending);
      pending = null;
    }
  });
  return { trees, hiddenCallIds };
}

export function isPresentUiResult(msg: HistoryMessage, hiddenCallIds: Set<string>): boolean {
  return msg.role === 'tool' && (msg.name === 'present_ui' || (!!msg.tool_call_id && hiddenCallIds.has(msg.tool_call_id)));
}
