import { useState, type FormEvent } from 'react';
import { describeError } from '../../../lib/api';
import { useLabels, useLang, useT } from '../../../lib/i18n';
import { Badge, Button, EmptyState, Id, TextArea, Timestamp } from '../../../ui';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import type { Abilities } from '../logic';
import { useAddNote } from '../mutations';
import styles from '../Panels.module.css';
import { CaseStatusBadge, CsatScore, Field, Fields, Notice, PriorityBadge, Section, SlaCountdown, VerticalBadge } from '../shared';
import type { CaseNote, ConversationDetail, CrmCase } from '../types';

export type CaseAction = 'resolve' | 'reject' | 'escalate' | 'assign' | 'return';

interface CasePanelProps {
  detail: ConversationDetail;
  abilities: Abilities;
  agentName: (id: string | null) => string;
  onAction: (action: CaseAction) => void;
  onOpenOrder: (orderId: string) => void;
  /** Shown after this agent escalated their own case (it went back to the supervisor queue). */
  handedBack: boolean;
  /** Service of the case's order (null while unknown). */
  vertical?: 'MARKET' | 'FOOD' | null;
}

/** Case facts, the AI summary (customer claim vs verified facts), risk context, case actions and notes. */
export function CasePanel({ detail, abilities, agentName, onAction, onOpenOrder, handedBack, vertical }: CasePanelProps) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crm = useCrmLabels();
  const c = detail.case;
  const csat = detail.conversation.csat ?? null;
  if (!c) {
    return (
      <div className={styles.panelScroll}>
        <EmptyState compact icon="ticket" title={t('case.none.title')} body={t('case.none.body')} headingLevel={2} />
        {csat ? <CsatSection csat={csat} /> : null}
      </div>
    );
  }
  const active = abilities.caseActive;
  const actions = [
    abilities.resolve ? (
      <Button key="resolve" size="sm" variant="primary" icon="check" onClick={() => onAction('resolve')}>
        {t('action.resolve')}
      </Button>
    ) : null,
    abilities.escalate ? (
      <Button key="escalate" size="sm" onClick={() => onAction('escalate')}>
        {t('action.escalate')}
      </Button>
    ) : null,
    abilities.assign ? (
      <Button key="assign" size="sm" icon="person" onClick={() => onAction('assign')}>
        {t('action.assign')}
      </Button>
    ) : null,
    abilities.rejectClaim ? (
      <Button key="reject" size="sm" variant="ghost" onClick={() => onAction('reject')}>
        {t('action.rejectClaim')}
      </Button>
    ) : null,
  ].filter(Boolean);

  return (
    <div className={styles.panelScroll}>
      <Section
        level={2}
        title={
          <span className={styles.caseTitle}>
            <span>{t('case.heading')}</span>
            <Id value={c.reference} />
          </span>
        }
      >
        <div className={styles.inlineRow}>
          <CaseStatusBadge status={c.status} />
          <PriorityBadge priority={c.priority} />
          <Badge>{labels.queue(c.queue)}</Badge>
        </div>
        {!active ? <Notice icon="info">{t('case.previousNotice')}</Notice> : null}
        {handedBack ? <Notice tone="brand" icon="info">{t('case.handback')}</Notice> : null}
        <Fields>
          <Field label={t('case.sla')} wide>
            <SlaCountdown sla={c} variant="block" />
          </Field>
          <Field label={t('case.assignee')}>{c.assigned_agent_id ? agentName(c.assigned_agent_id) : t('case.unassigned')}</Field>
          <Field label={t('case.order')}>
            {c.order_id ? (
              <span className={styles.orderField}>
                <button type="button" className={styles.linkButton} onClick={() => onOpenOrder(c.order_id ?? '')}>
                  <span className="mono">{c.order_id}</span>
                </button>
                {vertical ? <VerticalBadge vertical={vertical} compact /> : null}
              </span>
            ) : (
              '-'
            )}
          </Field>
          <Field label={t('case.created')}>
            <Timestamp value={c.created_at} mode="datetime" />
          </Field>
          <Field label={t('case.firstResponse')}>
            {c.first_response_at ? <Timestamp value={c.first_response_at} mode="datetime" /> : <span className={styles.subtle}>{t('case.noFirstResponse')}</span>}
          </Field>
          {c.resolved_at ? (
            <Field label={t('case.resolvedAt')}>
              <Timestamp value={c.resolved_at} mode="datetime" />
            </Field>
          ) : null}
          <Field label={t('case.reason')} wide>
            {crm.escalationReason(c.escalation_reason)}
            {c.escalation_detail ? <span className={styles.subtle}>{c.escalation_detail}</span> : null}
          </Field>
        </Fields>
        {actions.length > 0 ? (
          <div className={styles.actionRow} role="group" aria-label={t('ws.caseActions')}>
            {actions}
          </div>
        ) : null}
      </Section>

      {c.resolution_code ? (
        <Section title={t('resolution.title')}>
          <Fields>
            <Field label={t('resolve.code')} wide>
              {crm.resolution(c.resolution_code)}
            </Field>
            {c.resolution_note ? (
              <Field label={t('resolution.note')} wide>
                {c.resolution_note}
              </Field>
            ) : null}
          </Fields>
        </Section>
      ) : null}

      {csat ? <CsatSection csat={csat} /> : null}

      <CaseSummaryView summary={c.ai_summary} />

      {'risk_context' in c ? <RiskView risk={c.risk_context ?? null} /> : null}

      <NotesSection caseData={c} notes={detail.notes} conversationId={detail.conversation.id} canAdd={abilities.addNote} />
    </div>
  );
}

