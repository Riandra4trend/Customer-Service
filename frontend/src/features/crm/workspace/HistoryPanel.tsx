import { useMemo } from 'react';
import { useLabels, useLang, useT } from '../../../lib/i18n';
import { formatRupiah } from '../../../lib/format';
import { Badge, Button, ErrorState, Icon, Skeleton, Timestamp, type IconName } from '../../../ui';
import { useCaseAudit } from '../api';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import styles from '../Panels.module.css';
import { Section } from '../shared';
import type { AuditEntry, CrmCase, TimelineEvent } from '../types';

type Tone = 'neutral' | 'success' | 'attention' | 'danger' | 'brand';

function toolTone(status: string): Tone {
  if (status === 'success' || status === 'duplicate') return 'success';
  if (status === 'rejected') return 'attention';
  if (status === 'denied' || status === 'error') return 'danger';
  return 'neutral';
}

/** Chronological, live-updated timeline of the conversation and the case audit trail. */
export function HistoryPanel({ timeline, caseData }: { timeline: readonly TimelineEvent[]; caseData: CrmCase | null }) {
  const t = useT(crmMessages);
  return (
    <div className={styles.panelScroll}>
      <Section level={2} title={t('history.timeline')}>
        <TimelineList timeline={timeline} />
      </Section>
      <AuditSection caseData={caseData} />
    </div>
  );
}

function TimelineList({ timeline }: { timeline: readonly TimelineEvent[] }) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crm = useCrmLabels();
  const { lang } = useLang();
  const items = useMemo(() => [...timeline].sort((a, b) => b.seq - a.seq), [timeline]);
  if (items.length === 0) return <p className={styles.empty}>{t('history.empty')}</p>;
  return (
    <ol className={styles.timeline}>
      {items.map((e) => {
        let icon: IconName = 'info';
        let title: string;
        let detail: string | null = null;
        let badge: { tone: Tone; text: string } | null = null;
        switch (e.type) {
          case 'handoff':
            icon = 'headset';
            title =
              e.status === 'waiting_for_agent'
                ? t('event.waiting', { queue: labels.queue(e.queue), ref: e.case_reference })
                : e.status === 'agent_joined'
                  ? t('event.joined', { name: e.agent_name, ref: e.case_reference })
                  : t('event.returned');
            break;
          case 'conversation.status':
            icon = 'chat';
            title = e.reopened ? t('event.reopened') : t('event.status', { status: labels.conversationStatus(e.status) });
            break;
          case 'tool.completed':
            icon = 'check';
            title = t('event.tool', { label: e.display[lang] || crm.tool(e.tool) });
            badge = { tone: toolTone(e.status), text: crm.toolStatus(e.status) };
            break;
          case 'retrieval':
            icon = 'document';
            title = t('event.retrieval', { count: e.sources.length });
            detail = e.sources.map((s) => `${s.ref} ${s.title}${s.section ? `, ${s.section}` : ''}`).join(' · ');
            break;
          case 'agent.action': {
            icon = 'person';
            title = t('event.agentAction', { name: e.agent_name, tool: crm.tool(e.tool) });
            badge = { tone: toolTone(e.status), text: crm.toolStatus(e.status) };
            const parts: string[] = [];
            if (e.summary.amount !== undefined) parts.push(formatRupiah(e.summary.amount));
            if (e.summary.refund_id) parts.push(e.summary.refund_id);
            if (e.summary.order_id) parts.push(e.summary.order_id);
            if (e.summary.compensation_id) parts.push(e.summary.compensation_id);
            if (e.error) parts.push(e.error);
            detail = parts.length ? parts.join(' · ') : null;
            break;
          }
          case 'case.note':
            icon = 'note';
            title = t('event.note', { name: e.author_name });
            detail = e.body;
            break;
          default:
            title = '';
        }
        return (
          <li key={e.seq} className={styles.timelineItem}>
            <span className={styles.timelineIcon} aria-hidden="true">
              <Icon name={icon} size={14} />
            </span>
            <div className={styles.timelineText}>
              <span className={styles.timelineTitle}>
                {title} {badge ? <Badge tone={badge.tone}>{badge.text}</Badge> : null}
              </span>
              {detail ? <span className={styles.timelineDetail}>{detail}</span> : null}
            </div>
            <Timestamp value={e.ts} mode="time" className={styles.subtle} />
          </li>
        );
      })}
    </ol>
  );
}

