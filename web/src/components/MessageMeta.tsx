import { useState } from 'react';
import { formatMessageTime, fullTokens, usageSummary, type TokenUsage } from '../messageMeta';

/** Android MessageMetadata: "运行详情 · 09:05 · 17.3k tokens", tap for the rows. */
export function MessageMeta({ createdAt, usage, align = 'start' }: { createdAt?: string; usage?: TokenUsage; align?: 'start' | 'end' }) {
  const [open, setOpen] = useState(false);
  const time = formatMessageTime(createdAt);
  const summary = usageSummary(usage);
  if (!time && !summary) return null;
  const line = [time, summary].filter(Boolean).join(' · ');
  if (!usage || !summary) {
    return <div className={`message-meta ${align}`}><span>{line}</span></div>;
  }
  return (
    <div className={`message-meta ${align}`}>
      <button type="button" className="message-meta-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        运行详情 · {line}
      </button>
      {open ? (
        <dl className="message-meta-rows">
          <div><dt>输入</dt><dd>{fullTokens(usage.input_tokens)}</dd></div>
          {usage.cached_input_tokens ? <div><dt>缓存</dt><dd>{fullTokens(usage.cached_input_tokens)}</dd></div> : null}
          <div><dt>输出</dt><dd>{fullTokens(usage.output_tokens)}</dd></div>
          <div><dt>总计</dt><dd>{fullTokens(usage.total_tokens || (usage.input_tokens || 0) + (usage.output_tokens || 0))}</dd></div>
          {usage.model ? <div><dt>模型</dt><dd>{usage.model}</dd></div> : null}
        </dl>
      ) : null}
    </div>
  );
}
