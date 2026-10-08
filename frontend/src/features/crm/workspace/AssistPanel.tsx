import { useEffect, useState } from 'react';
import type { Citation } from '../../../lib/api';
import { isApiError } from '../../../lib/api';
import { useNow } from '../../../lib/format';
import { useLabels, useT } from '../../../lib/i18n';
import { Badge, Button, ErrorState, Icon, Skeleton } from '../../../ui';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { sentimentTone, type ComposerBlock } from '../logic';
import { useAssist, useAssistFeedback } from '../mutations';
import styles from '../Panels.module.css';
import { Notice, Section } from '../shared';
import type { AssistResponse } from '../types';

const RATE_LIMIT_PAUSE_S = 20;

/** While the model writes: elapsed seconds, so a slow (up to ~30 s) suggestion never looks stuck. */
function AssistWaiting({ since }: { since: number }) {
  const t = useT(crmMessages);
  const now = useNow(1000);
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  return (
    <div className={styles.assistWaiting} aria-busy="true">
      <p className={styles.subtle} role="status">
        {t('assist.waiting', { seconds })}
      </p>
      <Skeleton lines={5} />
    </div>
  );
}

interface AssistPanelProps {
  conversationId: string;
  /** Why the composer is closed (the reply cannot be used then), or null when it is open. */
  composerBlock: ComposerBlock | null;
  onUseReply: (text: string) => void;
  onOpenSource: (citation: Citation) => void;
  /** The suggestion lives in the workspace so switching tabs keeps it. */
  suggestion: AssistResponse | null;
  onSuggestion: (next: AssistResponse | null) => void;
}

/**
 * AI Assist (contract 5.4): generate on demand, show the summary (claim vs facts), a draft reply the agent can
 * move into the composer, the next step, sentiment and knowledge sources. Feedback per contract: "regenerated"
 * before a new request, "ignored" on dismiss; accepted/edited travel with the sent message.
 */
