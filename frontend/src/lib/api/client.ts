import { sessionStore } from '../auth/session';
import type { ApiErrorCode, ValidationIssue } from './types';

/**
 * Same-origin by default (Vite proxies /api in dev, a reverse proxy in prod). Override with
 * VITE_API_BASE_URL only when the API lives elsewhere (then CORS rules in contract/auth.md 5.6 apply).
 */
export const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? '';

/** Every failed request becomes an ApiError (except aborts, which rethrow the AbortError). */
export class ApiError extends Error {
  readonly status: number;
  /** Server code (`not_found`, `assigned_elsewhere`, ...) or a client code: `network`, `unknown`. */
  readonly code: ApiErrorCode | (string & {});
  /** AppError details object ({} by default), or the 422 issue list. */
  readonly details: Record<string, unknown> | ValidationIssue[];
  /** Only on 500 `internal_error` bodies: show it so support can find the log line. */
  readonly requestId: string | null;

  constructor(init: {
    status: number;
    code: string;
    message: string;
    details?: Record<string, unknown> | ValidationIssue[];
    requestId?: string | null;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details ?? {};
    this.requestId = init.requestId ?? null;
  }

  get isNetwork(): boolean {
    return this.code === 'network';
  }

  /** 422 issues with the leading "body"/"query"/"path" dropped: `[{ field: 'email', message }]`. */
  get fieldErrors(): { field: string; message: string }[] {
    if (!Array.isArray(this.details)) return [];
    return this.details.map((issue) => {
      const loc = issue.loc.filter((part, i) => !(i === 0 && ['body', 'query', 'path'].includes(String(part))));
      return { field: loc.join('.'), message: issue.msg };
    });
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** Defensive parser for all four error shapes in contract/auth.md 2 (AppError, 422, 500, FastAPI {detail}). */
export function parseErrorBody(status: number, statusText: string, body: unknown): ApiError {
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  const err = obj?.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : null;
  const code =
    (typeof err?.code === 'string' ? err.code : null) ??
    (status === 404 ? 'not_found' : status === 405 ? 'method_not_allowed' : status === 401 ? 'unauthorized' : 'unknown');
  const message =
    (typeof err?.message === 'string' ? err.message : null) ??
    (typeof obj?.detail === 'string' ? obj.detail : null) ??
    (typeof body === 'string' && body.length > 0 && body.length < 300 ? body : null) ??
    (statusText || `HTTP ${status}`);
  let details: Record<string, unknown> | ValidationIssue[] = {};
  if (Array.isArray(err?.details)) details = err.details as ValidationIssue[];
  else if (err?.details && typeof err.details === 'object') details = err.details as Record<string, unknown>;
  const requestId = typeof err?.request_id === 'string' ? err.request_id : null;
  return new ApiError({ status, code, message, details, requestId });
}

export type QueryValue = string | number | boolean | null | undefined;

export interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** JSON body (sets Content-Type). */
  json?: unknown;
  /** multipart body (browser sets the boundary). */
  form?: FormData;
  /** Query string; null/undefined values are skipped, arrays are not supported by the backend. */
  query?: Record<string, QueryValue>;
  signal?: AbortSignal;
  /** Send the bearer token (default true). */
  auth?: boolean;
  /** On 401 clear the session and send the user to /login (default true; the login call turns it off). */
  handleUnauthorized?: boolean;
}

export function buildUrl(path: string, query?: Record<string, QueryValue>): string {
  let url = `${API_BASE_URL}${path}`;
  if (query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
    const qs = params.toString();
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  return url;
}

/**
 * The bearer token for a request (null for `auth: false` or when signed out). A session that is already past
 * `expires_at` (the expiry timer can fire late after sleep or background-tab throttling) is signed out here,
 * before anything is sent: the server would answer 401, and a request without a token could not be matched to
 * the session it belonged to.
 */
function tokenForRequest(auth: boolean): string | null {
  if (!auth) return null;
  const token = sessionStore.getToken();
  if (!token && sessionStore.getSnapshot()) {
    sessionStore.signOut('expired');
    throw new ApiError({ status: 401, code: 'unauthorized', message: 'Session expired' });
  }
  return token;
}

/**
 * Global 401 path: sign out once (the route guards then redirect to /login?next=...). Only the session that
 * sent the request ends: a late 401 for an older token (a slow upload started before a re-login) leaves the
 * newer session alone.
 */
export function handleUnauthorizedResponse(error: ApiError, usedToken: string | null): void {
  if (!usedToken || error.status !== 401 || error.code === 'invalid_credentials') return;
  if (sessionStore.getSnapshot()?.token !== usedToken) return;
  sessionStore.signOut(error.message === 'Account disabled' ? 'disabled' : 'unauthorized');
}

async function readBody(res: Response): Promise<unknown> {
  if (res.status === 204 || res.status === 205) return undefined;
  const text = await res.text();
  if (!text) return undefined;
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('json')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

async function send(path: string, options: ApiFetchOptions): Promise<Response> {
  const { method, json, form, query, signal, auth = true, handleUnauthorized = true } = options;
  const token = tokenForRequest(auth);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }
  let res: Response;
  try {
    res = await fetch(buildUrl(path, query), {
      method: method ?? (body ? 'POST' : 'GET'),
      headers,
      body,
      signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    // Includes cross-origin 500s, which arrive without CORS headers (contract/auth.md 5.6).
    throw new ApiError({ status: 0, code: 'network', message: 'Network request failed' });
  }
  if (!res.ok) {
    const error = parseErrorBody(res.status, res.statusText, await readBody(res).catch(() => undefined));
    if (handleUnauthorized) handleUnauthorizedResponse(error, token);
    throw error;
  }
  return res;
}

/**
 * Typed fetch for the backend API: bearer header, error envelope -> ApiError, 204 -> undefined,
 * network failure -> ApiError code "network", 401 -> sign out + /login.
 *
 * ```ts
 * const queue = await apiFetch<QueueResponse>('/api/crm/queue', { query: { filter: 'waiting' }, signal });
 * await apiFetch('/api/crm/cases/' + id + '/notes', { method: 'POST', json: { body } });
 * ```
 */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const res = await send(path, options);
  return (await readBody(res)) as T;
}

/** Authenticated binary download (attachments, CMS files): plain <img src>/<a href> cannot send the token. */
export async function apiFetchBlob(path: string, options: Omit<ApiFetchOptions, 'json' | 'form'> = {}): Promise<Blob> {
  const res = await send(path, { ...options, method: options.method ?? 'GET' });
  return res.blob();
}

/** Fetches a protected file and triggers a browser download with `filename`. */
export async function downloadAuthedFile(path: string, filename: string): Promise<void> {
  const blob = await apiFetchBlob(path);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export interface UploadProgress {
  loaded: number;
  total: number;
  /** 0..1, or null when the size is unknown */
  fraction: number | null;
}

export interface UploadOptions {
  method?: 'POST' | 'PATCH';
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
}

/**
 * Multipart upload with progress (XHR, since fetch has no upload progress). Same error/401 handling as apiFetch.
 *
 * ```ts
 * const form = new FormData(); form.append('conversation_id', id); form.append('file', file);
 * const ref = await uploadWithProgress<AttachmentRef>('/api/chat/attachments', form, { onProgress: p => setPct(p.fraction) });
 * ```
 */
export function uploadWithProgress<T>(path: string, form: FormData, options: UploadOptions = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let token: string | null = null;
    try {
      token = tokenForRequest(true);
    } catch (error) {
      reject(error);
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open(options.method ?? 'POST', buildUrl(path));
    xhr.setRequestHeader('Accept', 'application/json');
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (e) => {
      options.onProgress?.({
        loaded: e.loaded,
        total: e.total,
        fraction: e.lengthComputable && e.total > 0 ? e.loaded / e.total : null,
      });
    };
    xhr.onload = () => {
      let body: unknown = xhr.responseText;
      if ((xhr.getResponseHeader('content-type') ?? '').includes('json')) {
        try {
          body = JSON.parse(xhr.responseText) as unknown;
        } catch {
          // keep text
        }
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve((xhr.status === 204 ? undefined : body) as T);
        return;
      }
      const error = parseErrorBody(xhr.status, xhr.statusText, body);
      handleUnauthorizedResponse(error, token);
      reject(error);
    };
    xhr.onerror = () => reject(new ApiError({ status: 0, code: 'network', message: 'Network request failed' }));
    xhr.onabort = () => reject(new DOMException('Upload aborted', 'AbortError'));
    if (options.signal) {
      if (options.signal.aborted) {
        reject(new DOMException('Upload aborted', 'AbortError'));
        return;
      }
      options.signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(form);
  });
}
