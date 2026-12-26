/**
 * Packing checklist domain — the pure, framework-free packing-item core. Gateway
 * key 21 stores a `PackingItem[]`.
 *
 * FRAMEWORK-FREE: plain TypeScript — no
 * React, no window, no storage. Every function is TOTAL (a bad/missing/corrupt input degrades to
 * a safe value, never a throw).
 *
 * FIXED TEMPLATE + user-added items, no empty state: unlike the journal/expenses/favorites
 * domains (which start empty), this domain seeds a fixed built-in template on first load.
 * `toggleItem` is the only mutator for that seeded content. `addItem`/`removeItem` (#227, amending
 * D-201) let the traveler append their own items and remove ANY item, template or custom — still
 * one flat `PackingItem[]` in the same gateway slot, no new domain, no sync. A custom item is
 * bucketed into the existing `universal` category rather than a new 4th category value — D-201's
 * closed 3-value union and its `isPackingCategory`/`CATEGORY_META`/`CATEGORY_ORDER` consumers are
 * untouched, the smaller diff for what is, functionally, just more universal-leg gear.
 */

export type PackingCategory = 'nepal' | 'japan' | 'universal';

export interface PackingItem {
  id: string;
  label: string;
  category: PackingCategory;
  checked: boolean;
}

const CATEGORIES: readonly PackingCategory[] = ['nepal', 'japan', 'universal'];

/** Type guard: the value is one of the 3 canonical categories. */
export function isPackingCategory(v: unknown): v is PackingCategory {
  return typeof v === 'string' && (CATEGORIES as readonly string[]).includes(v);
}

/**
 * The built-in packing template (30 items — 10 universal, 10 Nepal-leg, 10 Japan-leg), all
 * unchecked. Realistic gear/clothing/toiletries for a Dec 9 Nepal → Japan trip (-style
 * static content, no live data). Ids are stable kebab-case strings — the persistence key.
 * The template only seeds an ABSENT slot (see `loadPacking`); a row added here reaches fresh
 * installs and "restore the checklist", never an already-saved list. Append new rows, never
 * renumber or reuse an id.
 */
export const DEFAULT_TEMPLATE: readonly PackingItem[] = [
  // ── Universal (both legs) ────────────────────────────────────────────────
  { id: 'universal-passport-copies', label: 'Passport + printed/digital copies', category: 'universal', checked: false },
  { id: 'universal-travel-insurance', label: 'Travel insurance documents', category: 'universal', checked: false },
  { id: 'universal-phone-charger', label: 'Phone charger + cable', category: 'universal', checked: false },
  { id: 'universal-power-adapter', label: 'Plug adapters — Nepal 230 V type C/D/M, Japan 100 V type A/B', category: 'universal', checked: false },
  { id: 'universal-water-bottle', label: 'Reusable water bottle', category: 'universal', checked: false },
  { id: 'universal-first-aid', label: 'First-aid kit + basic medications (check Japan medicine rules) + N95 masks (Kathmandu dust and smog)', category: 'universal', checked: false },
  { id: 'universal-sunglasses', label: 'Sunglasses', category: 'universal', checked: false },
  { id: 'universal-daypack', label: 'Daypack / small backpack + headlamp + hand towel', category: 'universal', checked: false },
  { id: 'universal-toiletries', label: 'Toiletries kit', category: 'universal', checked: false },
  // The rules live in the label because PackingItem has no notes field (#253). The lower ceiling
  // one carrier flags for Jan 2027 is deliberately left out until it is more than a maybe. The
  // in-flight clause is hedged on purpose: the watt-hour limits are carrier-wide, the use-in-flight
  // ban is carrier-by-carrier and this row states only what is firm.
  { id: 'universal-power-bank', label: 'Portable battery pack — carry-on only, never checked; under 100 Wh (100-160 Wh needs airline approval, 2 max); many airlines now ban using or charging it in flight', category: 'universal', checked: false },
  // ── Nepal leg ─────────────────────────────────────────────────────────────
  { id: 'nepal-trekking-boots', label: 'Trekking boots or sturdy closed-toe shoes', category: 'nepal', checked: false },
  { id: 'nepal-base-layers', label: 'Warm base layers', category: 'nepal', checked: false },
  { id: 'nepal-down-jacket', label: 'Down jacket', category: 'nepal', checked: false },
  { id: 'nepal-sleeping-bag-liner', label: 'Sleeping bag liner', category: 'nepal', checked: false },
  { id: 'nepal-water-purification', label: 'Water purification tablets', category: 'nepal', checked: false },
  { id: 'nepal-trekking-poles', label: 'Trekking poles', category: 'nepal', checked: false },
  { id: 'nepal-sun-hat', label: 'Sun hat + buff', category: 'nepal', checked: false },
  { id: 'nepal-sunscreen', label: 'High-SPF sunscreen', category: 'nepal', checked: false },
  { id: 'nepal-cash-npr', label: 'Nepali rupees (cash)', category: 'nepal', checked: false },
  { id: 'nepal-warm-hat-gloves', label: 'Warm hat + light gloves (Nepal dawn starts, often near freezing)', category: 'nepal', checked: false },
  // ── Japan leg ─────────────────────────────────────────────────────────────
  { id: 'japan-winter-coat', label: 'Warm winter coat', category: 'japan', checked: false },
  { id: 'japan-thermal-layers', label: 'Thermal underlayers', category: 'japan', checked: false },
  { id: 'japan-walking-shoes', label: 'Comfortable walking shoes', category: 'japan', checked: false },
  { id: 'japan-pocket-wifi', label: 'Portable Wi-Fi / SIM', category: 'japan', checked: false },
  { id: 'japan-ic-card', label: 'Suica/Pasmo IC card', category: 'japan', checked: false },
  { id: 'japan-umbrella', label: 'Compact umbrella', category: 'japan', checked: false },
  { id: 'japan-gloves-scarf', label: 'Gloves + scarf', category: 'japan', checked: false },
  { id: 'japan-cash-jpy', label: 'Japanese yen (cash) + coin purse', category: 'japan', checked: false },
  { id: 'japan-slip-on-shoes', label: 'Slip-on shoes (temple visits)', category: 'japan', checked: false },
  { id: 'japan-carry-passport', label: 'Original passport on you at all times in Japan (a copy is not enough)', category: 'japan', checked: false },
] as const;

