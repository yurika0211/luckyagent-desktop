import { useEffect, useMemo, useState } from 'react';
import type { FetchRuntime, PushActivity } from '../api';
import {
  getRuntimeConfig,
  getRuntimeConfigSchema,
  patchRuntimeConfig,
  reloadRuntimeConfig,
  type RuntimeConfigPatchResult,
} from '../lhApi';
import {
  buildPatch,
  formatFieldValue,
  groupConfigFields,
  parseFieldValue,
  readPath,
  type RuntimeConfigField,
  type RuntimeConfigSchema,
} from '../runtimeConfigFields';

type RuntimeConfigProps = {
  fetchRuntime: FetchRuntime;
  pushActivity: PushActivity;
};

/** 服务器配置: the schema-driven runtime config page from the Android client. */
export function RuntimeConfig({ fetchRuntime, pushActivity }: RuntimeConfigProps) {
  const [schema, setSchema] = useState<RuntimeConfigSchema | null>(null);
  const [config, setConfig] = useState<Record<string, unknown> | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [clearSecrets, setClearSecrets] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<RuntimeConfigPatchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [nextSchema, snapshot] = await Promise.all([getRuntimeConfigSchema(fetchRuntime), getRuntimeConfig(fetchRuntime)]);
      setSchema(nextSchema);
      setConfig(snapshot.config);
      setEtag(snapshot.etag);
      setEdits({});
      setClearSecrets(new Set());
      setPreview(null);
    } catch (err) {
      setError(String(err));
      pushActivity('error', '读取服务器配置失败', String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const typeOf = useMemo(() => new Map((schema?.fields || []).map((field) => [field.path, field.type])), [schema]);
  const groups = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const all = schema ? groupConfigFields(schema) : [];
    if (!needle) return all;
    return all
      .map((group) => ({ ...group, fields: group.fields.filter((field) => field.path.toLowerCase().includes(needle)) }))
      .filter((group) => group.fields.length);
  }, [schema, filter]);
  const dirty = Object.keys(edits).length + clearSecrets.size;

  function edit(path: string, value: string) {
    setEdits((prev) => ({ ...prev, [path]: value }));
    setPreview(null);
  }

  function toggleClear(path: string) {
    setClearSecrets((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    setPreview(null);
  }

  async function submit(dryRun: boolean) {
    setError('');
    let patch: Record<string, unknown>;
    try {
      const values: Record<string, unknown> = {};
      for (const [path, raw] of Object.entries(edits)) values[path] = parseFieldValue(typeOf.get(path) || 'string', raw);
      patch = buildPatch(values);
    } catch (err) {
      setError(String(err));
      return;
    }
    setSaving(true);
    try {
      const result = await patchRuntimeConfig(fetchRuntime, patch, {
        clearSecrets: [...clearSecrets],
        ifMatch: etag,
        dryRun,
      });
      setPreview(result);
      if (!dryRun) {
        if (result.config) setConfig(result.config);
        if (result.version) setEtag(result.version);
        setEdits({});
        setClearSecrets(new Set());
        const restart = result.restart_required?.length || 0;
        pushActivity('status', '配置已保存', restart ? `${restart} 项要重启 lh 后才生效，这里不会自动重启。` : '改动已经生效。');
      }
    } catch (err) {
      const message = String(err);
      setError(message.includes('412') || message.includes('409') ? `${message}（配置可能已被其他客户端修改，先刷新）` : message);
      if (!dryRun) pushActivity('error', '保存服务器配置失败', message);
    } finally {
      setSaving(false);
    }
  }

  async function reload() {
    setError('');
    try {
      await reloadRuntimeConfig(fetchRuntime);
      pushActivity('status', '已从文件重载', 'lh 重新读取了配置文件。');
      await load();
    } catch (err) {
      setError(String(err));
    }
  }

  function renderField(field: RuntimeConfigField) {
    const current = readPath(config, field.path);
    const editing = Object.prototype.hasOwnProperty.call(edits, field.path);
    const value = editing ? edits[field.path] : field.secret ? '' : formatFieldValue(current);
    const id = `cfg-${field.path.replace(/[^A-Za-z0-9_-]/g, '-')}`;
    if (field.type === 'boolean' || field.type === 'bool') {
      const checked = editing ? value === 'true' : Boolean(current);
      return (
        <label className="auto-scroll-toggle config-field" htmlFor={id} key={field.path}>
          <input id={id} type="checkbox" checked={checked} onChange={(event) => edit(field.path, String(event.target.checked))} />
          <span><code>{field.path}</code>{editing ? <em className="config-dirty">已改</em> : null}</span>
        </label>
      );
    }
    const multiline = field.type === 'object' || field.type === 'array';
    const cleared = clearSecrets.has(field.path);
    return (
      <div className="field config-field" key={field.path}>
        <label htmlFor={id}>
          <code>{field.path}</code>
          <small className="muted"> {field.type}{field.secret ? ' · 密钥，留空保持不变' : ''}</small>
          {editing ? <em className="config-dirty">已改</em> : null}
        </label>
        {multiline ? (
          <textarea id={id} rows={3} value={value} spellCheck={false} onChange={(event) => edit(field.path, event.target.value)} />
        ) : (
          <input
            id={id}
            type={field.secret ? 'password' : field.type === 'integer' || field.type === 'number' ? 'number' : 'text'}
            autoComplete="off"
            spellCheck={false}
            value={value}
            disabled={cleared}
            placeholder={field.secret ? (current ? '已设置' : '未设置') : formatFieldValue(field.default)}
            onChange={(event) => edit(field.path, event.target.value)}
          />
        )}
        {field.secret ? (
          <button className="ghost small" type="button" onClick={() => toggleClear(field.path)}>
            {cleared ? '已标记清空' : '清空密钥'}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="runtime-page settings-panel">
      <header className="page-head">
        <div className="page-head-text">
          <span className="eyebrow">这台电脑</span>
          <h2>服务器配置</h2>
          <p className="settings-desc">配置来自 lh。修改先暂存，可预览校验后保存；需要重启的项不会自动重启。</p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => void load()} disabled={loading}>{loading ? '正在刷新' : '刷新'}</button>
          <button className="ghost" type="button" onClick={() => void reload()}>从文件重载</button>
          <button className="ghost" type="button" onClick={() => void submit(true)} disabled={saving || !dirty}>校验预览</button>
          <button className="primary" type="button" onClick={() => void submit(false)} disabled={saving || !dirty}>
            {saving ? '正在保存…' : dirty ? `保存 ${dirty} 项` : '保存'}
          </button>
        </div>
      </header>

      {error ? <div className="settings-error" role="alert">{error}</div> : null}
      {preview ? (
        <p className="settings-live" role="status">
          {preview.dry_run ? '预览' : '已保存'}：修改 {preview.changed?.length || 0} 项；即时生效 {preview.hot_reloaded?.length || 0} 项；需重启{' '}
          {preview.restart_required?.length || 0} 项。
          {preview.restart_required?.length ? ` 需重启：${preview.restart_required.join('、')}` : ''}
        </p>
      ) : null}

      <label className="field" htmlFor="cfg-filter">
        <span>筛选</span>
        <input id="cfg-filter" value={filter} placeholder="按配置路径筛选，例如 agent." onChange={(event) => setFilter(event.target.value)} spellCheck={false} />
      </label>

      {!loading && schema && !groups.length ? <div className="empty-line">没有匹配的配置项</div> : null}
      {groups.map((group) => (
        <section className="settings-section" key={group.key} aria-labelledby={`cfg-group-${group.key}`}>
          <div className="section-head">
            <h3 id={`cfg-group-${group.key}`}>{group.label}</h3>
            <span className="section-count">{group.fields.length} 项</span>
          </div>
          <div className="settings-card config-grid">{group.fields.map(renderField)}</div>
        </section>
      ))}
    </div>
  );
}
