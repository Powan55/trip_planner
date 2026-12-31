/**
 * Trip-budget domain model + pure money math.
 *
 * FRAMEWORK-FREE: this module is pure TypeScript — no React, no window,
 * no next, no firebase, no fetch, no clock, no storage. Every function is TOTAL (a bad /
 * NaN / negative / missing input degrades to a safe number, never a throw) so the panel
 * can never render `NaN` and the store never crashes on a corrupt slot. The React panel
 * lives in `components/budget-panel.tsx`; the persistence lives behind the typed storage
 * gateway (`core/storage/gateway.ts`, key 10). This file owns only the SHAPE + the math.
 *
 * ── The currency model (a reversible, recorded design choice) ────────────────────────────
 * The trip has two legs by country: Nepal (local currency NPR) and Japan (local
 * currency JPY). Each leg's budget + per-category budgets are entered and STORED in that
 * leg's LOCAL currency. An expense carries its own `currency`; without one it is in its leg's.
 * A single `homeCurrency` (default USD) is the unified DISPLAY currency for the roll-up totals.
 *
 * Rates are stored as **units of local currency per 1 USD** (USD is the fixed internal
 * anchor; `rate(USD) === 1`). This makes switching the display currency PRESENTATION-ONLY
 * and non-destructive: the stored amounts + rates never change when you toggle home
 * currency, only how the totals are expressed. Conversion always routes local → USD → home:
 *
 * localToUsd(amount, cur) = amount / rate[cur] // rate[USD] = 1
 * usdToHome(usd, home) = usd * rate[home]
 * convert(amount, from, home) = amount / rate[from] * rate[home]
 *
 * The model holds only the rates typed for the trip. The last fetched ones stay beside it
 * (`hooks/use-rates.ts`) and are passed in as `rates`; without either there is no conversion.
 *
 * ── The rollup shape ───────────────────────────────────────────────
 * `rollUp()` returns a `budget` and a `spent` for every leg + category + the grand total.
 * In there are no logged expenses yet, so `spent` is always 0 and `remaining === budget`.
 * will feed a `spentByLeg`/`spentByCategory` map into the SAME shape (see the optional
 * `spent` arg) so expense logging subtracts without a reshape — `remaining` and the burn-rate
 * needs are already computed here.
 */

import type { ItineraryCategory } from '@/lib/trip-data';
import { getActiveTrip } from '@/core/trips';

// ── Types ───────────────────────────────────────────────────────────────────
/** Any ISO 4217 code. Stored codes are never checked against a list. */
export type CurrencyCode = string;
// a leg id is a generic `string` (=== DayPlan.country). The DEFAULT pack's ids are still
// exactly 'nepal' | 'japan'; a custom single-leg trip's id is 'main'. `LEGS` / `legCurrency` are
// DERIVED from the active pack's legs (below) rather than hardcoded, so the same math serves any
// pack while the default-pack derivation stays byte-identical (the budget suites are the gate).
export type Leg = string; // === DayPlan.country

/**
 * The active pack's leg ids, in order — resolved ONCE at module load (a trip switch is a full
 * reload, so there is no cache to invalidate). For the DEFAULT pack this is
 * `['nepal', 'japan']`; for a custom trip it is `['main']`.
 */
export const LEGS: readonly Leg[] = getActiveTrip().legs.map((l) => l.id);

/**
 * Type guard: the value is one of the ACTIVE pack's legs. Lives HERE, next to `LEGS` (its only
 * source), so `core/budget/expenses.ts` and `core/budget/burn-rate.ts` share one definition rather
 * than each keeping a private copy.
 *
 * Note where it is and is NOT applied: the read/write sanitizers deliberately do NOT use it (an
 * unrecognised leg is kept verbatim — see `sanitizeExpense`), while every AGGREGATE does, so a
 * retained foreign-leg row is never added to an amount in another currency.
 */
export function isLeg(value: unknown): value is Leg {
  return typeof value === 'string' && LEGS.includes(value);
}

