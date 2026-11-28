import test from 'node:test';
import assert from 'node:assert/strict';
import {
  asOpenUiTree,
  chartApplyErrorFor,
  chartApplyValues,
  chartContract,
  chartDraft,
  chartKind,
  chartRange,
  chartReadout,
  chartSeries,
  chartWindow,
  clip,
  columnWidth,
  displayUnits,
  draftAction,
  historyOpenUi,
  imageSource,
  isPresentUiResult,
  listItems,
  mapPoints,
  mapTiles,
  mapZoom,
  mixKinds,
  openUiTreeFromToolArguments,
  safeLink,
  seriesKind,
  seriesYAxis,
  sortCycle,
  sortRows,
  sourceHost,
  svgDataUrl,
  tableData,
  uiActionFrame,
  windowAction,
  type OpenUiNode,
} from './openui.ts';

const node = (type: string, props: Record<string, unknown>, id = 'n1'): OpenUiNode => ({ id, type, policy: 'inspect', props, children: [] });

test('ui_delta keeps catalog nodes only and needs a tree id', () => {
  assert.equal(asOpenUiTree({ nodes: [] }), null);
  assert.equal(asOpenUiTree('x'), null);
  const tree = asOpenUiTree({
    tree_id: 't1',
    nodes: [
      { id: 'a', type: 'Table', props: { columns: ['x'] } },
      { id: '', type: 'List' },
      { id: 'b', type: 'Script' },
      { id: 'c', type: 'Markdown', props: 'bad' },
      'junk',
    ],
  });
  assert.ok(tree);
  assert.equal(tree.state, 'streaming');
  assert.deepEqual(tree.nodes.map((n) => n.id), ['a', 'c']);
  assert.deepEqual(tree.nodes[1].props, {});
  assert.equal(tree.nodes[0].policy, 'inspect');
});

test('history restores only closed trees from present_ui arguments', () => {
  const nodes = [{ id: 'a', type: 'List', props: { items: ['x'] } }];
  assert.equal(openUiTreeFromToolArguments(JSON.stringify({ tree: { tree_id: 't', state: 'complete', nodes } }))?.treeId, 't');
  assert.equal(openUiTreeFromToolArguments(JSON.stringify({ tree_id: 't', state: 'waiting_input', nodes }))?.state, 'waiting_input');
  assert.equal(openUiTreeFromToolArguments(JSON.stringify({ tree_id: 't', state: 'streaming', nodes })), null);
  assert.equal(openUiTreeFromToolArguments(JSON.stringify({ tree_id: 't', state: 'complete', nodes: [] })), null);
  assert.equal(openUiTreeFromToolArguments('{oops'), null);
  assert.equal(openUiTreeFromToolArguments(''), null);
});

test('history tree hangs under the next answer and a user turn drops it', () => {
  const args = JSON.stringify({ tree_id: 't', state: 'complete', nodes: [{ id: 'a', type: 'Markdown', props: { text: 'hi' } }] });
  const messages = [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'present_ui', arguments: args }] },
    { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    { role: 'assistant', content: 'answer' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c2', name: 'present_ui', arguments: args }] },
    { role: 'user', content: 'next' },
    { role: 'assistant', content: 'later' },
  ];
  const { trees, hiddenCallIds } = historyOpenUi(messages);
  assert.deepEqual([...trees.keys()], [3]);
  assert.ok(hiddenCallIds.has('c1') && hiddenCallIds.has('c2'));
  assert.equal(isPresentUiResult(messages[2], hiddenCallIds), true);
  assert.equal(isPresentUiResult({ role: 'tool', name: 'present_ui' }, new Set()), true);
  assert.equal(isPresentUiResult({ role: 'tool', name: 'bash', tool_call_id: 'zz' }, hiddenCallIds), false);
});

test('display units count CJK as two and column width clamps', () => {
  assert.equal(displayUnits('ab'), 2);
  assert.equal(displayUnits('中文'), 4);
  assert.equal(displayUnits('😀'), 2);
  assert.equal(columnWidth([['a']], 0), 64);
  assert.equal(columnWidth([['中文中文中文中文']], 0), 16 * 8 + 16);
  assert.equal(columnWidth([['x'.repeat(100)]], 0), 280);
});

test('clip returns shown items and the rest count', () => {
  assert.deepEqual(clip([1, 2, 3, 4, 5], 4), [[1, 2, 3, 4], 1]);
  assert.deepEqual(clip([1], 4), [[1], 0]);
});

test('list items accept objects and strings; a copied label is not a detail', () => {
  const items = listItems(node('List', { items: [{ label: 'A', detail: 'd' }, { text: 'B' }, 'C', { label: 'D', text: 'D' }, {}] }));
  assert.deepEqual(items, [
    { label: 'A', detail: 'd' },
    { label: 'B', detail: undefined },
    { label: 'C' },
    { label: 'D', detail: undefined },
  ]);
});

