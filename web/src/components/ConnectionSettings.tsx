import { useEffect, useState } from 'react';
import { authLabel, hostLabel, newEndpointId, type RuntimeEndpoint } from '../endpoints';

// Android SettingsEndpointCard, RuntimeEndpointDialog and SettingsSessionCard.

type ConnectionSettingsProps = {
  endpoints: RuntimeEndpoint[];
  activeId: string;
  linkLabel: string;
  linkTone: 'ok' | 'err' | 'idle';
  /** The shell keeps one key in its secret store; endpoint keys are not saved in the page. */
  keysInShell: boolean;
  session: string;
  onSession: (value: string) => void;
  onActivate: (id: string) => void;
  onSave: (endpoint: RuntimeEndpoint) => void;
  onDelete: (id: string) => void;
  onReconnect: () => void;
};

export function ConnectionSettings(props: ConnectionSettingsProps) {
  const { endpoints, activeId, linkLabel, linkTone, keysInShell, session, onSession, onActivate, onSave, onDelete, onReconnect } = props;
  const [editing, setEditing] = useState<RuntimeEndpoint | null>(null);
  const [deleting, setDeleting] = useState<RuntimeEndpoint | null>(null);
  const [copied, setCopied] = useState(false);

  return (
    <section className="settings-section" aria-labelledby="connection-heading">
      <div className="section-head">
        <div>
          <h3 id="connection-heading">
            服务地址 <span className={`endpoint-link ${linkTone}`}>{linkLabel}</span>
          </h3>
          <p className="settings-desc">每个地址带自己的密钥。切换后立即用新的地址和密钥重新连接，会话 ID 不变。</p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={onReconnect}>重新连接</button>
          <button
            className="primary"
            type="button"
            onClick={() => setEditing({ id: newEndpointId(), name: '', apiBase: '', apiKey: '', wsUrl: '', useBearer: true })}
          >
            添加
          </button>
        </div>
      </div>

      <div className="endpoint-list">
        {endpoints.map((endpoint) => {
          const active = endpoint.id === activeId;
          return (
            <div className={`endpoint-row ${active ? 'is-active' : ''}`} key={endpoint.id}>
              <div className="endpoint-main">
                <div className="endpoint-title">
                  <strong>{endpoint.name}</strong>
                  {active ? <span className="endpoint-badge">当前</span> : null}
                </div>
                <span className="endpoint-url" title={endpoint.apiBase}>{endpoint.apiBase}</span>
                <span className="endpoint-meta">
                  {keysInShell && !active ? '密钥在桌面安全存储' : authLabel(endpoint)}
                  {endpoint.wsUrl ? ` · WS ${hostLabel(endpoint.wsUrl)}` : ''}
                </span>
              </div>
              <div className="endpoint-actions">
                {active ? null : (
                  <button className="ghost small" type="button" onClick={() => onActivate(endpoint.id)}>切换</button>
                )}
                <button className="ghost small" type="button" onClick={() => setEditing(endpoint)}>编辑</button>
                {endpoints.length > 1 ? (
                  <button className="ghost small danger" type="button" onClick={() => setDeleting(endpoint)}>删除</button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <div className="settings-card endpoint-session">
        <label className="field">
          <span>会话 ID</span>
          <input value={session} onChange={(event) => onSession(event.target.value)} spellCheck={false} />
        </label>
        <button
          className="ghost small"
          type="button"
          disabled={!session.trim()}
          onClick={() => {
            void navigator.clipboard?.writeText(session).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
        >
          {copied ? '已复制' : '复制'}
        </button>
        <p className="settings-desc">消息从当前连接上的这个会话读取。</p>
      </div>

      {editing ? (
        <EndpointDialog
          endpoint={editing}
          isNew={!endpoints.some((item) => item.id === editing.id)}
          keysInShell={keysInShell && editing.id !== activeId}
          onCancel={() => setEditing(null)}
          onSave={(endpoint) => {
            onSave(endpoint);
            setEditing(null);
          }}
        />
      ) : null}

      {deleting ? (
        <>
          <div className="popover-backdrop" onClick={() => setDeleting(null)} />
          <div className="popover connection-popover endpoint-dialog" role="alertdialog" aria-label="删除连接">
            <div className="popover-head"><strong>删除这个连接？</strong></div>
            <p>{deleting.name} 会从这台设备上移除，电脑上的数据不受影响。</p>
            <div className="popover-actions">
              <button className="ghost" type="button" onClick={() => setDeleting(null)}>取消</button>
              <button
                className="primary danger"
                type="button"
                onClick={() => {
                  onDelete(deleting.id);
                  setDeleting(null);
                }}
              >
                删除
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

function EndpointDialog({
  endpoint,
  isNew,
  keysInShell,
  onCancel,
  onSave,
}: {
  endpoint: RuntimeEndpoint;
  isNew: boolean;
  keysInShell: boolean;
  onCancel: () => void;
  onSave: (endpoint: RuntimeEndpoint) => void;
}) {
  const [draft, setDraft] = useState(endpoint);
  const set = <K extends keyof RuntimeEndpoint>(key: K, value: RuntimeEndpoint[K]) => setDraft((prev) => ({ ...prev, [key]: value }));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const canSave = draft.apiBase.trim().length > 0;
  return (
    <>
      <div className="popover-backdrop" onClick={onCancel} />
      <div className="popover connection-popover endpoint-dialog" role="dialog" aria-label={isNew ? '添加连接' : '编辑连接'}>
        <div className="popover-head"><strong>{isNew ? '添加连接' : '编辑连接'}</strong></div>
        <label className="field">
          <span>名称</span>
          <input value={draft.name} placeholder="留空则用主机名" onChange={(event) => set('name', event.target.value)} autoFocus />
        </label>
        <label className="field">
          <span>服务地址</span>
          <input value={draft.apiBase} placeholder="http://127.0.0.1:9090" spellCheck={false} onChange={(event) => set('apiBase', event.target.value)} />
        </label>
        <label className="field">
          <span>密钥</span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={keysInShell ? '桌面版只在当前连接上保存密钥' : '空则不带密钥'}
            disabled={keysInShell}
            value={draft.apiKey}
            onChange={(event) => set('apiKey', event.target.value)}
          />
        </label>
        <label className="field">
          <span>WebSocket URL（可选）</span>
          <input value={draft.wsUrl} placeholder="留空则按服务地址推导" spellCheck={false} onChange={(event) => set('wsUrl', event.target.value)} />
        </label>
        <label className="field endpoint-bearer">
          <input type="checkbox" checked={draft.useBearer} onChange={(event) => set('useBearer', event.target.checked)} />
          <span>按 Bearer 发送（关闭则用 X-API-Key）</span>
        </label>
        <div className="popover-actions">
          <button className="ghost" type="button" onClick={onCancel}>取消</button>
          <button className="primary" type="button" disabled={!canSave} onClick={() => onSave(draft)}>保存</button>
        </div>
      </div>
    </>
  );
}