export type HomeCurrency = CurrencyCode;

/** The currencies a trip leg or the home/display choice can be set to: those the rate service has. */
export const LOCAL_CURRENCIES: readonly CurrencyCode[] = [
  'USD', 'NPR', 'JPY',
  'EUR', 'GBP', 'INR', 'AUD', 'CAD', 'THB',
  ...('AED AFN ALL AMD AOA ARS AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CDF '
    + 'CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB FJD FKP GEL GHS GIP GMD GNF GTQ '
    + 'GYD HKD HNL HTG HUF IDR ILS IQD IRR ISK JMD JOD KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP '
    + 'LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NZD '
    + 'OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD '
    + 'SSP STN SYP SZL TJS TMT TND TOP TRY TTD TWD TZS UAH UGX UYU UZS VES VND VUV WST XAF XCD XCG '
    + 'XOF XPF YER ZAR ZMW ZWG'
  ).split(' '),
];
export const CURRENCIES: readonly HomeCurrency[] = LOCAL_CURRENCIES;

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value);
}

// A table, not `Intl`: every device must round a debt the same way, and engines disagree.
// NPR, INR and THB are whole here although ISO gives them two decimals.
const WHOLE_CURRENCIES =
  'NPR INR THB BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF'.split(' ');
const MILLI_CURRENCIES = 'BHD IQD JOD KWD LYD OMR TND'.split(' ');

/** Decimals a currency is entered, rounded and shown with. */
export function currencyDigits(cur: CurrencyCode): 0 | 2 | 3 {
  if (WHOLE_CURRENCIES.includes(cur)) return 0;
  return MILLI_CURRENCIES.includes(cur) ? 3 : 2;
}

/** Each leg's fixed LOCAL currency, derived from the active pack. (After the lists it reads.) */
const LEG_CURRENCY: Record<Leg, CurrencyCode> = Object.fromEntries(
  getActiveTrip().legs.map((l) => [l.id, normalizeLegCurrency(l.currency)]),
);

/**
 * The 10 canonical itinerary categories — reused for per-category budgets, and the set
 * `isCategory` (core/budget/expenses.ts) uses to exclude foreign categories from per-category
 * rollups. Unrecognized categories are retained as valid strings (#150); only a non-string or
 * empty category is unsalvageable and causes the expense to be rejected.
 *
 * NO `: readonly ItineraryCategory[]` annotation here, and that absence is load-bearing, not an
 * omission: adding one back WIDENS this array's type to the full `ItineraryCategory`
 * union, which makes `typeof BUDGET_CATEGORIES[number]` equal `ItineraryCategory` itself — so the
 * `Exclude` guard below becomes unconditionally `never` and can NEVER fire, while still compiling
 * clean and reading as coverage. `as const satisfies` keeps the literal 10-string tuple type (so
 * the guard has something narrower than the union to compare against) while still checking every
 * member is a valid `ItineraryCategory`.
 */
export const BUDGET_CATEGORIES = [
  'sightseeing',
  'food',
  'photography',
  'shopping',
  'nature',
  'cultural',
  'transportation',
  'hotel',
  'free',
  'nightlife',
] as const satisfies readonly ItineraryCategory[];
// Fails to compile — naming the offending category in the error — if `ItineraryCategory` gains a
// member absent from `BUDGET_CATEGORIES` (the direction `satisfies` above misses; same shape as
// lib/concierge-ops.ts / worker/src/providers.ts). Also fires if a member is DROPPED from this
// list while `ItineraryCategory` keeps it. This replaces a runtime test
// (lib/__tests__/budget-model.test.ts) that compared this array against a hardcoded copy of
// itself with NO tie to `ItineraryCategory` — impossible to fix at runtime since types are erased;
// this compile-time guard is the actual mechanism.
type _MissingFromBudgetCategories = Exclude<ItineraryCategory, (typeof BUDGET_CATEGORIES)[number]>;
const _assertNoMissingBudgetCategories: _MissingFromBudgetCategories extends never
  ? true
  : _MissingFromBudgetCategories = true;

