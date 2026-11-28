import { ChangeEvent, FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { Appearance } from '../appearance';
import { AppearanceSettings } from './AppearanceSettings';
import type { ActivityNote } from '../types';
import { healthDetail, healthLive } from '../lhApi';

interface SettingsProps {
  fetchRuntime: (path: string, init?: RequestInit) => Promise<Response>;
  pushActivity: (kind: ActivityNote['kind'], title: string, body: string, meta?: string) => void;
  appearance: Appearance;
  onAppearance: (next: Appearance) => void;
  /** Runtime stats and the event log, moved here from the chat view. */
  diagnostics?: ReactNode;
  /** Saved endpoints and the session ID (Android SettingsEndpointCard). Shown even when config cannot load. */
  connection?: ReactNode;
}

type RuntimeConfig = Record<string, any>;

type ModelKind = 'chat' | 'vision' | 'embedding' | 'transcription' | 'image' | 'tts' | 'reranker';

const MODEL_KINDS: Array<{ id: ModelKind; label: string; detail: string }> = [
  { id: 'chat', label: '对话', detail: '代理推理和回复' },
  { id: 'vision', label: '视觉', detail: '对话模型看不到图时的图像理解' },
  { id: 'embedding', label: '嵌入', detail: '检索和记忆向量' },
  { id: 'transcription', label: '转写', detail: '音频转文字' },
  { id: 'image', label: '图像生成', detail: '生成图片' },
  { id: 'tts', label: '语音合成', detail: '文字转语音' },
  { id: 'reranker', label: '重排序', detail: '检索结果排序' },
];

function asObject(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
}

function cloneConfig(config: RuntimeConfig): RuntimeConfig {
  return JSON.parse(JSON.stringify(config || {})) as RuntimeConfig;
}

function prettyConfig(config: RuntimeConfig): string {
  return JSON.stringify(config, null, 2);
}

/** Flattens /v1/health/detail into label/value rows; nested objects become dotted keys. */
function healthRows(body: Record<string, unknown>, prefix = '', depth = 0): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(body)) {
    const label = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value) && depth < 2) {
      rows.push(...healthRows(value as Record<string, unknown>, label, depth + 1));
    } else if (Array.isArray(value)) {
      rows.push([label, value.length && value.every((item) => typeof item !== 'object') ? value.join('、') : `${value.length} 项`]);
    } else if (value !== null && value !== undefined && value !== '') {
      rows.push([label, String(value)]);
    }
  }
  return rows;
}

