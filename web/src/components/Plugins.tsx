import { useEffect, useState } from 'react';
import type { InstalledPlugin, PluginChangeResponse, PluginListResponse } from '../types';
import { errorFrom, type FetchRuntime, type PushActivity } from '../api';

function pluginActionLabel(action: string): string {
  const key = action.toLowerCase();
  if (key.startsWith('remove')) return '卸载';
  if (key.startsWith('install')) return '安装';
  if (key.includes('enable')) return '启用';
  if (key.includes('disable')) return '停用';
  if (key.startsWith('update')) return '更新';
  return action;
}

type PluginsProps = {
  fetchRuntime: FetchRuntime;
  pushActivity: PushActivity;
};

export function Plugins({ fetchRuntime, pushActivity }: PluginsProps) {
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]);
  const [restartHint, setRestartHint] = useState(false);
  const [unsupported, setUnsupported] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [source, setSource] = useState('');
  const [ref, setRef] = useState('');
  const [subdir, setSubdir] = useState('');
  const [trust, setTrust] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState('');

  async function loadPlugins() {
    setLoading(true);
    setError('');
    setUnsupported('');
    try {
      const response = await fetchRuntime('/v1/plugins');
      if (response.status === 404) {
        setUnsupported('这个运行时没有插件管理。请升级 LuckyAgent 后再刷新。');
        setPlugins([]);
        return;
      }
      if (!response.ok) throw new Error(await errorFrom(response, 'plugins'));
      const payload = (await response.json()) as PluginListResponse;
      setPlugins(payload.plugins || []);
      setRestartHint(Boolean(payload.changes_require_restart));
    } catch (err) {
      setError(String(err));
      pushActivity('error', '插件不可用', String(err));
    } finally {
      setLoading(false);
    }
  }

  async function applyChange(path: string, init: RequestInit, label: string): Promise<boolean> {
    setBusy(label);
    setError('');
    try {
      const response = await fetchRuntime(path, init);
      if (response.status === 404) {
        setUnsupported('这个运行时没有插件管理。请升级 LuckyAgent 后再刷新。');
        return false;
      }
      if (!response.ok) throw new Error(await errorFrom(response, label));
      const payload = (await response.json()) as PluginChangeResponse;
      setNotice(payload.message || `${pluginActionLabel(payload.action || label)} 已保存。重启运行时后生效。`);
      if (payload.runtime_restart_required) setRestartHint(true);
      pushActivity('socket', `插件 ${pluginActionLabel(payload.action || label)}`, payload.name || '');
      await loadPlugins();
      return true;
    } catch (err) {
      setError(String(err));
      pushActivity('error', `插件 ${pluginActionLabel(label)} 失败`, String(err));
      return false;
    } finally {
      setBusy('');
    }
  }

  function install() {
    const trimmed = source.trim();
    if (!trimmed) return;
    void applyChange(
      '/v1/plugins',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: trimmed, ref: ref.trim(), subdir: subdir.trim(), trust }),
      },
      'install',
    );
  }

  function toggle(plugin: InstalledPlugin) {
    const action = plugin.enabled ? 'disable' : 'enable';
    void applyChange(`/v1/plugins/${encodeURIComponent(plugin.name)}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }, action);
  }

  function update(plugin: InstalledPlugin, withTrust: boolean) {
    void applyChange(`/v1/plugins/${encodeURIComponent(plugin.name)}/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trust: withTrust }),
    }, `update:${plugin.name}`);
  }

  function remove(name: string) {
    void applyChange(`/v1/plugins/${encodeURIComponent(name)}`, { method: 'DELETE' }, `remove:${name}`).then((ok) => {
      if (ok) setConfirmRemove('');
    });
  }

  useEffect(() => {
    void loadPlugins();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="runtime-page">
      <header className="page-head">
        <div className="page-head-text">
          <span className="eyebrow">运行时</span>
          <h2>插件</h2>
          <p className="settings-desc">
            从 Git 地址或这台电脑上的目录安装。启用和停用会在下次重启后生效。
            {restartHint ? ' 这些改动需要重启运行时。' : ''}
          </p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => void loadPlugins()} disabled={loading}>
            {loading ? '正在刷新' : '刷新'}
          </button>
        </div>
      </header>

      {unsupported ? <div className="empty-line error-text">{unsupported}</div> : null}
      {error ? <div className="empty-line error-text">{error}</div> : null}
      {notice ? <div className="empty-line">{notice}</div> : null}

      {!unsupported ? (
        <section className="panel">
          <div className="panel-head">
            <h2>安装插件</h2>
          </div>
          <div className="panel-body runtime-form">
            <label className="field">
              <span>来源</span>
              <input
                value={source}
                onChange={(event) => setSource(event.target.value)}
                placeholder="https://github.com/org/plugin.git 或这台电脑上的目录"
              />
            </label>
            <div className="runtime-form-row">
              <label className="field">
                <span>引用</span>
                <input value={ref} onChange={(event) => setRef(event.target.value)} placeholder="main" />
              </label>
              <label className="field">
                <span>子目录</span>
                <input value={subdir} onChange={(event) => setSubdir(event.target.value)} />
              </label>
            </div>
            <label className="runtime-check">
              <input type="checkbox" checked={trust} onChange={(event) => setTrust(event.target.checked)} />
              <span>信任执行（MCP / 钩子）。只含提示词的插件不需要勾选。</span>
            </label>
            <button className="ghost" type="button" onClick={install} disabled={!source.trim() || Boolean(busy)}>
              {busy === 'install' ? '正在安装' : '安装插件'}
            </button>
          </div>
        </section>
      ) : null}

      {!loading && !unsupported && !plugins.length ? <div className="empty-line">还没有安装插件</div> : null}

      <div className="runtime-list">
        {plugins.map((plugin) => {
          const removing = confirmRemove === plugin.name;
          return (
            <article className="panel runtime-card" key={plugin.name}>
              <div className="panel-head">
                <h2>{plugin.name}</h2>
                <span className={`status-chip ${plugin.enabled ? 'ok' : 'idle'}`}>{plugin.enabled ? '已启用' : '已停用'}</span>
              </div>
              <div className="panel-body">
                <p>{plugin.description || plugin.source || '没有说明'}</p>
                <p className="muted">
                  {[
                    plugin.version,
                    plugin.trusted ? '已信任' : '未信任',
                    plugin.requires_trust ? '需要信任' : '',
                    (plugin.skills || []).length ? `${plugin.skills!.length} 个技能` : '',
                    (plugin.commands || []).length ? `${plugin.commands!.length} 个命令` : '',
                    plugin.hook_count ? `${plugin.hook_count} 个钩子` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {plugin.error ? <p className="error-text">{plugin.error}</p> : null}
                <div className="panel-actions">
                  <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => toggle(plugin)}>
                    {plugin.enabled ? '停用' : '启用'}
                  </button>
                  <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => update(plugin, false)}>
                    更新
                  </button>
                  {plugin.requires_trust ? (
                    <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => update(plugin, true)}>
                      更新并信任
                    </button>
                  ) : null}
                  {removing ? (
                    <>
                      <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => remove(plugin.name)}>
                        确认卸载
                      </button>
                      <button className="ghost" type="button" onClick={() => setConfirmRemove('')}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => setConfirmRemove(plugin.name)}>
                      卸载
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
