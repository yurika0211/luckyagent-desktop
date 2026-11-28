// Path, language and size helpers for the workspace file pane. No imports, so node --test can load it.

export function parentPath(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Joins a folder and a user-typed name. Returns '' for a name that would leave the folder. */
export function childPath(dir: string, name: string): string {
  const clean = name.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean || clean.split('/').some((part) => part === '..' || part === '.' || part === '')) return '';
  return dir ? `${dir}/${clean}` : clean;
}

export type EditorLanguage = 'javascript' | 'typescript' | 'jsx' | 'tsx' | 'python' | 'go' | 'json' | 'markdown' | 'css' | 'html' | 'rust' | 'yaml' | 'text';

export function languageFor(path: string): EditorLanguage {
  const name = baseName(path).toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  switch (ext) {
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'jsx':
      return 'jsx';
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'tsx':
      return 'tsx';
    case 'py':
      return 'python';
    case 'go':
      return 'go';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'md':
    case 'markdown':
      return 'markdown';
    case 'css':
    case 'scss':
    case 'less':
      return 'css';
    case 'html':
    case 'htm':
    case 'svg':
    case 'xml':
    case 'vue':
      return 'html';
    case 'rs':
      return 'rust';
    case 'yml':
    case 'yaml':
      return 'yaml';
    default:
      return 'text';
  }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
