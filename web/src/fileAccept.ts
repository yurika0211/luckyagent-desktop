/**
 * Chat composer accept list. Kept identical to the hidden file input so
 * drag-and-drop and the paperclip picker agree on what counts as a file.
 */
export const FILE_ACCEPT =
  'image/*,audio/*,video/*,application/pdf,application/json,text/plain,text/csv,text/xml,.txt,.json,.xml,.csv,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip';

export type DropRejection = {
  name: string;
  reason: 'directory' | 'type';
};

export type ClassifiedDrop = {
  files: File[];
  rejected: DropRejection[];
};

/** True when the drag payload is files, not selected text or a URL. */
export function hasFilePayload(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes('Files');
}

function extensionOf(name: string): string {
  const base = name.split(/[/\\]/).pop() || name;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

export function fileMatchesAccept(
  file: { name: string; type: string },
  accept: string = FILE_ACCEPT,
): boolean {
  const tokens = accept
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  const type = (file.type || '').toLowerCase();
  const ext = extensionOf(file.name);

  for (const token of tokens) {
    if (token.startsWith('.')) {
      if (ext === token) return true;
      continue;
    }
    if (token.endsWith('/*')) {
      const prefix = token.slice(0, -1);
      if (type.startsWith(prefix)) return true;
      continue;
    }
    if (type && type === token) return true;
  }
  return false;
}

export function classifyFileList(
  entries: Array<{ file?: File | null; isDirectory?: boolean; directoryName?: string }>,
  accept: string = FILE_ACCEPT,
): ClassifiedDrop {
  const files: File[] = [];
  const rejected: DropRejection[] = [];

  for (const entry of entries) {
    if (entry.isDirectory) {
      rejected.push({
        name: entry.directoryName || entry.file?.name || 'folder',
        reason: 'directory',
      });
      continue;
    }
    const file = entry.file;
    if (!file) continue;
    if (!fileMatchesAccept(file, accept)) {
      rejected.push({ name: file.name, reason: 'type' });
      continue;
    }
    files.push(file);
  }

  return { files, rejected };
}

/**
 * Read a drop payload without walking directories. A folder is rejected as a
 * single item; its children are not queued.
 */
export function classifyDroppedFiles(
  dataTransfer: DataTransfer,
  accept: string = FILE_ACCEPT,
): ClassifiedDrop {
  const items = dataTransfer.items;
  if (items && items.length > 0) {
    const entries: Array<{ file?: File | null; isDirectory?: boolean; directoryName?: string }> = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.kind !== 'file') continue;
      let isDirectory = false;
      let directoryName = '';
      const asEntry = item.webkitGetAsEntry?.() ?? null;
      if (asEntry?.isDirectory) {
        isDirectory = true;
        directoryName = asEntry.name;
      }
      entries.push({
        file: item.getAsFile(),
        isDirectory,
        directoryName,
      });
    }
    if (entries.length > 0) return classifyFileList(entries, accept);
  }

  return classifyFileList(
    Array.from(dataTransfer.files || []).map((file) => ({ file })),
    accept,
  );
}

export function formatDropRejections(rejected: DropRejection[]): string {
  return rejected
    .map((item) =>
      item.reason === 'directory'
        ? `${item.name}: folders cannot be attached`
        : `${item.name}: type is not accepted`,
    )
    .join('\n');
}
