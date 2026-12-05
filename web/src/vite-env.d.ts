/// <reference types="vite/client" />

export {};

declare global {
  interface LuckyDesktopBridge {
    platform: string;
    apiBase: string;
    apiKey?: string | null;
    isElectron: boolean;
    /** Shell writes the secret and returns the read-back. Null means the web copy stays. */
    saveKey?: (secret: string) => Promise<string | null>;
    /** owned: this window started lh. attached: leave it alone. */
    restartRight?: 'owned' | 'attached' | 'none';
    /** Restarts only the child this window started. False means the shell refused. */
    restartOwned?: () => Promise<boolean>;
    /** User confirms collection of this window's own focus. Returns the runtime generation. */
    authorizeOwnFocus?: () => Promise<number>;
    /** User revokes that grant. A later focus records nothing. */
    revokeOwnFocus?: () => Promise<number>;
    windowControl?: (action: 'close' | 'minimize' | 'maximize') => Promise<boolean>;
  }

  interface Window {
    luckyDesktop?: LuckyDesktopBridge;
  }
}
