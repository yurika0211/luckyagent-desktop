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
    windowControl?: (action: 'close' | 'minimize' | 'maximize') => Promise<boolean>;
  }

  interface Window {
    luckyDesktop?: LuckyDesktopBridge;
  }
}
