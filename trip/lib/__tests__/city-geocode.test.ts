// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { matchPlaceName, parsePlaces, searchPlaces } from '@/lib/city-geocode';
import {
  getKnownTrip,
  joinTrip,
  readTripSyncQueue,
  removeKnownTrip,
  setTripConfig,
  type TripConfigBlock,
} from '@/core/trips/registry';

type Row = [
  name: string,
  feature_code: string,
  country_code: string,
  population: number | undefined,
  timezone: string,
  latitude: number,
  longitude: number,
];

/** Rows of real replies (2026-12-27), cut to the fields the app reads. */
const REPLIES: Record<string, Row[]> = {
  Cusco: [
    ['Cusco', 'PPLA', 'PE', 428450, 'America/Lima', -13.53188, -71.96701],
    ['Cusco', 'PPLA3', 'PE', undefined, 'America/Lima', -7.25556, -76.47555],
    ['Cusco', 'PPL', 'PE', undefined, 'America/Lima', -3.27667, -72.42417],
    ['Cusco Willa', 'PPL', 'US', undefined, 'America/New_York', 36.5932, -78.34333],
    ['Cusco Airport', 'AIRP', 'PE', undefined, 'America/Lima', -13.53572, -71.93878],
  ],
  Kochi: [
    ['Kochi', 'PPLA', 'JP', 332059, 'Asia/Tokyo', 33.55, 133.53333],
    ['Kochi', 'PPL', 'IN', 633553, 'Asia/Kolkata', 9.93988, 76.26022],
    ['Kōchi', 'PPL', 'JP', 7203, 'Asia/Tokyo', 34.70009, 138.9374],
  ],
  Cuzco: [
    ['Cuzco', 'PPL', 'PE', undefined, 'America/Lima', -6.98333, -76.46667],
    ['Cusco', 'PPLA3', 'PE', undefined, 'America/Lima', -7.25556, -76.47555],
    ['Cuzco', 'PPL', 'US', undefined, 'America/Indiana/Vincennes', 38.47505, -86.72277],
  ],
  Saigon: [
    ['Saigon', 'PPL', 'TD', undefined, 'Africa/Ndjamena', 14.26667, 21.13333],
    ['Saigon', 'PPLX', 'CU', undefined, 'America/Havana', 21.87912, -82.79403],
    ['Saigon, Gia Dinh', 'PPLL', 'VN', undefined, 'Asia/Ho_Chi_Minh', 10.80223, 106.69683],
  ],
  Peru: [
    ['Peru', 'PCLI', 'PE', 34576665, 'America/Lima', -10, -75.25],
    ['Peru', 'PPLA2', 'US', 11060, 'America/Indiana/Indianapolis', 40.75365, -86.06888],
    ['Peru', 'PPL', 'US', 139, 'America/Chicago', 37.08867, -96.09471],
  ],
  Paris: [
    ['Paris', 'PPLC', 'FR', 2138551, 'Europe/Paris', 48.85341, 2.3488],
    ['Paris', 'PPLA2', 'US', 24782, 'America/Chicago', 33.66094, -95.55551],
    ['París', 'PPLA3', 'PA', 894, 'America/Panama', 8.05267, -80.55379],
  ],
  Singapore: [
    ['Singapore', 'PPLC', 'SG', 5638700, 'Asia/Singapore', 1.28967, 103.85007],
    ['Singapore', 'PCLI', 'SG', 6111175, 'Asia/Singapore', 1.36667, 103.8],
    ['Singapore', 'PPL', 'ZA', undefined, 'Africa/Johannesburg', -24.56233, 29.31502],
  ],
  Dallas: [
    ['Dallas', 'PPLA2', 'US', 1326087, 'America/Chicago', 32.78306, -96.80667],
    ['Dallas', 'PPLA2', 'US', 15277, 'America/Los_Angeles', 44.91928, -123.31705],
    ['Dallas', 'PPLA2', 'US', 12870, 'America/New_York', 33.92371, -84.84077],
    ['Dallas', 'PPL', 'US', 4622, 'America/New_York', 35.31653, -81.17619],
    ['Dallas', 'PPL', 'US', 2783, 'America/New_York', 41.33619, -75.96325],
    ['Dallas', 'PPL', 'US', 390, 'America/Chicago', 45.25913, -91.8149],
    ['Dallas', 'PPL', 'US', 122, 'America/Chicago', 43.23611, -99.51705],
    ['Dallas', 'PPL', 'US', undefined, 'America/New_York', 40.01619, -80.52702],
    ['Bethany', 'PPLA2', 'US', 3149, 'America/Chicago', 40.26833, -94.02829],
    ['Marble Hill', 'PPLA2', 'US', 1482, 'America/Chicago', 37.30589, -89.97038],
    ['Dallas', 'PPL', 'US', 260, 'America/New_York', 44.997, -70.5559],
    ['Dallas', 'PPL', 'SD', undefined, 'Africa/Khartoum', 10.18749, 30.71549],
    ['Dallas', 'PPL', 'GB', undefined, 'Europe/London', 57.55271, -3.46798],
  ],
  'Hoi An': [
    ['Hoi An', 'PPL', 'VN', 32757, 'Asia/Ho_Chi_Minh', 15.87944, 108.335],
    ['Hội An', 'PPL', 'VN', undefined, 'Asia/Ho_Chi_Minh', 14.9, 108.95],
  ],
};

