import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import type { Citation } from '../../lib/api/types';
import { formatDayLabel, jakartaDayKey, parseApiDate, useNow } from '../../lib/format';
import { useLang, useT, type Lang } from '../../lib/i18n';
import { Icon } from '../../ui';
import styles from './Conversation.module.css';
import { conversationMessages } from './i18n';
import { MessageBubble, orphanedPlaceholderIds, shouldHideMessage, type TranscriptMessage } from './MessageBubble';

const GROUP_WINDOW_MS = 5 * 60_000;
const BOTTOM_THRESHOLD_PX = 64;

/** Imperative handle (`<Transcript ref={ref} />`): e.g. jump to the newest message after the customer sends. */
export interface TranscriptHandle {
  scrollToBottom: (options?: { smooth?: boolean }) => void;
}

export interface TranscriptProps {
  /** Messages sorted by `seq` (never by timestamp). */
  messages: readonly TranscriptMessage[];
  viewer: 'customer' | 'staff';
  /** Accessible name of the message list, e.g. "Percakapan dengan Asisten AI". */
  label: string;
  /** message id -> streamed text of AI messages still GENERATING. */
  streaming?: Readonly<Record<string, string>>;
  /** Progress label for the AI typing state (tool.started display in the conversation language). */
  progressLabel?: string;
  /**
   * Extra ids to hide. Orphaned AI placeholders (crashed turns) are already hidden by the transcript itself
   * (see `hiddenMessageIds`), so this is only for feature-specific cases.
   */
  hiddenIds?: ReadonlySet<string>;
  /** Language of the conversation content (`conversation.language`): set as `lang` on message text. */
  contentLang?: Lang;
  /** Keep stable (useCallback): message rows are memoized. */
  onCitationOpen?: (citation: Citation) => void;
  /** Keep stable (useCallback): message rows are memoized. */
  onRetry?: (message: TranscriptMessage) => void;
  canLoadAttachments?: boolean;
  /**
   * Footer under a message, e.g. <SuggestedActions> on the latest AI message or feedback thumbs. Keep it
   * stable (useCallback): it is called inside the memoized row, so a streamed delta does not re-run it for
   * every message. Data it reads must reach it through its dependencies.
   */
  renderMessageFooter?: (message: TranscriptMessage, info: { isLatestAi: boolean }) => ReactNode;
  /** Shown after the last message (typing indicator row, banners). Size changes keep the view pinned to the bottom. */
  after?: ReactNode;
  /**
   * Identity of what `after` shows (e.g. "typing|waiting"). The view re-pins when it changes; the element itself is
   * not compared, so a parent that re-renders on a clock tick does not move the scroll. Default: whether `after`
   * renders anything.
   */
  afterKey?: string | number | boolean | null;
  /** Shown when there are no visible messages (e.g. a welcome with starter chips). It is read from the top. */
  empty?: ReactNode;
  /** Shown before the first message (e.g. "Load earlier messages"). */
  before?: ReactNode;
  /** Change it (e.g. a counter bumped on send) to jump to the bottom even when the reader had scrolled up. */
  pinToBottomKey?: unknown;
  className?: string;
  ref?: Ref<TranscriptHandle>;
}

function announcementFor(message: TranscriptMessage, viewer: 'customer' | 'staff'): boolean {
  if (message.role === 'system') return true;
  if (message.role === 'customer') return viewer === 'staff';
  return message.state !== 'GENERATING' && !!message.content.trim();
}

interface RowProps {
  message: TranscriptMessage;
  viewer: 'customer' | 'staff';
  dayLabel: string | null;
  grouped: boolean;
  streamingText: string | undefined;
  progressLabel: string | undefined;
  isLatestAi: boolean;
  contentLang: Lang | undefined;
  onCitationOpen: TranscriptProps['onCitationOpen'];
  onRetry: TranscriptProps['onRetry'];
  canLoadAttachments: boolean | undefined;
  renderMessageFooter: TranscriptProps['renderMessageFooter'];
}

/** One list row (day separator + bubble). Memoized so a streamed delta re-renders only its own row. */
const TranscriptRow = memo(function TranscriptRow({
  message,
  viewer,
  dayLabel,
  grouped,
  streamingText,
  progressLabel,
  isLatestAi,
  contentLang,
  onCitationOpen,
  onRetry,
  canLoadAttachments,
  renderMessageFooter,
}: RowProps) {
  return (
    <Fragment>
      {dayLabel !== null ? (
        <li className={styles.day}>
          <span>{dayLabel}</span>
        </li>
      ) : null}
      <li className={grouped ? styles.grouped : undefined} data-message-id={message.id} data-role={message.role}>
        <MessageBubble
          message={message}
          viewer={viewer}
          streamingText={streamingText}
          progressLabel={progressLabel}
          grouped={grouped}
          onCitationOpen={onCitationOpen}
          canLoadAttachments={canLoadAttachments}
          onRetry={onRetry}
          contentLang={contentLang}
          footer={renderMessageFooter?.(message, { isLatestAi })}
        />
      </li>
    </Fragment>
  );
});

