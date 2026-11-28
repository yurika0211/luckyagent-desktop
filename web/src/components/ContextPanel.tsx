import { useEffect, useState, type ReactNode } from 'react';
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

// Android ContextBucketOrder and bucket colors.
const BUCKETS: Array<[string, string, string]> = [
  ['system', '系统', '#356f42'],
  ['history', '历史', '#3d6b8c'],
  ['memory', '记忆', '#8a6a2f'],
  ['rag', '检索', '#6e5a8a'],
  ['tool_result', '工具', '#8c4e3a'],
  ['user', '用户', '#4e7a55'],
];

// Android contextSectionLabel.
const SECTION_LABELS: Record<string, string> = {
  system_prompt: '系统提示',
  tool_catalog: '工具目录',
  history: '历史',
  compact_summary: '压缩摘要',
  core_memory: '核心记忆',
  working_memory: '工作记忆',
  session_history_memory: '会话记忆',
  recent_context: '近期上下文',
  rag: '检索',
  skill_route: '技能路由',
  attachment: '附件',
  tool_result: '工具结果',
  user: '用户',
};

type ContextPanelProps = {
  inspect: ContextInspect | null;
  loading: boolean;
  error: string;
  compacting: boolean;
  wide: boolean;
  onToggleWide: () => void;
  onRefresh: () => void;
  onCompact: () => void;
  onClose: () => void;
  icons: { expand: ReactNode; collapse: ReactNode; close: ReactNode; refresh: ReactNode };
};