const body = (name: string) => {
  const results = REPLIES[name]?.map(([n, feature_code, country_code, population, timezone, latitude, longitude]) => ({
    name: n, feature_code, country_code, population, timezone, latitude, longitude,
  }));
  return { results };
};

const json = (value: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => value }) as unknown as Response;

/** Answers from REPLIES, cut to the count asked for, unless `respond` gives something else. Records the names. */
function stubFetch(respond: (name: string) => Response | undefined = () => undefined) {
  const names: string[] = [];
  const fetchImpl = (async (url: string) => {
    const params = new URL(url).searchParams;
    const name = params.get('name')!;
    names.push(name);
    const { results } = body(name);
    return respond(name) ?? json({ results: results?.slice(0, Number(params.get('count'))) });
  }) as unknown as typeof fetch;
  return { fetchImpl, names };
}

const ID = '11111111-2222-4333-8444-555566667777';
const CUSCO = { latitude: -13.53188, longitude: -71.96701 };

function seedTrip(destinations: string[], extra: Partial<TripConfigBlock> = {}): void {
  joinTrip(ID, 'Trip');
  setTripConfig(ID, {
    start: '2027-03-01',
    end: '2027-03-09',
    destinations,
    vibe: 'none',
    updatedAt: 7,
    stops: destinations.map((city, i) => ({ date: `2027-03-0${i + 1}`, city })),
    ...extra,
  });
}
const config = () => getKnownTrip(ID)?.config;

