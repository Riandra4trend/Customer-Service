import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { CustomerIcon } from '../../app/shell/customerIcons';
import type { ProductCard, StoreCard, Vertical } from '../../lib/api/types';
import { formatRupiah } from '../../lib/format';
import { IconButton, Spinner } from '../../ui';
import { ItemTile } from '../orders/ItemTile';
import { useDebouncedValue, useSuggestions } from './api';
import { productPath, storePath, StoreAvatar, useCommerceT } from './parts';
import styles from './SearchBox.module.css';

type Option =
  | { kind: 'query'; id: string; q: string }
  | { kind: 'product'; id: string; product: ProductCard }
  | { kind: 'store'; id: string; store: StoreCard };

export interface SearchBoxProps {
  vertical: Vertical;
  /** The applied search (URL). */
  value: string;
  onSubmit: (q: string) => void;
  /** Accessible name (visually hidden label). */
  label?: string;
  placeholder?: string;
  /** Show product / store suggestions while typing (default true). */
  suggest?: boolean;
  className?: string;
}

/**
 * Search field with suggestions (ARIA 1.2 combobox + listbox): "Cari “…”" first, then matching products / dishes
 * and stores / restaurants. Arrow keys move, Enter picks (or searches), Escape closes.
 */
export function SearchBox({ vertical, value, onSubmit, label, placeholder, suggest = true, className }: SearchBoxProps) {
  const t = useCommerceT();
  const navigate = useNavigate();
  const id = useId();
  const listId = `${id}-list`;
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  if (synced !== value) {
    setSynced(value);
    setDraft(value);
  }
  const debounced = useDebouncedValue(draft.trim(), 200);
  const wantSuggestions = suggest && open && debounced.length >= 2 && debounced !== value.trim();
  const suggestions = useSuggestions(vertical, wantSuggestions ? debounced : '');

  const options: Option[] = [];
  if (wantSuggestions) {
    options.push({ kind: 'query', id: `${id}-q`, q: draft.trim() });
    for (const p of suggestions.data?.products ?? []) options.push({ kind: 'product', id: `${id}-p-${p.id}`, product: p });
    for (const s of suggestions.data?.stores ?? []) options.push({ kind: 'store', id: `${id}-s-${s.id}`, store: s });
  }
  const expanded = wantSuggestions && options.length > 0;
  const activeOption = expanded && active >= 0 ? options[active] : undefined;

  const close = () => {
    setOpen(false);
    setActive(-1);
  };
  const submit = (q: string) => {
    close();
    onSubmit(q.trim());
  };
  const pick = (option: Option) => {
    if (option.kind === 'query') submit(option.q);
    else if (option.kind === 'product') {
      close();
      void navigate(productPath(option.product));
    } else {
      close();
      void navigate(storePath(option.store));
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      if (options.length > 0) setActive((i) => (i + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (options.length > 0) setActive((i) => (i <= 0 ? options.length - 1 : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeOption) pick(activeOption);
      else submit(draft);
    } else if (e.key === 'Escape') {
      if (expanded) {
        e.preventDefault();
        close();
      } else if (draft) {
        e.preventDefault();
        setDraft('');
      }
    }
  };

  const products = options.filter((o): o is Extract<Option, { kind: 'product' }> => o.kind === 'product');
  const stores = options.filter((o): o is Extract<Option, { kind: 'store' }> => o.kind === 'store');
  const indexOf = (o: Option) => options.indexOf(o);
  const accessibleName = label ?? t('search.label');

  return (
    <form
      role="search"
      className={[styles.box, className ?? ''].join(' ')}
      onSubmit={(e) => {
        e.preventDefault();
        submit(draft);
      }}
    >
      <label htmlFor={`${id}-input`} className="visually-hidden">
        {accessibleName}
      </label>
      <span className={styles.icon} aria-hidden="true">
        <CustomerIcon name="search" size={18} />
      </span>
      <input
        ref={inputRef}
        id={`${id}-input`}
        className={styles.input}
        type="search"
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeOption ? activeOption.id : undefined}
        autoComplete="off"
        enterKeyHint="search"
        maxLength={80}
        placeholder={placeholder ?? t(`search.placeholder.${vertical}`)}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => close()}
        onKeyDown={onKeyDown}
      />
      {suggestions.isFetching && wantSuggestions ? (
        <span className={styles.spinner} aria-hidden="true">
          <Spinner size={14} />
        </span>
      ) : null}
      {draft ? (
        <IconButton
          size="sm"
          icon="close"
          label={t('search.clear')}
          tooltip={false}
          className={styles.clear}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setDraft('');
            if (value) onSubmit('');
            inputRef.current?.focus();
          }}
        />
      ) : null}
      <button type="submit" className={styles.submit}>
        {t('search.submit')}
      </button>
      <span className="visually-hidden" aria-live="polite">
        {expanded ? t('search.suggest.count', { count: options.length }) : ''}
      </span>
      <div id={listId} role="listbox" aria-label={accessibleName} className={styles.panel} hidden={!expanded}>
        {expanded ? (
          <>
            {options[0]?.kind === 'query' ? (
              <SuggestionRow option={options[0]} active={active === 0} onPick={pick}>
                <CustomerIcon name="search" size={16} className={styles.rowIcon} />
                <span className={styles.rowText}>{t('search.suggest.all', { q: options[0].q })}</span>
              </SuggestionRow>
            ) : null}
            {products.length > 0 ? (
              <div role="group" aria-labelledby={`${id}-gp`}>
                <div id={`${id}-gp`} className={styles.groupLabel} role="presentation">
                  {t(`search.suggest.products.${vertical}`)}
                </div>
                {products.map((o) => (
                  <SuggestionRow key={o.id} option={o} active={active === indexOf(o)} onPick={pick}>
                    <ItemTile category={o.product.category} name={o.product.name} vertical={o.product.vertical} size="sm" />
                    <span className={styles.rowText}>
                      <span className={styles.rowName}>{o.product.name}</span>
                      <span className={styles.rowSub}>
                        {formatRupiah(o.product.price)} · {o.product.store_name}
                      </span>
                    </span>
                  </SuggestionRow>
                ))}
              </div>
            ) : null}
            {stores.length > 0 ? (
              <div role="group" aria-labelledby={`${id}-gs`}>
                <div id={`${id}-gs`} className={styles.groupLabel} role="presentation">
                  {t(`search.suggest.stores.${vertical}`)}
                </div>
                {stores.map((o) => (
                  <SuggestionRow key={o.id} option={o} active={active === indexOf(o)} onPick={pick}>
                    <StoreAvatar name={o.store.name} size="sm" />
                    <span className={styles.rowText}>
                      <span className={styles.rowName}>{o.store.name}</span>
                      <span className={styles.rowSub}>{o.store.cuisine ?? o.store.city ?? ''}</span>
                    </span>
                  </SuggestionRow>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </form>
  );
}

function SuggestionRow({ option, active, onPick, children }: { option: Option; active: boolean; onPick: (o: Option) => void; children: ReactNode }) {
  return (
    <div
      id={option.id}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      className={[styles.row, active ? styles.rowActive : ''].join(' ')}
      // Keep the focus in the input (blur would close the list before the click lands).
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onPick(option)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onPick(option);
      }}
    >
      {children}
    </div>
  );
}
