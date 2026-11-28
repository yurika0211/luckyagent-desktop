import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { normalizeBrowserUrl } from '../browserUrl';

// A small browser in the right pane: an address bar over the page.
// Desktop shell: the page is a native view the shell lays over the pane body,
// so sites that forbid framing still load. Web: an iframe; pages that forbid
// framing (X-Frame-Options, CSP frame-ancestors) stay blank, and the hint and
// the "open outside" button cover that case.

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

function useNativeBrowser(): LuckyNativeBrowser | null {
  const [native, setNative] = useState(() => window.luckyNativeBrowser ?? null);
  useEffect(() => {
    const ready = () => setNative(window.luckyNativeBrowser ?? null);
    window.addEventListener('lucky-native-browser-ready', ready);
    return () => window.removeEventListener('lucky-native-browser-ready', ready);
  }, []);
  return native;
}

function boundsOf(element: HTMLElement): NativeBrowserBounds {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

const navStroke = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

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
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const native = useNativeBrowser();
  const urlRef = useRef(url);
  urlRef.current = url;

  // Native view: follow the pane body's rectangle; hide when the pane goes away.
  useEffect(() => {
    const body = bodyRef.current;
    if (!native || !body) return;
    if (!url) {
      void native.hide().catch(() => undefined);
      return;
    }
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void native.setBounds(boundsOf(body)).catch(() => undefined));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(body);
    window.addEventListener('resize', sync);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, [native, url]);

  useEffect(() => {
    if (!native) return;
    return () => void native.hide().catch(() => undefined);
  }, [native]);

  // The shell reports navigation inside the native view (links, redirects).
  useEffect(() => {
    if (!native) return;
    const onState = (event: Event) => {
      const state = (event as CustomEvent<NativeBrowserState>).detail;
      if (!state) return;
      setLoading(state.loading);
      setCanBack(state.can_back);
      setCanForward(state.can_forward);
      if (state.url && state.url !== 'about:blank' && state.url !== urlRef.current) {
        setUrl(state.url);
        writeStored(URL_KEY, state.url);
        if (document.activeElement !== inputRef.current) setDraft(state.url);
      }
    };
    window.addEventListener('lucky-browser-state', onState);
    return () => window.removeEventListener('lucky-browser-state', onState);
  }, [native]);

  // Reopening the pane in the shell: put the last page back.
  useEffect(() => {
    if (native && url && bodyRef.current) {
      native.show(url, boundsOf(bodyRef.current)).catch((err) => setError(String(err)));
    }
    // Only on mount / when the shell bridge arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native]);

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
    if (native && bodyRef.current) {
      const body = bodyRef.current;
      // The body exists before the first url, so its rect is final here.
      requestAnimationFrame(() => native.show(next, boundsOf(body)).catch((err) => setError(String(err))));
    } else {
      setFrameKey((value) => value + 1);
    }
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
          {native ? (
            <>
              <button className="icon-button" type="button" title="后退" disabled={!canBack} onClick={() => void native.nav('back')}>
                <svg {...navStroke}>
                  <path d="M19 12H5M11 6l-6 6 6 6" />
                </svg>
              </button>
              <button className="icon-button" type="button" title="前进" disabled={!canForward} onClick={() => void native.nav('forward')}>
                <svg {...navStroke}>
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </button>
            </>
          ) : null}
          <button
            className="icon-button"
            type="button"
            title="刷新"
            disabled={!url}
            onClick={() => (native ? void native.nav('reload') : go(url))}
          >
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
      <div className="browser-body" ref={bodyRef}>
        {url && native ? null : url ? (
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
      {url && !native ? <p className="browser-hint">页面空白？有的网站禁止被嵌入，用右上角按钮在新窗口打开。</p> : null}
    </aside>
  );
}
