import { describe, it, expect } from 'vitest';
import { ISO_COUNTRIES, ISO_COUNTRY_CODES, countryCodeOf, countryName } from '@/lib/iso-countries';

/** Where our wording is not the one Intl gives. */
const OURS: Record<string, string> = {
  AG: 'Antigua and Barbuda',
  BA: 'Bosnia and Herzegovina',
  BL: 'Saint Barthélemy',
  BQ: 'Bonaire, Sint Eustatius and Saba',
  CD: 'Democratic Republic of the Congo',
  CG: 'Republic of the Congo',
  CI: "Côte d'Ivoire",
  CV: 'Cabo Verde',
  GS: 'South Georgia and the South Sandwich Islands',
  HK: 'Hong Kong',
  HM: 'Heard Island and McDonald Islands',
  KN: 'Saint Kitts and Nevis',
  LC: 'Saint Lucia',
  MF: 'Saint Martin (French part)',
  MM: 'Myanmar',
  MO: 'Macao',
  PM: 'Saint Pierre and Miquelon',
  PN: 'Pitcairn',
  PS: 'Palestine',
  SH: 'Saint Helena, Ascension and Tristan da Cunha',
  SJ: 'Svalbard and Jan Mayen',
  ST: 'Sao Tome and Principe',
  SX: 'Sint Maarten (Dutch part)',
  TC: 'Turks and Caicos Islands',
  TT: 'Trinidad and Tobago',
  UM: 'United States Minor Outlying Islands',
  VC: 'Saint Vincent and the Grenadines',
  VI: 'United States Virgin Islands',
  WF: 'Wallis and Futuna',
};

describe('country codes', () => {
  it('has one code per country', () => {
    expect(ISO_COUNTRIES).toHaveLength(249);
    expect(ISO_COUNTRY_CODES).toHaveLength(249);
    expect(new Set(ISO_COUNTRY_CODES).size).toBe(249);
  });

  it('lines every code up with its name', () => {
    const intl = new Intl.DisplayNames(['en'], { type: 'region' });
    const different = ISO_COUNTRY_CODES.filter((code) => intl.of(code) !== countryName(code));
    expect(Object.fromEntries(different.map((code) => [code, countryName(code)]))).toEqual(OURS);
  });

  it('finds the code of a name as people type it', () => {
    expect(ISO_COUNTRIES.map(countryCodeOf)).toEqual(ISO_COUNTRY_CODES);
    const typed = {
      US: ['USA', 'us', 'United States of America'],
      GB: ['UK', ' great  britain', 'Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland'],
      AE: ['UAE'],
      TR: ['Turkey'],
      CZ: ['Czech Republic'],
      NL: ['Holland', 'The Netherlands'],
      CI: ['Ivory Coast'],
      CV: ['Cape Verde'],
      MO: ['Macau'],
    };
    expect(Object.fromEntries(Object.entries(typed).map(([code, names]) => [code, names.map(countryCodeOf)]))).toEqual(
      Object.fromEntries(Object.entries(typed).map(([code, names]) => [code, names.map(() => code)])),
    );
    expect(['Korea', 'Congo', 'America', 'Paris', ''].map(countryCodeOf)).toEqual(Array(5).fill(undefined));
  });

  it('knows no name for a code outside the list', () => {
    expect(countryName('XK')).toBeUndefined();
    expect(countryName('pe')).toBeUndefined();
  });
});