/** Units per 1 USD, keyed by currency code. */
export type Rates = Partial<Record<string, number>>;

/**
 * The persisted budget model (typed storage gateway key 10). `version` is a cheap internal
 * forward-compat marker for (NOT the Vault envelope version — the budget is its
 * own domain, no migration). All amounts are in each leg's LOCAL currency.
 */
export interface BudgetModel {
  version: 1;
  /** Display/roll-up currency (default USD). Presentation-only — see the header note. */
  homeCurrency: CurrencyCode;
  /** Rates saved with the trip, in units per 1 USD (the fixed anchor). Never a fetched one. */
  rates: Rates;
  /** Total budget per leg, in that leg's LOCAL currency (Nepal→NPR, Japan→JPY). */
  legBudgets: Record<Leg, number>;
  /** Optional per-category budgets per leg, in the leg's LOCAL currency. */
  categoryBudgets: Partial<Record<Leg, Partial<Record<ItineraryCategory, number>>>>;
  /**
   * Sync v2 per-field HLC map — ADDITIVE + OPTIONAL. Absent on a dormant/local-only
   * model (byte-identity: field stamping is gated on `isRemoteConfigured()`). Present ⇒ each
   * changed leaf path (a `flattenBudget` key) carries the HLC of its last edit, so a per-field LWW
   * merge (`mergeBudget`) converges two peers editing DIFFERENT fields. `normalizeModel` PRESERVES
   * it when present and tolerates it absent.
   */
  sync?: { fieldHlc: Record<string, string> };
}

// ── Defaults ─────────────────────────────────────────────────────────────────
/** The default model a fresh visitor sees (no budgets set yet, USD display). `legBudgets`
 * is keyed by the ACTIVE pack's legs — `{ nepal: 0, japan: 0 }` for the default pack. */
export const DEFAULT_BUDGET: BudgetModel = {
  version: 1,
  homeCurrency: 'USD',
  rates: {},
  legBudgets: Object.fromEntries(LEGS.map((leg) => [leg, 0])),
  categoryBudgets: {},
};

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** The fixed LOCAL currency of a leg, derived from the active pack (Nepal→NPR, Japan→JPY). Total. */
export function legCurrency(leg: Leg): CurrencyCode {
  // `?? 'USD'` never fired for a prototype key name ('toString', 'valueOf', 'constructor'):
  // the lookup returns a FUNCTION, not undefined, which is no currency code and has no rate.
  // Own-key form, same as lib/city-coords.ts:55. D-307.
  return Object.prototype.hasOwnProperty.call(LEG_CURRENCY, leg) ? LEG_CURRENCY[leg] : 'USD';
}

/**
 * Coerce any input to a safe, finite, non-negative number. `''`/`NaN`/`null`/`Infinity`/a
 * negative value all become 0 — the TOTAL guard that keeps every downstream number clean and
 * off-screen `NaN` impossible. Exported so the panel can sanitize a controlled input the same way.
 */
