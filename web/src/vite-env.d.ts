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
    windowControl?: (action: 'close' | 'minimize' | 'maximize') => Promise<boolean>;
  }

  type NativeBrowserBounds = { x: number; y: number; width: number; height: number };
  /** Desktop shell's native page view, drawn over the browser pane body. */
  interface LuckyNativeBrowser {
    show: (url: string | null, bounds: NativeBrowserBounds) => Promise<void>;
    setBounds: (bounds: NativeBrowserBounds) => Promise<void>;
    hide: () => Promise<void>;
    nav: (action: 'back' | 'forward' | 'reload' | 'stop') => Promise<void>;
  }
  /** Detail of the 'lucky-browser-state' event the shell sends on navigation. */
  type NativeBrowserState = { url: string; title: string; loading: boolean; can_back: boolean; can_forward: boolean };

  interface Window {
    luckyDesktop?: LuckyDesktopBridge;
    luckyNativeBrowser?: LuckyNativeBrowser;
  }
}
