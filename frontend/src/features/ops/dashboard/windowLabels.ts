import type { TFunction } from '../../../lib/i18n';
import type { OpsMessageKey } from '../i18n';
import { WINDOW_HOURS, type WindowHours } from '../types';

function isPreset(hours: number): hours is WindowHours {
  return (WINDOW_HOURS as readonly number[]).includes(hours);
}

/** "24 jam terakhir" / "Last 24 hours" for the window the server actually answered for. */
export function windowLastLabel(t: TFunction<OpsMessageKey>, hours: number): string {
  return isPreset(hours) ? t(`window.last.${hours}`) : t('window.lastHours', { hours });
}

/** "7 hari" / "7 d" for the segmented control. */
export function windowShortLabel(t: TFunction<OpsMessageKey>, hours: WindowHours): string {
  return t(`window.short.${hours}`);
}
