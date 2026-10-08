/**
 * Deterministic product thumbnails without images (SPEC v1 section 6): an emoji per item category / dish slug on
 * one of the five warm avatar tints. Food menu sections that say nothing about the dish ("rekomendasi", "paket")
 * fall back to keywords in the item name, so "Ayam Geprek Original" still gets a chicken.
 */
const CATEGORY_EMOJI: Readonly<Record<string, string>> = {
  // marketplace item categories
  fashion: '👕',
  sepatu: '👟',
  elektronik: '🎧',
  aksesoris_hp: '🔌',
  komputer: '🖱️',
  rumah: '🛋️',
  dapur: '🍳',
  kecantikan: '💄',
  kesehatan: '💊',
  olahraga: '🏸',
  hobi: '🧸',
  buku: '📚',
  ibu_bayi: '🍼',
  makanan: '☕',
  // food dish slugs
  ayam: '🍗',
  lauk: '🍖',
  nasi: '🍚',
  sate: '🍢',
  gulai: '🍛',
  bakso: '🍲',
  mie: '🍜',
  ramen: '🍜',
  seafood: '🦐',
  salad: '🥗',
  bowl: '🥣',
  donburi: '🍱',
  martabak: '🥞',
  roti: '🥐',
  kopi: '☕',
  boba: '🧋',
  minuman: '🥤',
  camilan: '🍟',
  paket: '🍱',
};

/** Name keywords, checked in order (first match wins). */
const NAME_KEYWORDS: readonly [RegExp, string][] = [
  [/\b(es teh|teh)\b/i, '🍵'],
  [/\b(kopi|latte|espresso|americano|cappuccino)\b/i, '☕'],
  [/\b(boba|bubble)\b/i, '🧋'],
  [/\b(jus|juice)\b/i, '🧃'],
  [/\b(es|minum|soda|air)\b/i, '🥤'],
  [/\b(ayam|chicken)\b/i, '🍗'],
  [/\b(sate|satay)\b/i, '🍢'],
  [/\b(bakso)\b/i, '🍲'],
  [/\b(mie|mi|ramen|noodle)\b/i, '🍜'],
  [/\b(rendang|gulai|kari|curry)\b/i, '🍛'],
  [/\b(nasi|rice)\b/i, '🍚'],
  [/\b(udang|ikan|cumi|seafood)\b/i, '🦐'],
  [/\b(salad|bowl)\b/i, '🥗'],
  [/\b(martabak|pancake)\b/i, '🥞'],
  [/\b(roti|croissant|toast)\b/i, '🥐'],
  [/\b(kentang|fries|keripik)\b/i, '🍟'],
];

const FALLBACK = '📦';
const FOOD_FALLBACK = '🍽️';

export type TileTone = 1 | 2 | 3 | 4 | 5;

function hashTone(key: string): TileTone {
  let hash = 0;
  for (const ch of key.trim().toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return ((hash % 5) + 1) as TileTone;
}

export interface ItemTileLook {
  emoji: string;
  tone: TileTone;
}

/** Same category (and name, for generic sections) = same tile everywhere: list, detail, wizard, cart. */
export function itemTile(category: string | null | undefined, name = '', vertical?: string | null): ItemTileLook {
  const slug = (category ?? '').trim().toLowerCase();
  const direct = CATEGORY_EMOJI[slug];
  const generic = !direct || slug === 'paket';
  const hit = generic && name ? NAME_KEYWORDS.find(([rx]) => rx.test(name)) : undefined;
  const emoji = hit?.[1] ?? direct ?? ((vertical ?? '').toUpperCase() === 'FOOD' ? FOOD_FALLBACK : FALLBACK);
  return { emoji, tone: hashTone(slug || name || 'item') };
}
