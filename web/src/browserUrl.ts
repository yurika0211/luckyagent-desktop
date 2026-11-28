// Address bar input for the browser pane.

/** "example.com" → "https://example.com"; local hosts default to http. Empty or unusable input → "". */
export function normalizeBrowserUrl(input: string): string {
  const text = input.trim();
  if (!text || /\s/.test(text)) return '';
  if (/^(https?|about):/i.test(text)) {
    try {
      return new URL(text).toString();
    } catch {
      return '';
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/]+:\d+/.test(text)) return '';
  const local = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(text);
  try {
    return new URL(`${local ? 'http' : 'https'}://${text}`).toString();
  } catch {
    return '';
  }
}
