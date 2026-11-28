import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { FetchRuntime } from '../api';
import { deletePath, fileAction, FileConflictError, listDir, readFile, writeFile, type FileEntry } from '../workspaceFiles';
import { baseName, childPath, formatSize, languageFor, parentPath } from '../workspacePaths';

// IDE-style side pane: a file tree of the agent workspace next to a code
// editor. All file access goes through the lh /api/v1/files endpoint, which
// keeps every path inside the workspace.

const CodeEditor = lazy(() => import('./CodeEditor'));

const FILE_KEY = 'lh-gui-editor-file';
const EXPANDED_KEY = 'lh-gui-editor-expanded';

function readStored(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeStored(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Storage can be blocked; the pane still works for this visit.
  }
}

function readExpanded(): Set<string> {
  try {
    const value = JSON.parse(readStored(EXPANDED_KEY) || '[]') as unknown;
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}

const stroke = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

const Icon = {
  folder: (
    <svg {...stroke}>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    </svg>
  ),
  file: (
    <svg {...stroke}>
      <path d="M14 3v5h5" />
      <path d="M19 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7z" />
    </svg>
  ),
  newFile: (
    <svg {...stroke}>
      <path d="M14 3v5h5" />
      <path d="M19 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7zM12 11v6M9 14h6" />
    </svg>
  ),
  newFolder: (
    <svg {...stroke}>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM12 10.5v5M9.5 13h5" />
    </svg>
  ),
  chevron: (
    <svg {...stroke}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  ),
  rename: (
    <svg {...stroke}>
      <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />
    </svg>
  ),
  trash: (
    <svg {...stroke}>
      <path d="M5 7h14M10 7V5h4v2M8 7l1 13h6l1-13" />
    </svg>
  ),
  back: (
    <svg {...stroke}>
      <path d="m15 6-6 6 6 6" />
    </svg>
  ),
};

type OpenFile = {
  path: string;
  docKey: string;
  saved: string;
  draft: string;
  modifiedMs: number;
  size: number;
  binary: boolean;
  tooLarge: boolean;
};

type Dialog =
  | { kind: 'prompt'; title: string; label: string; value: string; confirm: string; run: (value: string) => Promise<void> }
  | { kind: 'confirm'; title: string; message: string; confirm: string; danger?: boolean; run: () => Promise<void> };

type EditorPanelProps = {
  fetchRuntime: FetchRuntime;
  /** False while the connection is down; the pane keeps what it shows but stops calling the server. */
  enabled: boolean;
  wide: boolean;
  onToggleWide: () => void;
  onClose: () => void;
  icons: { expand: ReactNode; collapse: ReactNode; close: ReactNode; refresh: ReactNode };
};

export function EditorPanel({ fetchRuntime, enabled, wide, onToggleWide, onClose, icons }: EditorPanelProps) {
  const [root, setRoot] = useState('');
  const [tree, setTree] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const [selected, setSelected] = useState('');
  const [file, setFile] = useState<OpenFile | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // Narrow pane shows the tree or the editor, not both.
  const [showTree, setShowTree] = useState(true);
  const fileRef = useRef(file);
  fileRef.current = file;

  const dirty = Boolean(file && file.draft !== file.saved);

  const loadDir = useCallback(
    async (path: string) => {
      const listing = await listDir(fetchRuntime, path);
      setRoot(listing.root);
      setTree((prev) => ({ ...prev, [path]: listing.entries }));
      return listing.entries;
    },
    [fetchRuntime],
  );

  const refresh = useCallback(async () => {
    setError('');
    try {
      await loadDir('');
      const open = [...expanded];
      const results = await Promise.allSettled(open.map((path) => loadDir(path)));
      const gone = open.filter((_, index) => results[index].status === 'rejected');
      if (gone.length) {
        setExpanded((prev) => {
          const next = new Set(prev);
          gone.forEach((path) => next.delete(path));
          return next;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [expanded, loadDir]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const last = readStored(FILE_KEY);
    if (last && !fileRef.current) void openFile(last, true);
    // Load once per connection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    writeStored(EXPANDED_KEY, JSON.stringify([...expanded]));
  }, [expanded]);

  async function toggleDir(path: string) {
    setSelected(path);
    const next = new Set(expanded);
    if (next.has(path)) {
      next.delete(path);
      setExpanded(next);
      return;
    }
    next.add(path);
    setExpanded(next);
    if (!tree[path]) {
      try {
        await loadDir(path);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function openFile(path: string, quiet = false) {
    setSelected(path);
    setLoadingFile(true);
    setConflict(false);
    if (!quiet) setError('');
    try {
      const body = await readFile(fetchRuntime, path);
      const content = body.content ?? '';
      setFile({
        path,
        docKey: `${path}@${body.modified_ms}`,
        saved: content,
        draft: content,
        modifiedMs: body.modified_ms,
        size: body.size,
        binary: body.binary,
        tooLarge: body.too_large,
      });
      writeStored(FILE_KEY, path);
      setShowTree(false);
    } catch (err) {
      if (quiet) writeStored(FILE_KEY, '');
      else setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFile(false);
    }
  }

  function requestOpen(path: string) {
    if (file?.path === path) {
      setShowTree(false);
      return;
    }
    if (!dirty) {
      void openFile(path);
      return;
    }
    setDialog({
      kind: 'confirm',
      title: '放弃未保存的修改？',
      message: `${file?.path} 还有没保存的修改，打开别的文件会丢掉它们。`,
      confirm: '放弃并打开',
      danger: true,
      run: () => openFile(path),
    });
  }

  async function save(force = false) {
    const current = fileRef.current;
    if (!current || saving || current.binary || current.tooLarge) return;
    setSaving(true);
    setError('');
    try {
      const result = await writeFile(fetchRuntime, current.path, current.draft, force ? 0 : current.modifiedMs);
      setFile((prev) =>
        prev && prev.path === current.path ? { ...prev, saved: current.draft, modifiedMs: result.modified_ms, size: result.size } : prev,
      );
      setConflict(false);
      void loadDir(parentPath(current.path)).catch(() => undefined);
    } catch (err) {
      if (err instanceof FileConflictError) setConflict(true);
      else setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  /** The folder new items go into: the selected folder, or the selected file's folder. */
  function targetDir(): string {
    if (!selected) return '';
    const isDir = Object.values(tree).some((entries) => entries.some((entry) => entry.path === selected && entry.type === 'dir'));
    return isDir ? selected : parentPath(selected);
  }

  function afterChange(dir: string) {
    if (dir) setExpanded((prev) => new Set(prev).add(dir));
    return loadDir(dir).then(() => undefined);
  }

  function promptNew(kind: 'create' | 'mkdir') {
    const dir = targetDir();
    setDialog({
      kind: 'prompt',
      title: kind === 'create' ? '新建文件' : '新建文件夹',
      label: dir ? `在 ${dir}/ 下` : '在工作区根目录下',
      value: '',
      confirm: '新建',
      run: async (name) => {
        const path = childPath(dir, name);
        if (!path) throw new Error('名字不能为空，也不能含 .. 或 //');
        await fileAction(fetchRuntime, kind, path);
        await afterChange(dir);
        if (kind === 'create') await openFile(path);
        else setSelected(path);
      },
    });
  }

  function promptRename(entry: FileEntry) {
    const dir = parentPath(entry.path);
    setDialog({
      kind: 'prompt',
      title: '重命名',
      label: entry.path,
      value: entry.name,
      confirm: '重命名',
      run: async (name) => {
        const to = childPath(dir, name);
        if (!to) throw new Error('名字不能为空，也不能含 .. 或 //');
        if (to === entry.path) return;
        await fileAction(fetchRuntime, 'rename', entry.path, to);
        await afterChange(dir);
        if (parentPath(to) !== dir) await afterChange(parentPath(to));
        const open = fileRef.current;
        if (open && (open.path === entry.path || open.path.startsWith(`${entry.path}/`))) {
          const moved = to + open.path.slice(entry.path.length);
          setFile({ ...open, path: moved });
          writeStored(FILE_KEY, moved);
        }
        setSelected(to);
      },
    });
  }

  function promptDelete(entry: FileEntry) {
    const isDir = entry.type === 'dir';
    setDialog({
      kind: 'confirm',
      title: isDir ? '删除文件夹？' : '删除文件？',
      message: isDir ? `${entry.path} 和里面的所有内容会被删除，不能恢复。` : `${entry.path} 会被删除，不能恢复。`,
      confirm: '删除',
      danger: true,
      run: async () => {
        await deletePath(fetchRuntime, entry.path, isDir);
        const dir = parentPath(entry.path);
        await loadDir(dir);
        const open = fileRef.current;
        if (open && (open.path === entry.path || open.path.startsWith(`${entry.path}/`))) {
          setFile(null);
          writeStored(FILE_KEY, '');
        }
        setSelected(dir);
      },
    });
  }

  function renderDir(path: string, depth: number): ReactNode {
    const entries = tree[path];
    if (!entries) return null;
    if (!entries.length && depth > 0) {
      return (
        <li className="file-tree-empty" style={{ paddingLeft: 12 + depth * 14 }}>
          空文件夹
        </li>
      );
    }
    return entries.map((entry) => {
      const isDir = entry.type === 'dir';
      const open = isDir && expanded.has(entry.path);
      return (
        <li key={entry.path}>
          <div
            className={`file-row ${selected === entry.path ? 'is-selected' : ''} ${file?.path === entry.path ? 'is-open' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <button
              type="button"
              className="file-row-main"
              title={entry.path}
              onClick={() => (isDir ? void toggleDir(entry.path) : requestOpen(entry.path))}
            >
              <span className={`file-chevron ${open ? 'is-open' : ''}`} aria-hidden="true">
                {isDir ? Icon.chevron : null}
              </span>
              <span className="file-icon" aria-hidden="true">
                {isDir ? Icon.folder : Icon.file}
              </span>
              <span className="file-name">{entry.name}</span>
              {file?.path === entry.path && dirty ? <span className="file-dirty" aria-label="未保存" /> : null}
            </button>
            <span className="file-row-actions">
              <button type="button" className="icon-button tiny" title="重命名" onClick={() => promptRename(entry)}>
                {Icon.rename}
              </button>
              <button type="button" className="icon-button tiny" title="删除" onClick={() => promptDelete(entry)}>
                {Icon.trash}
              </button>
            </span>
          </div>
          {open ? <ul className="file-tree">{renderDir(entry.path, depth + 1)}</ul> : null}
        </li>
      );
    });
  }

  const treeVisible = wide || showTree || !file;
  const editorVisible = wide || !treeVisible;

  return (
    <aside className={`thinking-pane editor-pane ${wide ? 'is-wide' : ''}`} aria-label="文件">
      <div className="thinking-head editor-head">
        {!wide && file && !showTree ? (
          <button className="icon-button" type="button" title="文件列表" onClick={() => setShowTree(true)}>
            {Icon.back}
          </button>
        ) : null}
        <div className="editor-title">
          <strong>文件</strong>
          <span className="editor-root" title={root}>{root ? baseName(root) || root : '工作区'}</span>
        </div>
        <span className="pane-head-actions">
          <button className="icon-button" type="button" title="新建文件" disabled={!enabled} onClick={() => promptNew('create')}>
            {Icon.newFile}
          </button>
          <button className="icon-button" type="button" title="新建文件夹" disabled={!enabled} onClick={() => promptNew('mkdir')}>
            {Icon.newFolder}
          </button>
          <button className="icon-button" type="button" title="刷新" disabled={!enabled} onClick={() => void refresh()}>
            {icons.refresh}
          </button>
          <button className="icon-button" type="button" title={wide ? '收窄' : '展开'} aria-pressed={wide} onClick={onToggleWide}>
            {wide ? icons.collapse : icons.expand}
          </button>
          <button className="icon-button" type="button" title="关闭" onClick={onClose}>
            {icons.close}
          </button>
        </span>
      </div>
      {error ? (
        <p className="error-text editor-error" role="alert">
          {error}
        </p>
      ) : null}
      {!enabled ? <p className="editor-note">未连接，文件暂时不能读写。</p> : null}
      <div className={`editor-body ${wide ? 'is-split' : ''}`}>
        {treeVisible ? (
          <nav className="editor-tree" aria-label="工作区文件">
            <ul className="file-tree" role="tree">
              {tree[''] ? renderDir('', 0) : <li className="file-tree-empty">{enabled ? '正在读取…' : '—'}</li>}
              {tree[''] && !tree[''].length ? <li className="file-tree-empty">工作区是空的</li> : null}
            </ul>
          </nav>
        ) : null}
        {editorVisible ? (
          <section className="editor-main">
            {file ? (
              <>
                <div className="editor-file-bar">
                  <span className="editor-file-path" title={file.path}>
                    {file.path}
                  </span>
                  <span className="editor-file-meta">
                    {dirty ? '未保存' : formatSize(file.size)}
                  </span>
                  <button
                    className="primary small"
                    type="button"
                    disabled={!dirty || saving || !enabled}
                    onClick={() => void save()}
                    title="保存（Ctrl+S）"
                  >
                    {saving ? '保存中…' : '保存'}
                  </button>
                </div>
                {conflict ? (
                  <div className="editor-conflict" role="alert">
                    <span>文件在磁盘上被改过了（可能是 agent 改的）。</span>
                    <button className="ghost small" type="button" onClick={() => void openFile(file.path)}>
                      重新载入
                    </button>
                    <button className="ghost small danger" type="button" onClick={() => void save(true)}>
                      覆盖保存
                    </button>
                  </div>
                ) : null}
                {file.binary || file.tooLarge ? (
                  <div className="editor-placeholder">
                    {file.binary ? '这是二进制文件，不能在这里编辑。' : `文件太大（${formatSize(file.size)}），超过 2 MB 不在这里打开。`}
                  </div>
                ) : (
                  <Suspense fallback={<div className="editor-placeholder">正在加载编辑器…</div>}>
                    <CodeEditor
                      docKey={file.docKey}
                      value={file.draft}
                      language={languageFor(file.path)}
                      readOnly={!enabled}
                      onChange={(draft) => setFile((prev) => (prev ? { ...prev, draft } : prev))}
                      onSave={() => void save()}
                    />
                  </Suspense>
                )}
              </>
            ) : (
              <div className="editor-placeholder">{loadingFile ? '正在打开…' : '从左边选一个文件来查看或编辑。'}</div>
            )}
          </section>
        ) : null}
      </div>
      {dialog ? <EditorDialog dialog={dialog} onDone={() => setDialog(null)} /> : null}
    </aside>
  );
}

function EditorDialog({ dialog, onDone }: { dialog: Dialog; onDone: () => void }) {
  const [value, setValue] = useState(dialog.kind === 'prompt' ? dialog.value : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone]);

  async function submit() {
    setBusy(true);
    setError('');
    try {
      if (dialog.kind === 'prompt') await dialog.run(value);
      else await dialog.run();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="popover-backdrop" onClick={onDone} />
      <form
        className="popover connection-popover endpoint-dialog"
        role={dialog.kind === 'confirm' ? 'alertdialog' : 'dialog'}
        aria-label={dialog.title}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="popover-head">
          <strong>{dialog.title}</strong>
        </div>
        {dialog.kind === 'prompt' ? (
          <label className="field">
            <span>{dialog.label}</span>
            <input value={value} onChange={(event) => setValue(event.target.value)} autoFocus spellCheck={false} />
          </label>
        ) : (
          <p>{dialog.message}</p>
        )}
        {error ? <p className="error-text">{error}</p> : null}
        <div className="popover-actions">
          <button className="ghost" type="button" onClick={onDone}>
            取消
          </button>
          <button
            className={dialog.kind === 'confirm' && dialog.danger ? 'danger' : 'primary'}
            type="submit"
            disabled={busy || (dialog.kind === 'prompt' && !value.trim())}
          >
            {dialog.confirm}
          </button>
        </div>
      </form>
    </>
  );
}
