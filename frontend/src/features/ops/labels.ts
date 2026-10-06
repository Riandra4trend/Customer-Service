import { humanizeCode, type TFunction } from '../../lib/i18n';
import { opsMessages, type OpsMessageKey } from './i18n';

/** Whether `key` exists in the Ops dictionary (for open unions coming from the backend). */
export function isOpsKey(key: string): key is OpsMessageKey {
  return Object.prototype.hasOwnProperty.call(opsMessages.en, key);
}

/** Translates `${prefix}${code}` when known, else humanizes the raw code ("SOME_CODE" -> "Some code"). */
export function labelFor(t: TFunction<OpsMessageKey>, prefix: string, code: string): string {
  const key = `${prefix}${code}`;
  return isOpsKey(key) ? t(key) : humanizeCode(code);
}
