// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fetchCurrencyRate, parseRates, type CurrencyRateNow } from '@/lib/currency-rate';
import { STORAGE_KEYS } from '@/core/storage/gateway';

/**
 * Frankfurter currency-rate client. DETERMINISTIC: `fetch` is mocked, the pure parser
 * takes fixed inputs, and the cache round-trips through jsdom localStorage. NO live network is
 * ever touched.
 *
 * What this proves:
 *   - `parseRates` maps a captured Frankfurter body → { rate, asOf } per code and rejects
 *     malformed bodies. More of it is in components/__tests__/live-rates.test.tsx.
 *   - `fetchCurrencyRate` write-throughs a fresh value to its own localStorage cache.
 *   - the offline path (fetch rejects / non-200 / missing symbol) returns the CACHED last-good
 *     value (stale:true).
 *   - no-cache + failed fetch → the typed `unavailable` state (never throws).
 *   - a corrupted cache entry (malformed JSON) degrades to an empty cache, not a crash.
 */

const FRANKFURTER_JPY_FIXTURE = [{ date: '2026-07-15', base: 'USD', quote: 'JPY', rate: 155.32 }];

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

describe('parseRates (pure)', () => {
  it('maps a captured Frankfurter body into a rate + as-of date', () => {
    expect(parseRates(FRANKFURTER_JPY_FIXTURE)).toEqual({ JPY: { rate: 155.32, asOf: '2026-07-15' } });
  });

  it('is empty on a malformed body', () => {
    const row = FRANKFURTER_JPY_FIXTURE[0];
    for (const bad of [{}, null, [], [{ ...row, date: undefined }], [{ ...row, rate: 'x' }], [{ ...row, rate: -5 }]]) {
      expect(parseRates(bad)).toEqual({});
    }
  });
});