/** Plain wording for trips you make. `was` holds every shipped text it replaces, matched exactly. */
const NEUTRAL_LABELS: readonly { id: string; label: string; was: readonly string[] }[] = [
  {
    id: 'universal-power-adapter',
    label: 'Plug adapters',
    was: ['Plug adapters — Nepal 230 V type C/D/M, Japan 100 V type A/B'],
  },
  {
    id: 'universal-first-aid',
    label: 'First-aid kit + basic medications (check the medicine rules where you are going)',
    was: [
      'First-aid kit + basic medications (check Japan medicine rules) + N95 masks (Kathmandu dust and smog)',
      'First-aid kit + basic medications + N95 masks (Kathmandu dust and smog)',
    ],
  },
];

/** A row with its label in plain wording. A label the traveler edited is returned as it is. */
export function neutralItem(item: PackingItem): PackingItem {
  const hit = NEUTRAL_LABELS.find((n) => n.id === item.id && n.was.includes(item.label));
  return hit ? { ...item, label: hit.label } : item;
}

/**
 * Coerce any parsed-from-storage value into a valid `PackingItem`, or `null` when too malformed
 * to salvage (no id, no label, or an invalid category). `checked` coerces to a strict boolean
 * (any non-`true` value reads as `false`). TOTAL.
 */
export function sanitizeItem(value: unknown): PackingItem | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Partial<Record<keyof PackingItem, unknown>>;
  if (typeof v.id !== 'string' || v.id.trim() === '') return null;
  if (typeof v.label !== 'string' || v.label.trim() === '') return null;
  if (!isPackingCategory(v.category)) return null;
  return { id: v.id, label: v.label, category: v.category, checked: v.checked === true };
}

/**
 * Normalize an unknown (a parsed storage slot) into a valid `PackingItem[]`, deduped by id (last
 * write wins). Returns `fallback` (the built-in template, by convention) when the input is not an
 * array or sanitizes down to zero items — this is the "seed the template on first load / corrupt
 * slot" path. TOTAL — never throws.
 */
export function sanitizeItems(value: unknown, fallback: readonly PackingItem[] = DEFAULT_TEMPLATE): PackingItem[] {
  if (!Array.isArray(value)) return [...fallback];
  const byId = new Map<string, PackingItem>();
  for (const raw of value) {
    const item = sanitizeItem(raw);
    if (item !== null) byId.set(item.id, item);
  }
  if (byId.size === 0) return [...fallback];
  return Array.from(byId.values());
}

/** Flip the `checked` flag for `id`. Returns a NEW array; a non-matching id is a no-op. TOTAL. */
export function toggleItem(items: readonly PackingItem[], id: string): PackingItem[] {
  const list = Array.isArray(items) ? items : [];
  return list.map((item) => (item.id === id ? { ...item, checked: !item.checked } : item));
}

/**
 * Append a new custom item (#227), category always `universal` (see the module doc for why there
 * is no 4th category). The caller injects `id` (this core stays id-agnostic, mirroring
 * `addExpense`'s `id`/`createdAt` injection). A blank/whitespace-only label or a missing id is a
 * no-op — returns a NEW array regardless. TOTAL.
 */
export function addItem(items: readonly PackingItem[], label: string, id: string): PackingItem[] {
  const list = Array.isArray(items) ? items : [];
  const trimmed = typeof label === 'string' ? label.trim() : '';
  if (trimmed === '' || typeof id !== 'string' || id.trim() === '') return [...list];
  return [...list, { id, label: trimmed, category: 'universal', checked: false }];
}

/** Remove an item — fixed-template or custom — by id. Returns a NEW array; a non-matching id is a
 * no-op. TOTAL. */
export function removeItem(items: readonly PackingItem[], id: string): PackingItem[] {
  const list = Array.isArray(items) ? items : [];
  return list.filter((item) => item.id !== id);
}

/**
 * Put a removed item back where it was — the undo of `removeItem`. NOT `addItem`: that mints a
 * `universal`/unchecked row, which would move a leg item into the wrong group and drop its packed
 * state. An out-of-range `index` appends; an id already present is a no-op. Returns a NEW array.
 * TOTAL.
 */
export function restoreItem(items: readonly PackingItem[], item: PackingItem, index: number): PackingItem[] {
  const list = Array.isArray(items) ? items : [];
  const restored = sanitizeItem(item);
  if (restored === null || list.some((i) => i.id === restored.id)) return [...list];
  const at = Number.isInteger(index) && index >= 0 && index <= list.length ? index : list.length;
  return [...list.slice(0, at), restored, ...list.slice(at)];
}

/** `{ checked, total }` packed count across `items` (e.g. for a "12/28 packed" indicator). Pure. */
export function packingProgress(items: readonly PackingItem[]): { checked: number; total: number } {
  const list = Array.isArray(items) ? items : [];
  return { checked: list.filter((i) => i.checked).length, total: list.length };
}
