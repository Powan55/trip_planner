import { describe, it, expect } from 'vitest';
import {
  configToDraft,
  draftConfig,
  draftCountries,
  draftDays,
  draftProblem,
  editedConfig,
  type TripDraft,
} from '@/lib/trip-draft';
import type { ChosenPlace } from '@/components/destination-picker';
import { sanitizeTripConfig, type TripConfigBlock } from '@/core/trips/registry';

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

describe('editing a stored trip', () => {
  const ANDES: TripConfigBlock = sanitizeTripConfig({
    start: '2027-05-01',
    end: '2027-05-09',
    destinations: ['Lima', 'La Paz', 'Cusco'],
    vibe: 'none',
    currency: 'PEN',
    cityCoords: { Lima: { latitude: -12.04, longitude: -77.03 } },
    legs: [
      { id: 'main', name: 'Peru', currency: 'PEN', colour: 'red' },
      { id: 'bo', name: 'Bolivia', currency: 'BOB' },
    ],
    stops: [
      { date: '2027-05-01', city: 'Lima', legId: 'main', tz: 'America/Lima', countryCode: 'PE', lat: -12.04, lng: -77.03 },
      { date: '2027-05-04', city: 'La Paz', legId: 'bo', tz: 'America/La_Paz', note: 'high up' },
      { date: '2027-05-07', city: 'Cusco', legId: 'main' },
    ],
    updatedAt: 7,
    later: { shape: 'new' },
  })!;
  const stopsAt = (days: string[], c = ANDES) => c.stops!.map((s, i) => ({ ...s, date: `2027-05-${days[i]}` }));
  const EUROPE: TripConfigBlock = {
    ...ANDES,
    destinations: ['Porto', 'Madrid', 'Paris'],
    stops: [
      { date: '2027-05-03', city: 'Porto' },
      { date: '2027-05-04', city: 'Madrid', legId: 'bo' },
      { date: '2027-05-06', city: 'Paris' },
    ],
  };
  const { start: _start, end: _end, ...noDates } = ANDES;
  const UNDATED: TripConfigBlock = { ...noDates, stops: ANDES.stops!.map(({ date: _date, ...s }) => s) };
  const { stops: _stops, legs: _legs, ...ONE_LEG } = ANDES;
  const SAMPLES: Record<string, TripConfigBlock> = {
    'several countries': ANDES,
    'a first stop after the start': EUROPE,
    'one place': { ...ONE_LEG, destinations: ['Lima'], stops: [{ date: '2027-05-01', city: 'Lima', tz: 'America/Lima' }] },
    'a city visited twice': { ...ANDES, destinations: ['Lima', 'La Paz', 'Lima'], stops: [ANDES.stops![0], ANDES.stops![1], { ...ANDES.stops![2], city: 'Lima' }] },
    'no dates': UNDATED,
    'no stops': ONE_LEG,
  };
  const edit = (c: TripConfigBlock, change: Partial<TripDraft>) => ({ ...configToDraft(c), ...change });

  it.each(Object.entries(SAMPLES))('is the stored config itself when nothing changed: %s', (_label, stored) => {
    expect(editedConfig(configToDraft(stored))).toBe(stored);
    const there = edit(stored, { places: configToDraft(stored).places.map((p) => ({ ...p })) });
    expect(editedConfig(there)).toBe(stored);
  });

  it.each(Object.entries(SAMPLES).filter(([label]) => label !== 'no dates' && label !== 'no stops'))(
    'changes only the end when only that is edited: %s',
    (_label, stored) => {
      const first = { ...stored.stops![0], date: '2027-05-01' }; // the first place starts with the trip
      expect(editedConfig(edit(stored, { end: '2027-05-20' }))).toEqual({
        ...stored,
        end: '2027-05-20',
        stops: [first, ...stored.stops!.slice(1)],
      });
    },
  );

  it('keeps the days of every place, and everything newer versions stored, when it moves', () => {
    const moved = editedConfig(edit(ANDES, { start: '2027-05-11', end: '2027-05-19' }))!;
    expect(moved).toEqual({ ...ANDES, start: '2027-05-11', end: '2027-05-19', stops: stopsAt(['11', '14', '17']) });
    expect(editedConfig(edit(moved, { start: '2027-05-01', end: '2027-05-09' }))).toEqual(ANDES);
  });

  it('keeps each stop with its place, and its days, when the order changes', () => {
    const [lima, laPaz, cusco] = configToDraft(ANDES).places;
    const [a, b, c] = ANDES.stops!;
    expect(editedConfig(edit(ANDES, { places: [lima, cusco, laPaz], end: '2027-05-10' }))!.stops).toEqual([
      a,
      { ...c, date: '2027-05-04' },
      { ...b, date: '2027-05-07' },
    ]);
  });

  it('gives an undated trip its days evenly, and takes them away again in order', () => {
    const dated = editedConfig(edit(UNDATED, { undated: false, start: '2027-05-01', end: '2027-05-09' }))!;
    expect(dated).toEqual(ANDES);
    expect(editedConfig(edit(dated, { undated: true }))).toEqual(UNDATED);
  });

  it('gives a place that had no days the section of the place before it, and no country', () => {
    const stored = { ...ANDES, destinations: ['Lima', 'La Paz', 'Puno'], stops: ANDES.stops!.slice(0, 2) };
    const draft = configToDraft(stored);
    expect(draftProblem({ ...draft })).toBeNull();
    expect(draftDays(draft)).toEqual([3, 6, 0]);
    expect(editedConfig({ ...draft, end: '2027-05-11' })!.stops).toEqual([
      ...stored.stops,
      { date: '2027-05-10', city: 'Puno', legId: 'bo' },
    ]);
  });

  it('puts all days of a trip without stops on its first place', () => {
    expect(draftDays(configToDraft(ONE_LEG))).toEqual([9, 0, 0]);
  });

  it('keeps what a lookup stored while the form was open', () => {
    const found = { ...ANDES, stops: ANDES.stops!.map((s, i) => (i === 2 ? { ...s, tz: 'America/Lima', countryCode: 'PE' } : s)) };
    const saved = editedConfig(edit(ANDES, { end: '2027-05-10' }), found)!;
    expect(saved).toEqual({ ...found, end: '2027-05-10' });
  });

  it.each<[string, TripConfigBlock, Partial<TripDraft>, string | undefined]>([
    ['no change', ANDES, {}, undefined],
    ['no start', ANDES, { start: '' }, 'start: Choose both dates, or tick No dates yet.'],
    ['no end', ANDES, { end: '' }, 'end: Choose both dates, or tick No dates yet.'],
    ['neither date, unticked', UNDATED, { undated: false }, 'start: Choose both dates, or tick No dates yet.'],
    ['fewer days than the places need', ANDES, { end: '2027-05-05' }, 'days: These places need 6 days, but the trip has 5.'],
    ['a last place without days', ANDES, { end: '2027-05-06' }, 'days 1: Cusco has no days left. Give the places before it fewer days.'],
    [
      'a middle place without days',
      ANDES,
      { places: configToDraft(ANDES).places.map((p, i) => ({ ...p, days: [9, undefined, 3][i] })) },
      'days 1: La Paz has no days left. Give the other places fewer days.',
    ],
    [
      'more places than days',
      UNDATED,
      { undated: false, start: '2027-05-01', end: '2027-05-02' },
      'days 1: Cusco has no days left. Give the places before it fewer days.',
    ],
  ])('%s', (_label, stored, change, expected) => {
    const found = draftProblem(edit(stored, change));
    expect(found ? `${found.field}${found.row === undefined ? '' : ` ${found.row}`}: ${found.text}` : undefined).toBe(expected);
  });
});
