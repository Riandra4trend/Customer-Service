import {
  Fragment,
  useId,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { commonMessages } from '../lib/i18n/common';
import { useT } from '../lib/i18n/I18nProvider';
import { cx } from './cx';
import styles from './DataTable.module.css';
import { Icon } from './icons';
import { Skeleton } from './Misc';

export type SortDirection = 'asc' | 'desc';
export interface SortState {
  columnId: string;
  direction: SortDirection;
}

export interface Column<T> {
  id: string;
  header: ReactNode;
  /** Label used in the stacked mobile layout when `header` is not a plain string. */
  mobileLabel?: string;
  cell: (row: T) => ReactNode;
  /** Makes the column sortable (client-side sort uses this value). */
  sortValue?: (row: T) => string | number | null | undefined;
  /** Server-side sortable without a client value (pair with `sort` + `onSortChange`). */
  sortable?: boolean;
  align?: 'start' | 'end' | 'center';
  width?: string;
  nowrap?: boolean;
  /** Row header cell (<th scope="row">) for the identifying column. */
  rowHeader?: boolean;
  className?: string;
}

export interface DataTableProps<T> {
  columns: readonly Column<T>[];
  rows: readonly T[];
  getRowId: (row: T) => string;
  /** Table caption (visually hidden unless `showCaption`). Required: it names the table. */
  caption: string;
  showCaption?: boolean;
  /** Controlled sort (server-side). Omit for client-side sorting through `sortValue`. */
  sort?: SortState | null;
  onSortChange?: (sort: SortState) => void;
  defaultSort?: SortState;
  /** Shows skeleton rows and aria-busy. */
  loading?: boolean;
  loadingRows?: number;
  /** Rendered in place of the body when there are no rows (e.g. an EmptyState). */
  empty?: ReactNode;
  /** `scroll` (default): the table scrolls inside its own container. `stack`: rows become cards under 640px. */
  mobileLayout?: 'scroll' | 'stack';
  isRowSelected?: (row: T) => boolean;
  /**
   * Extra attributes per <tr> (className, data-*, aria-*, handlers). Handlers run before the table's own
   * (a row's onKeyDown runs before the arrow-key navigation, which honours `event.preventDefault()`).
   */
  getRowProps?: (row: T) => RowProps;
  /**
   * Opens a row (e.g. the conversation, the document detail). Rows become clickable (clicks on links, buttons
   * and inputs inside the row keep their own behaviour) and Enter on a focused row calls it.
   */
  onRowActivate?: (row: T) => void;
  /**
   * Keyboard row navigation (roving tabindex): one row is in the Tab order; ArrowUp/ArrowDown/Home/End move
   * between rows, Enter calls `onRowActivate`. Defaults to true when `onRowActivate` is set.
   */
  rowKeyboardNav?: boolean;
  /** Content of an expanded row, rendered in a full-width row right below it while `isRowExpanded(row)`. */
  renderExpanded?: (row: T) => ReactNode;
  isRowExpanded?: (row: T) => boolean;
  /** Stable id of the table (default generated); expanded rows get `expandedRowId(id, rowId)`. */
  id?: string;
  className?: string;
}

export type RowProps = HTMLAttributes<HTMLTableRowElement> & { [dataAttribute: `data-${string}`]: string | undefined };

const INTERACTIVE = 'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [contenteditable="true"]';

/** Id of the expanded-content row of `rowId` (use it for aria-controls on your expand toggle). */
export function expandedRowId(tableId: string, rowId: string): string {
  return `${tableId}-expanded-${rowId}`;
}

function compare(a: string | number | null | undefined, b: string | number | null | undefined): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Semantic data table with optional sorting, loading and empty states, and a responsive mobile layout.
 * Rows can open something (`onRowActivate`, keyboard: arrows + Enter), expand (`renderExpanded` +
 * `isRowExpanded`) and take extra attributes (`getRowProps`). Pass `id` to reference expanded rows with
 * `expandedRowId(id, rowId)` (e.g. aria-controls on your expand toggle).
 */
export function DataTable<T>({
  columns,
  rows,
  getRowId,
  caption,
  showCaption,
  sort,
  onSortChange,
  defaultSort,
  loading,
  loadingRows = 5,
  empty,
  mobileLayout = 'scroll',
  isRowSelected,
  getRowProps,
  onRowActivate,
  rowKeyboardNav,
  renderExpanded,
  isRowExpanded,
  id,
  className,
}: DataTableProps<T>) {
  const t = useT(commonMessages);
  const generatedId = useId();
  const tableId = id ?? generatedId;
  const captionId = `${tableId}-caption`;
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const [activeRowId, setActiveRowId] = useState<string | null>(null);
  const keyboardNav = rowKeyboardNav ?? !!onRowActivate;
  const [innerSort, setInnerSort] = useState<SortState | null>(defaultSort ?? null);
  const controlled = sort !== undefined;
  const activeSort = controlled ? sort : innerSort;

  const sortedRows = useMemo(() => {
    if (controlled || !activeSort) return rows;
    const col = columns.find((c) => c.id === activeSort.columnId);
    if (!col?.sortValue) return rows;
    const factor = activeSort.direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => factor * compare(col.sortValue?.(a), col.sortValue?.(b)));
  }, [rows, columns, activeSort, controlled]);

  const toggleSort = (columnId: string) => {
    const next: SortState =
      activeSort?.columnId === columnId && activeSort.direction === 'asc'
        ? { columnId, direction: 'desc' }
        : { columnId, direction: 'asc' };
    if (!controlled) setInnerSort(next);
    onSortChange?.(next);
  };

  const alignClass = (align?: Column<T>['align']) =>
    align === 'end' ? styles.alignEnd : align === 'center' ? styles.alignCenter : undefined;

  const showEmpty = !loading && rows.length === 0 && empty;
  const rowIds = sortedRows.map(getRowId);
  const tabStopId = activeRowId !== null && rowIds.includes(activeRowId) ? activeRowId : (rowIds[0] ?? null);

  const focusRowAt = (index: number) => {
    const els = tbodyRef.current?.querySelectorAll<HTMLTableRowElement>(':scope > tr[data-row-id]');
    if (!els || els.length === 0) return;
    const el = els[Math.max(0, Math.min(index, els.length - 1))];
    el?.focus();
    if (el?.dataset.rowId) setActiveRowId(el.dataset.rowId);
  };

  const onRowKeyDown = (row: T, index: number, e: KeyboardEvent<HTMLTableRowElement>) => {
    if (e.defaultPrevented || e.target !== e.currentTarget) return; // keys inside cell controls stay theirs
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusRowAt(index + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusRowAt(index - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusRowAt(0);
        break;
      case 'End':
        e.preventDefault();
        focusRowAt(sortedRows.length - 1);
        break;
      case 'Enter':
        if (onRowActivate) {
          e.preventDefault();
          onRowActivate(row);
        }
        break;
      default:
        break;
    }
  };

  const onRowClick = (row: T, e: MouseEvent<HTMLTableRowElement>) => {
    if (!onRowActivate || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    const interactive = target.closest(INTERACTIVE);
    if (interactive && e.currentTarget.contains(interactive)) return;
    if (window.getSelection()?.toString()) return; // selecting text is not a click
    onRowActivate(row);
  };

  return (
    <div
      className={cx(styles.scroller, className)}
      role="region"
      aria-labelledby={captionId}
      aria-busy={loading || undefined}
      // Focusable so keyboard users can scroll a wide table.
      tabIndex={0}
    >
      <table id={tableId} className={cx(styles.table, mobileLayout === 'stack' && styles.stack)}>
        <caption id={captionId} className={showCaption ? styles.caption : 'visually-hidden'}>
          {caption}
        </caption>
        <thead>
          <tr>
            {columns.map((col) => {
              const sortable = !!col.sortValue || !!col.sortable;
              const isSorted = activeSort?.columnId === col.id;
              const ariaSort = isSorted ? (activeSort?.direction === 'asc' ? 'ascending' : 'descending') : undefined;
              return (
                <th
                  key={col.id}
                  scope="col"
                  className={cx(styles.th, alignClass(col.align), isSorted && styles.sorted)}
                  style={col.width ? { width: col.width } : undefined}
                  aria-sort={sortable ? (ariaSort ?? 'none') : undefined}
                >
                  {sortable ? (
                    <button type="button" className={styles.sortButton} onClick={() => toggleSort(col.id)}>
                      {col.header}
                      <span className={styles.sortIcon}>
                        <Icon
                          name={isSorted && activeSort?.direction === 'desc' ? 'chevron-down' : 'chevron-up'}
                          size={14}
                        />
                      </span>
                      <span className="visually-hidden">
                        {isSorted
                          ? activeSort?.direction === 'asc'
                            ? `, ${t('table.sortedAscending')}`
                            : `, ${t('table.sortedDescending')}`
                          : ''}
                      </span>
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody ref={tbodyRef}>
          {loading
            ? Array.from({ length: loadingRows }, (_, i) => (
                <tr key={`sk-${i}`}>
                  {columns.map((col) => (
                    <td key={col.id} className={styles.td}>
                      <Skeleton width={col.align === 'end' ? '60%' : '80%'} />
                    </td>
                  ))}
                </tr>
              ))
            : showEmpty
              ? (
                  <tr>
                    <td colSpan={columns.length} className={cx(styles.td, styles.emptyCell)} data-label="">
                      {empty}
                    </td>
                  </tr>
                )
              : sortedRows.map((row, index) => {
                  const rowId = rowIds[index] ?? getRowId(row);
                  const extra = getRowProps?.(row) ?? {};
                  const expanded = !!renderExpanded && !!isRowExpanded?.(row);
                  return (
                    <Fragment key={rowId}>
                      {/* Rows are focusable only with keyboard navigation (roving tabindex); the table stays a table. */}
                      <tr
                        {...extra}
                        data-row-id={rowId}
                        className={cx(
                          isRowSelected?.(row) && styles.selected,
                          onRowActivate && styles.clickable,
                          keyboardNav && styles.focusable,
                          expanded && styles.expandedParent,
                          extra.className,
                        )}
                        tabIndex={keyboardNav ? (rowId === tabStopId ? 0 : -1) : extra.tabIndex}
                        onFocus={(e) => {
                          extra.onFocus?.(e);
                          if (keyboardNav && e.target === e.currentTarget) setActiveRowId(rowId);
                        }}
                        onKeyDown={(e) => {
                          extra.onKeyDown?.(e);
                          if (keyboardNav) onRowKeyDown(row, index, e);
                        }}
                        onClick={(e) => {
                          extra.onClick?.(e);
                          onRowClick(row, e);
                        }}
                      >
                        {columns.map((col) => {
                          const label = col.mobileLabel ?? (typeof col.header === 'string' ? col.header : '');
                          const className = cx(styles.td, alignClass(col.align), col.nowrap && styles.nowrap, col.className);
                          return col.rowHeader ? (
                            <th key={col.id} scope="row" className={className} data-label={label} style={{ fontWeight: 'inherit' }}>
                              {col.cell(row)}
                            </th>
                          ) : (
                            <td key={col.id} className={className} data-label={label}>
                              {col.cell(row)}
                            </td>
                          );
                        })}
                      </tr>
                      {expanded ? (
                        <tr id={expandedRowId(tableId, rowId)} className={styles.expandedRow}>
                          <td colSpan={columns.length} className={cx(styles.td, styles.expandedCell)} data-label="">
                            {renderExpanded(row)}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
        </tbody>
      </table>
    </div>
  );
}
