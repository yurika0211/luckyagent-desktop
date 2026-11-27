import { useEffect, useState } from 'react';
import type { ContextInspect } from '../lhApi';

// Labels from Android ChatScreen.kt contextStrategyLabel / contextCompactTriggerLabel.
const STRATEGY_LABELS: Record<string, string> = {
  oldest_first: '最早优先',
  low_priority_first: '低优先级优先',
  sliding_window: '滑动窗口',
  summarize: '摘要',
};
const TRIGGER_LABELS: Record<string, string> = { manual: '手动', auto: '自动', threshold: '达到阈值' };

export function formatTokens(value?: number | null): string {
  const n = Number(value || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

function full(value?: number | null): string {
  return Number(value || 0).toLocaleString('zh-CN');
}

export function contextTone(inspect: ContextInspect | null, error: string): 'ok' | 'warn' | 'err' {
  const ratio = inspect?.usage?.ratio ?? 0;
  if (error || ratio >= 0.9) return 'err';
  if (ratio >= 0.75) return 'warn';
  return 'ok';
}

/** Android ContextUsageButton: a ring plus the total token count. */
export function ContextUsageButton({
  inspect,
  loading,
  error,
  onClick,
}: {
  inspect: ContextInspect | null;
  loading: boolean;
  error: string;
  onClick: () => void;
}) {
  const ratio = Math.max(0, Math.min(1, inspect?.usage?.ratio ?? 0));
  const tone = contextTone(inspect, error);
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <button className={`context-chip ${tone}`} type="button" title="当前上下文" onClick={onClick} aria-busy={loading}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r={r} className="context-ring-track" />
        <circle
          cx="9"
          cy="9"
          r={r}
          className="context-ring-fill"
          strokeDasharray={`${c * ratio} ${c}`}
          transform="rotate(-90 9 9)"
        />
      </svg>
      <span>{inspect?.usage ? formatTokens(inspect.usage.total_tokens) : loading ? '…' : '—'}</span>
    </button>
  );
}

type ContextPanelProps = {
  inspect: ContextInspect | null;
  loading: boolean;
  error: string;
  compacting: boolean;
  onRefresh: () => void;
  onCompact: () => void;
  onClose: () => void;
};

/** Android ContextInspectSheet as a desktop dialog, plus the compact action. */
export function ContextPanel({ inspect, loading, error, compacting, onRefresh, onCompact, onClose }: ContextPanelProps) {
  const [openSection, setOpenSection] = useState<number | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const usage = inspect?.usage;
  const ratioPct = Math.round((usage?.ratio ?? 0) * 100);
  const buckets = Object.entries(usage?.buckets || {}).sort(([, a], [, b]) => (b.tokens || 0) - (a.tokens || 0));
  const windowRows: Array<[string, string]> = [];
  if (inspect?.strategy) windowRows.push(['策略', STRATEGY_LABELS[inspect.strategy] || inspect.strategy]);
  if (inspect?.sliding_window_size != null) windowRows.push(['滑动窗口', String(inspect.sliding_window_size)]);
  if (inspect?.max_conversation_turns != null) windowRows.push(['最大回合', String(inspect.max_conversation_turns)]);
  if (inspect?.memory_budget != null) windowRows.push(['记忆预算', full(inspect.memory_budget)]);
  if (inspect?.summarize_threshold != null) windowRows.push(['压缩阈值', `${Math.round(inspect.summarize_threshold * 100)}%`]);
  if (inspect?.max_tokens) windowRows.push(['窗口上限', full(inspect.max_tokens)]);
  if (inspect?.reserved_tokens) windowRows.push(['保留给回复', full(inspect.reserved_tokens)]);

  const trace = (inspect?.compact_trace || null) as Record<string, unknown> | null;
  const traceRows: Array<[string, string]> = [];
  if (trace) {
    const num = (key: string) => (typeof trace[key] === 'number' ? (trace[key] as number) : null);
    if (trace.trigger) traceRows.push(['触发', TRIGGER_LABELS[String(trace.trigger)] || String(trace.trigger)]);
    if (trace.created_at) traceRows.push(['时间', String(trace.created_at).replace('T', ' ').split('.')[0]]);
    const pre = num('pre_token_estimate');
    const post = num('post_token_estimate');
    if (pre != null) traceRows.push(['压缩前后', post == null ? full(pre) : `${full(pre)} → ${full(post)}`]);
    if (num('summary_tokens') != null) traceRows.push(['摘要', full(num('summary_tokens'))]);
    if (num('dropped_messages') != null) traceRows.push(['丢掉', `${num('dropped_messages')} 条`]);
    if (num('retained_messages') != null) traceRows.push(['留下', `${num('retained_messages')} 条`]);
    if (trace.summary_source) traceRows.push(['来源', String(trace.summary_source)]);
  }

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal context-panel" role="dialog" aria-modal="true" aria-labelledby="context-title" onClick={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <div>
            <h2 id="context-title">当前上下文</h2>
            <p className="muted">本地估算，不是供应商账单</p>
          </div>
          <div className="panel-actions">
            <button className="ghost" type="button" onClick={onRefresh} disabled={loading}>{loading ? '正在读取' : '刷新'}</button>
            <button className="ghost" type="button" onClick={onCompact} disabled={compacting}>{compacting ? '正在压缩…' : '压缩'}</button>
            <button className="ghost" type="button" onClick={onClose}>关闭</button>
          </div>
        </header>
        {error ? <p className="error-text" role="alert">{error}</p> : null}
        {usage ? (
          <section className="context-usage">
            <div className="context-bar" aria-hidden="true">
              <span className={contextTone(inspect, '')} style={{ width: `${Math.min(100, ratioPct)}%` }} />
            </div>
            <p>
              <strong>{full(usage.total_tokens)}</strong> / {full(usage.available_tokens)} · {ratioPct}%
            </p>
            <p className="muted">剩余 {full(usage.headroom_tokens)} · {usage.message_count ?? 0} 条消息</p>
          </section>
        ) : !loading && !error ? <p className="muted">还没有上下文数据</p> : null}

        {buckets.length ? (
          <section className="context-block">
            <h3>组成</h3>
            {buckets.map(([name, bucket]) => (
              <div className="context-row" key={name}>
                <span>{name}</span>
                <span>{full(bucket.tokens)} · {bucket.messages ?? 0}</span>
              </div>
            ))}
          </section>
        ) : null}

        {windowRows.length ? (
          <section className="context-block">
            <h3>窗口配置</h3>
            {windowRows.map(([label, value]) => (
              <div className="context-row" key={label}><span>{label}</span><span>{value}</span></div>
            ))}
          </section>
        ) : null}

        {traceRows.length ? (
          <section className="context-block">
            <h3>上次压缩</h3>
            {traceRows.map(([label, value]) => (
              <div className="context-row" key={label}><span>{label}</span><span>{value}</span></div>
            ))}
          </section>
        ) : null}

        {inspect?.sections?.length ? (
          <section className="context-block">
            <h3>分段</h3>
            {inspect.sections.map((section, index) => {
              const key = section.index ?? index;
              const open = openSection === key;
              return (
                <div className="context-section" key={key}>
                  <button className="context-row context-section-head" type="button" aria-expanded={open} onClick={() => setOpenSection(open ? null : key)}>
                    <span>{section.label || section.role || section.bucket}</span>
                    <span>{full(section.tokens)}</span>
                  </button>
                  {open ? <pre className="runtime-preview">{section.content || section.preview}</pre> : null}
                </div>
              );
            })}
          </section>
        ) : null}
      </div>
    </div>
  );
}
