import { useEffect, useState } from 'react';
import { apiFetchBlob, isApiError, type ApiError } from './client';

export type AuthedObjectUrlState =
  | { status: 'idle'; url: null; error: null }
  | { status: 'loading'; url: null; error: null }
  | { status: 'ready'; url: string; error: null }
  | { status: 'error'; url: null; error: ApiError | Error };

const IDLE: AuthedObjectUrlState = { status: 'idle', url: null, error: null };

/**
 * Loads a protected file (e.g. `/api/chat/attachments/{id}`, `/api/cms/versions/{id}/file`) with the bearer
 * token and exposes it as an object URL for <img>/<iframe>/<a download>. The URL is revoked on unmount or
 * when `path` changes. Pass `null` to skip loading (e.g. staff, who cannot fetch chat attachments).
 */
export function useAuthedObjectUrl(path: string | null): AuthedObjectUrlState {
  const [state, setState] = useState<{ path: string | null; value: AuthedObjectUrlState }>({ path: null, value: IDLE });

  useEffect(() => {
    if (!path) return undefined;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    apiFetchBlob(path, { signal: controller.signal })
      .then((blob) => {
        // Resolved just as the component unmounted or the path changed: no URL that nobody would revoke.
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ path, value: { status: 'ready', url: objectUrl, error: null } });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const err = isApiError(error) || error instanceof Error ? error : new Error(String(error));
        setState({ path, value: { status: 'error', url: null, error: err } });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);

  if (!path) return IDLE;
  // Until the effect for the current path resolves, report loading (avoids showing a stale image).
  return state.path === path ? state.value : { status: 'loading', url: null, error: null };
}