/** The customer's rating after the conversation was resolved (POST /api/chat/csat). */
function CsatSection({ csat }: { csat: NonNullable<ConversationDetail['conversation']['csat']> }) {
  const t = useT(crmMessages);
  return (
    <Section title={t('csat.title')}>
      <div className={styles.csatBlock}>
        <CsatScore score={csat.score} />
        <Timestamp value={csat.at} mode="datetime" className={styles.subtle} />
      </div>
      {csat.comment ? <blockquote className={styles.csatQuote}>{csat.comment}</blockquote> : <p className={styles.empty}>{t('csat.noComment')}</p>}
    </Section>
  );
}

function CaseSummaryView({ summary }: { summary: CrmCase['ai_summary'] }) {
  const t = useT(crmMessages);
  const hasAny =
    !!summary.issue ||
    !!summary.customer_claim ||
    (summary.verified_facts?.length ?? 0) > 0 ||
    !!summary.recommended_next_step ||
    (summary.actions_taken?.length ?? 0) > 0;
  return (
    <Section title={t('summary.title')}>
      {!hasAny ? (
        <p className={styles.empty}>{t('summary.empty')}</p>
      ) : (
        <div className={styles.summary}>
          {summary.issue ? <p className={styles.issue}>{summary.issue}</p> : null}
          {summary.customer_claim || summary.verified_facts ? (
            <div className={styles.claimFacts}>
              <div className={styles.claim}>
                <h4 className={styles.miniTitle}>
                  {t('summary.claim')} <span className={styles.subtleInline}>({t('summary.claimHint')})</span>
                </h4>
                <p>{summary.customer_claim || '-'}</p>
              </div>
              <div className={styles.facts}>
                <h4 className={styles.miniTitle}>{t('summary.facts')}</h4>
                {summary.verified_facts && summary.verified_facts.length > 0 ? (
                  <ul className={styles.checkList}>
                    {summary.verified_facts.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.subtle}>{t('summary.noFacts')}</p>
                )}
              </div>
            </div>
          ) : null}
          {summary.recommended_next_step ? (
            <div className={styles.nextStep}>
              <h4 className={styles.miniTitle}>{t('summary.next')}</h4>
              <p>{summary.recommended_next_step}</p>
            </div>
          ) : null}
          {summary.actions_taken && summary.actions_taken.length > 0 ? (
            <details className={styles.details}>
              <summary>{t('summary.actions')}</summary>
              <ul className={styles.bullets}>
                {summary.actions_taken.map((a, i) => (
                  <li key={`${a}-${i}`}>{a}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {summary.relevant_policy && summary.relevant_policy.length > 0 ? (
            <details className={styles.details}>
              <summary>{t('summary.policy')}</summary>
              <ul className={styles.bullets}>
                {summary.relevant_policy.map((p, i) => (
                  <li key={`${p}-${i}`}>{p}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      )}
    </Section>
  );
}

function RiskView({ risk }: { risk: NonNullable<CrmCase['risk_context']> | null }) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const { lang } = useLang();
  return (
    <Section title={t('risk.title')} hint={t('risk.internal')}>
      {!risk || (!risk.level && !risk.signals?.length) ? (
        <p className={styles.empty}>{t('risk.none')}</p>
      ) : (
        <>
          <div className={styles.inlineRow}>
            {risk.level ? (
              <Badge tone={risk.level === 'high' ? 'danger' : risk.level === 'medium' ? 'attention' : 'neutral'} icon="shield">
                {`${t('risk.level')}: ${crm.riskLevel(risk.level)}`}
              </Badge>
            ) : null}
            {typeof risk.score === 'number' ? (
              <Badge>{`${t('risk.score')}: ${risk.score.toLocaleString(lang === 'id' ? 'id-ID' : 'en-US')}`}</Badge>
            ) : null}
            {risk.requires_review ? <Badge tone="attention">{t('risk.review')}</Badge> : null}
          </div>
          {risk.signals && risk.signals.length > 0 ? (
            <ul className={styles.signals} aria-label={t('risk.signals')}>
              {risk.signals.map((s) => (
                <li key={s} className="mono">
                  {s}
                </li>
              ))}
            </ul>
          ) : null}
          {risk.queue ? (
            <p className={styles.subtle}>
              {t('risk.queue')}: {risk.queue}
            </p>
          ) : null}
        </>
      )}
    </Section>
  );
}

function NotesSection({ caseData, notes, conversationId, canAdd }: { caseData: CrmCase; notes: CaseNote[]; conversationId: string; canAdd: boolean }) {
  const t = useT(crmMessages);
  const { lang } = useLang();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = useAddNote(conversationId);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = body.trim();
    if (!text) {
      setError(t('notes.required'));
      return;
    }
    if (text.length > 4000) {
      setError(t('validation.max', { max: 4000 }));
      return;
    }
    setError(null);
    add.mutate(
      { caseId: caseData.id, body: text },
      {
        onSuccess: () => setBody(''),
        onError: (err) => setError(describeError(err, lang)),
      },
    );
  };

  return (
    <Section title={t('notes.title')} hint={t('notes.hint')}>
      {notes.length === 0 ? (
        <p className={styles.empty}>{t('notes.empty')}</p>
      ) : (
        <ol className={styles.notes}>
          {notes.map((n) => (
            <li key={n.id} className={styles.note}>
              <div className={styles.noteHead}>
                <span className={styles.noteAuthor}>{n.author_name}</span>
                <Timestamp value={n.created_at} />
              </div>
              <p className={styles.noteBody}>{n.body}</p>
            </li>
          ))}
        </ol>
      )}
      {canAdd ? (
        <form className={styles.noteForm} onSubmit={submit} noValidate>
          <TextArea
            label={t('notes.label')}
            placeholder={t('notes.placeholder')}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            minRows={2}
            maxRows={6}
            maxLength={4000}
            error={error ?? undefined}
          />
          <div>
            <Button type="submit" size="sm" icon="note" loading={add.isPending}>
              {t('notes.save')}
            </Button>
          </div>
        </form>
      ) : null}
    </Section>
  );
}
