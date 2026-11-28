import { FormEvent, useEffect, useId, useState } from 'react';

// New session (name + group) and "move to group". Android SessionCreateDialog / move sheet.

type SessionDialogProps = {
  mode: 'create' | 'move';
  /** Current title, for the move dialog's subtitle. */
  title?: string;
  initialGroup: string;
  projects: string[];
  onCancel: () => void;
  onSubmit: (value: { title: string; project: string }) => void;
};

export function SessionDialog({ mode, title, initialGroup, projects, onCancel, onSubmit }: SessionDialogProps) {
  const [name, setName] = useState('');
  const [group, setGroup] = useState(initialGroup);
  const listId = useId();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit({ title: name.trim(), project: group.trim() });
  }

  const create = mode === 'create';
  return (
    <>
      <div className="popover-backdrop" onClick={onCancel} />
      <form className="popover connection-popover endpoint-dialog" role="dialog" aria-label={create ? '新建会话' : '移动到分组'} onSubmit={submit}>
        <div className="popover-head">
          <strong>{create ? '新建会话' : '移动到分组'}</strong>
        </div>
        {!create && title ? <p className="muted session-dialog-sub">{title}</p> : null}
        {create ? (
          <label className="field">
            <span>名称</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="留空则叫“桌面会话”" autoFocus />
          </label>
        ) : null}
        <label className="field">
          <span>分组</span>
          <input
            value={group}
            list={listId}
            onChange={(event) => setGroup(event.target.value)}
            placeholder="留空则放进未分类；输入新名字就新建分组"
            autoFocus={!create}
          />
          <datalist id={listId}>
            {projects.map((item) => <option key={item} value={item} />)}
          </datalist>
        </label>
        {projects.length ? (
          <div className="session-dialog-chips">
            <button type="button" className={`ghost small ${group.trim() === '' ? 'is-on' : ''}`} onClick={() => setGroup('')}>未分类</button>
            {projects.map((item) => (
              <button type="button" key={item} className={`ghost small ${group.trim() === item ? 'is-on' : ''}`} onClick={() => setGroup(item)}>{item}</button>
            ))}
          </div>
        ) : null}
        <div className="popover-actions">
          <button className="ghost" type="button" onClick={onCancel}>取消</button>
          <button className="primary" type="submit">{create ? '创建' : '移动'}</button>
        </div>
      </form>
    </>
  );
}
