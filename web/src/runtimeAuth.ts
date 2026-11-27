export function runtimeAuthHeaders(apiKey: string): Record<string, string> {
  const trimmed = apiKey.trim();
  if (!trimmed) return {};
  const bearer = trimmed.match(/^Bearer\s+(\S.*)$/i);
  if (bearer) {
    const rest = bearer[1].trim().replace(/\s+/g, ' ');
    return { Authorization: `Bearer ${rest}` };
  }
  return { 'X-API-Key': trimmed };
}

export function mergeRuntimeInit(init: RequestInit | undefined, apiKey: string): RequestInit {
  const next: RequestInit = { ...init };
  const headers = new Headers(init?.headers);
  for (const [name, value] of Object.entries(runtimeAuthHeaders(apiKey))) {
    headers.set(name, value);
  }
  next.headers = headers;
  return next;
}
