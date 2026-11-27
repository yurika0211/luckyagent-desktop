// Desktop WebView key migration. The shell owns the secret store.
// A standalone browser never calls this.

export type KeyConflictChoice = '保留现有' | '改用旧网页密钥';

export interface KeyMaterial {
  stored: string | null;
  web: string | null;
}

export type MigrationStep =
  | { kind: 'noop' }
  | { kind: 'move'; secret: string }
  | { kind: 'drop-web' }
  | { kind: 'pause' }
  | { kind: 'write-choice'; secret: string };

export function redactKey(secret: string): string {
  const text = secret.trim();
  if (!text) return '(空)';
  if (text.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(8, text.length - 2))}${text.slice(-2)}`;
}

/** Decide the next migration step. Does not touch storage. */
export function planKeyMigration(material: KeyMaterial): MigrationStep {
  const web = material.web === null ? null : material.web;
  const stored = material.stored;
  if (!web) return { kind: 'noop' };
  if (stored === null || stored === '') return { kind: 'move', secret: web };
  if (stored === web) return { kind: 'drop-web' };
  return { kind: 'pause' };
}

export function planConflictChoice(choice: KeyConflictChoice, material: KeyMaterial): MigrationStep {
  if (choice === '保留现有') return { kind: 'drop-web' };
  const web = material.web || '';
  if (!web) return { kind: 'noop' };
  return { kind: 'write-choice', secret: web };
}

export interface StoreResult {
  wrote: boolean;
  readBack: string | null;
}

/** The web copy is removed only after the store wrote and read back the same secret. */
export function webCopyMayBeDeleted(secret: string, result: StoreResult): boolean {
  return result.wrote && result.readBack === secret;
}

/** While a conflict is unresolved, only the secure-storage key is used. */
export function keyInUse(material: KeyMaterial, paused: boolean): string {
  if (paused) return material.stored || '';
  if (material.stored) return material.stored;
  return material.web || '';
}
