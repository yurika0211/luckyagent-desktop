import { ChangeEvent, useState } from 'react';
import {
  AVATAR_MAX_EDGE,
  BACKGROUND_MAX_EDGE,
  MAX_DIM,
  DEFAULT_OPACITY,
  OPACITY_LABELS,
  type Appearance,
  type FontChoice,
  applyFont,
  importImage,
  loadFont,
  saveFont,
} from '../appearance';

interface AppearanceSettingsProps {
  value: Appearance;
  onChange: (next: Appearance) => void;
}

/** The mark shown in the sidebar and next to assistant replies. */
export function BrandMark({ avatar, className }: { avatar: string; className: string }) {
  if (avatar) return <img className={`${className} is-avatar`} src={avatar} alt="" draggable={false} />;
  return (
    <span className={className} aria-hidden="true">
      <span className="brand-glyph">✣</span>
    </span>
  );
}

export function AppearanceSettings({ value, onChange }: AppearanceSettingsProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [font, setFont] = useState<FontChoice>(loadFont);

  function chooseFont(next: FontChoice) {
    setFont(next);
    saveFont(next);
    applyFont(next);
  }

  async function pick(event: ChangeEvent<HTMLInputElement>, field: 'avatar' | 'background') {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const url = await importImage(file, field === 'avatar' ? AVATAR_MAX_EDGE : BACKGROUND_MAX_EDGE);
      onChange({ ...value, [field]: url });
    } catch (pickError) {
      setError(pickError instanceof Error ? pickError.message : String(pickError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-section" aria-labelledby="appearance-heading">
      <div className="section-head">
        <div>
          <h3 id="appearance-heading">外观</h3>
          <p className="settings-desc">头像、背景和字体只保存在这个浏览器里，不会上传。</p>
        </div>
      </div>
      <div className="settings-card appearance-card">
        <div
          className="appearance-preview"
          style={value.background ? { backgroundImage: `url(${value.background})` } : undefined}
        >
          {value.background ? <span className="appearance-preview-dim" style={{ opacity: value.dim / 100 }} /> : null}
          <BrandMark avatar={value.avatar} className="appearance-preview-mark" />
        </div>
        <div className="appearance-rows">
          <div className="appearance-row">
            <span>{value.avatar ? '使用自定义头像' : '使用默认图标'}</span>
            <div className="appearance-actions">
              <label className={`ghost file-button ${busy ? 'is-disabled' : ''}`}>
                {busy ? '处理中' : '选择头像'}
                <input type="file" accept="image/*" disabled={busy} onChange={(event) => void pick(event, 'avatar')} />
              </label>
              {value.avatar ? (
                <button className="text-button" type="button" onClick={() => onChange({ ...value, avatar: '' })}>恢复默认</button>
              ) : null}
            </div>
          </div>
          <div className="appearance-row">
            <span>{value.background ? '聊天背景已设置' : '聊天背景使用默认底色'}</span>
            <div className="appearance-actions">
              <label className={`ghost file-button ${busy ? 'is-disabled' : ''}`}>
                {busy ? '处理中' : '选择背景'}
                <input type="file" accept="image/*" disabled={busy} onChange={(event) => void pick(event, 'background')} />
              </label>
              {value.background ? (
                <button className="text-button" type="button" onClick={() => onChange({ ...value, background: '' })}>恢复默认</button>
              ) : null}
            </div>
          </div>
          <div className="appearance-row">
            <span>字体</span>
            <div className="segmented font-choice" role="radiogroup" aria-label="字体">
              {(
                [
                  ['serif', '典雅衬线'],
                  ['sans', '现代无衬线'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={font === id}
                  className={font === id ? 'is-active' : ''}
                  onClick={() => chooseFont(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {value.background ? (
            <label className="appearance-dim">
              <span>遮罩 {value.dim}%</span>
              <input
                type="range"
                min={0}
                max={MAX_DIM}
                value={value.dim}
                onChange={(event) => onChange({ ...value, dim: Number(event.target.value) })}
              />
            </label>
          ) : null}
          <div className="appearance-opacity">
            <div className="appearance-opacity-head">
              <span>组件透明度</span>
              <small>0 全透明，100 不透明。设置了聊天背景才看得出来。</small>
              <button
                className="text-button"
                type="button"
                onClick={() => onChange({ ...value, opacity: { ...DEFAULT_OPACITY } })}
              >
                恢复默认
              </button>
            </div>
            {OPACITY_LABELS.map(([key, label]) => (
              <label className="appearance-dim" key={key}>
                <span>{label} {value.opacity[key]}</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={value.opacity[key]}
                  onChange={(event) => onChange({ ...value, opacity: { ...value.opacity, [key]: Number(event.target.value) } })}
                />
              </label>
            ))}
          </div>
          {error ? <p className="error-text" role="alert">{error}</p> : null}
        </div>
      </div>
    </section>
  );
}
