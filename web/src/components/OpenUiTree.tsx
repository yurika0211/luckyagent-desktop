import { useEffect, useMemo, useState } from 'react';
import { Markdown } from './Markdown';
import {
  ACTIONS_COLLAPSED,
  ACTIONS_EXPANDED,
  CHART_KIND_CHIPS,
  LIST_COLLAPSED,
  LIST_EXPANDED,
  TABLE_COLLAPSED,
  TABLE_EXPANDED,
  canSendAction,
  caption,
  chartApplyValues,
  chartContract,
  chartDraft,
  chartKind,
  chartLabels,
  chartRange,
  chartReadout,
  chartSeries,
  clip,
  columnWidth,
  displayUnits,
  draftAction,
  heading,
  imageSource,
  latToTileY,
  listItems,
  lonToTileX,
  mapPoints,
  mapTiles,
  mixKinds,
  propString,
  safeLink,
  sortCycle,
  sortRows,
  sourceHost,
  svgDataUrl,
  tableData,
  windowAction,
  type ChartDraft,
  type ChartSeries,
  type OpenUiAction,
  type OpenUiNode,
  type OpenUiTree as Tree,
  type SortMode,
} from '../openui';

/** A server error that answered one chart Apply. `seq` lets the same text fire twice. */
export type OpenUiChartError = { widgetId: string; message: string; seq: number };

type TreeProps = {
  tree: Tree;
  /** False while the answer this tree hangs under is still streaming. */
  interactive: boolean;
  selectedWidgetId?: string;
  onAction: (treeId: string, widgetId: string, label: string) => boolean;
  /** Chart Apply. May be sent again; does not lock the Actions selection. */
  onChartApply: (action: OpenUiAction) => boolean;
  chartError?: OpenUiChartError | null;
  /** Maps a runtime `/api/...` file path to a URL this page can load. */
  resolveApiPath: (path: string) => string;
};

const SERIES_COLORS = ['var(--accent)', 'var(--info)', 'var(--warn)', 'var(--trace-1)', 'var(--viz-3)', 'var(--err)', 'var(--trace-3)'];

