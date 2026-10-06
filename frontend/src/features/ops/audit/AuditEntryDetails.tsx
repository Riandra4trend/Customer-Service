import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../../lib/auth';
import { formatRupiah } from '../../../lib/format';
import { useLabels, useT } from '../../../lib/i18n';
import type { Role } from '../../../lib/api';
import { Badge, Button, CopyButton, Icon } from '../../../ui';
import { opsMessages } from '../i18n';
import type { AuditEntry } from '../types';
import { prettyDetails } from './auditModel';
import styles from './Audit.module.css';

const ROLES = new Set(['ADMIN', 'KNOWLEDGE_MANAGER', 'SUPERVISOR', 'CUSTOMER_SERVICE_AGENT', 'VIEWER', 'CUSTOMER']);

/** Role label for audit rows: staff/customer roles translated, AI_AGENT / SYSTEM from the Ops dictionary. */
export function useRoleLabel() {
  const labels = useLabels();
  const t = useT(opsMessages);
  return (role: string | null): string | null => {
    if (!role) return null;
    if (ROLES.has(role)) return labels.role(role as Role);
    if (role === 'AI_AGENT') return t('actorRole.AI_AGENT');
    if (role === 'SYSTEM') return t('actorRole.SYSTEM');
    return role;
  };
}

function CopyValue({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.kv}>
      <dt>{label}</dt>
      <dd className={styles.copyRow}>
        <span className={styles.monoWrap}>{value}</span>
        <CopyButton value={value} />
      </dd>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.kv}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * The expanded audit row: reason, authorization, related records (conversation in CRM, order drawer, filter to
 * the order), identifiers with copy buttons, and the masked details JSON. Every string is rendered as text.
 */
export function AuditEntryDetails({
  entry,
  onViewOrder,
  onFilterOrder,
}: {
  entry: AuditEntry;
  onViewOrder: (orderId: string) => void;
  onFilterOrder: (orderId: string) => void;
}) {
  const t = useT(opsMessages);
  const { can } = useAuth();
  const roleLabel = useRoleLabel();
  const details = prettyDetails(entry.details);
  const auth = entry.authorization;
  const hasLinks = !!(entry.conversation_id || entry.case_id || entry.order_id);

  return (
    <div className={styles.details}>
      <div className={styles.detailsMain}>
        {entry.reason ? (
          <section className={styles.detailBlock}>
            <h3 className={styles.detailTitle}>{t('detail.reason')}</h3>
            <p className={styles.reason}>{entry.reason}</p>
          </section>
        ) : null}

        {auth ? (
          <section className={styles.detailBlock}>
            <h3 className={styles.detailTitle}>{t('detail.authorization')}</h3>
            <dl className={styles.kvGrid}>
              <Field label={t('detail.decision')}>
                <Badge tone={auth.decision === 'allowed' ? 'success' : 'danger'}>
                  {auth.decision === 'allowed' ? t('detail.allowed') : t('detail.denied')}
                </Badge>
              </Field>
              <Field label={t('detail.permission')}>
                {auth.permission ? <span className="mono">{auth.permission}</span> : t('detail.noPermission')}
              </Field>
              <Field label={t('detail.role')}>{roleLabel(auth.role) ?? t('detail.noPermission')}</Field>
              <Field label={t('detail.limit')}>
                {auth.limit === null ? t('detail.noLimit') : <span className="mono">{formatRupiah(auth.limit)}</span>}
              </Field>
            </dl>
          </section>
        ) : null}

        <section className={styles.detailBlock}>
          <h3 className={styles.detailTitle}>{t('detail.details')}</h3>
          {details ? <pre className={styles.json}>{details}</pre> : <p className={styles.muted}>{t('detail.noDetails')}</p>}
        </section>
      </div>

      <div className={styles.detailsSide}>
        {hasLinks ? (
          <section className={styles.detailBlock}>
            <h3 className={styles.detailTitle}>{t('detail.links')}</h3>
            <dl className={styles.kvList}>
              {entry.conversation_id ? (
                <Field label={t('detail.conversation')}>
                  {can('crm:read') ? (
                    <Link to={`/crm/c/${encodeURIComponent(entry.conversation_id)}`} className={styles.inlineLink}>
                      <Icon name="chat" size={16} />
                      {t('detail.openConversation')}
                    </Link>
                  ) : (
                    <span className="mono">{entry.conversation_id}</span>
                  )}
                </Field>
              ) : null}
              {entry.case_id ? (
                <Field label={t('detail.case')}>
                  <span className={styles.monoWrap}>{entry.case_id}</span>
                  {entry.conversation_id && can('crm:read') ? <span className={styles.subtle}>{t('detail.caseViaConversation')}</span> : null}
                </Field>
              ) : null}
              {entry.order_id ? (
                <Field label={t('detail.order')}>
                  <span className={styles.orderRow}>
                    <span className="mono">{entry.order_id}</span>
                  </span>
                  <span className={styles.orderActions}>
                    {can('order:read') ? (
                      <Button size="sm" variant="secondary" icon="bag" onClick={() => onViewOrder(entry.order_id ?? '')}>
                        {t('detail.viewOrder')}
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" icon="filter" onClick={() => onFilterOrder(entry.order_id ?? '')}>
                      {t('detail.filterOrder')}
                    </Button>
                  </span>
                </Field>
              ) : null}
            </dl>
          </section>
        ) : null}

        <section className={styles.detailBlock}>
          <dl className={styles.kvList}>
            {entry.idempotency_key ? <CopyValue label={t('detail.idempotencyKey')} value={entry.idempotency_key} /> : null}
            {entry.request_id ? <CopyValue label={t('detail.requestId')} value={entry.request_id} /> : null}
            {entry.actor_id ? <CopyValue label={t('detail.actorId')} value={entry.actor_id} /> : null}
            <CopyValue label={t('detail.entryId')} value={entry.id} />
          </dl>
        </section>
      </div>
    </div>
  );
}
