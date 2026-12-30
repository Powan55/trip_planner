import { describe, it, expect } from 'vitest';
import { draftConfig, draftCountries, draftDays, draftProblem, type TripDraft } from '@/lib/trip-draft';
import type { ChosenPlace } from '@/components/destination-picker';
import { sanitizeTripConfig } from '@/core/trips/registry';

const place = (name: string, countryCode: string | undefined, lat: number, lng: number, country?: string): ChosenPlace => ({
  city: name,
  match: { name, countryCode, country, timezone: 'America/Lima', lat, lng },
});
const LIMA = place('Lima', 'PE', -12.04, -77.03);
const CUSCO = place('Cusco', 'PE', -13.53, -71.97);
const LA_PAZ = place('La Paz', 'BO', -16.5, -68.15);
const QUITO = place('Quito', 'EC', -0.23, -78.52);
const typed = (city: string): ChosenPlace => ({ city });
const withDays = (days: (number | undefined)[], places = [LIMA, LA_PAZ, CUSCO]) =>
  places.map((p, i) => ({ ...p, days: days[i] }));

const draft = (places: ChosenPlace[], over: Partial<TripDraft> = {}): TripDraft => ({
  undated: false,
  start: '2027-05-01',
  end: '2027-05-09',
  places,
  text: '',
  currencies: {},
  ...over,
});
const config = (d: TripDraft) => draftConfig(d, 'none');
const stopsOf = (d: TripDraft) => config(d).stops!.map((s) => [s.date?.slice(8), s.city]);
/** Per stop the name of its leg. */
const legNames = (d: TripDraft) => {
  const { legs, stops } = config(d);
  return stops!.map((s) => legs!.find((l) => l.id === s.legId)!.name);
};

describe('countries', () => {
  it('stores a leg per country and uses the first again on the way back', () => {
    const out = config(draft([LIMA, LA_PAZ, CUSCO]));
    const bolivia = out.legs![1].id;
    expect(bolivia).toMatch(/^l[0-9a-f]{8}$/);
    const tz = 'America/Lima';
    expect(out).toEqual({
      start: '2027-05-01',
      end: '2027-05-09',
      destinations: ['Lima', 'La Paz', 'Cusco'],
      vibe: 'none',
      currency: 'PEN',
      cityCoords: {
        Lima: { latitude: -12.04, longitude: -77.03 },
        'La Paz': { latitude: -16.5, longitude: -68.15 },
        Cusco: { latitude: -13.53, longitude: -71.97 },
      },
      legs: [
        { id: 'main', name: 'Peru', currency: 'PEN' },
        { id: bolivia, name: 'Bolivia', currency: 'BOB' },
      ],
      stops: [
        { date: '2027-05-01', city: 'Lima', legId: 'main', tz, countryCode: 'PE', lat: -12.04, lng: -77.03 },
        { date: '2027-05-04', city: 'La Paz', legId: bolivia, tz, countryCode: 'BO', lat: -16.5, lng: -68.15 },
        { date: '2027-05-07', city: 'Cusco', legId: 'main', tz, countryCode: 'PE', lat: -13.53, lng: -71.97 },
      ],
      updatedAt: 0,
    });
  });

  it('stores nothing that the cleaning would cut, for three countries', () => {
    const out = config(draft([LIMA, LA_PAZ, QUITO, CUSCO]));
    expect(out.legs!.map((l) => [l.name, l.currency])).toEqual([['Peru', 'PEN'], ['Bolivia', 'BOB'], ['Ecuador', 'USD']]);
    expect(new Set(out.legs!.map((l) => l.id)).size).toBe(3);
    expect(sanitizeTripConfig(out)).toEqual(out);
  });

  it.each([
    ['one country', [LIMA, typed('Nowhereville'), CUSCO], 'PEN'],
    ['typed places', [typed('Lima'), typed('La Paz')], 'USD'],
  ])('stores no legs for %s', (_label, places, currency) => {
    const out = config(draft(places));
    expect(out).not.toHaveProperty('legs');
    expect(out.stops!.some((s) => 'legId' in s)).toBe(false);
    expect(out.currency).toBe(currency);
  });

  it('puts a typed place on the leg of the place before it', () => {
    const d = draft([LIMA, LA_PAZ, typed('Nowhereville'), CUSCO]);
    expect(legNames(d)).toEqual(['Peru', 'Bolivia', 'Bolivia', 'Peru']);
    expect(draftCountries(d).map((c) => c.unknown)).toEqual([[], ['Nowhereville']]);
    expect(config(d).stops![2]).not.toHaveProperty('countryCode');
  });

  it('puts typed places that come first on the first known country', () => {
    const d = draft([typed('Nowhereville'), typed('Elsewhere'), LA_PAZ, LIMA]);
    expect(config(d).legs![0]).toEqual({ id: 'main', name: 'Bolivia', currency: 'BOB' });
    expect(legNames(d)).toEqual(['Bolivia', 'Bolivia', 'Bolivia', 'Peru']);
  });

  it('tells countries apart by code, and names one outside our list as the search does', () => {
    const names = draftCountries(
      draft([
        place('Lima', 'PE', 0, 0, 'Peru'),
        place('Cusco', 'PE', 0, 1, 'República del Perú'),
        place('Pristina', 'XK', 42.67, 21.17, 'Kosovo'),
      ]),
    ).map((c) => [c.name, c.currency]);
    expect(names).toEqual([['Peru', 'PEN'], ['Kosovo', 'EUR']]);
  });

  it('keeps a chosen currency with its country, and an early choice with the first', () => {
    const currencies = { '': 'EUR', BO: 'USD' };
    const shown = (places: ChosenPlace[]) => draftCountries(draft(places, { currencies })).map((c) => c.currency);
    expect(shown([])).toEqual(['EUR']);
    expect(shown([LIMA, LA_PAZ])).toEqual(['EUR', 'USD']);
    expect(shown([LA_PAZ, LIMA])).toEqual(['USD', 'PEN']);
  });
});

