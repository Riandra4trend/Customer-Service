import { useState, type FormEvent } from 'react';
import { CustomerIcon } from '../../app/shell/customerIcons';
import type { QuoteVoucher, ShopVoucher, Vertical } from '../../lib/api/types';
import { formatRupiah } from '../../lib/format';
import { useLabels } from '../../lib/i18n';
import { Badge, Button, CopyButton, Drawer, IconButton, Spinner } from '../../ui';
import { sortVouchers, voucherShortfall } from './logic';
import { HStrip, StripItem, useCommerceT } from './parts';
import styles from './vouchers.module.css';

const UNUSABLE = new Set(['QUOTA', 'USAGE_LIMIT', 'NEW_USER_ONLY', 'EXPIRED', 'NOT_STARTED', 'VERTICAL', 'ACTIVE']);

/** "Diskon Rp50.000" / "Diskon 10%" / "Gratis ongkir". */
export function useVoucherKind() {
  const t = useCommerceT();
  return (v: Pick<ShopVoucher, 'discount_type' | 'discount_value'>) =>
    v.discount_type === 'PERCENT'
      ? t('voucher.kind.PERCENT', { value: v.discount_value })
      : v.discount_type === 'FREE_DELIVERY'
        ? t('voucher.kind.FREE_DELIVERY')
        : t('voucher.kind.FIXED', { amount: formatRupiah(v.discount_value) });
}

function useUnusableLabel() {
  const t = useCommerceT();
  return (v: ShopVoucher) => {
    if (v.usable !== false) return null;
    const reason = v.failed_condition && UNUSABLE.has(v.failed_condition) ? v.failed_condition : 'other';
    return t(`voucher.unusable.${reason}` as 'voucher.unusable.other');
  };
}

/** Promo ticket (home strips, store vouchers): what it gives, the conditions, the code to copy. */
export function VoucherTicket({ voucher, storeVoucher }: { voucher: ShopVoucher; storeVoucher?: boolean }) {
  const t = useCommerceT();
  const labels = useLabels();
  const kind = useVoucherKind();
  const unusable = useUnusableLabel()(voucher);
  return (
    <div className={[styles.ticket, unusable ? styles.ticketOff : '', voucher.discount_type === 'FREE_DELIVERY' ? styles.ticketShip : ''].join(' ')}>
      <div className={styles.ticketStub} aria-hidden="true">
        <CustomerIcon name={voucher.discount_type === 'FREE_DELIVERY' ? (voucher.vertical === 'FOOD' ? 'scooter' : 'truck') : 'tag'} size={22} />
      </div>
      <div className={styles.ticketBody}>
        <span className={styles.ticketTop}>
          <span className={styles.ticketKind}>{kind(voucher)}</span>
          {unusable ? <Badge tone="neutral">{unusable}</Badge> : storeVoucher || voucher.merchant_ids?.length ? <Badge tone="brand">{t('voucher.storeOnly')}</Badge> : null}
        </span>
        <span className={styles.ticketTitle}>{voucher.title}</span>
        {voucher.conditions_hint ? <span className={styles.ticketHint}>{voucher.conditions_hint}</span> : null}
        <span className={styles.ticketCode}>
          <span className="mono">{voucher.code}</span>
          {voucher.vertical ? <span className={styles.ticketVertical}>{labels.vertical(voucher.vertical)}</span> : <span className={styles.ticketVertical}>{t('voucher.both')}</span>}
          <CopyButton value={voucher.code} label={t('voucher.copy', { code: voucher.code })} />
        </span>
      </div>
    </div>
  );
}

export function VoucherStrip({ vouchers, label, storeVoucher }: { vouchers: readonly ShopVoucher[]; label: string; storeVoucher?: boolean }) {
  return (
    <HStrip label={label} itemWidth="lg">
      {vouchers.map((v) => (
        <StripItem key={v.code}>
          <VoucherTicket voucher={v} storeVoucher={storeVoucher} />
        </StripItem>
      ))}
    </HStrip>
  );
}

// ------------------------------------------------------------------------------------------ checkout

/** The voucher of a checkout: being checked by the quote, applied, or rejected (never sent again until changed). */
export interface VoucherState {
  code: string;
  status: 'pending' | 'applied' | 'rejected';
  /** Server sentence from the quote ("Voucher HEMAT50 dipakai: hemat Rp50.000" / "Minimal belanja …"). */
  message?: string | null;
  /** Was applied, then the cart / payment changed and it no longer qualifies (auto-removed, Shopee-like). */
  dropped?: boolean;
  discount?: number;
}

/**
 * Follows the quote: a pending/applied voucher becomes applied (valid) or rejected (invalid, with the server's
 * reason). Call during render with the quote of the CURRENT body; returns the next state or null when unchanged.
 */
export function nextVoucherState(state: VoucherState | null, quoteVoucher: QuoteVoucher | null | undefined): VoucherState | null {
  if (!state || state.status === 'rejected' || !quoteVoucher) return null;
  if (quoteVoucher.code.toUpperCase() !== state.code.toUpperCase()) return null;
  const discount = quoteVoucher.discount + quoteVoucher.shipping_discount;
  if (quoteVoucher.valid) {
    if (state.status === 'applied' && state.message === quoteVoucher.message && state.discount === discount) return null;
    return { code: state.code, status: 'applied', message: quoteVoucher.message, discount };
  }
  return { code: state.code, status: 'rejected', message: quoteVoucher.message, dropped: state.status === 'applied' };
}