export function safeAmount(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

/** Largest amount the entry forms accept. Input-only; stored/imported values are never capped. */
export const MAX_AMOUNT = 1_000_000_000;

/**
 * Parse a typed expense amount: rounded to what `formatMoney` shows for `cur` (`currencyDigits`)
 * so stored == displayed, and 0 < n <= MAX_AMOUNT. Returns null when unusable (blank,
 * junk, <= 0, too big, or rounds to 0, e.g. 0.001).
 */
export function parseAmountInput(raw: string, cur: CurrencyCode): number | null {
  if (raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const unit = 10 ** currencyDigits(cur);
  const r = Math.round(n * unit) / unit;
  return r > 0 && r <= MAX_AMOUNT ? r : null;
}

/**
 * A rate must be a FINITE POSITIVE number (a 0 or negative rate would divide-by-zero / flip
 * signs). A bad rate gives `fallback`.
 */
export function safeRate(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

/**
 * Units of local currency per 1 USD: the given rate, else `null`. USD is the anchor (1). A missing
 * rate is never 1 and never another currency's rate.
 */
export function ratePerUsd(rates: Rates | undefined, cur: CurrencyCode): number | null {
  if (cur === 'USD') return 1;
  return safeRate(rates?.[cur], 0) || null;
}

/**
 * Convert an amount from one currency to another via the USD anchor. A bad amount → 0; `null` when
 * either side has no rate. The same code on both sides needs no rate.
 * convert(amount, from, to) = amount / rate[from] * rate[to]
 */
export function convert(
  amount: unknown,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: Rates | undefined,
): number | null {
  const a = safeAmount(amount);
  if (from === to) return a;
  const fromRate = ratePerUsd(rates, from);
  const toRate = ratePerUsd(rates, to);
  return fromRate === null || toRate === null ? null : (a / fromRate) * toRate;
}

/** The codes whose missing rate stops `from` → `to`; empty when it converts. */
export function codesWithoutRate(from: CurrencyCode, to: CurrencyCode, rates: Rates | undefined): CurrencyCode[] {
  return from === to ? [] : [from, to].filter((c) => ratePerUsd(rates, c) === null);
}

/**
 * The model with one leg's budgets converted, each rounded to what `to` is shown with. The same model
 * when that leg has none; `null` without a rate.
 */
export function convertLegBudget(
  model: BudgetModel,
  leg: Leg,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: Rates | undefined,
): BudgetModel | null {
  const total = safeAmount(model.legBudgets[leg]);
  const categories = Object.entries(model.categoryBudgets[leg] ?? {}).filter(([, amount]) => safeAmount(amount) > 0);
  if (total === 0 && categories.length === 0) return model;
  if (codesWithoutRate(from, to, rates).length > 0) return null;
  const unit = 10 ** currencyDigits(to);
  const converted = (amount: number) => Math.round((convert(amount, from, to, rates) ?? 0) * unit) / unit;
  return {
    ...model,
    legBudgets: { ...model.legBudgets, [leg]: converted(total) },
    categoryBudgets: {
      ...model.categoryBudgets,
      [leg]: Object.fromEntries(categories.map(([category, amount]) => [category, converted(amount)])),
    },
  };
}

/** Convert a leg-local amount into the home/display currency. `null` without a rate. */
export function legLocalToHome(
  amount: unknown,
  leg: Leg,
  home: CurrencyCode,
  rates: Rates | undefined,
): number | null {
  return convert(amount, legCurrency(leg), home, rates);
}

// ── Rollup ──────────────────────────────────────────────

/** A single budget/spent/remaining line, carried in the home currency for the grand total. */
export interface RollupLine {
  /** Budget in this leg's LOCAL currency (raw, as entered). */
  budgetLocal: number;
  /** Budget converted to the home/display currency. */
  budgetHome: number;
  /** Spent in the leg's LOCAL currency. */
  spentLocal: number;
  /** Spent in the home/display currency. */
  spentHome: number;
  /** budgetLocal − spentLocal (never below 0 clamp is NOT applied — a negative = over budget). */
  remainingLocal: number;
  /** budgetHome − spentHome. */
  remainingHome: number;
}

export interface CategoryRollup extends RollupLine {
  category: ItineraryCategory;
}

export interface LegRollup extends RollupLine {
  leg: Leg;
  currency: CurrencyCode; // the leg's local currency (NPR / JPY)
  categories: CategoryRollup[]; // only categories with a set budget or logged spend
}

export interface BudgetRollup {
  home: CurrencyCode;
  legs: LegRollup[];
  /** Grand total across both legs, expressed in the home/display currency. */
  totalBudgetHome: number;
  /** Includes `unassignedSpentHome`. */
  totalSpentHome: number;
  totalRemainingHome: number;
  /** Spend on legs this device does not know. Absent when there is none. */
  unassignedSpentHome?: number;
  /** Codes with no rate: money in them is in no home figure above. Absent when there are none. */
  missingRates?: CurrencyCode[];
}

/**
 * Optional logged-expense input. Amounts are in each leg's LOCAL currency,
 * mirroring the budget entry. Absent ⇒ nothing spent. The rollup shape is
 * IDENTICAL whether or not this is supplied, so wires expenses in with no reshape.
 */
export interface SpentInput {
  byLeg?: Partial<Record<Leg, number>>;
  byCategory?: Partial<Record<Leg, Partial<Record<ItineraryCategory, number>>>>;
  /** Spend on legs this device does not know, in USD. Absent when there is none. */
  unassigned?: number;
  /** Codes of rows left out because they could not be converted. Absent when there are none. */
  missingRates?: CurrencyCode[];
}

/**
 * The single rollup: per-leg + per-category budgets and (optionally) logged spend, plus a
 * grand total in the home currency. PURE + TOTAL — a malformed model degrades every field to
 * a safe 0. `spent` defaults to empty, so in `spent* === 0` and `remaining === budget`.
 */
export function rollUp(
  model: BudgetModel,
  spent: SpentInput = {},
  rates: Rates | undefined = model?.rates,
): BudgetRollup {
  const home = normalizeCurrency(model?.homeCurrency);
  const missing = new Set<CurrencyCode>(spent.missingRates);
  const noteMissing = (cur: CurrencyCode) => codesWithoutRate(cur, home, rates).forEach((c) => missing.add(c));

  const legs: LegRollup[] = LEGS.map((leg) => {
    const cur = legCurrency(leg);
    const budgetLocal = safeAmount(model?.legBudgets?.[leg]);
    const spentLocal = safeAmount(spent.byLeg?.[leg]);

    const catBudgets = model?.categoryBudgets?.[leg] ?? {};
    const catSpent = spent.byCategory?.[leg] ?? {};
    // Union of categories that carry a set budget OR a logged spend — the panel only shows rows
    // the user has touched (keeps the category list clean; the other 10−k stay implicit 0).
    const touched = new Set<ItineraryCategory>();
    for (const c of BUDGET_CATEGORIES) {
      if (safeAmount(catBudgets[c]) > 0 || safeAmount(catSpent[c]) > 0) touched.add(c);
    }
    const categories: CategoryRollup[] = BUDGET_CATEGORIES.filter((c) => touched.has(c)).map(
      (category) => {
        const bl = safeAmount(catBudgets[category]);
        const sl = safeAmount(catSpent[category]);
        return {
          category,
          ...line(bl, sl, cur, home, rates),
        };
      },
    );
    if (budgetLocal > 0 || spentLocal > 0 || categories.length > 0) noteMissing(cur);

    return {
      leg,
      currency: cur,
      categories,
      ...line(budgetLocal, spentLocal, cur, home, rates),
    };
  });

  const totalBudgetHome = legs.reduce((s, l) => s + l.budgetHome, 0);
  const unassignedSpentHome = convert(spent.unassigned, 'USD', home, rates) ?? 0;
  if (safeAmount(spent.unassigned) > 0) noteMissing('USD');
  const totalSpentHome = legs.reduce((s, l) => s + l.spentHome, 0) + unassignedSpentHome;

  return {
    home,
    legs,
    totalBudgetHome,
    totalSpentHome,
    totalRemainingHome: totalBudgetHome - totalSpentHome,
    ...(unassignedSpentHome > 0 ? { unassignedSpentHome } : {}),
    ...(missing.size > 0 ? { missingRates: [...missing] } : {}),
  };
}

/** Build one budget/spent/remaining line in both local + home currency. Home is 0 without a rate. */
function line(
  budgetLocal: number,
  spentLocal: number,
  cur: CurrencyCode,
  home: CurrencyCode,
  rates: Rates | undefined,
): RollupLine {
  const budgetHome = convert(budgetLocal, cur, home, rates) ?? 0;
  const spentHome = convert(spentLocal, cur, home, rates) ?? 0;
  return {
    budgetLocal,
    budgetHome,
    spentLocal,
    spentHome,
    remainingLocal: budgetLocal - spentLocal,
    remainingHome: budgetHome - spentHome,
  };
}

// ── Model sanitizers (TOTAL — turn any corrupt slot into a valid model) ───────

/** Keep any well-formed code, known here or not; anything else is USD. */
export function normalizeCurrency(value: unknown): CurrencyCode {
  return isCurrencyCode(value) ? value : 'USD';
}

/** A leg's currency: same rule and fallback as the home currency. */
export function normalizeLegCurrency(value: unknown): CurrencyCode {
  return normalizeCurrency(value);
}

/** Coerce an unknown into valid rates: any well-formed code with a finite positive rate. */
export function normalizeRates(value: unknown): Rates {
  const out: Rates = {};
  for (const [code, rate] of Object.entries(value ?? {})) {
    const r = safeRate(rate, 0);
    if (r > 0 && isCurrencyCode(code)) out[code] = r;
  }
  return out;
}

/**
 * Turn ANY parsed-from-storage value into a valid `BudgetModel` (the gateway is byte-transport
 * only; this module owns the shape, so it also owns the "make a corrupt slot safe" step). A
 * missing/garbage slot → `DEFAULT_BUDGET`; a partially-valid slot keeps its good fields and
 * defaults the rest. TOTAL — never throws.
 */
export function normalizeModel(value: unknown): BudgetModel {
  if (value === null || typeof value !== 'object') return { ...DEFAULT_BUDGET, rates: {} };
  const v = value as Partial<BudgetModel>;

  // ── Unknown leg keys are PRESERVED (a deliberate stored-schema guard) ────────────────────
  // `LEGS` is resolved ONCE at module load from whatever pack the active-trip pointer names, but
  // the storage slot OUTLIVES that resolution: a config-less join that later heals, a whole-trip
  // backup restored under a different pack, or a budget import all present leg ids this build does
  // not know. Rebuilding these maps from `LEGS` alone turned `{ main: 5000 }` into
  // `{ nepal: 0, japan: 0 }` — and since the storage adapter normalizes on WRITE as well as read,
  // that was a permanent deletion of real money on the next save, not a hidden field. So: seed
  // every active leg, and KEEP any other stored key (still `safeAmount`-coerced).
  // The retention is INERT — `rollUp` iterates `LEGS.map`, so a preserved extra key contributes to
  // no line and no total. Sync keeps these keys too: `unflattenBudget` on the way in, and
  // `modelToFields` sends one back only with the stamp it already has.
  //
  // `__proto__` is the one stored key NOT preserved (D-307 family). It arrives as a real own
  // property out of `JSON.parse`, but assigning it hits the `Object.prototype` setter rather than
  // defining a key: on `legBudgets` a number is silently swallowed, and on `categoryBudgets` an
  // object REPLACES the prototype of the map we return. Skip it in both loops.
  const legBudgetsRaw = (v.legBudgets ?? {}) as Partial<Record<Leg, unknown>>;
  const legBudgets: Record<Leg, number> = {};
  for (const [key, amt] of Object.entries(legBudgetsRaw)) {
    if (key === '__proto__') continue;
    legBudgets[key] = safeAmount(amt);
  }
  for (const leg of LEGS) legBudgets[leg] = safeAmount(legBudgetsRaw[leg]);

  const catRaw = (v.categoryBudgets ?? {}) as Partial<
    Record<Leg, Partial<Record<ItineraryCategory, unknown>>>
  >;
  const categoryBudgets: BudgetModel['categoryBudgets'] = {};
  // Same guard, same reason: iterate the UNION of the active pack's legs and the leg keys the slot
  // actually carries. Categories are still filtered to `BUDGET_CATEGORIES` and non-positive amounts
  // still dropped, so an unknown leg buys no laxity beyond keeping its own key.
  for (const leg of new Set<Leg>([...LEGS, ...Object.keys(catRaw)])) {
    if (leg === '__proto__') continue; // see above — this assignment would rewrite the prototype
    const legCats = catRaw[leg];
    if (!legCats || typeof legCats !== 'object') continue;
    const cleaned: Partial<Record<ItineraryCategory, number>> = {};
    for (const c of BUDGET_CATEGORIES) {
      const amt = safeAmount(legCats[c]);
      if (amt > 0) cleaned[c] = amt; // only persist non-zero category budgets
    }
    if (Object.keys(cleaned).length > 0) categoryBudgets[leg] = cleaned;
  }

  const result: BudgetModel = {
    version: 1,
    homeCurrency: normalizeCurrency(v.homeCurrency),
    rates: normalizeRates(v.rates),
    legBudgets,
    categoryBudgets,
  };

  // PRESERVE the additive per-field HLC map when present, sanitized to string→string.
  // A dormant/local-only model never carries `sync` (stamping is gated on isRemoteConfigured()),
  // so this branch is skipped ⇒ the dormant key-10 bytes stay byte-for-byte identical.
  const sync = (v as { sync?: unknown }).sync;
  if (sync && typeof sync === 'object') {
    const fh = (sync as { fieldHlc?: unknown }).fieldHlc;
    if (fh && typeof fh === 'object') {
      const fieldHlc: Record<string, string> = {};
      for (const [k, val] of Object.entries(fh as Record<string, unknown>)) {
        if (typeof val === 'string') fieldHlc[k] = val;
      }
      result.sync = { fieldHlc };
    }
  }
  return result;
}

// ── Formatting (pure; the panel's single source for currency display) ─────────
const CURRENCY_SYMBOL: Record<string, string> = {
  USD: '$', NPR: 'Rs', JPY: '¥', EUR: '€', GBP: '£', INR: '₹', AUD: 'A$', CAD: 'C$', THB: '฿',
};

/** Currency symbol/prefix for a code (`$`, `Rs`, `¥`), or the code itself (`KWD`). */
export function currencySymbol(cur: CurrencyCode): string {
  if (CURRENCY_SYMBOL[cur]) return CURRENCY_SYMBOL[cur];
  try {
    // Not `narrowSymbol`: it prints a plain `$` for NZD.
    const parts = new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, currencyDisplay: 'symbol' })
      .formatToParts(0);
    return parts.find((p) => p.type === 'currency')?.value ?? cur;
  } catch {
    return cur;
  }
}

/** The notice shown wherever `missingRates` leaves money out of a figure. */
export function missingRatesText(codes: readonly CurrencyCode[]): string {
  return `No rate for ${codes.join(' and ')}, so ${codes.length > 1 ? 'they are' : 'it is'} not in the total.`;
}

/**
 * Format an amount for display: grouped, with the currency's own decimals (`currencyDigits`) — a
 * whole amount renders with none (`$100`, not `$100.00`), a fractional one keeps them all
 * (`$99.60`, not `$99.6`). TOTAL — a bad amount shows as the symbol + 0, never `NaN`.
 */
export function formatMoney(amount: unknown, cur: CurrencyCode): string {
  const raw = safeAmount(amount);
  const unit = 10 ** currencyDigits(cur);
  const digits = Math.round(raw * unit) % unit === 0 ? 0 : currencyDigits(cur);
  const n = digits === 0 ? Math.round(raw) : raw;
  const grouped = n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sym = currencySymbol(cur);
  // "$1,200" / "Rs 165,600" / "KWD 2": a space after a symbol that ends in a letter.
  return /[A-Za-z]$/.test(sym) ? `${sym} ${grouped}` : `${sym}${grouped}`;
}
