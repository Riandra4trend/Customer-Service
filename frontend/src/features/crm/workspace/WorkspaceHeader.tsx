import { Link } from 'react-router';
import { useDocumentTitle } from '../../../lib/documentTitle';
import { useLabels, useLang, useT } from '../../../lib/i18n';
import { formatTime, parseApiDate, useNow } from '../../../lib/format';
import { Avatar, Badge, Button, Icon, IconButton, Menu, cx, type MenuEntry } from '../../../ui';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { isCaseActive, sentimentTone, type Abilities } from '../logic';
import { queueLocation } from '../navigation';
import { ConversationStatusBadge, CsatScore, PriorityBadge, SlaCountdown, VerticalBadge } from '../shared';
import type { ConversationDetail } from '../types';
import type { CaseAction } from './CasePanel';
import styles from './Workspace.module.css';

interface WorkspaceHeaderProps {
  detail: ConversationDetail;
  customerName: string;
  abilities: Abilities;
  meId: string | null;
  onAction: (action: CaseAction) => void;
  onOpenCustomer: () => void;
  onOpenOrder: (orderId: string) => void;
  /** Wide screens show the queue pane toggle instead of a back link. */
  queueToggle?: { open: boolean; onToggle: () => void };
  /** Little room (phones, or a narrow middle column next to the panels): icon-only back link. */
  compact?: boolean;
  /** Even less room: "Resolve" moves into the menu (the Case panel keeps its own Resolve button). */
  resolveInMenu?: boolean;
  /** Service of the conversation's order (null while unknown or without an order). */
  vertical?: 'MARKET' | 'FOOD' | null;
}

/**
 * Who, what state, how urgent: customer (h1), conversation status, case reference, queue, priority, live SLA,
 * owner, order, language, sentiment and a pending customer step. Case actions sit on the right.
 */
