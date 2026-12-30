'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ratePerUsd, type CurrencyCode, type Rates } from '@/core/budget/model';
import { RATES_CHANGED_EVENT } from '@/core/storage/events';
import { useOnline } from '@/hooks/use-online';
import { useRefreshKey } from '@/hooks/use-refresh-key';
import { isFresh, readRates, refreshRates, type RateMap } from '@/lib/currency-rate';

export interface RatesInUse {
  /**
   * The rates saved with the trip, then the last fetched ones. Only for converting: put into the
   * budget model, a fetched rate would be saved and synced as if someone had typed it.
   */
  rates: Rates;
  /** The date of each fetched rate in `rates`. Empty when only saved ones are used. */
  asOf: Partial<Record<CurrencyCode, string>>;
  /** The fetched rates are the last known ones: offline, or a refresh is due. */
  last: boolean;
  /** The first refresh has not settled, so a missing rate may still arrive. */
  loading: boolean;
}

const NO_RATES: RateMap = {};

function subscribe(onChange: () => void): () => void {
  window.addEventListener(RATES_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(RATES_CHANGED_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** Rates for `codes` (see `codesToConvert`). Fetches only when one is not saved with the trip. */
export function useRates(saved: Rates, codes: readonly CurrencyCode[]): RatesInUse {
  const unsaved = codes.filter((c) => ratePerUsd(saved, c) === null).sort().join(' ');
  const fetched = useSyncExternalStore(subscribe, readRates, () => NO_RATES);
  const online = useOnline();
  const refreshKey = useRefreshKey();
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (unsaved) void refreshRates(unsaved.split(' ')).then(() => setSettled(true));
  }, [unsaved, refreshKey]);

  return useMemo(() => {
    const out: RatesInUse = { rates: { ...saved }, asOf: {}, last: false, loading: unsaved !== '' && online && !settled };
    for (const code of unsaved ? unsaved.split(' ') : []) {
      const entry = fetched[code];
      if (!entry) continue;
      out.rates[code] = entry.rate;
      out.asOf[code] = entry.asOf;
      if (!online || !isFresh(entry)) out.last = true;
    }
    return out;
  }, [saved, unsaved, fetched, online, settled]);
}

/** "Rate of 26 Dec 2026", with the oldest of several dates; `null` without one. */
export function rateDateText(dates: readonly (string | undefined)[], last: boolean): string | null {
  const [oldest] = dates.filter(Boolean).sort();
  if (!oldest) return null;
  const d = new Date(`${oldest}T12:00:00`);
  const date = `${d.getDate()} ${d.toLocaleDateString('en-US', { month: 'short' })} ${d.getFullYear()}`;
  return last ? `Last rate, ${date}` : `Rate of ${date}`;
}
