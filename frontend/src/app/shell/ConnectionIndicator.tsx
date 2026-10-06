import { commonMessages } from '../../lib/i18n/common';
import { useT } from '../../lib/i18n/I18nProvider';
import { useRealtimeStatus } from '../../lib/ws/RealtimeProvider';
import { Badge } from '../../ui';

/**
 * Realtime status for the shell header. Hidden until a feature opens the socket (state `idle`), so pages that
 * don't use realtime (e.g. Ops, which polls) don't show a misleading "disconnected".
 */
export function ConnectionIndicator() {
  const t = useT(commonMessages);
  const { state } = useRealtimeStatus();
  if (state === 'idle') return null;
  const text =
    state === 'open'
      ? t('connection.open')
      : state === 'connecting'
        ? t('connection.connecting')
        : state === 'reconnecting'
          ? t('connection.reconnecting')
          : t('connection.closed');
  const tone = state === 'open' ? 'success' : state === 'closed' ? 'danger' : 'neutral';
  return (
    <span role="status" aria-label={t('connection.label', { state: text })}>
      <Badge tone={tone} dot>
        {text}
      </Badge>
    </span>
  );
}
