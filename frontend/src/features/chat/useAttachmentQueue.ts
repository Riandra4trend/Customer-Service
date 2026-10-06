import { useCallback, useEffect, useRef, useState } from 'react';
import type { AttachmentRef } from '../../lib/api/types';
import { uploadAttachment } from './api';
import { uploadErrorKind, validateFiles, type FileRejection, type UploadErrorKind } from './attachments';

export interface QueuedPhoto {
  key: string;
  file: File;
  previewUrl: string;
  status: 'uploading' | 'done' | 'error';
  /** 0..1, null when the size is unknown. */
  progress: number | null;
  ref: AttachmentRef | null;
  error: UploadErrorKind | null;
}

let counter = 0;

/**
 * Photos picked for the next message: validated client-side, uploaded right away to the conversation (with
 * progress), previewed from a local object URL, removable and retryable. Everything is dropped (and object URLs
 * revoked) when the conversation changes or the composer unmounts.
 */
export function useAttachmentQueue(conversationId: string) {
  const [items, setItems] = useState<QueuedPhoto[]>([]);
  const [rejections, setRejections] = useState<FileRejection[]>([]);
  const controllers = useRef(new Map<string, AbortController>());
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  });

  const patch = useCallback((key: string, change: Partial<QueuedPhoto>) => {
    setItems((list) => list.map((it) => (it.key === key ? { ...it, ...change } : it)));
  }, []);

  const upload = useCallback(
    (key: string, file: File) => {
      const controller = new AbortController();
      controllers.current.set(key, controller);
      patch(key, { status: 'uploading', progress: 0, error: null });
      uploadAttachment(conversationId, file, {
        signal: controller.signal,
        onProgress: (p) => patch(key, { progress: p.fraction }),
      })
        .then((ref) => patch(key, { status: 'done', progress: 1, ref }))
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          patch(key, { status: 'error', error: uploadErrorKind(error) });
        })
        .finally(() => controllers.current.delete(key));
    },
    [conversationId, patch],
  );

  const add = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      const { accepted, rejected } = validateFiles(files, itemsRef.current.length);
      setRejections(rejected);
      const fresh = accepted.map<QueuedPhoto>((file) => {
        counter += 1;
        return {
          key: `photo-${counter}`,
          file,
          previewUrl: URL.createObjectURL(file),
          status: 'uploading',
          progress: 0,
          ref: null,
          error: null,
        };
      });
      if (fresh.length === 0) return;
      setItems((list) => [...list, ...fresh]);
      for (const it of fresh) upload(it.key, it.file);
    },
    [upload],
  );

  const remove = useCallback((key: string) => {
    controllers.current.get(key)?.abort();
    controllers.current.delete(key);
    setItems((list) => {
      const gone = list.find((it) => it.key === key);
      if (gone) URL.revokeObjectURL(gone.previewUrl);
      return list.filter((it) => it.key !== key);
    });
    setRejections((r) => r.filter((x) => x.reason !== 'count'));
  }, []);

  const retry = useCallback(
    (key: string) => {
      const it = itemsRef.current.find((x) => x.key === key);
      if (it) upload(key, it.file);
    },
    [upload],
  );

  /** After a send: the refs went out with the message; previews are no longer needed. */
  const clear = useCallback(() => {
    for (const c of controllers.current.values()) c.abort();
    controllers.current.clear();
    setItems((list) => {
      for (const it of list) URL.revokeObjectURL(it.previewUrl);
      return [];
    });
    setRejections([]);
  }, []);

  const dismissRejections = useCallback(() => setRejections([]), []);

  // Unmount (or another conversation): abort uploads and free the previews.
  useEffect(() => {
    const map = controllers.current;
    return () => {
      for (const c of map.values()) c.abort();
      map.clear();
      for (const it of itemsRef.current) URL.revokeObjectURL(it.previewUrl);
    };
  }, []);

  const uploading = items.some((it) => it.status === 'uploading');
  const failed = items.some((it) => it.status === 'error');
  const ready = items.flatMap((it) => (it.status === 'done' && it.ref ? [it.ref] : []));
  return { items, rejections, add, remove, retry, clear, dismissRejections, uploading, failed, ready };
}