describe('fetchCurrencyRate (total; write-through + offline fallback)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('fresh: successful fetch write-throughs to the cache and returns stale:false', async () => {
    const fetchImpl = async () => jsonResponse(FRANKFURTER_JPY_FIXTURE);
    const result = await fetchCurrencyRate('JPY', fetchImpl);
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.data.rate).toBe(155.32);
      expect(result.data.asOf).toBe('2026-07-15');
      expect(result.data.stale).toBe(false);
    }
    const cached = JSON.parse(localStorage.getItem('nepal_japan_currency_rate_cache')!);
    expect(cached.JPY.rate).toBe(155.32);
  });

  it('#54B — the request carries an abort signal (a stalled connection settles at the ceiling, never hangs)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(FRANKFURTER_JPY_FIXTURE));
    await fetchCurrencyRate('JPY', fetchMock as unknown as typeof fetch);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Asserted on the init object — the URL is deliberately unaffected (still keyless).
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(fetchMock.mock.calls[0][0]).not.toMatch(/api[_-]?key|apikey|appid|token=/i);
  });

  it('stale: a failed fetch 12 hours after a prior success returns the cached value tagged stale:true', async () => {
    const past = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12 * 3_600_000);
    await fetchCurrencyRate('JPY', async () => jsonResponse(FRANKFURTER_JPY_FIXTURE));
    const result = await fetchCurrencyRate('JPY', async () => {
      throw new Error('offline');
    });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.data.rate).toBe(155.32);
      expect(result.data.stale).toBe(true);
    }
    past.mockRestore();
  });

  it('#980 — offline, a 200 answered from the service worker cache is not trusted: cached value comes back stale', async () => {
    await fetchCurrencyRate('JPY', async () => jsonResponse(FRANKFURTER_JPY_FIXTURE));
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(FRANKFURTER_JPY_FIXTURE));
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const result = await fetchCurrencyRate('JPY', fetchMock as unknown as typeof fetch);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.status === 'ok' && result.data.stale).toBe(true);
    } finally {
      onLine.mockRestore();
    }
  });

  it('absent: no cache + failed fetch → unavailable, never throws', async () => {
    const result = await fetchCurrencyRate('JPY', async () => {
      throw new Error('offline');
    });
    expect(result).toEqual({ status: 'unavailable', currency: 'JPY' });
  });

  it('absent: no cache + a 200 response missing the requested symbol → unavailable', async () => {
    const result = await fetchCurrencyRate('EUR', async () => jsonResponse(FRANKFURTER_JPY_FIXTURE));
    expect(result).toEqual({ status: 'unavailable', currency: 'EUR' });
  });

  it('USD: short-circuits to the identity rate WITHOUT ever calling fetch or touching the cache (#99)', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetchImpl must never be called for USD');
    });
    const result = await fetchCurrencyRate('USD', fetchImpl as unknown as typeof fetch);
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.data.currency).toBe('USD');
      expect(result.data.rate).toBe(1);
      expect(result.data.stale).toBe(false);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(localStorage.getItem('nepal_japan_currency_rate_cache')).toBeNull();
  });

  it('NPR (#951): requested like any other code, never derived', async () => {
    const body = [...FRANKFURTER_JPY_FIXTURE, { date: '2026-11-01', base: 'USD', quote: 'NPR', rate: 151.92 }];
    const result = await fetchCurrencyRate('NPR', async () => jsonResponse(body));
    expect(result).toMatchObject({ status: 'ok', data: { rate: 151.92, asOf: '2026-11-01', stale: false } });
  });

  it('NPR: fetch fails and nothing cached → unavailable, no built-in figure', async () => {
    const result = await fetchCurrencyRate('NPR', async () => {
      throw new Error('offline');
    });
    expect(result).toEqual({ status: 'unavailable', currency: 'NPR' });
  });

  it('NPR: fetch fails with a prior cached value → the cache wins over the reference, stale', async () => {
    const seeded: Record<string, CurrencyRateNow> = {
      NPR: { currency: 'NPR', rate: 138.1, asOf: '2026-07-01', stale: false, fetchedAt: 'x' },
    };
    localStorage.setItem('nepal_japan_currency_rate_cache', JSON.stringify(seeded));
    const result = await fetchCurrencyRate('NPR', async () => {
      throw new Error('offline');
    });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.data.rate).toBe(138.1);
      expect(result.data.stale).toBe(true);
    }
  });

  it('absent: a non-200 response with no cache → unavailable, never throws', async () => {
    const result = await fetchCurrencyRate('JPY', async () => jsonResponse({}, false, 500));
    expect(result).toEqual({ status: 'unavailable', currency: 'JPY' });
  });

  it('malformed: a corrupted cache entry degrades to an empty cache (unavailable), not a crash', async () => {
    localStorage.setItem('nepal_japan_currency_rate_cache', '{not valid json');
    const result = await fetchCurrencyRate('JPY', async () => {
      throw new Error('offline');
    });
    expect(result).toEqual({ status: 'unavailable', currency: 'JPY' });
  });

  it('A-26: the cache now reads/writes through the gateway registry key, same literal as before', async () => {
    expect(STORAGE_KEYS.currencyRateCache).toBe('nepal_japan_currency_rate_cache');
    await fetchCurrencyRate('JPY', async () => jsonResponse(FRANKFURTER_JPY_FIXTURE));
    const cached = JSON.parse(localStorage.getItem(STORAGE_KEYS.currencyRateCache)!);
    expect(cached.JPY.rate).toBe(155.32);
  });

  it('per-currency: caching JPY does not evict a previously cached NPR entry', async () => {
    // Seed an NPR cache entry directly (as if a prior successful fetch happened).
    const seeded: Record<string, CurrencyRateNow> = {
      NPR: { currency: 'NPR', rate: 138.1, asOf: '2026-07-14', stale: false, fetchedAt: 'x' },
    };
    localStorage.setItem('nepal_japan_currency_rate_cache', JSON.stringify(seeded));

    await fetchCurrencyRate('JPY', async () => jsonResponse(FRANKFURTER_JPY_FIXTURE));

    const map = JSON.parse(localStorage.getItem('nepal_japan_currency_rate_cache')!);
    expect(map.NPR.rate).toBe(138.1);
    expect(map.JPY.rate).toBe(155.32);
  });
});
