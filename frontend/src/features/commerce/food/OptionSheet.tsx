import { useRef, useState } from 'react';
import type { CheckoutOptions, ProductDetail } from '../../../lib/api/types';
import type { CartLine } from '../../../lib/cart';
import { formatRupiah } from '../../../lib/format';
import { Button, Drawer, ErrorState, Skeleton, TextArea } from '../../../ui';
import { useProductDetail } from '../api';
import { ITEM_NOTES_MAX, optionsExtra, optionsPayload, selectionFromOptions, toggleOption, validateOptions, variantSummary } from '../logic';
import { OptionPicker } from '../OptionPicker';
import { CatalogTile, Notice, Price, QuantityStepper, useCommerceT } from '../parts';
import styles from './food.module.css';

export interface SheetResult {
  product: ProductDetail;
  quantity: number;
  options: CheckoutOptions | undefined;
  variant: string | null;
  notes: string | null;
  unitPrice: number;
}

export interface OptionSheetProps {
  /** Opens the sheet for this dish (null = closed). */
  productId: string | null;
  /** Editing a cart line (food checkout "Ubah"): starts from its choices, saves in place. */
  editLine?: CartLine | null;
  onClose: () => void;
  onSubmit: (result: SheetResult) => void;
}

/**
 * GoFood-style item sheet (bottom sheet on phones, side panel on desktop): required single choices (Level pedas),
 * optional add-ons with prices (max per group), a note for the restaurant, quantity, and the running price.
 */
export function OptionSheet(props: OptionSheetProps) {
  if (!props.productId) return null;
  return <OptionSheetBody key={`${props.productId}|${props.editLine?.key ?? 'new'}`} {...props} productId={props.productId} />;
}

function OptionSheetBody({ productId, editLine, onClose, onSubmit }: OptionSheetProps & { productId: string }) {
  const t = useCommerceT();
  const detail = useProductDetail(productId);
  const [selection, setSelection] = useState(() => selectionFromOptions(editLine?.options));
  const [quantity, setQuantity] = useState(editLine?.quantity ?? 1);
  const [notes, setNotes] = useState(editLine?.notes ?? '');
  const [showIssues, setShowIssues] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const product = detail.data;
  const groups = product?.options ?? [];
  const issues = validateOptions(groups, selection);
  const unit = (product?.price ?? 0) + optionsExtra(groups, selection);
  const total = unit * quantity;
  const max = product ? Math.max(1, product.max_quantity || 99) : 99;

  const submit = () => {
    if (!product) return;
    if (issues.length > 0) {
      setShowIssues(true);
      const first = issues[0]?.group;
      const el = first ? bodyRef.current?.querySelector<HTMLElement>(`[data-option-group="${CSS.escape(first)}"]`) : null;
      el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      el?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
      return;
    }
    onSubmit({
      product,
      quantity,
      options: optionsPayload(groups, selection),
      variant: variantSummary(groups, selection),
      notes: notes.trim() ? notes.trim().slice(0, ITEM_NOTES_MAX) : null,
      unitPrice: unit,
    });
  };

  const label = editLine ? t('sheet.save', { amount: formatRupiah(total) }) : t('sheet.add', { amount: formatRupiah(total) });
  return (
    <Drawer
      open
      onClose={onClose}
      title={product?.name ?? editLine?.name ?? t('restaurant.title')}
      width="460px"
      footer={
        <div className={styles.sheetFooter}>
          {showIssues && issues.length > 0 ? <p className={styles.sheetWhy}>{t('sheet.fix')}</p> : null}
          <Button variant="primary" size="lg" fullWidth onClick={submit} disabled={!product || !product.available}>
            {product && !product.available ? t('restaurant.soldOut') : label}
          </Button>
        </div>
      }
    >
      <div className={styles.sheet} ref={bodyRef}>
        {detail.isPending ? (
          <div className={styles.sheetHead} aria-busy="true">
            <Skeleton width={96} height={96} radius="md" />
            <div className={styles.sheetHeadText}>
              <Skeleton height={18} width="70%" />
              <Skeleton lines={2} />
            </div>
          </div>
        ) : detail.isError ? (
          <ErrorState error={detail.error} onRetry={() => void detail.refetch()} compact headingLevel={3} />
        ) : product ? (
          <>
            <div className={styles.sheetHead}>
              <span className={styles.sheetTile}>
                <CatalogTile category={product.category} name={product.name} vertical="FOOD" />
              </span>
              <div className={styles.sheetHeadText}>
                {product.description ? <p className={styles.sheetDesc}>{product.description}</p> : null}
                <Price price={product.price} original={product.original_price} discount={product.discount_percent} size="md" />
              </div>
            </div>
            {!product.available ? <Notice tone="warning" title={t('restaurant.soldOut')} /> : null}
            {groups.length > 0 ? (
              <OptionPicker
                groups={groups}
                selection={selection}
                onToggle={(group, value) => setSelection((s) => toggleOption(groups, s, group, value))}
                issues={showIssues ? issues : []}
                look="rows"
              />
            ) : null}
            <TextArea
              label={t('sheet.notes')}
              hint={t('sheet.notesHint')}
              placeholder={t('sheet.notesPlaceholder')}
              value={notes}
              maxLength={ITEM_NOTES_MAX}
              minRows={2}
              onChange={(e) => setNotes(e.target.value)}
            />
            <div className={styles.sheetQty}>
              <span className={styles.sheetQtyLabel}>{t('qty.label')}</span>
              <QuantityStepper value={quantity} onChange={(q) => setQuantity(Math.max(1, q))} max={max} itemName={product.name} />
            </div>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}