function newActionId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `ui-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function OpenUiTree({ tree, interactive, selectedWidgetId, onAction, onChartApply, chartError, resolveApiPath }: TreeProps) {
  if (!tree.nodes.length) return null;
  const canAct = interactive && tree.state !== 'streaming';
  return (
    <div className="openui-tree">
      {tree.state === 'streaming' ? <div className="openui-streaming">生成中</div> : null}
      {tree.nodes.map((node) => {
        const title = heading(node);
        const note = caption(node);
        const prompt = propString(node.props, 'prompt') || propString(node.props, 'question');
        const waiting = tree.state === 'waiting_input' && node.type === 'Actions';
        return (
          <section className={`openui-node openui-${node.type.toLowerCase()}`} key={node.id}>
            {title || note ? (
              <header className="openui-heading">
                {title ? <strong>{title}</strong> : null}
                {note ? <small>{note}</small> : null}
              </header>
            ) : null}
            {node.type === 'Actions' && prompt && prompt !== title ? <div className="openui-prompt">{prompt}</div> : null}
            <div className={waiting ? 'openui-body waiting' : 'openui-body'}>
              <NodeView
                node={node}
                treeId={tree.treeId}
                interactive={canAct}
                selectedWidgetId={selectedWidgetId}
                onAction={onAction}
                onChartApply={onChartApply}
                chartError={chartError}
                resolveApiPath={resolveApiPath}
              />
            </div>
          </section>
        );
      })}
    </div>
  );
}

type NodeProps = Omit<TreeProps, 'tree'> & { node: OpenUiNode; treeId: string };

function NodeView(props: NodeProps) {
  const { node } = props;
  switch (node.type) {
    case 'Table':
      return <TableView node={node} />;
    case 'List':
      return <ListView node={node} />;
    case 'Chart': {
      const version = chartContract(node)?.dataVersion ?? 0;
      // A newer data_version is an accepted Apply: start the chart fresh.
      return <ChartView key={`${node.id}:${version}`} {...props} />;
    }
    case 'Map':
      return <MapView node={node} />;
    case 'Citation':
      return <CitationView node={node} />;
    case 'Image':
      return <ImageView node={node} resolveApiPath={props.resolveApiPath} />;
    case 'Svg': {
      const url = svgDataUrl(propString(node.props, 'markup'));
      return url ? <img className="openui-svg" src={url} alt={heading(node) || '示意图'} /> : <div className="openui-muted">示意图</div>;
    }
    case 'Markdown':
      return <Markdown source={propString(node.props, 'text') || ''} />;
    case 'Actions':
      return <ActionsView {...props} />;
    default:
      return null;
  }
}

function MoreToggle({ extra, expanded, onExpand, unit }: { extra: number; expanded: boolean; onExpand: () => void; unit: string }) {
  if (extra <= 0) return null;
  if (expanded) return <div className="openui-muted">仍有 {extra} {unit}未显示</div>;
  return (
    <button type="button" className="openui-more" onClick={onExpand}>
      其余 {extra} {unit}
    </button>
  );
}

function TableView({ node }: { node: OpenUiNode }) {
  const [expanded, setExpanded] = useState(false);
  const [sort, setSort] = useState<{ column: number; mode: SortMode }>({ column: -1, mode: 'none' });
  const { columns, rows } = useMemo(() => tableData(node), [node]);
  const [shown, extra] = clip(rows, expanded ? TABLE_EXPANDED : TABLE_COLLAPSED);
  const body = sortRows(shown, sort.column, sort.mode);
  const width = Math.max(columns.length, ...shown.map((row) => row.length));
  const grid = columns.length ? [columns, ...shown] : shown;
  if (!width) return <div className="openui-muted">没有数据</div>;
  return (
    <>
      <div className="openui-table-wrap">
        <table className="openui-table">
          <colgroup>
            {Array.from({ length: width }, (_, i) => <col key={i} style={{ minWidth: columnWidth(grid, i) }} />)}
          </colgroup>
          {columns.length ? (
            <thead>
              <tr>
                {columns.map((label, i) => {
                  const mode = sort.column === i ? sort.mode : 'none';
                  return (
                    <th key={i} aria-sort={mode === 'asc' ? 'ascending' : mode === 'desc' ? 'descending' : 'none'}>
                      <button type="button" onClick={() => setSort({ column: i, mode: sortCycle(mode) })}>
                        {label}
                        <span className="openui-sort" aria-hidden="true">{mode === 'asc' ? '↑' : mode === 'desc' ? '↓' : ''}</span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {body.map((row, r) => (
              <tr key={r}>
                {Array.from({ length: width }, (_, c) => <td key={c}>{row[c] ?? ''}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <MoreToggle extra={extra} expanded={expanded} onExpand={() => setExpanded(true)} unit="行" />
    </>
  );
}

function ListView({ node }: { node: OpenUiNode }) {
  const [expanded, setExpanded] = useState(false);
  const items = useMemo(() => listItems(node), [node]);
  const [shown, extra] = clip(items, expanded ? LIST_EXPANDED : LIST_COLLAPSED);
  return (
    <>
      <ul className="openui-list">
        {shown.map((item, i) => (
          <li key={i}>
            <span>{item.label}</span>
            {item.detail ? <small>{item.detail}</small> : null}
          </li>
        ))}
      </ul>
      <MoreToggle extra={extra} expanded={expanded} onExpand={() => setExpanded(true)} unit="项" />
    </>
  );
}

function CitationView({ node }: { node: OpenUiNode }) {
  const source = propString(node.props, 'source') || '';
  const label = propString(node.props, 'title') || propString(node.props, 'label') || source || '来源';
  const host = sourceHost(source);
  const link = safeLink(source);
  const line = host && host !== label ? `${label} · ${host}` : label;
  const badge = <span className="openui-citation-badge" aria-hidden="true">{(host || label).slice(0, 1).toUpperCase()}</span>;
  return link ? (
    <a className="openui-citation" href={link} target="_blank" rel="noreferrer noopener">{badge}<span>{line}</span></a>
  ) : (
    <div className="openui-citation">{badge}<span>{line}</span></div>
  );
}

function ImageView({ node, resolveApiPath }: { node: OpenUiNode; resolveApiPath: (path: string) => string }) {
  const alt = propString(node.props, 'alt') || '';
  const credit = propString(node.props, 'credit') || propString(node.props, 'source');
  const src = imageSource(propString(node.props, 'src'), resolveApiPath);
  const line = [alt, credit].filter(Boolean).join(' · ');
  return (
    <figure className="openui-image">
      {src ? <img src={src} alt={alt} referrerPolicy="no-referrer" loading="lazy" /> : <div className="openui-muted">图片不可用</div>}
      {line ? <figcaption>{line}</figcaption> : null}
    </figure>
  );
}

function MapView({ node }: { node: OpenUiNode }) {
  const points = useMemo(() => mapPoints(node), [node]);
  const tiles = useMemo(() => mapTiles(points), [points]);
  if (!tiles.length) {
    return points.length ? (
      <ul className="openui-list">{points.map((p, i) => <li key={i}><span>{p.name}</span></li>)}</ul>
    ) : <div className="openui-muted">没有可定位的地点</div>;
  }
  const z = tiles[0].z;
  const minX = Math.min(...tiles.map((t) => t.x));
  const minY = Math.min(...tiles.map((t) => t.y));
  const cols = Math.max(...tiles.map((t) => t.x)) - minX + 1;
  const rows = Math.max(...tiles.map((t) => t.y)) - minY + 1;
  return (
    <>
      <div className="openui-map" style={{ aspectRatio: `${cols} / ${rows}`, maxWidth: cols * 160 }}>
        {tiles.map((t) => (
          <img
            key={t.url}
            src={t.url}
            alt=""
            draggable={false}
            referrerPolicy="no-referrer"
            style={{ left: `${((t.x - minX) / cols) * 100}%`, top: `${((t.y - minY) / rows) * 100}%`, width: `${100 / cols}%`, height: `${100 / rows}%` }}
          />
        ))}
        {points.map((p, i) => {
          if (p.lat === undefined || p.lng === undefined) return null;
          const x = (lonToTileX(p.lng, z) - minX) / cols;
          const y = (latToTileY(p.lat, z) - minY) / rows;
          if (x < 0 || x > 1 || y < 0 || y > 1) return null;
          return <span key={i} className="openui-pin" style={{ left: `${x * 100}%`, top: `${y * 100}%` }} title={p.name} />;
        })}
        <span className="openui-map-credit">© OpenStreetMap</span>
      </div>
      <ul className="openui-map-names">
        {points.map((p, i) => <li key={i}>{p.name}</li>)}
      </ul>
    </>
  );
}

function ActionsView({ node, treeId, interactive, selectedWidgetId, onAction }: NodeProps) {
  const [expanded, setExpanded] = useState(false);
  const raw = Array.isArray(node.props.items) ? node.props.items : [];
  const items = raw.map((item) => {
    const obj = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    const id = propString(obj, 'id') || node.id;
    return {
      id,
      label: propString(obj, 'label') || id,
      hint: propString(obj, 'description') || propString(obj, 'detail'),
    };
  });
  const [shown, extra] = clip(items, expanded ? ACTIONS_EXPANDED : ACTIONS_COLLAPSED);
  const chips = shown.length > 0 && shown.every((item) => !item.label.includes('\n') && displayUnits(item.label) <= 10);
  const canSend = interactive && canSendAction(node);
  return (
    <>
      <div className={chips ? 'openui-actions chips' : 'openui-actions rows'}>
        {shown.map((item, i) => {
          const selected = selectedWidgetId === item.id;
          return (
            <button
              key={`${item.id}-${i}`}
              type="button"
              className={selected ? 'openui-action selected' : 'openui-action'}
              disabled={!canSend}
              aria-pressed={selected}
              onClick={() => { if (canSend) onAction(treeId, item.id, item.label); }}
            >
              <span>{selected ? `✓ ${item.label}` : item.label}</span>
              {!chips && item.hint ? <small>{item.hint}</small> : null}
            </button>
          );
        })}
      </div>
      <MoreToggle extra={extra} expanded={expanded} onExpand={() => setExpanded(true)} unit="项" />
    </>
  );
}

// --- Chart ------------------------------------------------------------------

const W = 640;
const H = 240;

function niceRange(values: number[], zero: boolean): [number, number] {
  const finite = values.filter((v) => Number.isFinite(v));
  let lo = finite.length ? Math.min(...finite) : 0;
  let hi = finite.length ? Math.max(...finite) : 1;
  if (zero) {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  return [lo, hi];
}

function formatTick(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${(v / 1e3).toFixed(0)}k`;
  return Number.isInteger(v) ? String(v) : v.toFixed(abs < 10 ? 2 : 1);
}

