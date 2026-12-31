// Exchange rates from Frankfurter: free, keyless, no account, called from the browser.
//
// A fetched rate stays in this device's cache (gateway key 38). It is global, not trip data, so the
// key is app-scoped and no trip wipe touches it. The rates saved with a trip live in the budget
// model and always win; see `hooks/use-rates.ts`.
//
// Total: a failed or offline request falls back to the last fetched rate, or to `unavailable`.

import { readJson, readString, writeJson, STORAGE_KEYS } from '@/core/storage/gateway';
import { RATES_CHANGED_EVENT } from '@/core/storage/events';
import { LOCAL_CURRENCIES } from '@/core/budget/model';

const RATES_URL = 'https://api.frankfurter.dev/v2/rates?base=USD';

/** Without a ceiling a stalled connection never settles and the reader stays in its loading state. */
const RATE_TIMEOUT_MS = 8_000;

const RATE_MAX_AGE_MS = 12 * 60 * 60_000;

/** The last fetched USD-anchored rate of one currency. */
export interface CurrencyRateNow {
  currency: string;
  /** Units of `currency` per 1 USD. */
  rate: number;
  /** ISO date the rate is as-of. Each currency has its own. */
  asOf: string;
  /** True when a refresh was due and could not be made. */
  stale: boolean;
  /** ISO timestamp the value was fetched. */
  fetchedAt: string;
}

export type CurrencyRateResult =
  | { status: 'ok'; data: CurrencyRateNow }
  | { status: 'unavailable'; currency: string };

export type RateMap = Partial<Record<string, CurrencyRateNow>>;

function isUsable(rate: unknown, asOf: unknown): boolean {
  return (
    typeof rate === 'number' && Number.isFinite(rate) && rate > 0 &&
    typeof asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asOf) && !Number.isNaN(Date.parse(asOf))
  );
}

let read: { raw: string | null; rates: RateMap } = { raw: null, rates: {} };

/** Every rate fetched so far, without damaged entries. The same object until the cache changes. */
export function readRates(): RateMap {
  const raw = readString('local', STORAGE_KEYS.currencyRateCache);
  if (raw !== read.raw) {
    const map = readJson<RateMap>('local', STORAGE_KEYS.currencyRateCache, {});
    read = { raw, rates: Object.fromEntries(Object.entries(map).filter(([, e]) => isUsable(e?.rate, e?.asOf))) };
  }
  return read.rates;
}

/** Fetched in the last 12 hours. A time in the future (the clock was moved) does not count. */
export function isFresh(entry: CurrencyRateNow | undefined): boolean {
  const age = Date.now() - Date.parse(entry?.fetchedAt ?? '');
  return age >= 0 && age < RATE_MAX_AGE_MS;
}

/** Read a `/v2/rates` body: an array with a date per row. Metals, crypto and bad rows are skipped. */
export function parseRates(json: unknown): Record<string, { rate: number; asOf: string }> {
  const out: Record<string, { rate: number; asOf: string }> = {};
  if (!Array.isArray(json)) return out;
  for (const row of json) {
    const { base, quote, rate, date } = (row ?? {}) as Record<string, unknown>;
    if (base !== 'USD' || !LOCAL_CURRENCIES.includes(quote as string) || !isUsable(rate, date)) continue;
    out[quote as string] = { rate: rate as number, asOf: date as string };
  }
  return out;
}

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

async function load(fetchImpl: typeof fetch): Promise<RateMap> {
  try {
    if (isOffline()) return {};
    // `no-cache`: a copy from the browser's HTTP cache would be recorded as fetched just now.
    const res = await fetchImpl(RATES_URL, { cache: 'no-cache', signal: AbortSignal.timeout(RATE_TIMEOUT_MS) });
    if (!res.ok) return {};
    const fetchedAt = new Date().toISOString();
    const fetched: RateMap = {};
    for (const [currency, row] of Object.entries(parseRates(await res.json()))) {
      fetched[currency] = { currency, ...row, stale: false, fetchedAt };
    }
    if (Object.keys(fetched).length === 0) return {};
    writeJson('local', STORAGE_KEYS.currencyRateCache, { ...readRates(), ...fetched });
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(RATES_CHANGED_EVENT));
    return fetched;
  } catch {
    return {};
  }
}

let inFlight: Promise<RateMap> | null = null;

/** Fetch every rate in one request, shared by all callers waiting for it. Empty on any failure. */
function fetchRates(fetchImpl: typeof fetch): Promise<RateMap> {
  inFlight ??= load(fetchImpl).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Refresh the cache when any of `codes` was not fetched in the last 12 hours. Never rejects. */
export async function refreshRates(codes: readonly string[], fetchImpl: typeof fetch = fetch): Promise<void> {
  const rates = readRates();
  if (codes.some((c) => !isFresh(rates[c]))) await fetchRates(fetchImpl);
}

/**
 * The USD→`currency` rate: the cached one while it is under 12 hours old, else a fetched one, else
 * the last one marked `stale`, else `unavailable`. Never rejects. `fetchImpl` is for tests.
 */
export async function fetchCurrencyRate(
  currency: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CurrencyRateResult> {
  if (currency === 'USD') {
    const fetchedAt = new Date().toISOString();
    return {
      status: 'ok',
      data: { currency, rate: 1, asOf: fetchedAt.slice(0, 10), stale: false, fetchedAt },
    };
  }
  const cached = readRates()[currency];
  if (cached && isFresh(cached) && !isOffline()) return { status: 'ok', data: { ...cached, stale: false } };
  const fetched = (await fetchRates(fetchImpl))[currency];
  if (fetched) return { status: 'ok', data: fetched };
  return cached ? { status: 'ok', data: { ...cached, stale: true } } : { status: 'unavailable', currency };
}
