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

/**
 * Marketplace product-name keywords, checked BEFORE the category (first match wins): a category is broad
 * ("fashion" holds shirts, caps and dresses), the name says what the thing is ("Topi Baseball" is a cap).
 */
const PRODUCT_KEYWORDS: readonly [RegExp, string][] = [
  [/\bkaus kaki\b/i, '🧦'],
  [/\btopi\b/i, '🧢'],
  [/\bsleeve\b/i, '💼'],
  [/\btote\b/i, '👜'],
  [/\btas\b/i, '🎒'],
  [/\b(jaket|hoodie|outer)\b/i, '🧥'],
  [/\bpopok\b/i, '🧷'],
  [/\bcelana\b/i, '👖'],
  [/\bdress\b/i, '👗'],
  [/\bmasker (wajah|sheet)\b/i, '🧖'],
  [/\bmasker\b/i, '😷'],
  [/\b(kemeja|kaos|kaus)\b/i, '👕'],
  [/\b(kain|selendang)\b/i, '🧣'],
  [/\brak\b/i, '🗄️'],
  [/\bsepatu\b/i, '👟'],
  [/\b(earbuds|headphone|headset)\b/i, '🎧'],
  [/\bspeaker\b/i, '🔊'],
  [/\b(smartwatch|jam tangan)\b/i, '⌚'],
  [/\b(mouse|mousepad)\b/i, '🖱️'],
  [/\bkeyboard\b/i, '⌨️'],
  [/\blaptop\b/i, '💻'],
  [/\b(tablet|casing hp|screen protector)\b/i, '📱'],
  [/\bmonitor\b/i, '🖥️'],
  [/\bwebcam\b/i, '📷'],
  [/\bhard disk\b/i, '💾'],
  [/\b(power bank|baterai)\b/i, '🔋'],
  [/\b(kabel|charger|stop kontak)\b/i, '🔌'],
  [/\b(lampu|senter)\b/i, '💡'],
  [/\bpisau\b/i, '🔪'],
  [/\bpiring\b/i, '🍽️'],
  [/\bgelas\b/i, '🥛'],
  [/\bbotol susu\b/i, '🍼'],
  [/\b(botol|termos)\b/i, '🥤'],
  [/\bmatras\b/i, '🧘'],
  [/\b(puzzle|rubik)\b/i, '🧩'],
  [/\bmobil\b/i, '🚗'],
  [/\bboneka\b/i, '🧸'],
  [/\bbalok\b/i, '🧱'],
  [/\bkursi\b/i, '🪑'],
  [/\b(kasur|selimut)\b/i, '🛏️'],
  [/\btempat sampah\b/i, '🗑️'],
  [/\bkeranjang\b/i, '🧺'],
  [/\bkotak penyimpanan\b/i, '📦'],
  [/\bgantungan baju\b/i, '👔'],
  [/\btermometer\b/i, '🌡️'],
  [/\b(serum|toner|moisturizer|sunscreen|facial wash|sabun|sampo|minyak telon)\b/i, '🧴'],
  [/\blip\b/i, '💄'],
  [/\bobeng\b/i, '🪛'],
  [/\bkopi\b/i, '☕'],
  [/\bteh\b/i, '🍵'],
  [/\b(madu|gula)\b/i, '🍯'],
];

/** Dish-name keywords for generic food sections, checked in order (first match wins). */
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

/**
 * Same product = same tile everywhere: list, detail, wizard, cart. Marketplace items are matched by name first,
 * then by category; dishes by their category, and by name only in generic sections ("rekomendasi", "paket").
 */
export function itemTile(category: string | null | undefined, name = '', vertical?: string | null): ItemTileLook {
  const slug = (category ?? '').trim().toLowerCase();
  const food = (vertical ?? '').toUpperCase() === 'FOOD';
  const product = !food && name ? PRODUCT_KEYWORDS.find(([rx]) => rx.test(name)) : undefined;
  const direct = CATEGORY_EMOJI[slug];
  const generic = !direct || slug === 'paket';
  const hit = product ?? (generic && name ? NAME_KEYWORDS.find(([rx]) => rx.test(name)) : undefined);
  const emoji = hit?.[1] ?? direct ?? (food ? FOOD_FALLBACK : FALLBACK);
  return { emoji, tone: hashTone(slug || name || 'item') };
}
