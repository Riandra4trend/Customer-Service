import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { apiFetch, describeError, isApiError } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { formatRupiah } from '../../../lib/format';
import { useLang, useT } from '../../../lib/i18n';
import { Button, ConfirmDialog, DataTable, EmptyState, ErrorState, Money, PageHeader, Timestamp, Tooltip, toast, type Column } from '../../../ui';
import { crmKeys, postAction, useAgents, usePendingRefunds } from '../api';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { OrderDrawer } from '../OrderDrawer';
import { SectionNav } from '../queue/SectionNav';
import { Notice } from '../shared';
import { APPROVAL_LIMIT } from '../tools/ToolDialogs';
import type { CustomerProfile, PendingRefund, RefundActionResult } from '../types';
import styles from './Approvals.module.css';

/** /crm/approvals (refund:approve): refunds above the agent limit, approved through the approve_refund tool. */
export function ApprovalsPage() {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const { lang } = useLang();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const pending = usePendingRefunds(true);
  const agents = useAgents();
  const [orderDrawer, setOrderDrawer] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<PendingRefund | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const rows = pending.data ?? [];
  const total = rows.reduce((sum, r) => sum + r.amount, 0);

  const requester = (id: string | null) => {
    if (!id) return t('approvals.noRequester');
    if (id === user?.id) return t('approvals.you');
    return agents.data?.find((a) => a.id === id)?.name ?? t('approvals.unknownRequester');
  };

  const approve = async (refund: PendingRefund) => {
    setConfirmError(null);
    let conversationId = refund.conversation_id;
    if (!conversationId) {
      // Any existing conversation works for approve_refund (contract Q3): use the customer's latest one.
      const profile = await queryClient.fetchQuery({
        queryKey: crmKeys.customer(refund.customer_id),
        queryFn: ({ signal }) => apiFetch<CustomerProfile>(`/api/crm/customers/${encodeURIComponent(refund.customer_id)}`, { signal }),
      });
      conversationId = profile.conversations[0]?.id ?? null;
      if (!conversationId) {
        setConfirmError(t('approvals.noFallback'));
        throw new Error('no conversation');
      }
    }
    try {
      const res = await postAction(conversationId, { tool: 'approve_refund', args: { refund_id: refund.refund_id } });
      if (!res.ok) {
        setConfirmError(res.error ?? t(`result.${res.status}`));
        throw new Error(res.error ?? res.status);
      }
      const data = res.data as unknown as RefundActionResult;
      toast.success(t('approvals.approved', { amount: formatRupiah(data.amount ?? refund.amount) }));
      void queryClient.invalidateQueries({ queryKey: crmKeys.pendingRefunds() });
      void queryClient.invalidateQueries({ queryKey: crmKeys.orders() });
      void queryClient.invalidateQueries({ queryKey: crmKeys.customers() });
    } catch (err) {
      if (isApiError(err)) setConfirmError(describeError(err, lang));
      throw err;
    }
  };

  const columns: Column<PendingRefund>[] = [
    {
      id: 'created',
      header: t('approvals.col.created'),
      cell: (r) => <Timestamp value={r.created_at} />,
      sortValue: (r) => r.created_at,
      nowrap: true,
    },
    {
      id: 'order',
      header: t('approvals.col.order'),
      rowHeader: true,
      cell: (r) => (
        <button type="button" className={styles.linkButton} onClick={() => setOrderDrawer(r.order_id)}>
          <span className="mono">{r.order_id}</span>
        </button>
      ),
    },
    {
      id: 'customer',
      header: t('approvals.col.customer'),
      cell: (r) => <span className="mono">{r.customer_id}</span>,
    },
    {
      id: 'amount',
      header: t('approvals.col.amount'),
      align: 'end',
      cell: (r) => <Money amount={r.amount} />,
      sortValue: (r) => r.amount,
    },
    { id: 'reason', header: t('approvals.col.reason'), cell: (r) => crm.refundReason(r.reason_code) },
    { id: 'requested', header: t('approvals.col.requestedBy'), cell: (r) => requester(r.requested_by) },
    {
      id: 'conversation',
      header: t('approvals.col.conversation'),
      cell: (r) =>
        r.conversation_id ? (
          <Link to={`/crm/c/${r.conversation_id}`}>{t('approvals.open')}</Link>
        ) : (
          <span className={styles.muted}>{t('approvals.noConversation')}</span>
        ),
    },
    {
      id: 'decision',
      header: t('approvals.col.actions'),
      align: 'end',
      cell: (r) => {
        const own = !!user && r.requested_by === user.id;
        const overLimit = r.amount > APPROVAL_LIMIT;
        const reason = own ? t('approvals.fourEyes') : overLimit ? t('approvals.overLimit', { limit: formatRupiah(APPROVAL_LIMIT) }) : null;
        const button = (
          <Button
            size="sm"
            variant="primary"
            icon="check"
            aria-disabled={reason ? true : undefined}
            aria-label={t('approvals.approveAria', { id: r.refund_id, amount: formatRupiah(r.amount) })}
            onClick={() => {
              if (reason) return;
              setConfirmError(null);
              setConfirming(r);
            }}
            className={reason ? styles.blocked : undefined}
          >
            {t('approvals.approve')}
          </Button>
        );
        return reason ? <Tooltip content={reason}>{button}</Tooltip> : button;
      },
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('approvals.title')}
        description={t('approvals.description')}
        meta={
          pending.data ? (
            <span className={rows.length ? styles.countAttention : styles.countCalm}>
              {t('approvals.count', { count: rows.length })}
              {rows.length ? ` · ${t('approvals.total', { amount: formatRupiah(total) })}` : ''}
            </span>
          ) : null
        }
      />
      <SectionNav />
      {pending.isError && !pending.data ? (
        <ErrorState error={pending.error} title={t('approvals.error')} onRetry={() => void pending.refetch()} retrying={pending.isFetching} />
      ) : (
        <div className={styles.tableWrap}>
          <DataTable
            caption={t('approvals.caption')}
            columns={columns}
            rows={rows}
            getRowId={(r) => r.refund_id}
            loading={pending.isPending}
            loadingRows={3}
            mobileLayout="stack"
            empty={<EmptyState icon="check" title={t('approvals.empty.title')} body={t('approvals.empty.body')} />}
          />
        </div>
      )}
      <p className={styles.footnote}>{t('approvals.poll')}</p>

      <ConfirmDialog
        open={!!confirming}
        onClose={() => setConfirming(null)}
        onConfirm={() => (confirming ? approve(confirming) : undefined)}
        title={t('approvals.confirmTitle', { amount: formatRupiah(confirming?.amount ?? 0) })}
        description={confirming ? t('approvals.confirmBody', { id: confirming.refund_id, order: confirming.order_id }) : undefined}
        confirmLabel={t('approvals.approve')}
        error={confirmError ?? undefined}
      >
        {confirming && !confirming.conversation_id ? <Notice icon="info">{t('approvals.fallback')}</Notice> : null}
      </ConfirmDialog>
      <OrderDrawer orderId={orderDrawer} onClose={() => setOrderDrawer(null)} />
    </div>
  );
}