/**
 * Conversation transcript shared by chat and CRM: day separators (WIB), author grouping, auto-scroll while
 * the reader is at the bottom (also when the view shrinks: soft keyboard, a taller composer, banners), a
 * "jump to latest" button whenever the reader is away from the bottom (with the number of new messages), and a
 * polite live region that announces newly arrived, completed messages (not every streamed delta). The empty
 * state is shown from its top. Hides the placeholders contract/chat.md 4.8 describes (see `hiddenMessageIds`).
 */
export function Transcript({
  messages,
  viewer,
  label,
  streaming,
  progressLabel,
  hiddenIds,
  contentLang,
  onCitationOpen,
  onRetry,
  canLoadAttachments,
  renderMessageFooter,
  after,
  afterKey,
  empty,
  before,
  pinToBottomKey,
  className,
  ref,
}: TranscriptProps) {
  const t = useT(conversationMessages);
  const { lang } = useLang();
  const now = useNow(60_000);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [seenCount, setSeenCount] = useState(0);
  const announced = useRef<Set<string> | null>(null);

  // Hiding in two steps so a streamed delta does not recompute the list: the rules that need only the
  // messages, then "orphan unless it is streaming", which depends on WHICH orphans stream (a short key).
  const staticHidden = useMemo(() => {
    const hidden = new Set<string>();
    for (const m of messages) if (shouldHideMessage(m) || hiddenIds?.has(m.id)) hidden.add(m.id);
    return hidden;
  }, [messages, hiddenIds]);
  const orphans = useMemo(() => orphanedPlaceholderIds(messages), [messages]);
  const streamingOrphansKey = [...orphans].filter((id) => !!streaming?.[id]).join('|');

  const visible = useMemo(() => {
    const revived = new Set(streamingOrphansKey ? streamingOrphansKey.split('|') : []);
    return messages.filter((m) => !staticHidden.has(m.id) && (!orphans.has(m.id) || revived.has(m.id)));
  }, [messages, staticHidden, orphans, streamingOrphansKey]);

  // Day keys, grouping and timestamps parsed once per visible list (not on every delta or clock tick).
  const rows = useMemo(() => {
    const meta = visible.map((m) => ({ day: jakartaDayKey(m.created_at), time: parseApiDate(m.created_at).getTime() }));
    return visible.map((m, i) => {
      const prev = i > 0 ? visible[i - 1] : undefined;
      const prevMeta = i > 0 ? meta[i - 1] : undefined;
      const own = meta[i];
      const showDay = !prevMeta || prevMeta.day !== own?.day;
      const grouped =
        !showDay &&
        !!prev &&
        !!prevMeta &&
        !!own &&
        prev.role === m.role &&
        prev.role !== 'system' &&
        prev.author_name === m.author_name &&
        own.time - prevMeta.time < GROUP_WINDOW_MS;
      return { message: m, showDay, grouped };
    });
  }, [visible]);
  const latestAiId = useMemo(() => {
    for (let i = visible.length - 1; i >= 0; i -= 1) if (visible[i]?.role === 'ai') return visible[i]?.id;
    return undefined;
  }, [visible]);

  const last = visible[visible.length - 1];
  const contentKey = `${visible.length}|${last?.id ?? ''}|${last?.content.length ?? 0}|${last ? (streaming?.[last.id]?.length ?? 0) : 0}|${last?.state ?? ''}`;
  const showEmpty = visible.length === 0 && !!empty;
  const pinAfterKey = afterKey === undefined ? !!after : afterKey;

  const scrollToBottom = useCallback(
    (options?: { smooth?: boolean }) => {
      const el = scrollerRef.current;
      if (!el) return;
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (options?.smooth && !reduce) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      else el.scrollTop = el.scrollHeight;
      atBottomRef.current = true;
      setAtBottom(true);
      setSeenCount(visible.length);
    },
    [visible.length],
  );
  useImperativeHandle(ref, () => ({ scrollToBottom }), [scrollToBottom]);

  // The empty state (a welcome) is read from its top; the first message starts pinned to the bottom again.
  const [emptyShown, setEmptyShown] = useState(showEmpty);
  if (emptyShown !== showEmpty) {
    // Render-time sync: entering or leaving the empty state resets "at the bottom".
    setEmptyShown(showEmpty);
    setAtBottom(true);
  }
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && showEmpty) el.scrollTop = 0;
    atBottomRef.current = true;
  }, [showEmpty]);

  // Keep pinned to the bottom when the reader is there (layout effect: no visible jump).
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && atBottomRef.current && !showEmpty) el.scrollTop = el.scrollHeight;
  }, [contentKey, pinAfterKey, showEmpty]);

  // Re-pin when the view or its content changes size without a new message: the soft keyboard or a growing
  // composer shrinks the scroller, a card or photo grows the content. visualViewport covers iOS Safari, where
  // the keyboard overlays the page instead of resizing it.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || showEmpty) return undefined;
    const repin = () => {
      if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(repin);
    observer?.observe(el);
    if (contentRef.current) observer?.observe(contentRef.current);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', repin);
    return () => {
      observer?.disconnect();
      viewport?.removeEventListener('resize', repin);
    };
  }, [showEmpty]);

  // An explicit request (the customer just sent a message) wins over a scrolled-up reader.
  const pinKeySeen = useRef(pinToBottomKey);
  useLayoutEffect(() => {
    if (Object.is(pinKeySeen.current, pinToBottomKey)) return;
    pinKeySeen.current = pinToBottomKey;
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atBottomRef.current = true;
    setAtBottom(true);
  }, [pinToBottomKey]);

  // Announce newly completed messages once (skip everything present on first render).
  useEffect(() => {
    if (announced.current === null) {
      announced.current = new Set(visible.map((m) => m.id));
      return;
    }
    const fresh = visible.filter((m) => !announced.current?.has(m.id) && announcementFor(m, viewer));
    const newest = fresh[fresh.length - 1];
    for (const m of fresh) announced.current.add(m.id);
    if (newest && liveRef.current) {
      const author =
        newest.role === 'ai'
          ? t('author.ai')
          : newest.role === 'system'
            ? t('author.system')
            : (newest.author_name ?? (newest.role === 'customer' ? t('author.customer') : t('author.agentBadge')));
      const text = newest.content.replace(/\[S\d+\]/g, '').replace(/[*_#`>]/g, '').slice(0, 160) || t('transcript.photoOnly');
      liveRef.current.textContent = t('transcript.announce', { author, text });
    }
  }, [visible, viewer, t]);

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD_PX;
    const wasBottom = atBottomRef.current;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
    // Leaving the bottom means everything so far was seen: only later messages count as "new".
    if (bottom || wasBottom) setSeenCount(visible.length);
  }, [visible.length]);

  const showJump = !atBottom && !showEmpty && visible.length > 0;
  const unseen = showJump ? Math.max(0, visible.length - seenCount) : 0;

  return (
    <div className={[styles.transcript, className ?? ''].join(' ')}>
      <div
        ref={scrollerRef}
        className={styles.scroller}
        onScroll={onScroll}
        role="region"
        aria-label={label}
        // Focusable so keyboard users can scroll the history.
        tabIndex={0}
      >
        <div ref={contentRef} className={styles.content}>
          {before}
          {showEmpty ? (
            empty
          ) : (
            <ol className={styles.list}>
              {rows.map(({ message: m, showDay, grouped }) => (
                <TranscriptRow
                  key={m.id}
                  message={m}
                  viewer={viewer}
                  dayLabel={showDay ? formatDayLabel(m.created_at, lang, now) : null}
                  grouped={grouped}
                  streamingText={streaming?.[m.id]}
                  progressLabel={m.id === latestAiId ? progressLabel : undefined}
                  isLatestAi={m.id === latestAiId}
                  contentLang={contentLang}
                  onCitationOpen={onCitationOpen}
                  onRetry={onRetry}
                  canLoadAttachments={canLoadAttachments}
                  renderMessageFooter={renderMessageFooter}
                />
              ))}
            </ol>
          )}
          {after ? <div className={styles.after}>{after}</div> : null}
        </div>
      </div>
      {showJump ? (
        unseen > 0 ? (
          <button
            type="button"
            className={[styles.jump, styles.jumpNew].join(' ')}
            onClick={() => scrollToBottom({ smooth: true })}
            aria-label={t('transcript.jumpToNew', { count: unseen })}
          >
            <Icon name="chevron-down" size={16} />
            {t('transcript.newMessages', { count: unseen })}
          </button>
        ) : (
          <button
            type="button"
            className={styles.jump}
            onClick={() => scrollToBottom({ smooth: true })}
            aria-label={t('transcript.jumpToLatest')}
            title={t('transcript.jumpToLatest')}
          >
            <Icon name="chevron-down" size={20} />
          </button>
        )
      ) : null}
      <div ref={liveRef} className="visually-hidden" aria-live="polite" aria-atomic="true" />
    </div>
  );
}
