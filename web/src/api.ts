import type { ActivityNote } from './types';

export type FetchRuntime = (path: string, init?: RequestInit) => Promise<Response>;
export type PushActivity = (kind: ActivityNote['kind'], title: string, body: string, meta?: string) => void;

/** Reads the server's error message out of a JSON body, whatever shape it took. */
export async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  const detail = String(body.details || body.error || body.message || '').trim();
  return detail || `${fallback} ${response.status}`;
}

export function formatStamp(value?: string | null): string {
  if (!value) return '';
  return value.replace('T', ' ').replace(/Z$/, '').split('.')[0] || value;
}