/** Android ContextInspectSheet as a right side pane, like the thinking pane, plus the compact action. */
export function ContextPanel({ inspect, loading, error, compacting, wide, onToggleWide, onRefresh, onCompact, onClose, icons }: ContextPanelProps) {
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
  const total = Math.max(1, usage?.total_tokens || 0);
  const knownBuckets = new Set(BUCKETS.map(([key]) => key));
  const extraBuckets = Object.entries(usage?.buckets || {}).filter(([key, bucket]) => !knownBuckets.has(key) && (bucket.tokens || 0) > 0);
  const windowRows: Array<[string, string]> = [];
  if (inspect?.strategy) windowRows.push(['策略', STRATEGY_LABELS[inspect.strategy] || inspect.strategy]);
  if (inspect?.sliding_window_size != null) windowRows.push(['滑动窗口', String(inspect.sliding_window_size)]);
  if (inspect?.max_conversation_turns != null) windowRows.push(['最大回合', String(inspect.max_conversation_turns)]);
  if (inspect?.memory_budget != null) windowRows.push(['记忆预算', full(inspect.memory_budget)]);
  if (inspect?.max_tokens) windowRows.push(['窗口上限', full(inspect.max_tokens)]);
  if (inspect?.reserved_tokens) windowRows.push(['保留给回复', full(inspect.reserved_tokens)]);

  const threshold = inspect?.summarize_threshold ?? null;
  const thresholdPct = threshold != null ? Math.round(threshold * 100) : null;
  const untilCompact = threshold != null && usage ? Math.max(0, Math.round(threshold * (usage.available_tokens || 0)) - (usage.total_tokens || 0)) : null;

  const trace = (inspect?.compact_trace || null) as Record<string, unknown> | null;
  const traceRows: Array<[string, string]> = [];
  if (trace) {
    const num = (key: string) => (typeof trace[key] === 'number' ? (trace[key] as number) : null);
    if (trace.trigger) traceRows.push(['触发', TRIGGER_LABELS[String(trace.trigger)] || String(trace.trigger)]);
    if (trace.created_at) traceRows.push(['时间', formatTraceTime(String(trace.created_at))]);
    const pre = num('pre_token_estimate');
    const post = num('post_token_estimate');
    if (pre != null) traceRows.push(['压缩前后', post == null ? full(pre) : `${full(pre)} → ${full(post)}`]);
    if (num('summary_tokens') != null) traceRows.push(['摘要', full(num('summary_tokens'))]);
    if (num('dropped_messages') != null) traceRows.push(['丢掉', `${num('dropped_messages')} 条`]);
    if (num('retained_messages') != null) traceRows.push(['留下', `${num('retained_messages')} 条`]);
    if (trace.summary_source) traceRows.push(['来源', String(trace.summary_source)]);
  }

  return (
    <aside className={`thinking-pane context-pane ${wide ? 'is-wide' : ''}`} aria-label="当前上下文">
      <div className="thinking-head">
        <div className="context-pane-title">
          <strong>当前上下文</strong>
          <small>本地估算，不是供应商账单</small>
        </div>
        <span className="pane-head-actions">
          <button className="icon-button" type="button" title={loading ? '正在读取' : '刷新'} onClick={onRefresh} disabled={loading} aria-busy={loading}>
            {icons.refresh}
          </button>
          <button className="icon-button" type="button" title={wide ? '收窄' : '展开'} aria-pressed={wide} onClick={onToggleWide}>
            {wide ? icons.collapse : icons.expand}
          </button>
          <button className="icon-button" type="button" title="关闭" onClick={onClose}>
            {icons.close}
          </button>
        </span>
      </div>
      <div className="thinking-body context-body">
        {error ? <p className="error-text" role="alert">{error}</p> : null}
        {usage ? (
          <section className="context-usage">
            <div className="context-bar" aria-hidden="true">
              <span className={contextTone(inspect, '')} style={{ width: `${Math.min(100, ratioPct)}%` }} />
              {thresholdPct != null ? <i className="context-threshold" style={{ left: `${Math.min(100, thresholdPct)}%` }} /> : null}
            </div>
            <p>
              <strong>{full(usage.total_tokens)}</strong> / {full(usage.available_tokens)} · {ratioPct}%
            </p>
            <p className="muted">剩余 {full(usage.headroom_tokens)} · {usage.message_count ?? 0} 条消息</p>
          </section>
        ) : loading ? <p className="muted">正在读取…</p> : !error ? <p className="muted">还没有上下文数据</p> : null}

        <section className="context-block context-compact">
          <div className="context-block-head">
            <h3>压缩</h3>
            <button className="ghost small" type="button" onClick={onCompact} disabled={compacting}>
              {compacting ? '正在压缩…' : '现在压缩'}
            </button>
          </div>
          {thresholdPct != null ? (
            <p className="muted">
              到 {thresholdPct}% 自动压缩{untilCompact != null ? (untilCompact > 0 ? `，还差 ${full(untilCompact)}` : '，已到阈值') : ''}
            </p>
          ) : null}
          {traceRows.length ? (
            <>
              <h4>上次压缩</h4>
              {traceRows.map(([label, value]) => (
                <div className="context-row" key={label}><span>{label}</span><span>{value}</span></div>
              ))}
              {typeof trace?.summary === 'string' && trace.summary.trim() ? (
                <details className="context-summary">
                  <summary>摘要内容</summary>
                  <pre className="runtime-preview">{trace.summary}</pre>
                </details>
              ) : null}
            </>
          ) : (
            <p className="muted">这个会话还没压缩过</p>
          )}
        </section>

        {usage ? (
          <section className="context-block">
            <h3>组成</h3>
            {[...BUCKETS, ...extraBuckets.map(([key]) => [key, key, '#7a7f70'] as [string, string, string])].map(([key, label, color]) => {
              const bucket = usage.buckets?.[key] || { tokens: 0, messages: 0 };
              const fraction = Math.min(1, (bucket.tokens || 0) / total);
              return (
                <div className="context-bucket" key={key}>
                  <div className="context-row">
                    <span>{label}</span>
                    <span>{full(bucket.tokens)} · {bucket.messages ?? 0}</span>
                  </div>
                  <div className="context-bucket-bar"><span style={{ width: `${fraction * 100}%`, background: color }} /></div>
                </div>
              );
            })}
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

        {inspect?.sections?.length ? (
          <section className="context-block">
            <h3>分段</h3>
            {inspect.sections.map((section, index) => {
              const key = section.index ?? index;
              const open = openSection === key;
              const raw = section.label || section.role || section.bucket || '';
              const body = open ? section.content || section.preview : section.preview;
              return (
                <div className="context-section" key={key}>
                  <button className="context-row context-section-head" type="button" aria-expanded={open} onClick={() => setOpenSection(open ? null : key)}>
                    <span>{key + 1}. {SECTION_LABELS[raw] || raw || '其他'}</span>
                    <span>{formatTokens(section.tokens)}</span>
                  </button>
                  {section.bucket === 'history' && trace ? <span className="context-retained">压缩后保留</span> : null}
                  {body ? (open ? <pre className="runtime-preview">{body}</pre> : <p className="context-section-preview">{body}</p>) : null}
                </div>
              );
            })}
          </section>
        ) : null}
      </div>
    </aside>
  );
}

function formatTraceTime(raw: string): string {
  const time = new Date(raw);
  if (Number.isNaN(time.getTime())) return raw.replace('T', ' ').split('.')[0];
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${time.getMonth() + 1}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
}
