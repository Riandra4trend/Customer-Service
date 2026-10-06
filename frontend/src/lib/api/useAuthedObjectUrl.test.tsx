import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { mockFetch, signInAs } from '../../test/render';
import { useAuthedObjectUrl } from './useAuthedObjectUrl';

function blobResponse() {
  return new Response(new Blob(['png-bytes'], { type: 'image/png' }), { status: 200, headers: { 'content-type': 'image/png' } });
}

describe('useAuthedObjectUrl', () => {
  it('loads with the token, exposes an object URL and revokes it on unmount', async () => {
    signInAs('CUSTOMER');
    const fetchSpy = mockFetch((url, init) => {
      expect((init?.headers as Record<string, string>).Authorization).toMatch(/^Bearer /);
      return url.pathname === '/api/chat/attachments/att_1' ? blobResponse() : undefined;
    });
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:one');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const { result, unmount } = renderHook(() => useAuthedObjectUrl('/api/chat/attachments/att_1'));
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', url: 'blob:one' }));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    unmount();
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:one');
  });

  it('revokes the previous URL when the path changes and reports errors', async () => {
    signInAs('CUSTOMER');
    mockFetch((url) => (url.pathname.endsWith('att_ok') ? blobResponse() : undefined));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:ok');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const initialProps: { path: string | null } = { path: '/api/chat/attachments/att_ok' };
    const { result, rerender } = renderHook(({ path }: { path: string | null }) => useAuthedObjectUrl(path), { initialProps });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    rerender({ path: '/api/chat/attachments/att_missing' });
    expect(revoke).toHaveBeenCalledWith('blob:ok');
    await waitFor(() => expect(result.current.status).toBe('error'));
    rerender({ path: null });
    expect(result.current.status).toBe('idle');
  });

  it('never creates a URL when the blob arrives after unmount', async () => {
    signInAs('CUSTOMER');
    let answer: (res: Response) => void = () => undefined;
    mockFetch(() => new Promise<Response>((resolve) => (answer = resolve)));
    const create = vi.spyOn(URL, 'createObjectURL');
    const { unmount } = renderHook(() => useAuthedObjectUrl('/api/chat/attachments/att_slow'));
    unmount();
    answer(blobResponse());
    await new Promise((r) => setTimeout(r, 0));
    expect(create).not.toHaveBeenCalled();
  });
});
