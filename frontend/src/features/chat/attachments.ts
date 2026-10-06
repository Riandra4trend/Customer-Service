import { isApiError } from '../../lib/api';
import { CHAT_LIMITS } from './types';

export const ACCEPTED_IMAGE_TYPES = 'image/png,image/jpeg,image/webp';
const EXTENSIONS = /\.(png|jpe?g|webp)$/i;
const MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

export type FileRejection = { file: File; reason: 'type' | 'size' } | { file: File; reason: 'count' };

/**
 * Client-side checks before upload (contract/chat.md 4.13): the server decides by the file NAME's extension,
 * so a pasted image without a usable name is given one that matches its type.
 */
export function validateFiles(files: readonly File[], alreadyAttached: number): { accepted: File[]; rejected: FileRejection[] } {
  const accepted: File[] = [];
  const rejected: FileRejection[] = [];
  for (const raw of files) {
    const file = withImageName(raw);
    if (!EXTENSIONS.test(file.name) || (file.type && !MIME.has(file.type))) {
      rejected.push({ file, reason: 'type' });
    } else if (file.size > CHAT_LIMITS.maxAttachmentBytes) {
      rejected.push({ file, reason: 'size' });
    } else if (alreadyAttached + accepted.length >= CHAT_LIMITS.maxAttachments) {
      rejected.push({ file, reason: 'count' });
    } else {
      accepted.push(file);
    }
  }
  return { accepted, rejected };
}

/** Pasted screenshots are called "image.png" or have no name: make sure the extension matches the type. */
export function withImageName(file: File): File {
  if (EXTENSIONS.test(file.name)) return file;
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : file.type === 'image/jpeg' ? 'jpg' : null;
  if (!ext) return file;
  const base = file.name && file.name.includes('.') ? file.name.replace(/\.[^.]*$/, '') : file.name || 'foto';
  return new File([file], `${base}.${ext}`, { type: file.type, lastModified: file.lastModified });
}

export type UploadErrorKind = 'type' | 'size' | 'rate' | 'network' | 'content' | 'generic';

/** Maps an upload failure (413 / 415 / 429 / network) to a localized reason. */
export function uploadErrorKind(error: unknown): UploadErrorKind {
  if (!isApiError(error)) return 'generic';
  if (error.isNetwork) return 'network';
  if (error.status === 413) return 'size';
  if (error.status === 429) return 'rate';
  if (error.status === 415) return /match/i.test(error.message) ? 'content' : 'type';
  return 'generic';
}
