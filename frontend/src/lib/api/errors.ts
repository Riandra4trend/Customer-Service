import { commonMessages, type CommonMessageKey } from '../i18n/common';
import { getCurrentLang, translate } from '../i18n/I18nProvider';
import type { Lang } from '../i18n/types';
import { isApiError } from './client';

/**
 * A user-facing, localized sentence for any error (contract/auth.md 6.5):
 * network -> "can't reach the server"; 403 -> generic "no permission" unless it is a four-eyes message;
 * 404 -> not found; 409/400 -> the server message (it explains the business rule); 422 -> check the form;
 * 429 -> slow down; 5xx -> server error (+ request id when present).
 */
export function describeError(error: unknown, lang: Lang = getCurrentLang()): string {
  const t = (key: CommonMessageKey, vars?: Record<string, string>) => translate(commonMessages, key, vars, lang);
  if (!isApiError(error)) return t('error.generic');
  if (error.code === 'network') return t('error.network');
  switch (error.status) {
    case 403:
      return error.message.startsWith('Four-eyes rule') ? error.message : t('error.forbidden');
    case 404:
      return t('error.notFound');
    case 413:
      return t('error.fileTooLarge');
    case 415:
      return error.message || t('error.unsupportedFile');
    case 422:
      return t('error.validation');
    case 429:
      return t('error.rateLimited');
    default:
      break;
  }
  if (error.status >= 500) {
    return error.requestId ? `${t('error.server')} ${t('error.requestId', { id: error.requestId })}` : t('error.server');
  }
  if (error.status === 400 || error.status === 409) return error.message || t('error.generic');
  return t('error.generic');
}