type Drawn = { index: number; series: ChartSeries; kind: string };

function ChartCanvas({ drawn, labels, unit, onPick, picked }: {
  drawn: Drawn[];
  labels: string[];
  unit: string;
  onPick: (series: number, point: number) => void;
  picked: [number, number] | null;
}) {
  if (drawn.length === 1 && drawn[0].kind === 'pie') {
    const ser = drawn[0].series;
    const total = ser.values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    let angle = 0;
    const cx = W / 2;
    const cy = H / 2;
    const r = H / 2 - 16;
    return (
      <svg className="openui-chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ser.name}>
        {ser.values.map((v, i) => {
          const sweep = (Math.max(0, v) / total) * Math.PI * 2;
          const a0 = angle;
          angle += sweep;
          const p = (a: number) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
          const [x0, y0] = p(a0);
          const [x1, y1] = p(angle);
          const d = sweep >= Math.PI * 2 - 1e-6
            ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
            : `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${x1} ${y1} Z`;
          const on = picked && picked[0] === 0 && picked[1] === i;
          return (
            <path key={i} d={d} fill={SERIES_COLORS[i % SERIES_COLORS.length]} stroke="var(--surface)" strokeWidth={on ? 3 : 1.5} opacity={picked && !on ? 0.6 : 1} onClick={() => onPick(0, i)}>
              <title>{chartReadout(labels[i] || '', '', v, unit)}</title>
            </path>
          );
        })}
      </svg>
    );
  }

  const n = Math.max(1, ...drawn.map((d) => d.series.values.length));
  const hasRight = drawn.some((d) => d.series.yAxis === 'right');
  const left = 44;
  const right = hasRight ? 44 : 12;
  const top = 10;
  const bottom = 14;
  const pw = W - left - right;
  const ph = H - top - bottom;
  const anyBar = drawn.some((d) => d.kind === 'bar' || d.kind === 'area');
  const axis = (side: 'left' | 'right') => niceRange(drawn.filter((d) => d.series.yAxis === side || (!hasRight && side === 'left')).flatMap((d) => d.series.values), anyBar);
  const [lLo, lHi] = axis('left');
  const [rLo, rHi] = hasRight ? axis('right') : [lLo, lHi];
  const y = (v: number, side: 'left' | 'right') => {
    const [lo, hi] = side === 'right' && hasRight ? [rLo, rHi] : [lLo, lHi];
    return top + ph - ((v - lo) / (hi - lo)) * ph;
  };
  const slot = pw / n;
  const cx = (i: number) => left + slot * (i + 0.5);
  const bars = drawn.filter((d) => d.kind === 'bar');
  const barW = (slot * 0.72) / Math.max(1, bars.length);
  const scatterXs = drawn.filter((d) => d.kind === 'scatter').flatMap((d) => d.series.xs.filter(Number.isFinite));
  const [sxLo, sxHi] = niceRange(scatterXs, false);
  const sx = (d: Drawn, i: number) => {
    const xv = d.series.xs[i];
    if (scatterXs.length && Number.isFinite(xv)) return left + ((xv - sxLo) / (sxHi - sxLo)) * pw;
    return cx(i);
  };
  const ticks = [lLo, (lLo + lHi) / 2, lHi];
  return (
    <svg className="openui-chart-svg" viewBox={`0 0 ${W} ${H}`} role="img">
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={left} x2={W - right} y1={y(t, 'left')} y2={y(t, 'left')} stroke="var(--line)" strokeDasharray={i === 0 ? undefined : '3 4'} />
          <text x={left - 6} y={y(t, 'left') + 4} textAnchor="end" className="openui-tick">{formatTick(t)}</text>
          {hasRight ? <text x={W - right + 6} y={top + ph - (i / 2) * ph + 4} className="openui-tick">{formatTick(rLo + ((rHi - rLo) * i) / 2)}</text> : null}
        </g>
      ))}
      {drawn.map((d) => {
        const color = SERIES_COLORS[d.index % SERIES_COLORS.length];
        const side = d.series.yAxis;
        const vals = d.series.values;
        const pick = (i: number) => onPick(drawn.indexOf(d), i);
        const isPicked = (i: number) => !!picked && picked[0] === drawn.indexOf(d) && picked[1] === i;
        if (d.kind === 'bar') {
          const order = bars.indexOf(d);
          const [lo, hi] = side === 'right' && hasRight ? [rLo, rHi] : [lLo, lHi];
          const y0 = y(Math.min(hi, Math.max(lo, 0)), side);
          return (
            <g key={d.index}>
              {vals.map((v, i) => {
                const x = cx(i) - (slot * 0.72) / 2 + order * barW;
                const yy = y(v, side);
                return (
                  <rect key={i} x={x} y={Math.min(yy, y0)} width={Math.max(1, barW - 2)} height={Math.max(1, Math.abs(y0 - yy))} rx={2} fill={color} opacity={picked && !isPicked(i) ? 0.55 : 1} onClick={() => pick(i)}>
                    <title>{chartReadout(labels[i] || '', d.series.name, v, unit)}</title>
                  </rect>
                );
              })}
            </g>
          );
        }
        const pts = vals.map((v, i) => [d.kind === 'scatter' ? sx(d, i) : cx(i), y(v, side)] as const);
        const path = pts.map(([px, py], i) => `${i ? 'L' : 'M'} ${px.toFixed(1)} ${py.toFixed(1)}`).join(' ');
        return (
          <g key={d.index}>
            {d.kind === 'area' && pts.length ? (
              <path d={`${path} L ${pts[pts.length - 1][0]} ${top + ph} L ${pts[0][0]} ${top + ph} Z`} fill={color} opacity={0.16} />
            ) : null}
            {d.kind !== 'scatter' ? <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" /> : null}
            {pts.map(([px, py], i) => (
              <g key={i} onClick={() => pick(i)} className="openui-hit">
                <circle cx={px} cy={py} r={12} fill="transparent" />
                <circle cx={px} cy={py} r={isPicked(i) ? 5 : d.kind === 'scatter' ? 4 : 2.5} fill={color} />
                <title>{chartReadout(labels[i] || '', d.series.name, vals[i], unit)}</title>
              </g>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/** First, middle and last label, as Android's axis row. */
function axisLabels(labels: string[]): string[] {
  const named = labels.filter(Boolean);
  if (!named.length) return [];
  if (labels.length <= 3) return labels;
  return [labels[0], labels[Math.floor(labels.length / 2)], labels[labels.length - 1]];
}

function ChartView({ node, treeId, onChartApply, chartError }: NodeProps) {
  const rawSeries = useMemo(() => chartSeries(node).filter((s) => s.values.length), [node]);
  const contract = useMemo(() => chartContract(node), [node]);
  const range = useMemo(() => chartRange(node), [node]);
  const fullLabels = useMemo(() => chartLabels(node), [node]);
  const unit = propString(node.props, 'unit') || '';
  const pointCount = Math.max(0, ...rawSeries.map((s) => s.values.length));
  const first = rawSeries[0]?.values || [];
  const resolvedKind = chartKind(propString(node.props, 'kind') || '', first.length, first.reduce((a, b) => a + b, 0));
  const [chosenKind, setChosenKind] = useState(resolvedKind);
  const [windowSize, setWindowSize] = useState(range?.value ?? pointCount);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [picked, setPicked] = useState<[number, number] | null>(null);
  const [readout, setReadout] = useState('');
  const [phase, setPhase] = useState<'complete' | 'loading' | 'error'>('complete');
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState<ChartDraft | null>(null);

  useEffect(() => {
    if (!chartError || chartError.widgetId !== node.id || phase !== 'loading') return;
    setPhase('error');
    setMessage(chartError.message || '计算失败');
    // Only a fresh error (new seq) moves the phase.
  }, [chartError?.seq]);

  const usable = rawSeries.some((s) => s.values.some((v) => v !== 0 && !Number.isNaN(v)));
  if (!rawSeries.length || !pointCount || !usable) return <div className="openui-muted">没有可显示的数据</div>;

  const size = Math.min(pointCount, Math.max(1, Math.trunc(windowSize)));
  const start = pointCount - size;
  const cropped = rawSeries.map((s) => ({ ...s, values: s.values.slice(start, start + size), xs: s.xs.slice(start, start + size) }));
  const labels = Array.from({ length: size }, (_, i) => fullLabels[start + i] ?? '');
  const visible = cropped.map((s, index) => ({ s, index })).filter(({ index }) => !hidden.has(index));
  const firstVisible = visible[0]?.s.values || [];
  const kinds = mixKinds(chosenKind, resolvedKind, visible.map(({ s }) => s.kind))
    .map((k) => chartKind(k, firstVisible.length, firstVisible.reduce((a, b) => a + b, 0)));
  const pie = kinds.length === 1 && kinds[0] === 'pie';
  const drawn: Drawn[] = pie
    ? visible.slice(0, 1).map(({ s, index }) => ({ index, series: s, kind: 'pie' }))
    : visible.map(({ s, index }, i) => ({ index, series: s, kind: kinds[i] || 'bar' }));

  const resetPick = () => { setPicked(null); setReadout(''); };
  const pick = (seriesIdx: number, pointIdx: number) => {
    const d = drawn[seriesIdx];
    const value = d?.series.values[pointIdx];
    if (value === undefined) return;
    setPicked([seriesIdx, pointIdx]);
    setReadout(pie ? chartReadout(labels[pointIdx] || d.series.name, '', value, unit) : chartReadout(labels[pointIdx] || '', d.series.name, value, unit));
  };

  const send = (action: OpenUiAction | null) => {
    if (!action) return;
    if (onChartApply(action)) {
      setPhase('loading');
      setMessage('');
    } else {
      setPhase('error');
      setMessage('无法发给模型');
    }
  };

  const canForm = !!contract && contract.editable && contract.fields.length > 0;
  return (
    <div className="openui-chart">
      {phase === 'loading' || (phase === 'error' && message) ? (
        <div className={phase === 'error' ? 'openui-chart-status error' : 'openui-chart-status'}>{phase === 'loading' ? '正在计算' : message}</div>
      ) : null}
      <div className="openui-chart-bar">
        <div className="openui-chips" role="group" aria-label="图表类型">
          {CHART_KIND_CHIPS.map(([id, label]) => (
            <button key={id} type="button" className={chosenKind === id ? 'on' : ''} aria-pressed={chosenKind === id} onClick={() => { setChosenKind(id); resetPick(); }}>
              {label}
            </button>
          ))}
        </div>
        {canForm && !draft ? (
          <button type="button" className="openui-more" disabled={phase === 'loading'} onClick={() => setDraft(chartDraft(contract))}>参数</button>
        ) : null}
      </div>
      {draft && contract ? (
        <div className="openui-chart-form">
          {contract.note ? <p className="openui-muted">{contract.note}</p> : null}
          {contract.fields.map((field) => (
            <label key={field.id}>
              <span>{field.label}{field.agentFilled ? <small> · 模型填写</small> : null}</span>
              {field.options.length ? (
                <select value={draft.fields[field.id] ?? ''} onChange={(e) => setDraft({ ...draft, fields: { ...draft.fields, [field.id]: e.target.value } })}>
                  <option value="">—</option>
                  {field.options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                </select>
              ) : (
                <input value={draft.fields[field.id] ?? ''} onChange={(e) => setDraft({ ...draft, fields: { ...draft.fields, [field.id]: e.target.value } })} />
              )}
            </label>
          ))}
          <div className="openui-chart-form-actions">
            <button type="button" className="openui-more" onClick={() => setDraft(null)}>取消</button>
            <button
              type="button"
              className="openui-apply"
              disabled={phase === 'loading'}
              onClick={() => send(draftAction(draft, treeId, node.id, newActionId()))}
            >
              应用
            </button>
          </div>
        </div>
      ) : null}
      {readout ? <div className="openui-readout">{readout}</div> : null}
      <div className="openui-legend">
        {cropped.map((s, i) => {
          const off = hidden.has(i);
          return (
            <button key={i} type="button" className={off ? 'off' : ''} aria-pressed={!off} onClick={() => {
              const next = new Set(hidden);
              if (off) next.delete(i);
              else next.add(i);
              setHidden(next);
              resetPick();
            }}>
              <i style={{ background: off ? 'var(--line-strong)' : SERIES_COLORS[i % SERIES_COLORS.length] }} />
              {s.name}
            </button>
          );
        })}
      </div>
      {drawn.length ? (
        <>
          <ChartCanvas drawn={drawn} labels={labels} unit={unit} onPick={pick} picked={picked} />
          {!pie ? (
            <div className="openui-axis">{axisLabels(labels).map((l, i) => <span key={i}>{l}</span>)}</div>
          ) : (
            <div className="openui-legend pie">
              {firstVisible.map((v, i) => (
                <span key={i}><i style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} />{labels[i] || `#${i + 1}`} {formatTick(v)}{unit}</span>
              ))}
            </div>
          )}
        </>
      ) : <div className="openui-muted">没有可显示的数据</div>}
      {range && pointCount > 1 ? (
        <div className="openui-range">
          <input
            type="range"
            min={range.min}
            max={Math.max(range.min, Math.min(range.max, pointCount))}
            step={range.step}
            value={Math.min(Math.max(windowSize, range.min), Math.min(range.max, pointCount))}
            aria-label="显示最近的点数"
            onChange={(e) => { setWindowSize(Number(e.target.value)); resetPick(); }}
          />
          <span className="openui-muted">{size} / {pointCount}</span>
          {contract?.mode !== 'data' ? (
            <button
              type="button"
              className="openui-apply"
              disabled={phase === 'loading'}
              onClick={() => send(windowAction(contract, treeId, node.id, chartApplyValues(size, chosenKind), newActionId()))}
            >
              应用这些参数
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
