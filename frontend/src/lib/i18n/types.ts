export type Lang = 'id' | 'en';
export const LANGS: readonly Lang[] = ['id', 'en'];

/** A dictionary pair whose `id` and `en` halves have exactly the same keys. */
export interface Messages<K extends string> {
  id: Record<K, string>;
  en: Record<K, string>;
}

/** Keys of a dictionary created with `defineMessages`. */
export type MessageKey<M> = M extends Messages<infer K> ? K : never;

/**
 * Declares a feature dictionary. TypeScript forces `en` to have exactly the keys of `id`
 * (a missing key or an extra key is a compile error).
 *
 * ```ts
 * export const messages = defineMessages({
 *   id: { title: 'Antrean', waiting: '{count, plural, other {# menunggu}}' },
 *   en: { title: 'Queue', waiting: '{count, plural, one {# waiting} other {# waiting}}' },
 * });
 * ```
 */
export function defineMessages<const T extends Record<string, string>>(messages: {
  id: T;
  en: { [K in keyof T]: string };
}): Messages<Extract<keyof T, string>> {
  return messages;
}
