import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { normalizeBrowserUrl } from '../browserUrl';

// A small browser in the right pane: an address bar over an iframe.
// Pages that forbid framing (X-Frame-Options, CSP frame-ancestors) stay blank;
// the hint and the "open outside" button cover that case.

const URL_KEY = 'lh-gui-browser-url';
const HISTORY_KEY = 'lh-gui-browser-history';
const HISTORY_MAX = 8;

function readStored(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked; the panel still works for this visit.
  }
}

function readHistory(): string[] {
  try {
    const value = JSON.parse(readStored(HISTORY_KEY) || '[]') as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

type BrowserPanelProps = {
  wide: boolean;
  onToggleWide: () => void;
  onClose: () => void;
  icons: { expand: ReactNode; collapse: ReactNode; close: ReactNode; refresh: ReactNode; open: ReactNode };
};

export function BrowserPanel({ wide, onToggleWide, onClose, icons }: BrowserPanelProps) {
  const [url, setUrl] = useState(() => readStored(URL_KEY));
  const [draft, setDraft] = useState(url);
  const [history, setHistory] = useState(readHistory);
  const [loading, setLoading] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!url) inputRef.current?.focus();
  }, [url]);

  function go(target: string) {
    const next = normalizeBrowserUrl(target);
    if (!next) {
      setError('请输入网址，比如 example.com 或 http://127.0.0.1:8080');
      return;
    }
    setError('');
    setUrl(next);
    setDraft(next);
    setLoading(true);
    setFrameKey((value) => value + 1);
    writeStored(URL_KEY, next);
    const list = [next, ...history.filter((item) => item !== next)].slice(0, HISTORY_MAX);
    setHistory(list);
    writeStored(HISTORY_KEY, JSON.stringify(list));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    go(draft);
  }

  return (
    <aside className={`thinking-pane browser-pane ${wide ? 'is-wide' : ''}`} aria-label="浏览器">
      <div className="thinking-head browser-head">
        <form className="browser-bar" onSubmit={submit}>
          <input
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={(event) => event.target.select()}
            placeholder="输入网址"
            spellCheck={false}
            autoComplete="off"
            aria-label="网址"
          />
        </form>
        <span className="pane-head-actions">
          <button className="icon-button" type="button" title="刷新" disabled={!url} onClick={() => go(url)}>
            {icons.refresh}
          </button>
          <button
            className="icon-button"
            type="button"
            title="在新窗口打开"
            disabled={!url}
            onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
          >
            {icons.open}
          </button>
          <button className="icon-button" type="button" title={wide ? '收窄' : '展开'} aria-pressed={wide} onClick={onToggleWide}>
            {wide ? icons.collapse : icons.expand}
          </button>
          <button className="icon-button" type="button" title="关闭" onClick={onClose}>
            {icons.close}
          </button>
        </span>
      </div>
      {loading ? <div className="browser-progress" aria-hidden="true" /> : null}
      {error ? <p className="error-text browser-error" role="alert">{error}</p> : null}
      <div className="browser-body">
        {url ? (
          <iframe
            key={frameKey}
            className="browser-frame"
            src={url}
            title="浏览器"
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            onLoad={() => setLoading(false)}
          />
        ) : (
          <div className="browser-empty">
            <p>在上面输入网址，页面会显示在这里。</p>
            {history.length ? (
              <ul>
                {history.map((item) => (
                  <li key={item}>
                    <button className="ghost small" type="button" onClick={() => go(item)} title={item}>{item}</button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
      </div>
      {url ? <p className="browser-hint">页面空白？有的网站禁止被嵌入，用右上角按钮在新窗口打开。</p> : null}
    </aside>
  );
}
