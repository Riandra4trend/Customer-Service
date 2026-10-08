import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { apiFetch, describeError, isApiError } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { formatRupiah } from '../../../lib/format';
import { useLabels, useLang, useT } from '../../../lib/i18n';
import { Button, ConfirmDialog, DataTable, EmptyState, ErrorState, Money, PageHeader, Timestamp, Tooltip, toast, type Column } from '../../../ui';
import { crmKeys, postAction, useAgents, useOrderDetail, usePendingRefunds } from '../api';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { verticalOf } from '../logic';
import { OrderDrawer } from '../OrderDrawer';
import { SectionNav } from '../queue/SectionNav';
import { Notice, VerticalBadge } from '../shared';
import { APPROVAL_LIMIT } from '../tools/ToolDialogs';
import type { CustomerProfile, PendingRefund, RefundActionResult } from '../types';
import styles from './Approvals.module.css';

/** Order id, service and the claimed lines of a pending refund (the order detail is cached and shared). */
function OrderCell({ refund, onOpen }: { refund: PendingRefund; onOpen: (orderId: string) => void }) {
  const t = useT(crmMessages);
  const order = useOrderDetail(refund.order_id);
  const vertical = order.data ? verticalOf(order.data.vertical) : null;
  const lines = refund.items ?? [];
  return (
    <div className={styles.stack}>
      <span className={styles.inline}>
        <button type="button" className={styles.linkButton} onClick={() => onOpen(refund.order_id)}>
          <span className="mono">{refund.order_id}</span>
        </button>
        {vertical ? <VerticalBadge vertical={vertical} compact /> : null}
      </span>
      {order.data?.merchant ? <span className={styles.muted}>{order.data.merchant.name}</span> : null}
      {lines.length > 0 ? (
        <span className={styles.lines}>{lines.map((i) => t('order.lineQty', { qty: i.quantity, name: i.name })).join(', ')}</span>
      ) : (
        <span className={styles.muted}>{t('approvals.wholeOrder')}</span>
      )}
    </div>
  );
}

/** Reason in the order's wording (FOOD: "Salah menu") plus the policy version that priced it. */
function ReasonCell({ refund }: { refund: PendingRefund }) {
  const labels = useLabels();
  const order = useOrderDetail(refund.order_id);
  return (
    <div className={styles.stack}>
      <span>{labels.refundReason(refund.reason_code, order.data?.vertical)}</span>
      {refund.policy_version ? <span className={styles.muted}>{refund.policy_version}</span> : null}
    </div>
  );
}

/** /crm/approvals (refund:approve): refunds above the agent limit, approved through the approve_refund tool. */
export function ApprovalsPage() {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const labels = useLabels();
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

  const requester = (r: PendingRefund) => {
    if (!r.requested_by) return r.requested_by_type ? crm.requester(r.requested_by_type) : t('approvals.noRequester');
    if (r.requested_by === user?.id) return t('approvals.you');
    return agents.data?.find((a) => a.id === r.requested_by)?.name ?? t('approvals.unknownRequester');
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
      id: 'customer',
      header: t('approvals.col.customer'),
      rowHeader: true,
      cell: (r) => (
        <div className={styles.stack}>
          <span className={styles.name}>{r.customer_name ?? r.customer_id}</span>
          {r.customer_name ? <span className={`mono ${styles.muted}`}>{r.customer_id}</span> : null}
        </div>
      ),
      sortValue: (r) => r.customer_name ?? r.customer_id,
    },
    {
      id: 'order',
      header: t('approvals.col.order'),
      cell: (r) => <OrderCell refund={r} onOpen={setOrderDrawer} />,
    },
    {
      id: 'amount',
      header: t('approvals.col.amount'),
      align: 'end',
      cell: (r) => (
        <div className={styles.stackEnd}>
          <Money amount={r.amount} className={styles.amount} />
          {r.method ? <span className={styles.muted}>{labels.refundMethod(r.method)}</span> : null}
        </div>
      ),
      sortValue: (r) => r.amount,
    },
    { id: 'reason', header: t('approvals.col.reason'), cell: (r) => <ReasonCell refund={r} /> },
    {
      id: 'requested',
      header: t('approvals.col.requested'),
      cell: (r) => (
        <div className={styles.stack}>
          <span>{requester(r)}</span>
          <Timestamp value={r.created_at} className={styles.muted} />
        </div>
      ),
      sortValue: (r) => r.created_at,
    },
    {
      id: 'conversation',
      header: t('approvals.col.conversation'),
      cell: (r) => (
        <div className={styles.stack}>
          {r.case_reference ? <span className="mono">{r.case_reference}</span> : null}
          {r.conversation_id ? (
            <Link to={`/crm/c/${r.conversation_id}`}>{t('approvals.open')}</Link>
          ) : (
            <span className={styles.muted}>{t('approvals.noConversation')}</span>
          )}
        </div>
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
            aria-label={t('approvals.approveAria', { id: r.refund_id, amount: formatRupiah(r.amount), name: r.customer_name ?? r.customer_id })}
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
        title={t('queue.title')}
        documentTitle={t('approvals.title')}
        meta={
          pending.data && rows.length > 0 ? (
            <span className={styles.countAttention}>
              {t('approvals.count', { count: rows.length })} · {t('approvals.total', { amount: formatRupiah(total) })}
            </span>
          ) : null
        }
      />
      <SectionNav />
      <div className={styles.intro}>
        <h2 className={styles.heading}>{t('approvals.title')}</h2>
        <p className={styles.muted}>{t('approvals.description')}</p>
      </div>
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
        description={
          confirming
            ? t('approvals.confirmBody', { id: confirming.refund_id, order: confirming.order_id, name: confirming.customer_name ?? confirming.customer_id })
            : undefined
        }
        confirmLabel={t('approvals.approve')}
        error={confirmError ?? undefined}
      >
        {confirming && !confirming.conversation_id ? <Notice icon="info">{t('approvals.fallback')}</Notice> : null}
      </ConfirmDialog>
      <OrderDrawer orderId={orderDrawer} onClose={() => setOrderDrawer(null)} />
    </div>
  );
}