export function WorkspaceHeader({
  detail,
  customerName,
  abilities,
  meId,
  onAction,
  onOpenCustomer,
  onOpenOrder,
  queueToggle,
  compact,
  resolveInMenu,
  vertical,
}: WorkspaceHeaderProps) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crm = useCrmLabels();
  const { lang } = useLang();
  const now = useNow(30_000);
  const { conversation: conv, case: c } = detail;
  useDocumentTitle(c ? `${customerName} (${c.reference})` : customerName);

  const ownerText = conv.assigned_agent_id
    ? conv.assigned_agent_id === meId
      ? t('ws.meta.withYou')
      : t('ws.meta.with', { name: conv.assigned_agent_name ?? t('case.otherStaff') })
    : conv.status === 'WAITING_FOR_AGENT' || conv.status === 'HUMAN_ACTIVE'
      ? t('ws.meta.noAgent')
      : null;
  const orderId = c?.order_id ?? conv.current_order_id;
  const pending = conv.pending_action && parseApiDate(conv.pending_action.expires_at).getTime() > now ? conv.pending_action : null;

  const menuItems: MenuEntry[] = [];
  if (resolveInMenu && abilities.resolve) menuItems.push({ id: 'resolve', icon: 'check', label: t('action.resolve'), onSelect: () => onAction('resolve') });
  if (abilities.returnToAi.show) {
    const blocked = abilities.returnToAi.blockedByQueue;
    menuItems.push({
      id: 'return',
      icon: 'chat',
      disabled: !!blocked,
      label: blocked ? (
        <span className={styles.menuLabel}>
          <span>{t('action.returnToAi')}</span>
          <span className={styles.menuHint}>{t('returnToAi.blocked', { queue: labels.queue(blocked) })}</span>
        </span>
      ) : (
        t('action.returnToAi')
      ),
      onSelect: () => onAction('return'),
    });
  }
  if (abilities.escalate) menuItems.push({ id: 'escalate', icon: 'warning', label: t('action.escalate'), onSelect: () => onAction('escalate') });
  if (abilities.assign) menuItems.push({ id: 'assign', icon: 'person', label: t('action.assign'), onSelect: () => onAction('assign') });
  if (abilities.rejectClaim) menuItems.push({ id: 'reject', icon: 'close', label: t('action.rejectClaim'), onSelect: () => onAction('reject'), tone: 'danger' });

  return (
    <header className={cx(styles.header, compact && styles.headerCompact)}>
      <div className={styles.headerTop}>
        {queueToggle ? (
          <IconButton
            icon={queueToggle.open ? 'chevron-left' : 'menu'}
            label={queueToggle.open ? t('ws.queue.hide') : t('ws.queue.show')}
            onClick={queueToggle.onToggle}
            pressed={queueToggle.open}
            tooltipPlacement="bottom"
          />
        ) : (
          <Link to={queueLocation()} className={styles.back} aria-label={t('ws.back')} title={compact ? t('ws.back') : undefined}>
            <Icon name="chevron-left" size={20} />
            {compact ? null : <span className={styles.backText}>{t('ws.back')}</span>}
          </Link>
        )}
        <Avatar name={customerName} size="md" />
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>
            <button type="button" className={styles.titleButton} onClick={onOpenCustomer} title={t('ws.openProfile', { name: customerName })}>
              {customerName}
            </button>
          </h1>
          <div className={styles.titleMeta}>
            <ConversationStatusBadge status={conv.status} />
            {c ? <span className={cx('mono', styles.titleRef)}>{c.reference}</span> : null}
            {ownerText ? <span className={styles.ownerText}>{ownerText}</span> : null}
          </div>
        </div>
        <div className={styles.headerActions}>
          {abilities.resolve && !resolveInMenu ? (
            <Button variant={abilities.composer.enabled ? 'primary' : 'secondary'} icon="check" onClick={() => onAction('resolve')} className={styles.resolveButton}>
              {t('action.resolve')}
            </Button>
          ) : null}
          {menuItems.length > 0 ? (
            <Menu
              label={t('ws.caseActions')}
              items={menuItems}
              trigger={(p) => <IconButton {...p} icon="more" label={t('ws.moreActions')} variant="secondary" />}
            />
          ) : null}
        </div>
      </div>
      <ul className={styles.metaRow}>
        {c ? (
          <>
            <li>
              <Badge>{labels.queue(c.queue)}</Badge>
            </li>
            <li>
              <PriorityBadge priority={c.priority} />
            </li>
            {isCaseActive(c) ? (
              <li>
                <SlaCountdown sla={c} />
              </li>
            ) : null}
          </>
        ) : null}
        {orderId ? (
          <li>
            <button type="button" className={styles.metaButton} onClick={() => onOpenOrder(orderId)}>
              <Icon name="receipt" size={14} />
              <span className="visually-hidden">{t('ws.meta.order')} </span>
              <span className="mono">{orderId}</span>
            </button>
          </li>
        ) : null}
        {vertical ? (
          <li>
            <VerticalBadge vertical={vertical} />
          </li>
        ) : null}
        {conv.csat ? (
          <li className={styles.metaText}>
            <span aria-hidden="true">{t('ws.meta.csat')}</span>
            <CsatScore score={conv.csat.score} />
          </li>
        ) : null}
        {conv.primary_intent ? <li className={styles.metaText}>{crm.intent(conv.primary_intent)}</li> : null}
        <li className={styles.metaText}>
          <Icon name="globe" size={14} /> {crm.language(conv.language)}
        </li>
        {conv.sentiment && conv.sentiment !== 'neutral' ? (
          <li>
            <Badge tone={sentimentTone(conv.sentiment)}>
              {t('ws.meta.sentiment', { value: crm.sentiment(conv.sentiment) })}
            </Badge>
          </li>
        ) : null}
        {conv.ai_paused && conv.status !== 'RESOLVED' && conv.status !== 'CLOSED' ? <li className={styles.metaText}>{t('ws.meta.aiPaused')}</li> : null}
        {pending ? (
          <li className={styles.metaText}>
            {t('ws.meta.pending', { action: crm.pendingAction(pending.type), time: formatTime(pending.expires_at, lang) })}
          </li>
        ) : null}
      </ul>
    </header>
  );
}
