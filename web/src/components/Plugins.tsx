import { useEffect, useState } from 'react';
import type { InstalledPlugin, PluginChangeResponse, PluginListResponse } from '../types';
import { errorFrom, type FetchRuntime, type PushActivity } from '../api';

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
        setUnsupported('This runtime does not expose plugin management. Upgrade LuckyAgent, then refresh.');
        setPlugins([]);
        return;
      }
      if (!response.ok) throw new Error(await errorFrom(response, 'plugins'));
      const payload = (await response.json()) as PluginListResponse;
      setPlugins(payload.plugins || []);
      setRestartHint(Boolean(payload.changes_require_restart));
    } catch (err) {
      setError(String(err));
      pushActivity('error', 'Plugins unavailable', String(err));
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
        setUnsupported('This runtime does not expose plugin management. Upgrade LuckyAgent, then refresh.');
        return false;
      }
      if (!response.ok) throw new Error(await errorFrom(response, label));
      const payload = (await response.json()) as PluginChangeResponse;
      setNotice(payload.message || `${payload.action || label} saved. Restart the runtime to apply.`);
      if (payload.runtime_restart_required) setRestartHint(true);
      pushActivity('socket', `Plugin ${payload.action || label}`, payload.name || '');
      await loadPlugins();
      return true;
    } catch (err) {
      setError(String(err));
      pushActivity('error', `Plugin ${label} failed`, String(err));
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
          <span className="eyebrow">Runtime</span>
          <h2>Plugins</h2>
          <p className="settings-desc">
            Install from a git URL or a directory on this computer. Enable/disable is saved for the next restart.
            {restartHint ? ' Changes require a runtime restart.' : ''}
          </p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => void loadPlugins()} disabled={loading}>
            {loading ? 'Refreshing' : 'Refresh'}
          </button>
        </div>
      </header>

      {unsupported ? <div className="empty-line error-text">{unsupported}</div> : null}
      {error ? <div className="empty-line error-text">{error}</div> : null}
      {notice ? <div className="empty-line">{notice}</div> : null}

      {!unsupported ? (
        <section className="panel">
          <div className="panel-head">
            <h2>Install</h2>
          </div>
          <div className="panel-body runtime-form">
            <label className="field">
              <span>Source</span>
              <input
                value={source}
                onChange={(event) => setSource(event.target.value)}
                placeholder="https://github.com/org/plugin.git or /path/on/this/computer"
              />
            </label>
            <div className="runtime-form-row">
              <label className="field">
                <span>Ref</span>
                <input value={ref} onChange={(event) => setRef(event.target.value)} placeholder="main" />
              </label>
              <label className="field">
                <span>Subdir</span>
                <input value={subdir} onChange={(event) => setSubdir(event.target.value)} />
              </label>
            </div>
            <label className="runtime-check">
              <input type="checkbox" checked={trust} onChange={(event) => setTrust(event.target.checked)} />
              <span>Trust execution (MCP / hooks). Prompt-only plugins do not need this.</span>
            </label>
            <button className="ghost" type="button" onClick={install} disabled={!source.trim() || Boolean(busy)}>
              {busy === 'install' ? 'Installing' : 'Install'}
            </button>
          </div>
        </section>
      ) : null}

      {!loading && !unsupported && !plugins.length ? <div className="empty-line">No plugins installed</div> : null}

      <div className="runtime-list">
        {plugins.map((plugin) => {
          const removing = confirmRemove === plugin.name;
          return (
            <article className="panel runtime-card" key={plugin.name}>
              <div className="panel-head">
                <h2>{plugin.name}</h2>
                <span className={`status-chip ${plugin.enabled ? 'ok' : 'idle'}`}>{plugin.enabled ? 'enabled' : 'disabled'}</span>
              </div>
              <div className="panel-body">
                <p>{plugin.description || plugin.source || 'No description'}</p>
                <p className="muted">
                  {[
                    plugin.version,
                    plugin.trusted ? 'trusted' : 'untrusted',
                    plugin.requires_trust ? 'needs trust' : '',
                    (plugin.skills || []).length ? `${plugin.skills!.length} skills` : '',
                    (plugin.commands || []).length ? `${plugin.commands!.length} commands` : '',
                    plugin.hook_count ? `${plugin.hook_count} hooks` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {plugin.error ? <p className="error-text">{plugin.error}</p> : null}
                <div className="panel-actions">
                  <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => toggle(plugin)}>
                    {plugin.enabled ? 'Disable' : 'Enable'}
                  </button>
                  <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => update(plugin, false)}>
                    Update
                  </button>
                  {plugin.requires_trust ? (
                    <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => update(plugin, true)}>
                      Update + trust
                    </button>
                  ) : null}
                  {removing ? (
                    <>
                      <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => remove(plugin.name)}>
                        Confirm uninstall
                      </button>
                      <button className="ghost" type="button" onClick={() => setConfirmRemove('')}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => setConfirmRemove(plugin.name)}>
                      Uninstall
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
