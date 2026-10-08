import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject, type SyntheticEvent } from 'react';
import { describeError } from '../lib/api/errors';
import { commonMessages } from '../lib/i18n/common';
import { useLang, useT } from '../lib/i18n/I18nProvider';
import { Button } from './Button';
import { cx } from './cx';
import { IconButton } from './IconButton';
import { Icon } from './icons';
import { modalLayers } from './layers';
import styles from './Overlay.module.css';

let scrollLocks = 0;
function lockScroll() {
  scrollLocks += 1;
  if (scrollLocks === 1) document.documentElement.style.overflow = 'hidden';
}
function unlockScroll() {
  scrollLocks = Math.max(0, scrollLocks - 1);
  if (scrollLocks === 0) document.documentElement.style.overflow = '';
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Shared modal behavior on a native <dialog>: showModal() (focus trapped by the browser, rest of the page
 * inert), Escape -> onClose, backdrop click -> onClose, focus moved inside on open and restored on close,
 * page scroll locked while open. The dialog registers its layer host so toasts render inside it (usable).
 */
function useModalDialog(open: boolean, onClose: () => void, initialFocusRef?: RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLDialogElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return undefined;
    restoreTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    lockScroll();
    const releaseLayer = modalLayers.push(hostRef.current ?? dialog);
    const target = initialFocusRef?.current ?? dialog.querySelector<HTMLElement>('[data-autofocus]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus();
    return () => {
      releaseLayer();
      if (dialog.open) dialog.close();
      unlockScroll();
      const back = restoreTo.current;
      if (back && document.contains(back)) back.focus();
    };
  }, [open, initialFocusRef]);

  const onCancel = useCallback((e: SyntheticEvent<HTMLDialogElement>) => {
    e.preventDefault(); // keep React in charge of `open`
    onCloseRef.current();
  }, []);

  // Pointer convenience: a press on the ::backdrop (it targets the <dialog> itself, outside its box) closes.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
      if (!inside) onCloseRef.current();
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    return () => dialog.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  return { ref, hostRef, onCancel };
}

/** Inline error inside a dialog (role="alert": announced, and visible next to the actions). */
function DialogError({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className={styles.error}>
      <Icon name="warning" size={18} />
      <div className={styles.errorText}>{children}</div>
    </div>
  );
}

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Action buttons (right-aligned). */
  footer?: ReactNode;
  /** Inline error shown above the footer (role="alert"), e.g. why a save failed. Keep the dialog open to retry. */
  error?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** Element to focus on open (default: the first focusable element, or one marked data-autofocus). */
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
}

/** Modal dialog: labelled by its title, Escape closes, focus trapped and restored. */
export function Dialog({ open, onClose, title, description, children, footer, error, size = 'md', initialFocusRef, className }: DialogProps) {
  const t = useT(commonMessages);
  const titleId = useId();
  const descId = useId();
  const { ref, hostRef, onCancel } = useModalDialog(open, onClose, initialFocusRef);
  return (
    <dialog
      ref={ref}
      className={cx(styles.dialog, styles[size], className)}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={onCancel}
    >
      {open ? (
        <>
          <div className={styles.header}>
            <div className={styles.headings}>
              <h2 id={titleId} className={styles.title}>
                {title}
              </h2>
              {description ? (
                <p id={descId} className={styles.description}>
                  {description}
                </p>
              ) : null}
            </div>
            <IconButton label={t('action.close')} icon="close" onClick={onClose} tooltip={false} />
          </div>
          {children ? <div className={styles.body}>{children}</div> : null}
          {error ? <DialogError>{error}</DialogError> : null}
          {footer ? <div className={styles.footer}>{footer}</div> : null}
          <div ref={hostRef} className={styles.layerHost} />
        </>
      ) : null}
    </dialog>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * May return a promise: the confirm button shows a spinner until it settles, then the dialog closes. When it
   * rejects, the dialog stays open and shows the error inline (give that mutation `meta: { silentError: true }`
   * so the global error toast does not repeat it).
   */
  onConfirm: () => void | Promise<unknown>;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  /** Keep the dialog open after a successful confirm (e.g. to show a result). */
  keepOpen?: boolean;
  /** Controlled error text (replaces the automatic one from a rejected onConfirm). */
  error?: ReactNode;
}

/** Confirmation for consequential actions. The confirm label names the action ("Batalkan pesanan"). */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel,
  tone = 'primary',
  keepOpen,
  error,
}: ConfirmDialogProps) {
  const t = useT(commonMessages);
  const { lang } = useLang();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  const cancelRef = useRef<HTMLButtonElement>(null);
  if (wasOpen !== open) {
    // A fresh open starts without the previous attempt's error (render-time sync, no effect needed).
    setWasOpen(open);
    if (open) setFailure(null);
  }

  const confirm = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await onConfirm();
      if (!keepOpen) onClose();
    } catch (caught) {
      // Keep the dialog open to retry, and say why it failed right here (toasts sit outside the modal).
      setFailure({ error: caught });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      title={title}
      description={description}
      size="sm"
      error={error ?? (failure ? describeError(failure.error, lang) : undefined)}
      initialFocusRef={tone === 'danger' ? cancelRef : undefined}
      footer={
        <>
          <Button ref={cancelRef} variant="secondary" onClick={onClose} disabled={busy}>
            {cancelLabel ?? t('action.cancel')}
          </Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={() => void confirm()} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Side on desktop. Default right. */
  side?: 'right' | 'left';
  /** Becomes a bottom sheet under 640px (default true; navigation drawers pass false). */
  sheetOnMobile?: boolean;
  /** Width on desktop (CSS length), default 480px. */
  width?: string;
  flush?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  /** Accessible label when the title is visually different (defaults to the title). */
  'aria-label'?: string;
}

/** Side panel on desktop, bottom sheet on mobile. Modal: Escape closes and focus returns to the opener. */
export function Drawer({
  open,
  onClose,
  title,
  children,
  footer,
  side = 'right',
  sheetOnMobile = true,
  width,
  flush,
  initialFocusRef,
  className,
  ...rest
}: DrawerProps) {
  const t = useT(commonMessages);
  const titleId = useId();
  const { ref, hostRef, onCancel } = useModalDialog(open, onClose, initialFocusRef);
  return (
    <dialog
      ref={ref}
      className={cx(styles.drawer, side === 'left' && styles.drawerLeft, sheetOnMobile && styles.sheetOnMobile, className)}
      style={width ? ({ '--drawer-width': width } as React.CSSProperties) : undefined}
      aria-labelledby={rest['aria-label'] ? undefined : titleId}
      aria-label={rest['aria-label']}
      onCancel={onCancel}
    >
      {open ? (
        <>
          <span className={styles.handle} aria-hidden="true" />
          <div className={styles.drawerHeader}>
            <h2 id={titleId} className={cx(styles.title, styles.headings)}>
              {title}
            </h2>
            <IconButton label={t('action.close')} icon="close" onClick={onClose} tooltip={false} />
          </div>
          {/* Scrollable region: focusable so keyboard users can scroll it (axe scrollable-region-focusable). */}
          <div className={cx(styles.drawerBody, flush && styles.drawerBodyFlush)} role="region" aria-labelledby={rest['aria-label'] ? undefined : titleId} aria-label={rest['aria-label']} tabIndex={0}>
            {children}
          </div>
          {footer ? <div className={styles.drawerFooter}>{footer}</div> : null}
          <div ref={hostRef} className={styles.layerHost} />
        </>
      ) : null}
    </dialog>
  );
}

export const Sheet = Drawer;