test('table data reads columns and primitive rows; sort cycles and is numeric when half parse', () => {
  const { columns, rows } = tableData(node('Table', { columns: ['名', '值'], rows: [['乙', 10], ['甲', '2'], ['丙', 'n/a'], { bad: 1 }] }));
  assert.deepEqual(columns, ['名', '值']);
  assert.deepEqual(rows[3], ['{"bad":1}']);
  assert.equal(sortCycle('none'), 'asc');
  assert.equal(sortCycle('asc'), 'desc');
  assert.equal(sortCycle('desc'), 'none');
  const body = rows.slice(0, 3);
  assert.deepEqual(sortRows(body, 1, 'asc').map((r) => r[1]), ['2', '10', 'n/a']);
  assert.deepEqual(sortRows(body, 1, 'desc').map((r) => r[1]), ['n/a', '10', '2']);
  assert.deepEqual(sortRows(body, 0, 'none'), body);
  assert.equal(sortRows(body, 0, 'asc').length, 3);
});

test('map points, zoom and tiles follow the Android rules', () => {
  const points = mapPoints(node('Map', { points: [{ lat: 35.68, lng: 139.76, name: '东京' }, { latitude: '34.69', lon: 135.5 }, '大阪'] }));
  assert.equal(points[0].name, '东京');
  assert.equal(points[1].name, '34.69, 135.5');
  assert.equal(points[2].lat, undefined);
  assert.equal(mapZoom([points[0]]), 12);
  const z = mapZoom(points);
  assert.ok(z >= 2 && z <= 16);
  assert.ok(4.25 / (360 / 2 ** z) <= 3.5);
  const tiles = mapTiles(points);
  assert.ok(tiles.length > 0 && tiles.length <= 16);
  assert.ok(tiles.every((t) => t.url.startsWith('https://tile.openstreetmap.org/')));
  assert.equal(mapTiles([{ name: 'x' }]).length, 0);
  assert.equal(mapTiles([points[0]]).length, 9);
});

test('citation and image sources only allow web links', () => {
  assert.equal(safeLink('javascript:alert(1)'), undefined);
  assert.equal(safeLink('https://a.example/x'), 'https://a.example/x');
  assert.equal(sourceHost('https://docs.example.com/a?b'), 'docs.example.com');
  assert.equal(sourceHost('书名'), undefined);
  const map = (p: string) => `/lh-api${p.slice(4)}`;
  assert.equal(imageSource('/api/files/a.png', map), '/lh-api/files/a.png');
  assert.equal(imageSource('file:///etc/passwd', map), undefined);
  assert.equal(imageSource('data:image/svg+xml,<svg/>', map), undefined);
  assert.ok(imageSource('data:image/png;base64,AAAA', map));
});