describe('days', () => {
  it.each([
    [[], [3, 3, 3]],
    [[2], [2, 3, 4]],
    [[8], [8, 1, 0]],
    [[undefined, 9], [0, 9, 0]],
    [[2, 2, 50], [2, 2, 5]],
    [[8, 2], null],
  ])('%j over nine days gives %j', (days, expected) => {
    expect(draftDays(draft(withDays(days)))).toEqual(expected);
  });

  it('splits like before when nothing is typed', () => {
    for (let days = 1; days <= 60; days++) {
      const end = new Date(Date.UTC(2027, 4, days)).toISOString().slice(0, 10);
      for (let n = 1; n <= 20; n++) {
        const shown = Math.min(n, days);
        const starts = Array.from({ length: shown + 1 }, (_, i) => Math.floor((i * days) / shown));
        const expected = Array.from({ length: n }, (_, i) => (i < shown ? starts[i + 1] - starts[i] : 0));
        expect(draftDays(draft(Array.from({ length: n }, (_, i) => typed(`P${i}`)), { end }))).toEqual(expected);
      }
    }
  });

  it('gives no stop to a place without days, and no leg to its country, but keeps where it is', () => {
    const out = config(draft(withDays([8], [LIMA, CUSCO, LA_PAZ])));
    expect(out.stops!.map((s) => [s.date, s.city])).toEqual([['2027-05-01', 'Lima'], ['2027-05-09', 'Cusco']]);
    expect(out).not.toHaveProperty('legs');
    expect(out.destinations).toEqual(['Lima', 'Cusco', 'La Paz']);
    expect(out.cityCoords).toHaveProperty('La Paz');
  });

  it('moves the number with its place', () => {
    const [lima, laPaz, cusco] = withDays([5]);
    expect(stopsOf(draft([lima, laPaz, cusco]))).toEqual([['01', 'Lima'], ['06', 'La Paz'], ['08', 'Cusco']]);
    expect(stopsOf(draft([laPaz, lima, cusco]))).toEqual([['01', 'La Paz'], ['03', 'Lima'], ['08', 'Cusco']]);
  });

  it('counts what is still in the box', () => {
    expect(stopsOf(draft([LIMA], { text: 'Nazca, Ica' }))).toEqual([['01', 'Lima'], ['04', 'Nazca'], ['07', 'Ica']]);
  });
});

describe('no dates yet', () => {
  it('stores the places in order, with their legs and without any date', () => {
    const d = draft(withDays([4]), { undated: true });
    const out = config(d);
    expect(out).not.toHaveProperty('start');
    expect(out).not.toHaveProperty('end');
    expect(out.stops!.some((s) => 'date' in s)).toBe(false);
    expect(out.stops!.map((s) => s.city)).toEqual(['Lima', 'La Paz', 'Cusco']);
    expect(legNames(d)).toEqual(['Peru', 'Bolivia', 'Peru']);
    expect(sanitizeTripConfig(out)).toEqual(out);
  });
});

describe('what is refused', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => typed(`P${i}`));
  it.each<[string, TripDraft, string | undefined]>([
    ['nothing', draft([LIMA]), undefined],
    ['an end before the start', draft([], { end: '2027-04-30' }), 'end: End date must be on or after the start date.'],
    ['a long trip', draft([LIMA], { end: '2029-05-01' }), 'end: A trip can cover at most 730 days (about two years).'],
    ['a long name', draft([], { text: `Lima, ${'x'.repeat(81)}` }), 'places: A place name can have 80 characters at most.'],
    ['a name without letters', draft([LIMA], { text: '?!' }), 'places: A place name needs a letter or a number.'],
    ['no places', draft([], { text: ' , ' }), 'places: Add at least one destination.'],
    ['fifty places', draft(many(49), { text: 'Lima' }), undefined],
    ['more places', draft(many(50), { text: 'Lima' }), 'places: A trip can have at most 50 places.'],
    ['too many days', draft(withDays([8, 4])), 'days: These places need 12 days, but the trip has 9.'],
    ['bad dates and days, when there are none', draft(withDays([8, 4]), { undated: true, end: '2027-04-30' }), undefined],
  ])('%s', (_label, d, expected) => {
    const found = draftProblem(d);
    expect(found ? `${found.field}: ${found.text}` : undefined).toBe(expected);
  });
});
