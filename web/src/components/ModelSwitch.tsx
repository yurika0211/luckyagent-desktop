import { useEffect, useMemo, useState } from 'react';
import type { FetchRuntime, PushActivity } from '../api';
import { getModelEffort, listModels, setModelEffort, switchModel, type ModelEffort, type ModelRef } from '../lhApi';

// Same labels and order as Android FunctionalModelKind (Models.kt).
const KIND_LABELS: Record<string, string> = {
  chat: '对话',
  vision: '视觉',
  embedding: '嵌入',
  transcription: '转写',
  image: '图像生成',
  tts: '语音合成',
  reranker: '重排序',
};

function kindLabel(kind: string): string {
  return KIND_LABELS[kind.toLowerCase()] || kind || '其他';
}

type ModelSwitchProps = {
  fetchRuntime: FetchRuntime;
  pushActivity: PushActivity;
  onClose: () => void;
  /** Called after a switch or an effort change so the composer can update its labels. */
  onChanged: (change: { model?: string; effort?: string }) => void;
};

/** 选择功能模型: Android ModelSwitchSheet as a desktop dialog. */
export function ModelSwitch({ fetchRuntime, pushActivity, onClose, onChanged }: ModelSwitchProps) {
  const [models, setModels] = useState<ModelRef[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [switching, setSwitching] = useState('');
  const [effort, setEffort] = useState<ModelEffort | null>(null);
  const [effortError, setEffortError] = useState('');
  const [showOther, setShowOther] = useState(false);

  async function loadEffort() {
    setEffortError('');
    try {
      const next = await getModelEffort(fetchRuntime);
      setEffort(next);
      if (next.effort) onChanged({ effort: next.effort });
    } catch (err) {
      setEffortError(String(err));
    }
  }

  async function load() {
    setLoading(true);
    setError('');
    try {
      // Opening the sheet asks the server to query the current chat key, like Android.
      const payload = await listModels(fetchRuntime, '', true);
      setModels(payload.models || []);
      if (payload.error) setError(payload.error);
      void loadEffort();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoaded(true);
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sections = useMemo(() => {
    const byKind = new Map<string, ModelRef[]>();
    for (const model of models) {
      const kind = (model.kind || '').trim().toLowerCase() || 'other';
      byKind.set(kind, [...(byKind.get(kind) || []), model]);
    }
    const order = Object.keys(KIND_LABELS);
    return [...byKind.entries()].sort(([a], [b]) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  }, [models]);
  const chatSections = sections.filter(([kind]) => kind === 'chat');
  const otherSections = sections.filter(([kind]) => kind !== 'chat');

  async function choose(model: ModelRef) {
    const key = `${model.kind}|${model.id}`;
    setSwitching(key);
    setError('');
    try {
      await switchModel(fetchRuntime, model.kind, model.id, model.provider);
      setModels((prev) => prev.map((item) => (item.kind === model.kind ? { ...item, current: item.id === model.id } : item)));
      if (model.kind.toLowerCase() === 'chat') onChanged({ model: model.display_name || model.id });
      pushActivity('status', '已切换模型', `${kindLabel(model.kind)} → ${model.display_name || model.id}`);
      void loadEffort();
    } catch (err) {
      setError(String(err));
    } finally {
      setSwitching('');
    }
  }

  async function chooseEffort(value: string) {
    setEffortError('');
    try {
      const next = await setModelEffort(fetchRuntime, value);
      setEffort((prev) => ({ ...prev, ...next, effort: next.effort || value }));
      onChanged({ effort: next.effort || value });
    } catch (err) {
      setEffortError(String(err));
    }
  }

  const effortOptions = (effort?.options || []).filter(Boolean);
  const effortLabel = !effort
    ? effortError ? '不可用' : '正在读取…'
    : !effort.supported ? '这个模型不支持'
    : !effort.effort || effort.effort.toLowerCase() === 'auto' ? '自动' : effort.effort;

  const renderSection = ([kind, list]: [string, ModelRef[]]) => (
    <section className="model-switch-section" key={kind}>
      <h3>{kindLabel(kind)}</h3>
      <div className="model-switch-list" role="radiogroup" aria-label={kindLabel(kind)}>
        {list.map((model) => {
          const key = `${model.kind}|${model.id}`;
          return (
            <button
              type="button"
              role="radio"
              aria-checked={Boolean(model.current)}
              className={`model-switch-row ${model.current ? 'current' : ''}`}
              key={key}
              disabled={Boolean(switching)}
              onClick={() => void choose(model)}
            >
              <span className="model-switch-name">{model.display_name || model.id}</span>
              <span className="model-switch-meta">
                {switching === key ? '正在切换…' : [model.provider, model.protocol].filter(Boolean).join(' · ')}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal model-switch" role="dialog" aria-modal="true" aria-labelledby="model-switch-title" onClick={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <h2 id="model-switch-title">选择功能模型</h2>
          <button className="ghost" type="button" onClick={onClose}>关闭</button>
        </header>
        {loading ? <p className="muted">正在读取模型…</p> : null}
        {error ? (
          <p className="error-text" role="alert">
            {error} <button className="text-button" type="button" onClick={() => void load()}>重试</button>
          </p>
        ) : null}
        {loaded && !loading && !models.length && !error ? <p className="muted">服务器未返回可用模型</p> : null}

        <section className="model-switch-section">
          <h3>思维强度</h3>
          <div className="model-switch-effort">
            <span>{effortLabel}</span>
            {effort?.supported
              ? ['auto', ...effortOptions.filter((option) => option !== 'auto')].map((option) => (
                <button
                  type="button"
                  key={option}
                  className={`ghost small ${(effort.effort || 'auto') === option ? 'active' : ''}`}
                  onClick={() => void chooseEffort(option)}
                >
                  {option === 'auto' ? '自动' : option}
                </button>
              ))
              : null}
            {effortError ? <button className="text-button" type="button" onClick={() => void loadEffort()}>重试</button> : null}
          </div>
          {effort?.description ? <p className="muted">{effort.description}</p> : null}
        </section>

        {chatSections.map(renderSection)}
        {otherSections.length ? (
          <button className="ghost model-switch-more" type="button" onClick={() => setShowOther((open) => !open)} aria-expanded={showOther}>
            其他功能模型 · 已配置 {otherSections.length} 类
          </button>
        ) : null}
        {showOther ? otherSections.map(renderSection) : null}
      </div>
    </div>
  );
}
