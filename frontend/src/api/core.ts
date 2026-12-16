export const API_PREFIX = '/api';

export function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const value = part.trim();
    if (value.startsWith(prefix)) return decodeURIComponent(value.slice(prefix.length));
  }
  return null;
}

export function isStateChanging(method: string): boolean {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

export class ApiError extends Error {
  status: number;
  detail: unknown;

  constructor(status: number, detail: unknown) {
    super(typeof detail === 'string' ? detail : `Request failed with status ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

export async function parseResponse(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

function csrfToken(): string | null {
  const cookieName = document.querySelector<HTMLMetaElement>('meta[name="inventorymgr-csrf-cookie"]')?.content ?? 'inventorymgr_csrf';
  return readCookie(cookieName);
}

let refreshInFlight: Promise<boolean> | null = null;

function refreshSession(): Promise<boolean> {
  const headers = new Headers();
  const token = csrfToken();
  if (token) headers.set('X-CSRF-Token', token);
  refreshInFlight ??= fetch(`${API_PREFIX}/auth/refresh`, { method: 'POST', headers, credentials: 'include' })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}

const SKIP_REFRESH_PREFIXES = ['/auth/login', '/auth/setup', '/auth/refresh'];

export type ApiRequestOptions = RequestInit & {
  timeoutMs?: number;
  json?: unknown;
};

async function executeRequest<T>(
  path: string,
  options: ApiRequestOptions,
  readBody: (response: Response) => Promise<T>,
  _retried = false
): Promise<T> {
  const { timeoutMs = 10000, json, ...init } = options;
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  const body = json !== undefined ? JSON.stringify(json) : init.body;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  if (!(body instanceof FormData) && body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (isStateChanging(method)) {
    const token = csrfToken();
    if (token) headers.set('X-CSRF-Token', token);
  }

  try {
    const response = await fetch(`${API_PREFIX}${path}`, {
      ...init,
      body,
      method,
      headers,
      credentials: 'include',
      signal: controller.signal,
    });

    if (response.status === 401 && !_retried && !SKIP_REFRESH_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      if (await refreshSession()) {
        return executeRequest<T>(path, options, readBody, true);
      }
    }

    if (!response.ok) {
      const data = await parseResponse(response);
      const detail = typeof data === 'object' && data !== null && 'detail' in data
        ? (data as { detail: unknown }).detail : data;
      throw new ApiError(response.status, detail);
    }

    return await readBody(response);
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  return executeRequest(path, options, (response) => parseResponse(response) as Promise<T>);
}

export async function apiBlob(
  path: string,
  options: ApiRequestOptions = {}
): Promise<{ blob: Blob; contentDisposition: string | null }> {
  return executeRequest(path, options, async (response) => ({
    blob: await response.blob(),
    contentDisposition: response.headers.get('Content-Disposition'),
  }));
}

export function detailMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (typeof error.detail === 'string') return error.detail;
    if (Array.isArray(error.detail)) {
      return error.detail.map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'msg' in item) return String((item as { msg: unknown }).msg);
        return 'Request validation failed';
      }).join('; ');
    }
  }
  return error instanceof Error ? error.message : 'Unexpected error';
}
