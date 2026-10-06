import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { commonMessages } from '../lib/i18n/common';
import { useT } from '../lib/i18n/I18nProvider';
import { toast, type ToastApi, type ToastItem } from '../lib/toast';
import { Button } from './Button';
import { cx } from './cx';
import { IconButton } from './IconButton';
import { Icon, type IconName } from './icons';
import { modalLayers } from './layers';
import styles from './Toaster.module.css';

const ICON: Record<ToastItem['tone'], IconName> = {
  success: 'check',
  error: 'warning',
  warning: 'clock',
  info: 'info',
};

function ToastView({ item }: { item: ToastItem }) {
  const t = useT(commonMessages);
  const timer = useRef<number | null>(null);
  const remaining = useRef(item.durationMs);
  const startedAt = useRef(0);

  const start = () => {
    if (item.durationMs <= 0) return;
    startedAt.current = Date.now();
    timer.current = window.setTimeout(() => toast.dismiss(item.id), remaining.current);
  };
  const pause = () => {
    if (timer.current === null) return;
    window.clearTimeout(timer.current);
    timer.current = null;
    remaining.current = Math.max(1000, remaining.current - (Date.now() - startedAt.current));
  };

  useEffect(() => {
    remaining.current = item.durationMs;
    start();
    return pause;
    // restart when the same id is re-shown with new content
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  return (
    <div
      className={cx(styles.toast, styles[item.tone])}
      onMouseEnter={pause}
      onMouseLeave={start}
      onFocus={pause}
      onBlur={start}
    >
      <span className={styles.icon}>
        <Icon name={ICON[item.tone]} size={18} />
      </span>
      <div className={styles.content}>
        <p className={styles.message}>{item.message}</p>
        {item.description ? <p className={styles.description}>{item.description}</p> : null}
        {item.action ? (
          <div className={styles.action}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                item.action?.onClick();
                toast.dismiss(item.id);
              }}
            >
              {item.action.label}
            </Button>
          </div>
        ) : null}
      </div>
      <IconButton size="sm" label={t('action.dismiss')} icon="close" tooltip={false} onClick={() => toast.dismiss(item.id)} />
    </div>
  );
}

const noLayer = () => null;

/**
 * Renders the toast queue in a polite live region. Mount once (the app root does). While a modal Dialog or
 * Drawer is open the region renders inside it: the rest of the page is inert then, so a toast outside the
 * modal could be neither read nor dismissed.
 */
export function Toaster() {
  const t = useT(commonMessages);
  const items = useSyncExternalStore(toast.subscribe, toast.getSnapshot, toast.getSnapshot);
  const layer = useSyncExternalStore(modalLayers.subscribe, modalLayers.top, noLayer);
  const host = layer ?? (typeof document === 'undefined' ? null : document.body);
  const region = (
    <section className={styles.region} aria-label={t('toast.region')}>
      <div className={styles.stack} role="status" aria-live="polite" aria-relevant="additions text">
        {items.map((item) => (
          <ToastView key={item.id} item={item} />
        ))}
      </div>
    </section>
  );
  return host ? createPortal(region, host) : region;
}

/** The toast API for components: `const toast = useToast(); toast.success(t('saved'))`. */
export function useToast(): ToastApi {
  return toast;
}

export { toast };
