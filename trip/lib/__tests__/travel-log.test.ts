// @vitest-environment jsdom
// Countries and places of finished trips, counted from the trip list.
import { beforeEach, describe, expect, it } from 'vitest';
import { STORAGE_KEYS } from '@/core/storage/gateway';
import { addVisit, getVisited } from '@/core/places/visited';
import {
  editTripConfig,
  getKnownTrip,
  listKnownTrips,
  logTrip,
  removeKnownTrip,
  type TripConfigBlock,
} from '@/core/trips/registry';
import { logPlaces, pastTrips, travelRecord, type LogTrip } from '@/lib/travel-log';

const TODAY = '2027-01-15';
type Stop = NonNullable<TripConfigBlock['stops']>[number];
const config = (stops: Stop[], over: Partial<TripConfigBlock> = {}): TripConfigBlock => ({
  destinations: [...new Set(stops.map((s) => s.city))],
  vibe: 'none',
  updatedAt: 0,
  stops,
  ...over,
});
const inPeru = (over: Partial<TripConfigBlock> = {}) =>
  config([{ city: 'Lima', countryCode: 'PE', lat: -12, lng: -77 }], { when: '2014', ...over });

const LOG: LogTrip[] = [
  {
    name: 'Andes',
    config: config(
      [
        { city: 'Santiago', countryCode: 'CL', lat: -33.4375, lng: -70.65 },
        { city: 'Mendoza', countryCode: 'AR' },
        { city: 'Buenos Aires', countryCode: 'AR' },
      ],
      { when: '2023-11' },
    ),
  },
  {
    name: 'Morocco',
    config: config(
      [{ date: '2025-10-09', city: 'Marrakesh', countryCode: 'MA' }, { date: '2025-10-13', city: 'Fez', countryCode: 'MA' }],
      { start: '2025-10-09', end: '2025-10-17' },
    ),
  },
  {
    name: 'Vietnam',
    config: config(
      [
        { date: '2025-02-18', city: 'Hanoi', countryCode: 'VN' },
        { date: '2025-02-25', city: 'Huế', countryCode: 'VN' },
        { date: '2025-03-02', city: 'Ho Chi Minh City', countryCode: 'VN' },
      ],
      { start: '2025-02-18', end: '2025-03-08' },
    ),
  },
];
const NOBODY = { cities: [], countries: [] };

beforeEach(() => localStorage.clear());

describe('the totals of a travel log', () => {
  it('three trips, four countries, eight places, newest first', () => {
    const past = pastTrips(LOG, TODAY);
    expect(past.map((t) => t.name)).toEqual(['Morocco', 'Vietnam', 'Andes']);
    const places = logPlaces(past);
    expect(new Set(places.map((p) => p.country))).toEqual(new Set(['Morocco', 'Vietnam', 'Chile', 'Argentina']));
    expect(places).toHaveLength(8);
    expect(places.find((p) => p.city === 'Santiago')).toEqual({
      city: 'Santiago',
      country: 'Chile',
      countryCode: 'CL',
      lat: -33.4375,
      lng: -70.65,
    });
    const record = travelRecord(LOG, TODAY, NOBODY);
    expect([record.countries.length, record.cities.length]).toEqual([4, 8]);
  });

  it('a trip without dates to come, one that is running and one still loading add nothing', () => {
    const none = [
      { config: inPeru({ when: undefined }) },
      { config: inPeru({ when: undefined, start: '2027-01-10', end: '2027-01-20' }) },
      { config: inPeru({ when: undefined, start: TODAY, end: TODAY }) },
      { config: inPeru({ when: undefined, start: '2027-05-01', end: '2027-05-02' }) },
      {},
    ];
    expect(pastTrips(none, TODAY)).toEqual([]);
    expect(travelRecord(none, TODAY, NOBODY)).toEqual(NOBODY);
    expect(pastTrips([{ config: inPeru({ when: undefined, start: '2027-01-10', end: '2027-01-14' }) }], TODAY)).toHaveLength(1);
  });
});

describe('each is counted once', () => {
  it('a country logged twice and already in the lifetime record', () => {
    const twice = [{ config: inPeru() }, { config: inPeru({ when: '2019' }) }];
    const record = { countries: ['Nepal', 'peru'], cities: ['Kathmandu', 'LIMA'] };
    expect(travelRecord(twice, TODAY, record)).toEqual({ countries: ['Nepal', 'peru'], cities: ['Kathmandu', 'Lima'] });
  });

  it('the built-in trip\'s "USA" and a stop in the United States', () => {
    const boston = { config: config([{ city: 'Boston', countryCode: 'US' }], { when: '2014' }) };
    expect(travelRecord([boston], TODAY, { cities: ['New York'], countries: ['USA', 'Nepal'] }).countries).toEqual(['USA', 'Nepal']);
  });

  it('a place whose coordinates were found in a later trip only', () => {
    const found = { city: 'Lima', countryCode: 'PE', lat: -12, lng: -77 };
    const twice = [{ config: config([{ city: 'Lima', countryCode: 'PE' }]) }, { config: config([found]) }];
    expect(logPlaces(twice)).toEqual([{ ...found, country: 'Peru' }]);
  });

  it('two cities with one name are two places', () => {
    const both = [{ config: config([{ city: 'Paris', countryCode: 'FR' }, { city: 'Paris', countryCode: 'US' }], { when: '2019' }) }];
    expect(travelRecord(both, TODAY, { countries: [], cities: ['Paris'] }).cities).toEqual(['Paris', 'Paris']);
  });

  it('a place nobody found is the same place as one of that name that was', () => {
    const [typed, found] = [{ city: 'lima' }, { city: 'Lima', countryCode: 'PE' }];
    for (const stops of [[typed, found], [found, typed]]) {
      expect(logPlaces([{ config: config(stops, { when: '2019' }) }]).map((p) => p.city)).toEqual(['Lima']);
    }
    expect(logPlaces([{ config: config([typed], { when: '2019' }) }])).toEqual([{ city: 'lima', country: '' }]);
  });

  it('a country comes from the place, never from the name of a leg', () => {
    const trip = config([{ city: 'Somewhere', legId: 'main' }], {
      when: '2019',
      legs: [{ id: 'main', name: 'Peru', currency: 'PEN' }],
      cityCoords: { Somewhere: { latitude: -12, longitude: -77 } },
    });
    expect(travelRecord([{ config: trip }], TODAY, NOBODY)).toEqual({ countries: [], cities: ['Somewhere'] });
  });
});

it('changing and deleting a trip corrects the totals and never touches the lifetime record', () => {
  addVisit({ city: 'Oslo', country: 'Norway' });
  const bytes = localStorage.getItem(STORAGE_KEYS.lifetimeVisits);
  const countries = () => travelRecord(listKnownTrips(), TODAY).countries;

  const { id } = logTrip('Peru', inPeru())!;
  expect(countries()).toEqual(['Norway', 'Peru']);
  editTripConfig(id, { ...getKnownTrip(id)!.config!, destinations: ['Quito'], stops: [{ city: 'Quito', countryCode: 'EC' }] });
  expect(countries()).toEqual(['Norway', 'Ecuador']);
  removeKnownTrip(id);
  expect(countries()).toEqual(['Norway']);

  expect(bytes).toBeTruthy();
  expect(localStorage.getItem(STORAGE_KEYS.lifetimeVisits)).toBe(bytes);
  expect(getVisited()).toEqual({ cities: ['Oslo'], countries: ['Norway'] });
});
