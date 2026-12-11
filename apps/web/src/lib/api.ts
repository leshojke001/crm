/**
 * HTTP client for the CRM API.
 * - The access token lives only in memory (not in localStorage), so XSS cannot read a long-lived secret.
 * - The refresh token is an HttpOnly cookie; on 401 the client refreshes once and retries.
 * - Refreshes are serialized across browser tabs with the Web Locks API, because refresh tokens rotate.
 */
const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly details?: unknown) {
    super(code);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

export function setAccessToken(token: string | null) {
  accessToken = token;
}
export function hasAccessToken() {
  return accessToken !== null;
}
/** Called when the session is definitely gone (refresh failed). */
export function onSessionExpired(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

interface TokenResponse { accessToken: string; expiresIn: number; tenantId: string | null }

async function raw(method: string, path: string, body?: unknown, auth = true): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (data as { error?: { code?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'network_error', err?.details);
  }
  return data as T;
}

/** Exchanges the refresh cookie for a new access token. Returns false when there is no valid session. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const run = async () => {
      const res = await raw('POST', '/auth/refresh', undefined, false);
      if (!res.ok) {
        accessToken = null;
        return false;
      }
      accessToken = ((await res.json()) as TokenResponse).accessToken;
      return true;
    };
    try {
      return navigator.locks ? await navigator.locks.request('crm-refresh', run) : await run();
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res = await raw(method, path, body);
  if (res.status === 401 && !path.startsWith('/auth/')) {
    if (await refreshSession()) res = await raw(method, path, body);
    else listeners.forEach((fn) => fn());
  }
  return parse<T>(res);
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  delete: <T = void>(path: string) => request<T>('DELETE', path),
  /** Auth calls that return a new access token. */
  async session(path: string, body?: unknown): Promise<TokenResponse> {
    const data = await parse<TokenResponse>(await raw('POST', path, body ?? {}, path === '/auth/switch-organization'));
    accessToken = data.accessToken;
    return data;
  },
  async logout() {
    await raw('POST', '/auth/logout', undefined, false).catch(() => undefined);
    accessToken = null;
  },
};