function auditTone(result: string): Tone {
  if (result === 'success') return 'success';
  if (result === 'duplicate') return 'neutral';
  if (result === 'rejected') return 'attention';
  return 'danger';
}

function AuditSection({ caseData }: { caseData: CrmCase | null }) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const linked = !!caseData?.conversation_id;
  const audit = useCaseAudit(caseData?.id, linked);

  return (
    <Section
      title={t('history.audit')}
      actions={
        linked ? (
          <Button size="sm" variant="ghost" icon="refresh" onClick={() => void audit.refetch()} loading={audit.isFetching && !audit.isPending}>
            {t('history.refresh')}
          </Button>
        ) : null
      }
    >
      {!caseData ? (
        <p className={styles.empty}>{t('audit.noCase')}</p>
      ) : !linked ? (
        <p className={styles.empty}>{t('audit.unavailable')}</p>
      ) : audit.isPending ? (
        <div aria-busy="true">
          <Skeleton lines={4} />
        </div>
      ) : audit.isError ? (
        <ErrorState compact headingLevel={3} error={audit.error} title={t('audit.error')} onRetry={() => void audit.refetch()} />
      ) : audit.data.length === 0 ? (
        <p className={styles.empty}>{t('audit.empty')}</p>
      ) : (
        <ol className={styles.auditList} aria-label={t('audit.caption', { ref: caseData.reference })}>
          {audit.data.map((entry) => (
            <AuditRow key={entry.id} entry={entry} actorLabel={crm.actor(entry.actor_type)} resultLabel={crm.auditResult(entry.result)} />
          ))}
        </ol>
      )}
    </Section>
  );
}

function AuditRow({ entry, actorLabel, resultLabel }: { entry: AuditEntry; actorLabel: string; resultLabel: string }) {
  const t = useT(crmMessages);
  const details: string[] = [];
  if (entry.reason) details.push(t('audit.reason', { value: entry.reason }));
  if (entry.policy_version) details.push(t('audit.policy', { value: entry.policy_version }));
  if (entry.authorization) {
    const auth = t('audit.authorization', {
      decision: entry.authorization.decision === 'allowed' ? t('audit.allowed') : t('audit.denied'),
      permission: entry.authorization.permission ?? '-',
    });
    details.push(entry.authorization.limit !== null ? `${auth}, ${t('audit.limit', { amount: formatRupiah(entry.authorization.limit) })}` : auth);
  }
  return (
    <li className={styles.auditRow}>
      <div className={styles.auditHead}>
        <span className={cxMono}>{entry.action}</span>
        <Badge tone={auditTone(entry.result)}>{resultLabel}</Badge>
      </div>
      <div className={styles.subtle}>
        <Timestamp value={entry.at} mode="datetime" /> · {actorLabel}
        {entry.actor_role ? ` (${entry.actor_role})` : ''}
        {entry.entity_type ? ` · ${t('audit.entity', { type: entry.entity_type, id: entry.entity_id ?? '' })}` : ''}
      </div>
      {entry.order_id || entry.amount !== null ? (
        <div className={styles.subtle}>
          {entry.order_id ? <span className="mono">{entry.order_id}</span> : null}
          {entry.order_id && entry.amount !== null ? ' · ' : null}
          {entry.amount !== null ? <span className="mono">{formatRupiah(entry.amount)}</span> : null}
        </div>
      ) : null}
      {details.length ? <div className={styles.auditDetail}>{details.join(' · ')}</div> : null}
      {entry.idempotency_key ? (
        <div className={styles.subtle}>
          {t('tool.key')}: <span className="mono">{entry.idempotency_key}</span>
        </div>
      ) : null}
    </li>
  );
}

const cxMono = 'mono';