test('svg becomes a static image data url', () => {
  const url = svgDataUrl('<svg viewBox="0 0 1 1"><rect/></svg>');
  assert.ok(url?.startsWith('data:image/svg+xml'));
  assert.ok(decodeURIComponent(url || '').includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.equal(svgDataUrl('<div>no</div>'), undefined);
  assert.equal(svgDataUrl(''), undefined);
});

test('chart kinds whitelist, pie fallback and mix', () => {
  assert.equal(chartKind('LINE', 3, 1), 'line');
  assert.equal(chartKind('radar', 3, 1), 'bar');
  assert.equal(chartKind('pie', 7, 10), 'bar');
  assert.equal(chartKind('pie', 3, 0), 'bar');
  assert.equal(chartKind('pie', 3, 6), 'pie');
  assert.equal(seriesKind('折线'), undefined);
  assert.equal(seriesYAxis('Right'), 'right');
  assert.equal(seriesYAxis(undefined), 'left');
  assert.deepEqual(mixKinds('mix', 'line', ['bar', undefined]), ['bar', 'line']);
  assert.deepEqual(mixKinds('mix', 'line', ['pie', 'bar']), ['pie']);
  assert.deepEqual(mixKinds('area', 'line', ['bar', undefined]), ['area', 'area']);
  assert.deepEqual(mixKinds('pie', 'bar', ['bar']), ['pie']);
});

test('chart series read points, values and primitives', () => {
  const series = chartSeries(node('Chart', {
    series: [
      { name: 'A', points: [{ x: 1, y: 2 }, { x: 3, value: '4' }, { x: 'bad' }], kind: 'scatter' },
      { label: 'B', values: [1, '2', 'x'], x: [0, 1], yAxis: 'right' },
      { data: [5] },
      7,
    ],
  }));
  assert.deepEqual(series[0], { name: 'A', values: [2, 4], xs: [1, 3], kind: 'scatter', yAxis: 'left' });
  assert.deepEqual(series[1].values, [1, 2]);
  assert.equal(series[1].yAxis, 'right');
  assert.equal(series[2].name, '系列 3');
  assert.deepEqual(series[3].values, [7]);
});

test('range control, window and apply values', () => {
  assert.equal(chartRange(node('Chart', {})), null);
  assert.deepEqual(chartRange(node('Chart', { controls: [{ type: 'select' }, { type: 'slider', max: 12, value: 30 }] })), { id: '', min: 1, max: 12, step: 1, value: 12 });
  assert.equal(chartRange(node('Chart', { control: { type: 'range', min: 5, max: 2 } })), null);
  assert.deepEqual(chartWindow([1, 2, 3, 4], ['a', 'b', 'c', 'd'], 2), [[3, 4], ['c', 'd']]);
  assert.deepEqual(chartWindow([1, 2], ['a'], 0), [[1, 2], ['a', '']]);
  assert.deepEqual(chartApplyValues(6.7, ' Line '), { window: '6', kind: 'line' });
  assert.deepEqual(chartApplyValues(3, 'bar', 2), { window: '3', kind: 'bar', start: '2' });
  assert.equal(chartReadout('一月', '销量', 12, '件'), '一月 · 销量 12 件');
  assert.equal(chartReadout('', '', 1.25, ''), '1.3');
});

test('chart contract follows the declared mode', () => {
  const legacy = chartContract(node('Chart', {}));
  assert.equal(legacy?.mode, '');
  assert.equal(legacy?.editable, true);
  assert.equal(legacy?.chartId, 'n1');
  assert.equal(chartContract(node('Chart', { mode: 'data' })), null);
  const data = chartContract(node('Chart', { mode: 'data', data_source: 'sql', editable: true, data_version: 3 }));
  assert.equal(data?.editable, false);
  assert.equal(data?.dataVersion, 3);
  assert.equal(chartContract(node('Chart', { mode: 'teaching', editable: false })), null);
  assert.equal(chartContract(node('Chart', { mode: 'weird' })), null);
  assert.equal(chartContract(node('Table', {})), null);
  const teaching = chartContract(node('Chart', {
    mode: 'teaching',
    chart_id: 'c9',
    fields: [{ role: 'x', value: 'month' }, { role: 'bogus' }, { role: 'aggregate', id: 'agg', options: ['sum', 'avg'], agent_filled: 'true' }],
    note: '说明',
  }));
  assert.equal(teaching?.chartId, 'c9');
  assert.deepEqual(teaching?.fields.map((f) => [f.id, f.label]), [['x', '横轴'], ['agg', '统计方式']]);
  assert.equal(teaching?.fields[1].agentFilled, true);
  assert.equal(teaching?.note, '说明');
});

test('draft and window apply build versioned actions', () => {
  const contract = chartContract(node('Chart', { mode: 'teaching', fields: [{ role: 'x', value: 'm' }, { role: 'y', value: '' }] }))!;
  const draft = chartDraft(contract, { y: 'sales' });
  const action = draftAction(draft, 't', 'n1', 'act-1');
  assert.deepEqual(action, {
    tree_id: 't',
    widget_id: 'n1',
    values: { x: 'm', y: 'sales' },
    action_id: 'act-1',
    chart_id: 'n1',
    schema_version: 1,
    data_version: 1,
    operation: 'apply',
  });
  const data = chartContract(node('Chart', { mode: 'data', data_source: 's' }))!;
  assert.equal(draftAction(chartDraft(data), 't', 'n1', 'a')?.operation, 'observe');
  assert.deepEqual(windowAction(null, 't', 'n1', { window: '3', kind: 'bar' }, 'a'), { tree_id: 't', widget_id: 'n1', values: { window: '3', kind: 'bar' } });
  assert.equal(windowAction(contract, 't', 'n1', {}, 'a').operation, 'apply');
});

test('chart errors match the in-flight apply only', () => {
  assert.equal(chartApplyErrorFor('a1', 'a1', ' bad '), 'bad');
  assert.equal(chartApplyErrorFor(undefined, 'a1', 'bad'), 'bad');
  assert.equal(chartApplyErrorFor('other', 'a1', 'bad'), null);
  assert.equal(chartApplyErrorFor('a1', '', 'bad'), null);
  assert.equal(chartApplyErrorFor('a1', 'a1', '  '), null);
});

test('ui_action frame carries ids and widget values only', () => {
  const frame = JSON.parse(uiActionFrame('s1', 'gen', {
    tree_id: 't',
    widget_id: 'w',
    values: { label: '是' },
    // Extra fields a caller might smuggle in are dropped.
    ...({ api_key: 'sk-x', url: 'https://evil.example' } as object),
  } as Parameters<typeof uiActionFrame>[2]));
  assert.deepEqual(frame, { type: 'ui_action', id: 'gen', session_id: 's1', data: { tree_id: 't', widget_id: 'w', values: { label: '是' } } });
  const chart = JSON.parse(uiActionFrame('s1', 'gen', { tree_id: 't', widget_id: 'w', values: {}, action_id: 'a1', chart_id: 'c', schema_version: 1, data_version: 2, operation: 'apply' }));
  assert.equal(chart.id, 'a1');
  assert.equal(chart.data.data_version, 2);
});
