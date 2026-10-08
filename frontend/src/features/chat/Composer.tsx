import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
} from 'react';
import type { AttachmentRef } from '../../lib/api/types';
import { useT, type TFunction } from '../../lib/i18n';
import { autoGrow, Icon, IconButton, Spinner } from '../../ui';
import { ACCEPTED_IMAGE_TYPES, type FileRejection } from './attachments';
import styles from './Composer.module.css';
import { chatMessages, type ChatMessageKey } from './i18n';
import { CHAT_LIMITS } from './types';
import { useAttachmentQueue, type QueuedPhoto } from './useAttachmentQueue';

export interface ComposerHandle {
  focus: () => void;
  /** Puts text into the draft (e.g. an order id picked from the orders panel) and focuses it. */
  insert: (text: string) => void;
  openPhotoPicker: () => void;
}

export interface ComposerProps {
  conversationId: string;
  placeholder: string;
  /** A REST send is in flight: the send button waits (no double submit). */
  sending: boolean;
  /** The AI asked for a photo (pending awaiting_photo): the photo button asks for attention. */
  photoRequested: boolean;
  onSend: (input: { content: string; attachments: AttachmentRef[] }) => void;
  onTyping: () => void;
  ref?: Ref<ComposerHandle>;
}

const MIN_ROWS = 1;
const MAX_ROWS = 6;

/**
 * Message composer: auto-growing textarea (Enter sends, Shift+Enter adds a line, IME-safe), photo attachments
 * (picker, paste, drag and drop) uploaded with progress, and the character limit from the contract.
 */