let resolve: typeof import('@/lib/city-geocode').resolveAndCacheCityCoords;

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  // The set of names already answered lasts as long as the module.
  vi.resetModules();
  ({ resolveAndCacheCityCoords: resolve } = await import('@/lib/city-geocode'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('looking up a typed name', () => {
  it('one possible country: zone, country and coordinate on the stop, coordinate in cityCoords', async () => {
    seedTrip(['Cusco']);
    await resolve(ID, ['Cusco'], stubFetch());
    expect(config()?.cityCoords).toEqual({ Cusco: CUSCO });
    expect(config()?.stops).toEqual([
      { date: '2027-03-01', city: 'Cusco', tz: 'America/Lima', countryCode: 'PE', lat: -13.53188, lng: -71.96701 },
    ]);
  });

  it.each(['Kochi', 'Cuzco', 'Saigon', 'Peru', 'Marrakech'])('%s writes nothing', async (city) => {
    seedTrip([city]);
    const before = localStorage.getItem('tripPlannerKnownTrips');
    const { fetchImpl, names } = stubFetch();
    await resolve(ID, [city], { fetchImpl });
    expect(names).toEqual([city]);
    expect(localStorage.getItem('tripPlannerKnownTrips')).toBe(before);
  });

  it.each(['Paris', 'Singapore', 'Dallas'])('%s, a name in several countries, gets a coordinate and no zone or country', async (city) => {
    seedTrip([city]);
    await resolve(ID, [city], stubFetch());
    const [, , , , , latitude, longitude] = REPLIES[city][0];
    expect(config()?.cityCoords).toEqual({ [city]: { latitude, longitude } });
    expect(config()?.stops).toEqual([{ date: '2027-03-01', city }]);
  });

  it.each([false, true])('a country the person typed gets the middle of it and no zone (a full reply: %s)', async (full) => {
    const typedCountry = { start: undefined, end: undefined, stops: [{ city: 'Peru', countryCode: 'PE' }] };
    seedTrip(['Peru'], typedCountry);
    const rows = body('Peru').results!;
    const results = full ? [...rows, ...Array.from({ length: 100 - rows.length }, () => rows[2])] : rows;
    await resolve(ID, ['Peru'], stubFetch(() => json({ results })));
    expect(config()?.stops).toEqual([{ city: 'Peru', countryCode: 'PE', lat: -10, lng: -75.25 }]);
  });

  it('a typed country is searched by its names until one finds it', async () => {
    seedTrip(['USA', 'Netherlands'], { stops: [
      { date: '2027-03-01', city: 'USA', countryCode: 'US' },
      { date: '2027-03-02', city: 'Netherlands', countryCode: 'NL' },
    ] });
    const country = (name: string, country_code: string, latitude: number, longitude: number) =>
      json({ results: [{ name, feature_code: 'PCLI', country_code, latitude, longitude }] });
    const { fetchImpl, names } = stubFetch((name) =>
      name === 'United States' ? country(name, 'US', 39.76, -98.5) : name === 'The Netherlands' ? country(name, 'NL', 52.25, 5.75) : undefined,
    );
    await resolve(ID, ['USA', 'Netherlands'], { fetchImpl });
    expect(names).toEqual(['United States', 'Netherlands', 'The Netherlands']);
    expect(config()?.stops?.map((s) => [s.lat, s.lng])).toEqual([[39.76, -98.5], [52.25, 5.75]]);
  });

  it('a city in a known country does not get the middle of the country', async () => {
    seedTrip(['Cusco'], { stops: [{ date: '2027-03-01', city: 'Cusco', countryCode: 'PE' }] });
    await resolve(ID, ['Cusco'], stubFetch(() => json({ results: [body('Peru').results![0], body('Cusco').results![0]] })));
    expect(config()?.cityCoords).toEqual({ Cusco: CUSCO });
  });

  it('a typed country that is not in the reply is not a town of that name', async () => {
    seedTrip(['Peru'], { stops: [{ date: '2027-03-01', city: 'Peru', countryCode: 'PE' }] });
    await resolve(ID, ['Peru'], stubFetch(() => json({ results: body('Peru').results!.slice(1) })));
    expect(config()).not.toHaveProperty('cityCoords');
    expect(config()?.stops).toEqual([{ date: '2027-03-01', city: 'Peru', countryCode: 'PE' }]);
  });

  it('ignores accents and case', () => {
    expect(matchPlaceName('  hội  AN ', parsePlaces(body('Hoi An')))).toMatchObject({
      place: { countryCode: 'VN', population: 32757 },
      certain: true,
    });
  });

  it('is not certain when a row has no country', () => {
    const [row] = parsePlaces(body('Cusco'));
    expect(matchPlaceName('Cusco', [{ ...row, countryCode: undefined }])?.certain).toBe(false);
  });

  it('asks for as many rows as the service allows', async () => {
    seedTrip(['Cusco']);
    const fetchImpl = vi.fn(async (_url: string) => json(body('Cusco')));
    await resolve(ID, ['Cusco'], { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(new URL(fetchImpl.mock.calls[0][0]).searchParams.get('count')).toBe('100');
  });

  it.each([
    ['99 rows, so all of them, is certain', 99, {}, true],
    ['100 rows, so perhaps not all, is not certain', 100, {}, false],
    ['100 rows, most of them unusable, is not certain', 100, { latitude: 'x' }, false],
  ])('a reply in one country of %s', async (_label, rows, bad, certain) => {
    seedTrip(['Cusco']);
    const [city, hamlet] = body('Cusco').results!;
    const results = [city, ...Array.from({ length: rows - 1 }, () => ({ ...hamlet, ...bad }))];
    await resolve(ID, ['Cusco'], stubFetch(() => json({ results })));
    expect(config()?.cityCoords).toEqual({ Cusco: CUSCO });
    expect(config()?.stops?.[0].tz).toBe(certain ? 'America/Lima' : undefined);
    expect(config()?.stops?.[0].countryCode).toBe(certain ? 'PE' : undefined);
  });

  it('does not take a city district, however large', () => {
    const [town] = parsePlaces(body('Cusco'));
    const district = { ...town, featureCode: 'PPLX', population: 900_000 };
    expect(matchPlaceName('Cusco', [district, { ...town, population: 500 }])).toBeUndefined();
  });

  it('adds no stops to a trip that has none', async () => {
    seedTrip(['Cusco'], { stops: undefined });
    await resolve(ID, ['Cusco'], stubFetch());
    expect(config()?.cityCoords).toEqual({ Cusco: CUSCO });
    expect(config()).not.toHaveProperty('stops');
  });
});

describe('writing to the trip', () => {
  it('is not an edit: both stamps stay and nothing is queued', async () => {
    seedTrip(['Cusco', 'Paris']);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const { updatedAt } = getKnownTrip(ID)!;
    await resolve(ID, ['Cusco', 'Paris'], stubFetch());
    expect(Object.keys(config()!.cityCoords!)).toEqual(['Cusco', 'Paris']);
    expect(getKnownTrip(ID)?.updatedAt).toBe(updatedAt);
    expect(config()?.updatedAt).toBe(7);
    expect(readTripSyncQueue()).toEqual({ meta: [] });
  });

  it('keeps an edit that lands during the request', async () => {
    seedTrip(['Cusco']);
    const { fetchImpl } = stubFetch(() => {
      setTripConfig(ID, { ...config()!, vibe: 'city', destinations: ['Cusco', 'Lima'] });
      return undefined;
    });
    await resolve(ID, ['Cusco'], { fetchImpl });
    expect(config()).toMatchObject({ vibe: 'city', destinations: ['Cusco', 'Lima'], cityCoords: { Cusco: CUSCO } });
  });

  it('does not bring back a trip forgotten during the request', async () => {
    seedTrip(['Cusco', 'Paris']);
    const { fetchImpl, names } = stubFetch(() => {
      removeKnownTrip(ID);
      return undefined;
    });
    await resolve(ID, ['Cusco', 'Paris'], { fetchImpl });
    expect(getKnownTrip(ID)).toBeUndefined();
    expect(names).toEqual(['Cusco']);
  });

  it('writes nothing for a city removed, or given a coordinate, during the request', async () => {
    seedTrip(['Cusco', 'Paris']);
    const mine = { latitude: 1, longitude: 2 };
    const { fetchImpl } = stubFetch((name) => {
      const now = config()!;
      setTripConfig(ID, name === 'Cusco' ? { ...now, destinations: ['Paris'] } : { ...now, cityCoords: { Paris: mine } });
      return undefined;
    });
    await resolve(ID, ['Cusco', 'Paris'], { fetchImpl });
    expect(config()?.cityCoords).toEqual({ Paris: mine });
  });
});

describe('how often it asks', () => {
  it('skips a city that has a coordinate, and an unknown trip', async () => {
    seedTrip(['Cusco'], { cityCoords: { Cusco: { latitude: 1, longitude: 2 } } });
    const { fetchImpl, names } = stubFetch();
    await resolve(ID, ['Cusco'], { fetchImpl });
    await resolve('unknown-trip', ['Cusco'], { fetchImpl });
    expect(names).toEqual([]);
    expect(getKnownTrip('unknown-trip')).toBeUndefined();
  });

  it('asks once for a name with no match, overlapping calls included', async () => {
    seedTrip(['Marrakech']);
    const { fetchImpl, names } = stubFetch();
    await Promise.all([resolve(ID, ['Marrakech'], { fetchImpl }), resolve(ID, ['Marrakech'], { fetchImpl })]);
    await resolve(ID, ['Marrakech'], { fetchImpl });
    expect(names).toEqual(['Marrakech']);
  });

  it.each([
    ['a 429', () => json({}, 429)],
    ['an error reply', () => json({ error: true, reason: 'x' })],
    ['a network error', () => { throw new TypeError('Failed to fetch'); }],
  ])('%s stops the run, and the next call tries again', async (_label, fail) => {
    seedTrip(['Cusco', 'Paris']);
    const down = stubFetch(fail);
    await resolve(ID, ['Cusco', 'Paris'], down);
    expect(down.names).toEqual(['Cusco']);
    expect(config()).not.toHaveProperty('cityCoords');

    const up = stubFetch();
    await resolve(ID, ['Cusco', 'Paris'], up);
    expect(up.names).toEqual(['Cusco', 'Paris']);
    expect(Object.keys(config()!.cityCoords!)).toEqual(['Cusco', 'Paris']);
  });

  it('asks for at most 50 names per run', async () => {
    const many = Array.from({ length: 60 }, (_, i) => `Town ${i}`);
    seedTrip(many, { stops: undefined });
    const { fetchImpl, names } = stubFetch();
    await resolve(ID, many, { fetchImpl });
    expect(names).toHaveLength(50);
  });

  it('offline sends nothing', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { fetchImpl, names } = stubFetch();
    expect(await searchPlaces('Cusco', { fetchImpl })).toEqual({ status: 'offline' });
    expect(names).toEqual([]);
  });
});

describe('the request and the reply', () => {
  it('sends the name encoded, with no key and no header', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => json({}));
    expect(await searchPlaces(' São Tomé & Co ', { fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({
      status: 'ok',
      places: [],
      full: false,
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(
      'https://geocoding-api.open-meteo.com/v1/search?name=S%C3%A3o+Tom%C3%A9+%26+Co&count=10&language=en&format=json',
    );
    expect(Object.keys(init!)).toEqual(['signal']);
  });

  it('gives up after the timeout with a plain abort, which the offline banner ignores', async () => {
    vi.useFakeTimers();
    let reason: unknown;
    const fetchImpl = ((_url: string, init: RequestInit) =>
      new Promise((_, reject) => {
        init.signal!.addEventListener('abort', () => {
          reason = init.signal!.reason;
          reject(reason);
        });
      })) as unknown as typeof fetch;
    const outcome = searchPlaces('Cusco', { fetchImpl });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await outcome).toEqual({ status: 'failed' });
    expect((reason as Error).name).toBe('AbortError');
  });

  it('drops unusable rows and unusable optional fields', () => {
    const good = { name: 'Cusco', latitude: -13.5, longitude: -71.9 };
    const RLO = String.fromCharCode(0x202e);
    expect(
      parsePlaces({
        results: [
          null,
          'Cusco',
          { ...good, latitude: '-13.5' },
          { ...good, latitude: 91 },
          { ...good, longitude: undefined },
          { ...good, name: 'x'.repeat(5_000) },
          { ...good, name: RLO },
          {
            ...good,
            name: `Cus${RLO}co`,
            admin1: 'y'.repeat(5_000),
            country: 7,
            country_code: 'pe',
            timezone: 'America/Lima"><b>',
            population: '428450',
            feature_code: 1,
          },
          { ...good, admin1: 'Cusco', country: 'Peru', country_code: 'PE', timezone: 'Etc/GMT+5', population: 0 },
        ],
      }),
    ).toEqual([
      { name: 'Cus co', lat: -13.5, lng: -71.9 },
      { name: 'Cusco', region: 'Cusco', country: 'Peru', countryCode: 'PE', timezone: 'Etc/GMT+5', lat: -13.5, lng: -71.9 },
    ]);
  });

  it.each([null, undefined, 'x', [], {}, { results: null }, { results: { 0: {} } }])('%j has no places', (value) => {
    expect(parsePlaces(value)).toEqual([]);
  });
});
