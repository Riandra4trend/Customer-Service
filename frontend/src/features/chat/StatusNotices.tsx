import { useState } from 'react';
import { isApiError } from '../../lib/api';
import type { ConversationSnapshot } from '../../lib/api/types';
import { formatDuration, formatTime } from '../../lib/format';
import { useLang, useT } from '../../lib/i18n';
import { Button, CopyButton, Icon } from '../../ui';
import { chatMessages } from './i18n';
import styles from './StatusNotices.module.css';

function Reference({ value }: { value: string }) {
  const t = useT(chatMessages);
  return (
    <span className={styles.refInline}>
      <span>{t('status.reference')}</span>
      <span className="mono">{value}</span>
      <CopyButton value={value} />
    </span>
  );
}

export interface HandoffBannerProps {
  conversation: ConversationSnapshot;
  agentName: string | null;
  /** POST /api/chat/return-to-ai; rejects with the ApiError (409 workflow_forbids / not_waiting). */
  onReturnToAi: () => Promise<void>;
}

/**
 * One compact banner under the chat bar while people (not the AI) handle the conversation (chat-ux findings 8 and 17):
 * waiting = queue position, estimated wait, CS hours (or when the team is back), the case reference and
 * "Kembali ke Asisten AI"; an agent helping = who it is. "Detail" expands the explanation.
 */