export interface VoucherSectionProps {
  vertical: Vertical;
  state: VoucherState | null;
  onApply: (code: string) => void;
  onRemove: () => void;
  /** Vouchers of the vertical (account-level usable flags). */
  vouchers: readonly ShopVoucher[];
  /** Goods subtotal of this checkout (minimum spend hints). */
  subtotal: number;
  merchantIds: readonly string[];
}

/** Voucher input + "Pilih voucher" list; shows the quote's verdict (applied saving or the rejection reason). */
export function VoucherSection({ vertical, state, onApply, onRemove, vouchers, subtotal, merchantIds }: VoucherSectionProps) {
  const t = useCommerceT();
  const kind = useVoucherKind();
  const unusableOf = useUnusableLabel();
  const [draft, setDraft] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const code = draft.trim().toUpperCase();
    if (code) onApply(code);
  };
  const sorted = sortVouchers(vouchers, subtotal, merchantIds);
  const applied = state?.status === 'applied' || state?.status === 'pending';
  return (
    <section className={styles.section} aria-labelledby={`voucher-${vertical}`}>
      <div className={styles.sectionHead}>
        <h2 id={`voucher-${vertical}`} className={styles.sectionTitle}>
          <CustomerIcon name="tag" size={20} />
          {t('voucher.title')}
        </h2>
        <Button size="sm" variant="ghost" iconEnd="chevron-right" onClick={() => setListOpen(true)}>
          {t('voucher.browse')}
        </Button>
      </div>
      {applied && state ? (
        <div className={[styles.applied, state.status === 'pending' ? styles.appliedPending : ''].join(' ')} aria-live="polite">
          <span className={styles.appliedCode}>
            <CustomerIcon name="ticket" size={18} />
            <span className="mono">{state.code}</span>
          </span>
          <span className={styles.appliedText}>
            {state.status === 'pending' ? (
              <>
                <Spinner size={14} /> {t('voucher.checking', { code: state.code })}
              </>
            ) : (
              (state.message ?? '')
            )}
          </span>
          <IconButton size="sm" icon="close" label={t('voucher.remove', { code: state.code })} onClick={onRemove} tooltip={false} />
        </div>
      ) : (
        <form className={styles.form} onSubmit={submit}>
          <label htmlFor={`voucher-input-${vertical}`} className="visually-hidden">
            {t('voucher.input')}
          </label>
          <input
            id={`voucher-input-${vertical}`}
            className={styles.input}
            value={draft}
            onChange={(e) => setDraft(e.target.value.toUpperCase().replace(/\s+/g, ''))}
            placeholder={t('voucher.inputPlaceholder')}
            maxLength={40}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={state?.status === 'rejected' || undefined}
            aria-describedby={state?.status === 'rejected' ? `voucher-error-${vertical}` : undefined}
          />
          <Button type="submit" variant="secondary" disabled={!draft.trim()}>
            {t('voucher.apply')}
          </Button>
        </form>
      )}
      {state?.status === 'rejected' ? (
        <div id={`voucher-error-${vertical}`} className={styles.rejected} role="alert">
          <CustomerIcon name="warning" size={16} />
          <span>
            <strong>{state.dropped ? t('voucher.dropped', { code: state.code }) : t('voucher.rejected', { code: state.code })}</strong>
            {state.message ? <span className={styles.rejectedReason}>{state.message}</span> : null}
          </span>
        </div>
      ) : null}

      <Drawer open={listOpen} onClose={() => setListOpen(false)} title={t('voucher.listTitle')} width="440px">
        {sorted.length === 0 ? (
          <p className={styles.none}>{t('voucher.none')}</p>
        ) : (
          <ul className={styles.list}>
            {sorted.map((v) => {
              const unusable = unusableOf(v);
              const shortfall = voucherShortfall(v, subtotal);
              const otherStore = !!v.merchant_ids?.length && !v.merchant_ids.some((id) => merchantIds.includes(id));
              const inUse = applied && state?.code === v.code;
              return (
                <li key={v.code} className={[styles.listItem, unusable ? styles.listItemOff : ''].join(' ')}>
                  <div className={styles.listText}>
                    <span className={styles.ticketKind}>{kind(v)}</span>
                    <span className={styles.listTitle}>{v.title}</span>
                    {v.conditions_hint ? <span className={styles.ticketHint}>{v.conditions_hint}</span> : null}
                    <span className={styles.listCode}>
                      <span className="mono">{v.code}</span>
                      {unusable ? <Badge tone="neutral">{unusable}</Badge> : null}
                      {!unusable && otherStore ? <Badge tone="neutral">{t('voucher.otherStores')}</Badge> : null}
                    </span>
                    {!unusable && shortfall > 0 ? <span className={styles.shortfall}>{t('voucher.shortfall', { amount: formatRupiah(shortfall) })}</span> : null}
                  </div>
                  <Button
                    size="sm"
                    variant={inUse ? 'secondary' : 'primary'}
                    disabled={!!unusable || inUse}
                    onClick={() => {
                      setListOpen(false);
                      setDraft('');
                      onApply(v.code);
                    }}
                    aria-label={`${inUse ? t('voucher.inUse') : t('voucher.use')} ${v.code}`}
                  >
                    {inUse ? t('voucher.inUse') : t('voucher.use')}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </Drawer>
    </section>
  );
}
