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
  const web = material.web;
  const stored = material.stored;
  // null is absent. An empty string is a shell marker: a key exists, but the
  // page was not given the bytes, so it cannot decide the copies are equal.
  if (web === null || web === '') return { kind: 'noop' };
  if (stored === null) return { kind: 'move', secret: web };
  if (stored === '') return { kind: 'pause' };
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

/**
 * The shell tells the page a key exists by sending an empty string.
 * Null means the store is empty. A non-empty string is the store's own copy,
 * used by tests and by a shell that still injects the secret.
 */
export function storedKeyPresent(marker: string | null | undefined): boolean {
  return marker !== null && marker !== undefined;
}

export interface MigrationApply {
  /** Remove the web copy only after this is true. */
  dropWeb: boolean;
  /** Present when the shell must write this secret before the web copy can go. */
  writeSecret: string | null;
  /** Show the conflict dialog. The two values are the raw secrets; the view redacts them. */
  pause: { stored: string; web: string } | null;
  /** Key the page may send. Empty while a write is still pending. */
  use: string;
}

/**
 * Turn one plan step into shell and page actions.
 * A browser with no shell cannot write, so a move keeps the web copy.
 */
export function applyMigrationStep(
  step: MigrationStep,
  material: KeyMaterial,
  canWriteStore: boolean,
): MigrationApply {
  if (step.kind === 'noop') {
    return { dropWeb: false, writeSecret: null, pause: null, use: keyInUse(material, false) };
  }
  if (step.kind === 'drop-web') {
    return { dropWeb: true, writeSecret: null, pause: null, use: keyInUse({ ...material, web: null }, false) };
  }
  if (step.kind === 'pause') {
    return {
      dropWeb: false,
      writeSecret: null,
      pause: { stored: material.stored || '', web: material.web || '' },
      use: keyInUse(material, true),
    };
  }
  const secret = step.secret;
  if (!canWriteStore) {
    return { dropWeb: false, writeSecret: null, pause: null, use: keyInUse(material, false) };
  }
  return { dropWeb: false, writeSecret: secret, pause: null, use: '' };
}
