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

export interface RuntimeFetchInput {
  path: string;
  init?: RequestInit;
  lhDisabled: boolean;
  apiKey: string;
  pageMayAttachKey: boolean;
  remoteHttpBase: string;
  proxyPath: string;
  directPath: string;
  /** Browser mode talking to a public lh skips the local /lh-api proxy. */
  preferDirect?: boolean;
  fetchImpl?: typeof fetch;
}

/** Issue #10: while disconnected, a runtime call rejects and does not fetch. */
export async function fetchRuntimeRequest(input: RuntimeFetchInput): Promise<Response> {
  if (input.lhDisabled) {
    throw new Error('lh disabled while disconnected');
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const next = mergeRuntimeInit(input.init, input.pageMayAttachKey ? input.apiKey : '');
  if (input.remoteHttpBase) {
    const base = input.remoteHttpBase.replace(/\/+$/, '');
    const path = input.path.startsWith('/') ? input.path : `/${input.path}`;
    return fetchImpl(`${base}/api${path}`, next);
  }
  if (input.preferDirect) return fetchImpl(input.directPath, next);
  try {
    const response = await fetchImpl(input.proxyPath, next);
    if (response.ok || response.status !== 502) return response;
  } catch {
    // Fall through to the direct runtime URL below.
  }
  return fetchImpl(input.directPath, next);
}
