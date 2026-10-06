import { formatDateTime, formatRelative, useNow } from '../../../lib/format';
import { useLang, useT } from '../../../lib/i18n';
import { opsMessages } from '../i18n';

/** "Diperbarui 12 detik lalu" / "Updated 12s ago", ticking every second; the absolute WIB time is in the title. */
export function UpdatedAgo({ at, className }: { at: number; className?: string }) {
  const t = useT(opsMessages);
  const { lang } = useLang();
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  const ago = seconds < 60 ? t('dash.secondsAgo', { count: seconds }) : formatRelative(at, lang, now);
  return (
    <time dateTime={new Date(at).toISOString()} title={formatDateTime(at, lang)} className={className}>
      {t('dash.updated', { ago })}
    </time>
  );
}