export function AssistPanel({ conversationId, composerBlock, onUseReply, onOpenSource, suggestion, onSuggestion }: AssistPanelProps) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const labels = useLabels();
  const assist = useAssist(conversationId);
  const feedback = useAssistFeedback(conversationId);
  const [pausedUntil, setPausedUntil] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!pausedUntil) return undefined;
    const tick = () => {
      const left = Math.ceil((pausedUntil - Date.now()) / 1000);
      if (left <= 0) {
        setPausedUntil(null);
        setSecondsLeft(0);
      } else setSecondsLeft(left);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [pausedUntil]);

  const generate = (regenerate: boolean) => {
    if (regenerate) feedback.mutate('regenerated');
    setStartedAt(Date.now());
    assist.mutate(undefined, {
      onSettled: () => setStartedAt(null),
      onSuccess: (res) => onSuggestion(res),
      onError: (err) => {
        if (isApiError(err) && err.status === 429) setPausedUntil(Date.now() + RATE_LIMIT_PAUSE_S * 1000);
      },
    });
  };

  const dismiss = () => {
    feedback.mutate('ignored');
    onSuggestion(null);
  };

  const rateLimited = pausedUntil !== null;
  const s = suggestion;

  return (
    <div className={styles.panelScroll}>
      <Section
        level={2}
        title={t('assist.title')}
        actions={
          s ? (
            <>
              <Button size="sm" icon="refresh" onClick={() => generate(true)} loading={assist.isPending} disabled={rateLimited}>
                {t('assist.regenerate')}
              </Button>
              <Button size="sm" variant="ghost" onClick={dismiss} disabled={assist.isPending}>
                {t('assist.dismiss')}
              </Button>
            </>
          ) : null
        }
      >
        {!s ? (
          <div className={styles.assistIntro}>
            <p className={styles.subtle}>{t('assist.intro')}</p>
            <div>
              <Button variant="primary" icon="note" onClick={() => generate(false)} loading={assist.isPending} disabled={rateLimited}>
                {t('assist.generate')}
              </Button>
            </div>
          </div>
        ) : null}
        {rateLimited ? (
          <Notice tone="attention" icon="clock">
            {t('assist.rateLimited', { seconds: secondsLeft })}
          </Notice>
        ) : null}
        {assist.isError && !rateLimited ? <ErrorState compact headingLevel={3} error={assist.error} title={t('assist.error')} onRetry={() => generate(false)} /> : null}
        {assist.isPending && startedAt !== null ? <AssistWaiting since={startedAt} /> : null}
        {s ? (
          <div className={styles.inlineRow}>
            <Badge tone="neutral">{s.generated_by === 'gemini' ? t('assist.by.gemini') : t('assist.by.template')}</Badge>
            {s.case_reference ? <Badge tone="neutral">{t('assist.forCase', { ref: s.case_reference })}</Badge> : null}
            <Badge tone={sentimentTone(s.sentiment)}>
              {`${t('assist.sentiment')}: ${crm.sentiment(s.sentiment)}`}
            </Badge>
          </div>
        ) : null}
      </Section>

      {s ? (
        <>
          <Section title={t('assist.reply')}>
            <blockquote className={styles.draftReply}>{s.suggested_reply}</blockquote>
            <div className={styles.actionRow}>
              <Button variant="primary" icon="send" disabled={composerBlock !== null} onClick={() => onUseReply(s.suggested_reply)}>
                {t('assist.use')}
              </Button>
            </div>
            {composerBlock === 'readOnly' ? <p className={styles.subtle}>{t('assist.useReadOnly')}</p> : null}
            {composerBlock !== null && composerBlock !== 'readOnly' ? <p className={styles.subtle}>{t('assist.useBlocked')}</p> : null}
          </Section>

          {s.next_action ? (
            <Section title={t('assist.next')}>
              <p className={styles.nextStepText}>
                <Icon name="chevron-right" size={16} />
                <span>{s.next_action}</span>
              </p>
            </Section>
          ) : null}

          <Section title={t('summary.title')}>
            {s.summary.issue ? <p className={styles.issue}>{/^[A-Z_]+$/.test(s.summary.issue) ? crm.intent(s.summary.issue) : s.summary.issue}</p> : null}
            <div className={styles.claimFacts}>
              <div className={styles.claim}>
                <h4 className={styles.miniTitle}>
                  {t('summary.claim')} <span className={styles.subtleInline}>({t('summary.claimHint')})</span>
                </h4>
                <p>{s.summary.customer_claim || '-'}</p>
              </div>
              <div className={styles.facts}>
                <h4 className={styles.miniTitle}>{t('summary.facts')}</h4>
                {s.summary.verified_facts && s.summary.verified_facts.length > 0 ? (
                  <ul className={styles.checkList}>
                    {s.summary.verified_facts.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.subtle}>{t('summary.noFacts')}</p>
                )}
              </div>
            </div>
          </Section>

          {s.knowledge.length > 0 ? (
            <Section title={t('assist.sources')}>
              <ol className={styles.sources}>
                {s.knowledge.map((c) => (
                  <li key={`${c.ref}-${c.chunk_id}`} className={styles.source}>
                    <span className={styles.sourceRef} aria-hidden="true">
                      {c.ref}
                    </span>
                    <div className={styles.sourceBody}>
                      <div className={styles.sourceTitle}>
                        <span>{c.title}</span>
                        <Badge tone="neutral" icon={c.doc_type === 'SOP' ? 'lock' : undefined}>
                          {labels.docType(c.doc_type)}
                        </Badge>
                      </div>
                      {c.section ? <span className={styles.subtle}>{c.section}</span> : null}
                      {c.snippet ? <p className={styles.snippet}>{c.snippet}</p> : null}
                      <button type="button" className={styles.linkButton} onClick={() => onOpenSource(c)}>
                        {t('assist.source')}
                        <span className="visually-hidden">: {c.title}</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            </Section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
