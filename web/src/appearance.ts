// Avatar and chat background, modelled on the Android client's AppearanceStore:
// both are images picked by the user, scaled down, re-encoded as JPEG 85 and
// kept only on this device. Nothing here is sent to lh.

export const AVATAR_KEY = 'lh-gui-avatar';
export const BACKGROUND_KEY = 'lh-gui-background';
export const BACKGROUND_DIM_KEY = 'lh-gui-background-dim';

export const AVATAR_MAX_EDGE = 256;
export const BACKGROUND_MAX_EDGE = 1920;
export const DEFAULT_DIM = 12;
export const MAX_DIM = 70;

export const OPACITY_KEY = 'lh-gui-opacity';

/** Android SettingsRepository defaults: 0 is fully transparent, 100 opaque. */
export const DEFAULT_OPACITY = { composer: 78, bubble: 92, chrome: 62, card: 82, drawer: 90 } as const;
export type SurfaceOpacity = { -readonly [K in keyof typeof DEFAULT_OPACITY]: number };
export const OPACITY_LABELS: [keyof SurfaceOpacity, string][] = [
  ['composer', '输入条'],
  ['bubble', '消息气泡'],
  ['chrome', '顶栏'],
  ['card', '卡片'],
  ['drawer', '侧栏'],
];

export type Appearance = { avatar: string; background: string; dim: number; opacity: SurfaceOpacity };

/** Read stored opacities; anything missing or invalid falls back to the Android default. */
export function parseOpacity(raw: string): SurfaceOpacity {
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    if (parsed && typeof parsed === 'object') stored = parsed as Record<string, unknown>;
  } catch {
    /* fall back to defaults */
  }
  const out = { ...DEFAULT_OPACITY } as SurfaceOpacity;
  for (const key of Object.keys(DEFAULT_OPACITY) as (keyof SurfaceOpacity)[]) {
    const n = Number(stored[key]);
    if (typeof stored[key] === 'number' && Number.isFinite(n)) out[key] = Math.min(100, Math.max(0, Math.round(n)));
  }
  return out;
}

/** Same range as Android: 0–70, default 12 when unset or unreadable. */
export function clampDim(value: unknown): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return DEFAULT_DIM;
  return Math.min(MAX_DIM, Math.max(0, Math.round(n)));
}

/** Scale so the longest edge is at most maxEdge; never scale up. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge || longest <= 0) return { width, height };
  const ratio = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}

function read(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

export function loadAppearance(): Appearance {
  const dimRaw = read(BACKGROUND_DIM_KEY);
  return {
    avatar: read(AVATAR_KEY),
    background: read(BACKGROUND_KEY),
    dim: dimRaw ? clampDim(dimRaw) : DEFAULT_DIM,
    opacity: parseOpacity(read(OPACITY_KEY)),
  };
}

/** Throws when storage is full or blocked so the caller can tell the user. */
export function saveAppearance(next: Appearance) {
  const put = (key: string, value: string) => {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  };
  put(AVATAR_KEY, next.avatar);
  put(BACKGROUND_KEY, next.background);
  put(BACKGROUND_DIM_KEY, String(clampDim(next.dim)));
  put(OPACITY_KEY, JSON.stringify(next.opacity));
}

/** Decode a picked file and return a scaled JPEG data URL. Browser only. */
export async function importImage(file: File, maxEdge: number): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件');
  const bitmap = await createImageBitmap(file);
  try {
    const size = fitWithin(bitmap.width, bitmap.height, maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器无法处理这张图片');
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    bitmap.close();
  }
}

// Font style, as in Android's settings: 典雅衬线 (default) or 现代无衬线.
export const FONT_KEY = 'lh-gui-font';
export type FontChoice = 'serif' | 'sans';

export function parseFont(value: unknown): FontChoice {
  return value === 'sans' ? 'sans' : 'serif';
}

export function loadFont(): FontChoice {
  return parseFont(read(FONT_KEY));
}

export function saveFont(choice: FontChoice) {
  try {
    localStorage.setItem(FONT_KEY, choice);
  } catch {
    /* storage blocked: the choice still applies to this page */
  }
}

export function applyFont(choice: FontChoice) {
  document.documentElement.dataset.font = choice;
}