export function Composer({ conversationId, placeholder, sending, photoRequested, onSend, onTyping, ref }: ComposerProps) {
  const t = useT(chatMessages);
  const [text, setText] = useState('');
  const [dragging, setDragging] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const queue = useAttachmentQueue(conversationId);
  const counterId = useId();
  const hintId = useId();

  // An empty textarea is as tall as its placeholder, so a new placeholder ("Balas untuk membuka lagi..." becoming
  // "Tulis pesan...") needs a new height too, and so does a new width (rotation, a resized window).
  useLayoutEffect(() => {
    if (textareaRef.current) autoGrow(textareaRef.current, MIN_ROWS, MAX_ROWS);
  }, [text, placeholder]);
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let width = el.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = el.getBoundingClientRect().width;
      if (next === width) return;
      width = next;
      autoGrow(el, MIN_ROWS, MAX_ROWS);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const openPhotoPicker = useCallback(() => fileRef.current?.click(), []);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => textareaRef.current?.focus(),
      insert: (value: string) => {
        setText((current) => (current.trim() ? `${current.trimEnd()} ${value}` : value));
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        });
      },
      openPhotoPicker,
    }),
    [openPhotoPicker],
  );

  const tooLong = text.length > CHAT_LIMITS.maxContent;
  const hasContent = text.trim() !== '' || queue.ready.length > 0;
  const canSend = hasContent && !tooLong && !queue.uploading && !queue.failed && !sending;

  const submit = () => {
    if (!canSend) return;
    onSend({ content: text.trim() === '' ? '' : text, attachments: queue.ready });
    setText('');
    queue.clear();
    textareaRef.current?.focus();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit();
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    e.preventDefault();
    queue.add(files);
  };

  const onDragOver = (e: DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dragging) setDragging(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragging(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    queue.add(Array.from(e.dataTransfer.files));
  };

  const showCounter = text.length >= CHAT_LIMITS.warnContent;
  const describedBy = [showCounter ? counterId : null, hintId].filter(Boolean).join(' ');

  return (
    <form className={styles.composer} onSubmit={onSubmit} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {dragging ? (
        <div className={styles.dropOverlay} aria-hidden="true">
          <Icon name="image" size={20} />
          {t('composer.dropHere')}
        </div>
      ) : null}

      {queue.items.length > 0 ? (
        <ul className={styles.tiles} aria-label={t('attach.listLabel')}>
          {queue.items.map((item) => (
            <PhotoTile key={item.key} item={item} onRemove={queue.remove} onRetry={queue.retry} />
          ))}
        </ul>
      ) : null}

      {queue.rejections.length > 0 || queue.failed ? <Rejections rejections={queue.rejections} failed={queue.items.filter((it) => it.status === 'error')} /> : null}

      <div className={styles.row}>
        <IconButton
          label={t('composer.attach')}
          icon="image"
          variant="ghost"
          className={[styles.attach, photoRequested ? styles.attachRequested : ''].join(' ')}
          onClick={openPhotoPicker}
          tooltipPlacement="top"
        />
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPTED_IMAGE_TYPES}
          multiple
          hidden
          onChange={(e) => {
            queue.add(Array.from(e.target.files ?? []));
            e.target.value = '';
          }}
        />
        <div className={[styles.field, tooLong ? styles.fieldInvalid : ''].join(' ')}>
          <label className="visually-hidden" htmlFor={`${counterId}-input`}>
            {t('composer.label')}
          </label>
          <textarea
            id={`${counterId}-input`}
            ref={textareaRef}
            className={styles.textarea}
            rows={MIN_ROWS}
            value={text}
            placeholder={placeholder}
            enterKeyHint="send"
            aria-invalid={tooLong || undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => {
              setText(e.target.value);
              if (e.target.value.trim()) onTyping();
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
        </div>
        <IconButton
          type="submit"
          label={t('composer.send')}
          icon={sending ? <Spinner size={18} /> : 'send'}
          variant="primary"
          className={styles.send}
          disabled={!canSend}
          aria-busy={sending || undefined}
          tooltipPlacement="top"
        />
      </div>

      <div className={styles.meta}>
        <span id={hintId} className={styles.hint}>
          {t('composer.hint')}
        </span>
        {showCounter ? (
          <span id={counterId} className={[styles.counter, tooLong ? styles.counterOver : ''].join(' ')} aria-live="polite">
            {tooLong ? t('composer.tooLong', { max: CHAT_LIMITS.maxContent }) : t('composer.counter', { count: text.length, max: CHAT_LIMITS.maxContent })}
          </span>
        ) : null}
      </div>
    </form>
  );
}

function PhotoTile({ item, onRemove, onRetry }: { item: QueuedPhoto; onRemove: (key: string) => void; onRetry: (key: string) => void }) {
  const t = useT(chatMessages);
  const name = item.file.name;
  const percent = item.progress === null ? null : Math.round(item.progress * 100);
  return (
    <li className={[styles.tile, item.status === 'error' ? styles.tileError : ''].join(' ')}>
      <img src={item.previewUrl} alt={t('attach.previewAlt', { name })} className={styles.tileImage} />
      {item.status === 'uploading' ? (
        <span className={styles.tileProgress} role="progressbar" aria-label={t('attach.uploading', { percent: percent ?? 0 })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
          <span style={{ width: `${percent ?? 10}%` }} />
        </span>
      ) : null}
      {item.status === 'error' ? (
        <span className={styles.tileErrorBadge}>
          <Icon name="warning" size={14} />
          <span className="visually-hidden">{uploadErrorText(t, item.error)}</span>
        </span>
      ) : null}
      <span className={styles.tileActions}>
        {item.status === 'error' && item.error !== 'size' && item.error !== 'type' ? (
          <button type="button" className={styles.tileButton} onClick={() => onRetry(item.key)} aria-label={t('attach.retry', { name })}>
            <Icon name="refresh" size={14} />
          </button>
        ) : null}
        <button type="button" className={styles.tileButton} onClick={() => onRemove(item.key)} aria-label={t('attach.remove', { name })}>
          <Icon name="close" size={14} />
        </button>
      </span>
    </li>
  );
}

function uploadErrorText(t: TFunction<ChatMessageKey>, kind: QueuedPhoto['error'], name = ''): string {
  switch (kind) {
    case 'type':
      return t('attach.error.type', { name });
    case 'size':
      return t('attach.error.size', { name });
    case 'rate':
      return t('attach.error.rate');
    case 'network':
      return t('attach.error.network');
    case 'content':
      return t('attach.error.content');
    default:
      return t('attach.error.generic');
  }
}

function Rejections({ rejections, failed }: { rejections: readonly FileRejection[]; failed: readonly QueuedPhoto[] }) {
  const t = useT(chatMessages);
  const count = rejections.some((r) => r.reason === 'count');
  return (
    <ul className={styles.rejections} role="alert">
      {failed.map((item) => (
        <li key={item.key}>
          <Icon name="warning" size={14} />
          {uploadErrorText(t, item.error, item.file.name)}
        </li>
      ))}
      {rejections
        .filter((r) => r.reason !== 'count')
        .map((r, i) => (
          <li key={`${r.file.name}-${i}`}>
            <Icon name="warning" size={14} />
            {r.reason === 'size' ? t('attach.error.size', { name: r.file.name }) : t('attach.error.type', { name: r.file.name })}
          </li>
        ))}
      {count ? (
        <li>
          <Icon name="warning" size={14} />
          {t('attach.error.count')}
        </li>
      ) : null}
    </ul>
  );
}
