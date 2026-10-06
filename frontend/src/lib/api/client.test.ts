import { describe, expect, it, vi } from 'vitest';
import { jsonResponse, makeUser, mockFetch, signInAs } from '../../test/render';
import { sessionStore } from '../auth/session';
import { apiFetch, ApiError, parseErrorBody, uploadWithProgress, type UploadProgress } from './client';
import { describeError } from './errors';

describe('parseErrorBody', () => {
  it('reads AppError envelopes', () => {
    const e = parseErrorBody(409, 'Conflict', { error: { code: 'assigned_elsewhere', message: 'Assigned to Rina', details: {} } });
    expect(e.code).toBe('assigned_elsewhere');
    expect(e.message).toBe('Assigned to Rina');
    expect(e.details).toEqual({});
  });
  it('reads 422 issues as field errors without the body/query prefix', () => {
    const e = parseErrorBody(422, '', {
      error: { code: 'validation_error', message: 'Invalid request', details: [{ loc: ['body', 'email'], msg: 'too long' }] },
    });
    expect(e.fieldErrors).toEqual([{ field: 'email', message: 'too long' }]);
  });
  it('reads 500 request ids and FastAPI {detail} bodies', () => {
    const e500 = parseErrorBody(500, '', { error: { code: 'internal_error', message: 'Something went wrong', request_id: 'abc123' } });
    expect(e500.requestId).toBe('abc123');
    const e404 = parseErrorBody(404, 'Not Found', { detail: 'Not Found' });
    expect(e404.code).toBe('not_found');
    expect(e404.message).toBe('Not Found');
    const e405 = parseErrorBody(405, '', { detail: 'Method Not Allowed' });
    expect(e405.code).toBe('method_not_allowed');
  });
  it('survives non-JSON bodies', () => {
    const e = parseErrorBody(502, 'Bad Gateway', '<html>oops</html>');
    expect(e.code).toBe('unknown');
    expect(e.status).toBe(502);
  });
});

