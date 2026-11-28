// Client for the lh workspace file API (/api/v1/files). Every path is
// relative to the agent workspace; the server refuses anything outside it.
import { errorFrom, type FetchRuntime } from './api';

export type FileEntry = { name: string; path: string; type: 'dir' | 'file' | 'symlink'; size: number; modified_ms: number };
export type DirListing = { type: 'dir'; root: string; path: string; entries: FileEntry[]; truncated: boolean };
export type FileContent = {
  type: 'file';
  root: string;
  path: string;
  size: number;
  modified_ms: number;
  binary: boolean;
  too_large: boolean;
  content?: string;
};

export class FileConflictError extends Error {
  modifiedMs: number;
  constructor(modifiedMs: number) {
    super('文件在磁盘上被改过了');
    this.modifiedMs = modifiedMs;
  }
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function filesUrl(path: string, extra: Record<string, string> = {}): string {
  return `/v1/files?${new URLSearchParams({ path, ...extra })}`;
}

async function json<T>(response: Response, label: string): Promise<T> {
  if (!response.ok) throw new Error(await errorFrom(response, label));
  return (await response.json()) as T;
}

export async function listDir(fetchRuntime: FetchRuntime, path: string): Promise<DirListing> {
  const body = await json<DirListing | FileContent>(await fetchRuntime(filesUrl(path)), '读取目录失败');
  if (body.type !== 'dir') throw new Error(`${path} 不是文件夹`);
  return body;
}

export async function readFile(fetchRuntime: FetchRuntime, path: string): Promise<FileContent> {
  const body = await json<DirListing | FileContent>(await fetchRuntime(filesUrl(path)), '读取文件失败');
  if (body.type !== 'file') throw new Error(`${path} 是文件夹`);
  return body;
}

export async function writeFile(
  fetchRuntime: FetchRuntime,
  path: string,
  content: string,
  expectedModifiedMs?: number,
): Promise<{ path: string; size: number; modified_ms: number }> {
  const response = await fetchRuntime(filesUrl(path), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ content, expected_modified_ms: expectedModifiedMs || 0 }),
  });
  if (response.status === 409) {
    const body = (await response.json().catch(() => ({}))) as { modified_ms?: number };
    throw new FileConflictError(Number(body.modified_ms) || 0);
  }
  return json(response, '保存失败');
}

export async function fileAction(
  fetchRuntime: FetchRuntime,
  action: 'mkdir' | 'create' | 'rename',
  path: string,
  to = '',
): Promise<{ path: string }> {
  const response = await fetchRuntime('/v1/files', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ action, path, to }) });
  return json(response, action === 'rename' ? '重命名失败' : '新建失败');
}

export async function deletePath(fetchRuntime: FetchRuntime, path: string, recursive: boolean): Promise<void> {
  const response = await fetchRuntime(filesUrl(path, recursive ? { recursive: '1' } : {}), { method: 'DELETE' });
  await json(response, '删除失败');
}