/** 连接检查: Android ConnectionDiagnostics reads /health/detail (with round trip) and /health/live. */
function HealthCheck({ fetchRuntime }: Pick<SettingsProps, 'fetchRuntime'>) {
  const [rows, setRows] = useState<Array<[string, string]>>([]);
  const [rtt, setRtt] = useState<number | null>(null);
  const [live, setLive] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');

  async function check() {
    setChecking(true);
    setError('');
    const [detail, liveness] = await Promise.allSettled([healthDetail(fetchRuntime), healthLive(fetchRuntime)]);
    if (detail.status === 'fulfilled') {
      setRows(healthRows(detail.value.body));
      setRtt(detail.value.rttMs);
    } else {
      setRows([]);
      setRtt(null);
      setError(String(detail.reason));
    }
    setLive(liveness.status === 'fulfilled' ? String(liveness.value.status || '在线') : `不可用：${String(liveness.reason)}`);
    setChecking(false);
  }

  useEffect(() => {
    void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="settings-section" aria-labelledby="health-heading">
      <div className="section-head">
        <div>
          <h3 id="health-heading">连接检查</h3>
          <p className="settings-desc">读取 lh 的健康详情和存活探针。连不上时先看服务地址和密钥，再在顶栏重新连接。</p>
        </div>
        <button className="ghost" type="button" onClick={() => void check()} disabled={checking}>{checking ? '正在检查' : '重新检查'}</button>
      </div>
      <div className="settings-card">
        <div className="context-row"><span>存活</span><span>{live || '…'}</span></div>
        <div className="context-row"><span>往返</span><span>{rtt == null ? '—' : `${rtt} ms`}</span></div>
        {error ? <p className="error-text" role="alert">{error}</p> : null}
        {rows.slice(0, 40).map(([label, value]) => (
          <div className="context-row" key={label}><span><code>{label}</code></span><span>{value}</span></div>
        ))}
      </div>
    </section>
  );
}

export function Settings({ fetchRuntime, pushActivity, appearance, onAppearance, diagnostics, connection }: SettingsProps) {
  const [config, setConfig] = useState<RuntimeConfig>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [advancedText, setAdvancedText] = useState('');
  const errorRef = useRef<HTMLDivElement | null>(null);

  const models = useMemo(() => asObject(asObject(config.models).active), [config]);
  const endpoints = useMemo(() => asObject(asObject(config.models).endpoints), [config]);

  useEffect(() => {
    void loadConfig();
  }, []);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function loadConfig() {
    setLoading(true);
    setError('');
    try {
      const response = await fetchRuntime('/v1/config');
      if (!response.ok) throw new Error(`config ${response.status}`);
      const data = await response.json() as RuntimeConfig;
      setConfig(data);
      setAdvancedText(prettyConfig(data));
    } catch (loadError) {
      const message = String(loadError);
      setError(message);
      pushActivity('error', '读取配置失败', message);
    } finally {
      setLoading(false);
    }
  }

  function updateConfig(mutator: (next: RuntimeConfig) => void) {
    setConfig((previous) => {
      const next = cloneConfig(previous);
      mutator(next);
      setAdvancedText(prettyConfig(next));
      return next;
    });
  }

  function updateModel(kind: ModelKind, value: string) {
    updateConfig((next) => {
      next.models = asObject(next.models);
      next.models.active = asObject(next.models.active);
      next.models.active[kind] = value;
    });
  }

  function updateEndpoint(kind: ModelKind, field: string, value: string) {
    updateConfig((next) => {
      next.models = asObject(next.models);
      next.models.endpoints = asObject(next.models.endpoints);
      next.models.endpoints[kind] = asObject(next.models.endpoints[kind]);
      next.models.endpoints[kind][field] = value;
    });
  }

  function updateNested(section: string, field: string, value: string | number | boolean) {
    updateConfig((next) => {
      next[section] = asObject(next[section]);
      next[section][field] = value;
    });
  }

  async function saveConfig(event?: FormEvent) {
    event?.preventDefault();
    setError('');
    const chatModel = String(models.chat || '').trim();
    const chatProvider = String(asObject(endpoints.chat).provider || '').trim();
    if (!chatModel || !chatProvider) {
      setError('保存前需要填写对话模型和提供方。');
      return;
    }
    setSaving(true);
    try {
      const response = await fetchRuntime('/v1/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (!response.ok) throw new Error(`save config ${response.status}`);
      const saved = await response.json() as RuntimeConfig;
      setConfig(saved);
      setAdvancedText(prettyConfig(saved));
      pushActivity('status', '配置已保存', '即时项已经生效。需要重启的项只在这里提示，不会自动重启。');
    } catch (saveError) {
      const message = String(saveError);
      setError(message);
      pushActivity('error', '保存配置失败', message);
    } finally {
      setSaving(false);
    }
  }

  function applyAdvanced() {
    try {
      const parsed = JSON.parse(advancedText) as RuntimeConfig;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('配置必须是一个 JSON 对象。');
      setConfig(parsed);
      setError('');
    } catch (parseError) {
      setError(`高级 JSON：${String(parseError)}`);
    }
  }

  function exportConfig() {
    const blob = new Blob([prettyConfig(config)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'luckyagent-config-redacted.json';
    link.click();
    URL.revokeObjectURL(url);
    pushActivity('status', '已导出配置', '导出内容不含 API 密钥、令牌或授权头。');
  }

  function importConfig(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '')) as RuntimeConfig;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('导入内容必须包含一个 JSON 对象。');
        setConfig(parsed);
        setAdvancedText(prettyConfig(parsed));
        setError('');
      } catch (importError) {
        setError(`导入失败：${String(importError)}`);
      }
    };
    reader.readAsText(file);
    event.target.value = '';
  }

  // Android order: 连接, then 状态与外观, then what the computer stores.
  const deviceHead = (
    <header className="page-head">
      <div className="page-head-text">
        <span className="eyebrow">此设备</span>
        <h2>基础设置</h2>
        <p className="settings-desc">此设备的连接、外观与通知。已有的 API 密钥不会回传到这个窗口。</p>
      </div>
    </header>
  );
  const deviceSections = (
    <div className="settings-device">
      <div className="settings-col">
        <h4 className="settings-group-title">连接</h4>
        {connection}
      </div>
      <div className="settings-col">
        <h4 className="settings-group-title">状态与外观</h4>
        <HealthCheck fetchRuntime={fetchRuntime} />
        <AppearanceSettings value={appearance} onChange={onAppearance} />
      </div>
    </div>
  );

  if (loading) {
    return (
      <div className="settings-panel">
        {deviceHead}
        {deviceSections}
        <div className="settings-loading" aria-busy="true">正在读取电脑上的配置…</div>
      </div>
    );
  }

  const configuredCount = MODEL_KINDS.filter(({ id }) => String(models[id] || '').trim()).length;

  return (
    <div className="settings-panel">
    {deviceHead}
    {deviceSections}
    <form className="settings-panel settings-runtime" onSubmit={saveConfig}>
      <header className="page-head">
        <div className="page-head-text">
          <span className="eyebrow">电脑</span>
          <h2>电脑上的配置</h2>
          <p className="settings-desc">保存在当前连接的电脑上，所有客户端共用。</p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => void loadConfig()}>重新加载</button>
          <button className="ghost" type="button" onClick={exportConfig}>导出安全副本</button>
          <label className="ghost import-button">
            导入
            <input type="file" accept="application/json" onChange={importConfig} />
          </label>
          <button className="primary" type="submit" disabled={saving}>{saving ? '正在保存…' : '保存并应用'}</button>
        </div>
      </header>

      <div ref={errorRef} className="settings-error" role="alert" tabIndex={-1} hidden={!error}>{error}</div>
      <p className="settings-live" role="status">{saving ? '正在保存配置，请稍候。' : ''}</p>

      <section className="settings-section" aria-labelledby="models-heading">
        <div className="section-head">
          <div>
            <h3 id="models-heading">模型</h3>
            <p className="settings-desc">
              每种用途可以单独指定提供方、地址、协议和凭证。
            </p>
          </div>
          <span className="section-count">已配置 {configuredCount} / {MODEL_KINDS.length}</span>
        </div>

        <label className="field" htmlFor="vision-mode">
          <span>图像理解</span>
          <select id="vision-mode" value={String(asObject(config.models).vision_mode || 'auto')}
            onChange={(event) => updateNested('models', 'vision_mode', event.target.value)}>
            <option value="auto">自动：对话模型支持看图时直接使用</option>
            <option value="external">始终使用单独的视觉模型</option>
          </select>
        </label>
        <p className="settings-desc">自动模式把每张图直接发给能看图的对话模型。否则由单独的视觉模型提供文字描述。</p>
        <div className="model-grid">
          {MODEL_KINDS.map(({ id, label, detail }) => {
            const endpoint = asObject(endpoints[id]);
            const modelID = String(models[id] || '');
            const provider = String(endpoint.provider || '');
            const base = String(endpoint.api_base || '');
            const protocol = String(endpoint.protocol || '');
            const isSet = Boolean(modelID.trim());
            return (
              <section className={`model-card ${isSet ? '' : 'unset'}`} key={id} aria-labelledby={`model-head-${id}`}>
                <div className="model-card-head">
                  <div>
                    <h4 id={`model-head-${id}`}>{label}</h4>
                    <p>{detail}</p>
                  </div>
                  <span className={`model-state ${isSet ? 'on' : 'off'}`}>{isSet ? '已启用' : '未设置'}</span>
                </div>

                <label className="field" htmlFor={`model-${id}`}>
                  <span>模型 ID</span>
                  <input
                    id={`model-${id}`}
                    name={`model-${id}`}
                    value={modelID}
                    onChange={(event) => updateModel(id, event.target.value)}
                    placeholder="未配置"
                    spellCheck={false}
                  />
                </label>

                <details className="disclosure">
                  <summary>连接</summary>
                  <div className="disclosure-body">
                    <label className="field" htmlFor={`provider-${id}`}>
                      <span>提供方</span>
                      <input id={`provider-${id}`} name={`provider-${id}`} value={provider} onChange={(event) => updateEndpoint(id, 'provider', event.target.value)} placeholder="openai" spellCheck={false} />
                    </label>
                    <label className="field" htmlFor={`base-${id}`}>
                      <span>API 地址</span>
                      <input id={`base-${id}`} name={`base-${id}`} value={base} onChange={(event) => updateEndpoint(id, 'api_base', event.target.value)} placeholder="https://api.example.com/v1" spellCheck={false} />
                    </label>
                    <label className="field" htmlFor={`key-${id}`}>
                      <span>新 API 密钥</span>
                      <input id={`key-${id}`} name={`key-${id}`} type="password" autoComplete="off" placeholder="留空则保留当前密钥" onChange={(event) => updateEndpoint(id, 'api_key', event.target.value)} />
                    </label>
                    <label className="field" htmlFor={`protocol-${id}`}>
                      <span>协议</span>
                      <input id={`protocol-${id}`} name={`protocol-${id}`} value={protocol} onChange={(event) => updateEndpoint(id, 'protocol', event.target.value)} placeholder="chat_completions or responses" spellCheck={false} />
                    </label>
                  </div>
                </details>
              </section>
            );
          })}
        </div>
      </section>

      <section className="settings-section" aria-labelledby="agent-heading">
        <div className="section-head">
          <div>
            <h3 id="agent-heading">代理与服务</h3>
            <p className="settings-desc">单轮限制，以及本地 API 监听的地址。</p>
          </div>
        </div>
        <div className="settings-card settings-grid">
          <label className="field" htmlFor="agent-timeout">
            <span>代理超时</span>
            <input id="agent-timeout" type="number" min="1" value={Number(asObject(config.agent).timeout_seconds || 60)} onChange={(event) => updateNested('agent', 'timeout_seconds', Number(event.target.value))} />
            <small>一轮超过这个秒数就放弃。</small>
          </label>
          <label className="field" htmlFor="agent-iterations">
            <span>最大迭代</span>
            <input id="agent-iterations" type="number" min="1" value={Number(asObject(config.agent).max_iterations || 10)} onChange={(event) => updateNested('agent', 'max_iterations', Number(event.target.value))} />
            <small>每轮允许的工具调用次数。</small>
          </label>
          <label className="field" htmlFor="server-address">
            <span>本地服务地址</span>
            <input id="server-address" value={String(asObject(config.server).addr || '')} onChange={(event) => updateNested('server', 'addr', event.target.value)} spellCheck={false} />
            <small>重启运行时后生效。</small>
          </label>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="react-summary-heading">
        <div className="section-head">
          <div>
            <h3 id="react-summary-heading">每轮摘要</h3>
            <p className="settings-desc">
              开启后，WebSocket 聊天会在每一轮工具调用后给出一段面向用户的短摘要，呈现方式和 Telegram 相同。
            </p>
          </div>
        </div>
        <div className="settings-card">
          <label className="auto-scroll-toggle" htmlFor="react-summary-enabled">
            <input
              id="react-summary-enabled"
              type="checkbox"
              checked={Boolean(asObject(config.server).progress_summary_with_llm)}
              onChange={(event) => updateNested('server', 'progress_summary_with_llm', event.target.checked)}
            />
            <span>每一轮结束后生成一段模型摘要</span>
          </label>
          <label className="field" htmlFor="react-summary-prompt">
            <span>摘要呈现提示</span>
            <textarea
              id="react-summary-prompt"
              rows={6}
              value={String(asObject(config.server).progress_summary_prompt || '')}
              onChange={(event) => updateNested('server', 'progress_summary_prompt', event.target.value)}
              placeholder="使用简体中文，每次写 1–2 句，说明已完成的检查、当前结论和下一步。"
            />
            <small>留空则使用内置的简短、基于证据的风格。这里只控制呈现方式，不会暴露隐藏推理。</small>
          </label>
        </div>
      </section>

      {diagnostics}

      <section className="settings-section" aria-labelledby="advanced-heading">
        <div className="section-head">
          <div>
            <h3 id="advanced-heading">高级</h3>
            <p className="settings-desc">渠道、检索、记忆、自主任务和钩子以原始 JSON 编辑。</p>
          </div>
        </div>
        <details className="settings-card advanced-config">
          <summary>编辑配置 JSON</summary>
          <div className="disclosure-body">
            <label className="field" htmlFor="advanced-json">
              <span>配置 JSON</span>
              <textarea id="advanced-json" value={advancedText} onChange={(event) => setAdvancedText(event.target.value)} spellCheck={false} rows={18} />
            </label>
            <button className="ghost" type="button" onClick={applyAdvanced}>把 JSON 填回表单</button>
          </div>
        </details>
      </section>
    </form>
    </div>
  );
}