describe('apiFetch', () => {
  it('sends the bearer token, JSON body and query string', async () => {
    signInAs('CUSTOMER_SERVICE_AGENT');
    const fetchSpy = mockFetch((url, init) => {
      if (url.pathname === '/api/crm/queue') {
        expect(url.searchParams.get('filter')).toBe('waiting');
        expect(url.searchParams.has('q')).toBe(false);
        expect((init?.headers as Record<string, string>).Authorization).toMatch(/^Bearer test-token-/);
        return jsonResponse({ items: [] });
      }
      return undefined;
    });
    await expect(apiFetch('/api/crm/queue', { query: { filter: 'waiting', q: '' } })).resolves.toEqual({ items: [] });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('returns undefined for 204', async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    await expect(apiFetch('/api/x', { method: 'DELETE' })).resolves.toBeUndefined();
  });

  it('maps network failures to code "network"', async () => {
    mockFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    const error = await apiFetch('/api/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('network');
    expect(describeError(error, 'en')).toMatch(/Can't reach the server/);
  });

  it('signs out on 401 when a token was sent (and says why)', async () => {
    signInAs('VIEWER');
    mockFetch(() => jsonResponse({ error: { code: 'unauthorized', message: 'Account disabled', details: {} } }, 401));
    await expect(apiFetch('/api/auth/me')).rejects.toBeInstanceOf(ApiError);
    expect(sessionStore.getSnapshot()).toBeNull();
    expect(sessionStore.lastSignOutReason).toBe('disabled');
  });

  it('does not sign out on a failed login (401 invalid_credentials)', async () => {
    signInAs('VIEWER');
    mockFetch(() => jsonResponse({ error: { code: 'invalid_credentials', message: 'Invalid email or password', details: {} } }, 401));
    await expect(apiFetch('/api/auth/login', { method: 'POST', json: {}, auth: false, handleUnauthorized: false })).rejects.toMatchObject({
      code: 'invalid_credentials',
    });
    expect(sessionStore.getSnapshot()).not.toBeNull();
  });
});

describe('401 handling', () => {
  it('signs a locally expired session out before sending anything', async () => {
    sessionStore.setFromLogin({
      access_token: 'old',
      token_type: 'bearer',
      expires_at: new Date(Date.now() - 1000).toISOString(),
      user: makeUser('CUSTOMER_SERVICE_AGENT'),
    });
    const fetchSpy = mockFetch(() => jsonResponse({}));
    await expect(apiFetch('/api/crm/queue')).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sessionStore.getSnapshot()).toBeNull();
    expect(sessionStore.lastSignOutReason).toBe('expired');
  });

  it('a late 401 for an older token does not sign out a newer session', async () => {
    signInAs('CUSTOMER_SERVICE_AGENT');
    let answer: (res: Response) => void = () => undefined;
    mockFetch(() => new Promise<Response>((resolve) => (answer = resolve)));
    const pending = apiFetch('/api/crm/queue').catch((e: unknown) => e);
    await Promise.resolve();
    signInAs(makeUser('SUPERVISOR', { id: 'usr_newer' }));
    answer(jsonResponse({ error: { code: 'unauthorized', message: 'Invalid or expired token', details: {} } }, 401));
    expect(await pending).toBeInstanceOf(ApiError);
    expect(sessionStore.getUser()?.id).toBe('usr_newer');
  });
});

class FakeXhr {
  static last: FakeXhr | null = null;
  status = 0;
  statusText = '';
  responseText = '';
  headers: Record<string, string> = {};
  requestHeaders: Record<string, string> = {};
  upload: { onprogress: ((e: { loaded: number; total: number; lengthComputable: boolean }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  sent = false;
  constructor() {
    FakeXhr.last = this;
  }
  open() {}
  setRequestHeader(name: string, value: string) {
    this.requestHeaders[name] = value;
  }
  getResponseHeader(name: string) {
    return this.headers[name.toLowerCase()] ?? null;
  }
  send() {
    this.sent = true;
  }
  abort() {
    this.onabort?.();
  }
  respond(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.headers['content-type'] = 'application/json';
    this.onload?.();
  }
}

describe('uploadWithProgress', () => {
  it('reports progress, sends the token and resolves with the JSON body', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    signInAs('CUSTOMER');
    const progress: UploadProgress[] = [];
    const promise = uploadWithProgress<{ id: string }>('/api/chat/attachments', new FormData(), { onProgress: (p) => progress.push(p) });
    const xhr = FakeXhr.last as FakeXhr;
    expect(xhr.requestHeaders.Authorization).toMatch(/^Bearer test-token-/);
    xhr.upload.onprogress?.({ loaded: 50, total: 100, lengthComputable: true });
    xhr.respond(201, { id: 'att_1' });
    await expect(promise).resolves.toEqual({ id: 'att_1' });
    expect(progress[0]?.fraction).toBe(0.5);
  });

  it('rejects with ApiError on 401 and signs that session out', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    signInAs('CUSTOMER');
    const promise = uploadWithProgress('/api/chat/attachments', new FormData());
    (FakeXhr.last as FakeXhr).respond(401, { error: { code: 'unauthorized', message: 'Invalid or expired token', details: {} } });
    await expect(promise).rejects.toMatchObject({ status: 401 });
    expect(sessionStore.getSnapshot()).toBeNull();
  });

  it('rejects with an AbortError when the signal aborts', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    signInAs('CUSTOMER');
    const controller = new AbortController();
    const promise = uploadWithProgress('/api/chat/attachments', new FormData(), { signal: controller.signal });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('describeError', () => {
  it('keeps four-eyes messages and hides generic 403 details', () => {
    const fourEyes = new ApiError({ status: 403, code: 'forbidden', message: 'Four-eyes rule: you cannot approve a version you uploaded' });
    expect(describeError(fourEyes, 'en')).toMatch(/^Four-eyes rule/);
    const plain = new ApiError({ status: 403, code: 'forbidden', message: 'Missing permission: crm:reply' });
    expect(describeError(plain, 'id')).toBe('Anda tidak memiliki izin untuk tindakan ini.');
  });
  it('shows the business message for 409 and the request id for 500', () => {
    expect(describeError(new ApiError({ status: 409, code: 'closed', message: 'Case is closed' }), 'en')).toBe('Case is closed');
    expect(describeError(new ApiError({ status: 500, code: 'internal_error', message: 'x', requestId: 'r1' }), 'en')).toContain('r1');
  });
});
