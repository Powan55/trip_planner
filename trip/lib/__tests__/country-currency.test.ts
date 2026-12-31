import { describe, it, expect } from 'vitest';
import { LOCAL_CURRENCIES } from '@/core/budget/model';
import { currencyForCountry } from '@/lib/country-currency';
import { ISO_COUNTRY_CODES } from '@/lib/iso-countries';

describe('the usual currency of a country', () => {
  it('is known for every country but Antarctica, and is one the budget can use', () => {
    // Unknown falls back to USD, so those that really use it are listed.
    const usd = ISO_COUNTRY_CODES.filter((code) => currencyForCountry(code) === 'USD');
    expect(ISO_COUNTRY_CODES).toHaveLength(249);
    expect(usd.sort()).toEqual(
      'AQ AS BQ EC FM GU IO MH MP PR PW SV TC TL UM US VG VI'.split(' '),
    );
    const used = new Set(ISO_COUNTRY_CODES.map(currencyForCountry));
    expect([...used].filter((c) => !LOCAL_CURRENCIES.includes(c))).toEqual([]);
    expect(used.size).toBe(LOCAL_CURRENCIES.length);
  });

  it('is USD for a code nobody knows', () => {
    for (const code of ['', 'ZZ', 'USD', 'PE|']) expect(currencyForCountry(code)).toBe('USD');
    expect(currencyForCountry('XK')).toBe('EUR');
  });
});