export function HandoffBanner({ conversation, agentName, onReturnToAi }: HandoffBannerProps) {
  const t = useT(chatMessages);
  const { lang } = useLang();
  const [details, setDetails] = useState(false);
  const [returning, setReturning] = useState(false);
  const [problem, setProblem] = useState<'forbidden' | 'failed' | null>(null);
  const status = conversation.status;
  if (status !== 'WAITING_FOR_AGENT' && status !== 'HUMAN_ACTIVE') return null;
  const reference = conversation.case_reference;

  if (status === 'HUMAN_ACTIVE') {
    return (
      <div className={[styles.banner, styles.bannerBrand].join(' ')} role="status">
        <span className={styles.bannerIcon}>
          <Icon name="headset" size={18} />
        </span>
        <div className={styles.bannerText}>
          <p className={styles.bannerTitle}>{agentName ? t('human.banner', { name: agentName }) : t('human.bannerNoName')}</p>
          <p className={styles.bannerLine}>
            {agentName ? t('handoff.human.body', { name: agentName }) : t('handoff.human.bodyNoName')}
            {reference ? <Reference value={reference} /> : null}
          </p>
        </div>
      </div>
    );
  }

  const parts: string[] = [];
  if (typeof conversation.queue_position === 'number') parts.push(t('queue.position', { position: conversation.queue_position }));
  if (typeof conversation.eta_minutes === 'number' && conversation.cs_hours_open !== false) parts.push(t('queue.eta', { time: formatDuration(conversation.eta_minutes, lang) }));
  const offHours = conversation.cs_hours_open === false && conversation.cs_opens_at;
  const back = async () => {
    setReturning(true);
    setProblem(null);
    try {
      await onReturnToAi();
    } catch (error) {
      setProblem(isApiError(error) && error.code === 'workflow_forbids' ? 'forbidden' : 'failed');
    } finally {
      setReturning(false);
    }
  };
  return (
    <div className={[styles.banner, styles.bannerAttention].join(' ')}>
      <span className={styles.bannerIcon}>
        <Icon name="headset" size={18} />
      </span>
      <div className={styles.bannerText} role="status">
        <p className={styles.bannerTitle}>
          {t('queue.waitingTitle')}
          {parts.length > 0 ? <span className={styles.bannerMeta}> · {parts.join(' · ')}</span> : null}
        </p>
        <p className={styles.bannerLine}>
          {offHours ? t('queue.offHours', { time: formatTime(conversation.cs_opens_at ?? '', lang) }) : t('queue.hours', { hours: conversation.cs_hours })}
          {reference ? <Reference value={reference} /> : null}
        </p>
        {details ? <p className={styles.bannerDetails}>{t('handoff.waiting.body')}</p> : null}
        {problem ? (
          <p className={styles.bannerProblem} role="alert">
            {problem === 'forbidden' ? t('queue.returnForbidden') : t('queue.returnFailed')}
          </p>
        ) : null}
      </div>
      <div className={styles.bannerActions}>
        <Button variant="ghost" size="sm" onClick={() => setDetails((v) => !v)} aria-expanded={details}>
          {details ? t('queue.hideDetails') : t('queue.details')}
        </Button>
        {problem !== 'forbidden' ? (
          <Button variant="secondary" size="sm" icon="refresh" onClick={() => void back()} loading={returning}>
            {t('queue.return')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const CSAT_TAGS = ['fast', 'clear', 'friendly', 'slow', 'unresolved'] as const;
type CsatTag = (typeof CSAT_TAGS)[number];

/**
 * Satisfaction rating after the conversation is resolved: 1-5 stars, quick tags and an optional comment
 * (POST /api/chat/csat). Once rated it shows the thanks line with "Ubah penilaian".
 */
export function CsatCard({ conversation, onRate }: { conversation: ConversationSnapshot; onRate: (score: number, comment?: string) => Promise<void> }) {
  const t = useT(chatMessages);
  const existing = conversation.csat;
  const [editing, setEditing] = useState(false);
  const [score, setScore] = useState<number>(existing?.score ?? 0);
  const [tags, setTags] = useState<CsatTag[]>([]);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  if (existing && !editing) {
    return (
      <div className={styles.csatDone} role="status">
        <span className={styles.stars} aria-hidden="true">
          {[1, 2, 3, 4, 5].map((n) => (
            <StarGlyph key={n} filled={n <= existing.score} />
          ))}
        </span>
        <span>{t('csat.thanks', { count: existing.score })}</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setScore(existing.score);
            setEditing(true);
          }}
        >
          {t('csat.change')}
        </Button>
      </div>
    );
  }

  const submit = async () => {
    if (!score) return;
    setBusy(true);
    setFailed(false);
    const tagText = tags.map((tag) => t(`csat.tag.${tag}`)).join(', ');
    const text = [tagText, comment.trim()].filter(Boolean).join(' · ');
    try {
      await onRate(score, text || undefined);
      setEditing(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.csat} aria-labelledby="csat-title">
      <h3 id="csat-title" className={styles.csatTitle}>
        {t('csat.title')}
      </h3>
      <p className={styles.body}>{t('csat.body')}</p>
      <fieldset className={styles.csatStars}>
        <legend className="visually-hidden">{t('csat.legend')}</legend>
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={styles.starOption}>
            <input type="radio" name="csat-score" value={n} checked={score === n} onChange={() => setScore(n)} />
            <StarGlyph filled={n <= score} />
            <span className="visually-hidden">{t('csat.star', { count: n })}</span>
          </label>
        ))}
      </fieldset>
      {score ? (
        <>
          <div className={styles.csatTags} role="group" aria-label={t('csat.tagsLabel')}>
            {CSAT_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                className={styles.csatTag}
                aria-pressed={tags.includes(tag)}
                onClick={() => setTags((list) => (list.includes(tag) ? list.filter((x) => x !== tag) : [...list, tag]))}
              >
                {t(`csat.tag.${tag}`)}
              </button>
            ))}
          </div>
          <label className={styles.csatCommentLabel}>
            <span>{t('csat.comment')}</span>
            <textarea className={styles.csatComment} rows={2} maxLength={900} value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>
          {failed ? (
            <p className={styles.bannerProblem} role="alert">
              {t('csat.error')}
            </p>
          ) : null}
          <div>
            <Button variant="primary" size="sm" onClick={() => void submit()} loading={busy}>
              {t('csat.submit')}
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
}

function StarGlyph({ filled }: { filled: boolean }) {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true" className={filled ? styles.starFilled : styles.starEmpty}>
      <path d="m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.4l-4.8 2.5.9-5.4-3.9-3.8 5.4-.8L12 4Z" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

/** Shown instead of the composer while the conversation is resolved: start fresh, or reply to reopen it. */
export function EndedPanel({ onStartNew, onReply, starting }: { onStartNew: () => void; onReply: () => void; starting: boolean }) {
  const t = useT(chatMessages);
  return (
    <div className={styles.ended}>
      <div className={styles.endedInner}>
        <span className={[styles.icon, styles.endedIcon].join(' ')}>
          <Icon name="check" size={20} />
        </span>
        <div className={styles.text}>
          <p className={styles.title}>{t('ended.title')}</p>
          <p className={styles.body}>{t('ended.body')}</p>
        </div>
        <div className={styles.endedActions}>
          <Button variant="primary" icon="chat" onClick={onStartNew} loading={starting}>
            {t('ended.startNew')}
          </Button>
          <Button variant="secondary" onClick={onReply}>
            {t('ended.reply')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A resolved conversation was reopened by the customer's reply: the AI answers again. */
export function ReopenedNote() {
  const t = useT(chatMessages);
  return (
    <p className={styles.reopened} role="status">
      <Icon name="refresh" size={16} />
      {t('reopened.note')}
    </p>
  );
}
