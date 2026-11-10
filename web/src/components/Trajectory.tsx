import { useEffect, useMemo, useState } from 'react';
import type { ActivityNote, SessionToolTrace, ToolTraceRecord } from '../types';

type TraceFilter = 'all' | 'success' | 'failure';

type TrajectoryProps = {
  session: string;
  fetchRuntime: (path: string, init?: RequestInit) => Promise<Response>;
  pushActivity: (kind: ActivityNote['kind'], title: string, body: string, meta?: string) => void;
  onOpenChat: () => void;
};

function formatDuration(duration?: number): string {
  if (!duration) return 'duration unavailable';
  if (duration < 1000) return `${duration} ms`;
  return `${(duration / 1000).toFixed(duration >= 10000 ? 0 : 1)} s`;
}

function formatPayload(value?: string): string {
  const text = value?.trim();
  if (!text) return '没有记录。';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function matchesQuery(record: ToolTraceRecord, query: string): boolean {
  if (!query) return true;
  const haystack = [record.name, record.annotation, record.arguments, record.result, record.error]
    .filter(Boolean)
    .join('\n')
    .toLocaleLowerCase();
  return haystack.includes(query.toLocaleLowerCase());
}

function rateLabel(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return `${Math.round(value * 100)}%`;
}

export function Trajectory({ session, fetchRuntime, pushActivity, onOpenChat }: TrajectoryProps) {
  const [trace, setTrace] = useState<SessionToolTrace | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<TraceFilter>('all');
  const [query, setQuery] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function loadTrace() {
      const id = session.trim();
      if (!id) {
        setTrace(null);
        setError('先选择一个会话，才能查看这轮轨迹。');
        return;
      }

      setLoading(true);
      setError('');
      try {
        const response = await fetchRuntime(`/v1/sessions/${encodeURIComponent(id)}/tools`);
        if (!response.ok) throw new Error(`tool trace ${response.status}`);
        const payload = (await response.json()) as SessionToolTrace;
        if (!cancelled) setTrace(payload);
      } catch (loadError) {
        if (!cancelled) {
          const message = String(loadError);
          setTrace(null);
          setError(message);
          pushActivity('error', '轨迹不可用', message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadTrace();
    return () => {
      cancelled = true;
    };
  }, [session, refreshKey]);

  const records = trace?.tools || [];
  const filteredRecords = useMemo(() => records.filter((record) => {
    if (filter === 'success' && !record.success) return false;
    if (filter === 'failure' && record.success) return false;
    return matchesQuery(record, query.trim());
  }), [filter, query, records]);

  function exportTrace() {
    if (!trace) return;
    const data = JSON.stringify(trace, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${trace.session_id || 'session'}-tool-trajectory.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  const visibleLabel = filteredRecords.length === records.length
    ? `${records.length} 次调用`
    : `${filteredRecords.length} / ${records.length} 次调用`;

  return (
    <div className="trajectory">
      <header className="trajectory-head">
        <div>
          <div className="eyebrow">本轮</div>
          <h2>本轮轨迹</h2>
          <p>{session || '还没有选择会话'}</p>
        </div>
        <div className="trajectory-actions">
          <button className="ghost" type="button" onClick={onOpenChat}>
            打开聊天
          </button>
          <button className="ghost" type="button" onClick={() => setRefreshKey((value) => value + 1)} disabled={loading}>
            {loading ? '正在刷新' : '刷新'}
          </button>
          <button className="primary" type="button" onClick={exportTrace} disabled={!trace}>
            导出 JSON
          </button>
        </div>
      </header>

      <section className="trajectory-summary" aria-label="本轮轨迹摘要">
        <div>
          <span>调用次数</span>
          <strong>{trace?.total_calls ?? records.length}</strong>
        </div>
        <div>
          <span>成功</span>
          <strong className="success-text">{trace?.successes ?? records.filter((record) => record.success).length}</strong>
        </div>
        <div>
          <span>失败</span>
          <strong className="failure-text">{trace?.failures ?? records.filter((record) => !record.success).length}</strong>
        </div>
        <div>
          <span>成功率</span>
          <strong>{rateLabel(trace?.success_rate)}</strong>
        </div>
      </section>

      <section className="trajectory-toolbar" aria-label="轨迹筛选">
        <label className="trajectory-search">
          <span>搜索</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="工具、注释、输入或结果"
            spellCheck={false}
          />
        </label>
        <div className="trace-filter-group" aria-label="结果筛选">
          {([
            ['all', '全部'],
            ['success', '成功'],
            ['failure', '失败'],
          ] as const).map(([value, label]) => (
            <button
              className={`trace-filter ${filter === value ? 'active' : ''}`}
              type="button"
              key={value}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {error ? <div className="trajectory-empty error-text">{error}</div> : null}
      {!error && !loading && records.length === 0 ? (
        <div className="trajectory-empty">
          <strong>这轮还没有轨迹</strong>
          <span>这轮调用工具之后，记录会出现在这里。</span>
        </div>
      ) : null}
      {!error && !loading && records.length > 0 && filteredRecords.length === 0 ? (
        <div className="trajectory-empty">当前筛选下没有匹配的调用。</div>
      ) : null}

      {filteredRecords.length > 0 ? (
        <section className="trajectory-list" aria-label={visibleLabel}>
          <div className="trajectory-list-head">
            <span>{visibleLabel}</span>
            <span>最近的记录在最后</span>
          </div>
          {filteredRecords.map((record, index) => (
            <article className={`trajectory-event ${record.success ? 'success' : 'failure'}`} key={`${record.name}-${index}-${record.arguments || ''}`}>
              <div className="trajectory-marker" aria-hidden="true">
                <span>{index + 1}</span>
              </div>
              <div className="trajectory-event-body">
                <div className="trajectory-event-head">
                  <div>
                    <span className="trajectory-tool-name">{record.name || 'unnamed tool'}</span>
                    <span className={`trace-state ${record.success ? 'success' : 'failure'}`}>
                      {record.success ? '成功' : '失败'}
                    </span>
                  </div>
                  <small>{formatDuration(record.duration_ms)}</small>
                </div>
                <p>{record.annotation || `Called ${record.name || 'a tool'}.`}</p>
                {record.error ? <div className="trace-error">{record.error}</div> : null}
                <details className="trajectory-details">
                  <summary>查看输入和结果</summary>
                  <div className="trajectory-payloads">
                    <section>
                      <span>输入</span>
                      <pre>{formatPayload(record.arguments)}</pre>
                    </section>
                    <section>
                      <span>{record.success ? '结果' : '失败详情'}</span>
                      <pre>{formatPayload(record.result || record.error)}</pre>
                    </section>
                  </div>
                </details>
              </div>
            </article>
          ))}
        </section>
      ) : null}
    </div>
  );
}
