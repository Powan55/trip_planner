// @vitest-environment jsdom
// Trip config fields this version does not declare must reach Firestore unchanged on every write path.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Data = Record<string, unknown>;
type Write = { path: string; data: Data; merge: boolean };
type SetOptions = { merge?: boolean; mergeFields?: string[] };

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const docs = new Map<string, Data>();
const writes: Write[] = [];
let online = true;

function write(ref: { path: string }, data: Data, opts?: SetOptions): void {
  writes.push({ path: ref.path, data: clone(data), merge: opts?.merge === true });
  docs.set(ref.path, opts?.merge || opts?.mergeFields ? { ...docs.get(ref.path), ...clone(data) } : clone(data));
}
const snapshot = (ref: { path: string }) => ({
  exists: () => docs.has(ref.path),
  data: () => clone(docs.get(ref.path)),
});
const fs = {
  doc: (_db: unknown, ...segs: string[]) => ({ path: segs.join('/') }),
  getDoc: async (ref: { path: string }) => snapshot(ref),
  setDoc: async (ref: { path: string }, data: Data, opts?: SetOptions) => {
    if (!online) throw new Error('unavailable');
    write(ref, data, opts);
  },
  runTransaction: async (_db: unknown, fn: (tx: unknown) => Promise<void>) => {
    if (!online) throw new Error('unavailable');
    return fn({ get: async (ref: { path: string }) => snapshot(ref), set: write });
  },
};
vi.mock('@/lib/firebase-remote', () => ({
  getRemote: () => Promise.resolve({ db: {}, fs, uid: 'uid' }),
  isPermissionDenied: () => false,
}));
vi.mock('@/lib/firebase-config', async (orig) => ({
  ...(await orig<typeof import('@/lib/firebase-config')>()),
  isRemoteConfigured: () => true,
  isTripRemoteConfigured: () => true,
}));
vi.mock('@/lib/token-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/token-auth')>()),
  getActiveTraveler: () => ({ name: 'Alex', token: 'tok-alex' }),
}));

import { fetchTripMeta, flushPendingTripSync, pushTripList } from '@/lib/trips-remote';
import {
  applyRemoteTripMeta,
  getKnownTrip,
  importRemoteTrips,
  joinTrip,
  readTripSyncQueue,
  renameKnownTrip,
  sanitizeTripConfig,
  setTripConfig,
  type TripMeta,
} from '@/core/trips/registry';
import { setSyncCode } from '@/core/storage/gateway';
import TripsHub from '@/components/trips-hub';
import { runTripMetaSelfHeal } from '@/components/itinerary-provider';

const ID = '11111111-2222-4333-8444-555566667777';
const META = `trips/${ID}/meta/info`;
const LIST = 'trips/tok-list/profile/tripList';
const NEWER = {
  start: '2027-05-01',
  end: '2027-05-10',
  destinations: ['Lima', 'Cusco'],
  vibe: 'none',
  updatedAt: 5,
  currency: 'PEN',
  legs: [
    { id: 'main', name: 'Peru', currency: 'PEN' },
    { id: 'lab12cd34', name: 'Bolivia', currency: 'BOB' },
  ],
  homeTz: 'America/New_York',
  stops: [
    { date: '2027-05-01', city: 'Lima', legId: 'main', tz: 'America/Lima', lat: -12, lng: -77 },
    { date: '2027-05-05', city: 'Cusco', legId: 'lab12cd34' },
  ],
};

const { start: _start, end: _end, ...REST } = NEWER;
const UNDATED = { ...REST, stops: NEWER.stops.map(({ date: _date, ...stop }) => stop) };

/** Join a trip a newer version published, through the real read path. */
async function joinNewerTrip(config: object = NEWER): Promise<void> {
  docs.set(META, { name: 'Andes', updatedAt: 1000, config: clone(config) });
  joinTrip(ID);
  applyRemoteTripMeta(ID, (await fetchTripMeta(ID))!);
}

let root: Root | undefined;
async function renameInHub(from: string, to: string): Promise<void> {
  const hub = document.body.appendChild(document.createElement('div'));
  root = createRoot(hub);
  await act(async () => root!.render(createElement(TripsHub)));
  await act(async () => hub.querySelector<HTMLElement>(`[aria-label="Rename ${from}"]`)!.click());
  const input = hub.querySelector<HTMLInputElement>('[data-testid^="trips-hub-rename-input-"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, to);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  docs.clear();
  writes.length = 0;
  online = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe.each([
  ['with dates', NEWER],
  ['without dates', UNDATED],
])('the config of a trip %s survives every write, fields from a newer version included', (_kind, CONFIG) => {
  it('a rename sends only the name and leaves the stored config alone', async () => {
    await joinNewerTrip(CONFIG);
    await renameInHub('Andes', 'Andes 2027');
    await vi.waitFor(() => expect(writes).toHaveLength(1));

    expect(writes[0]).toEqual({
      path: META,
      data: { name: 'Andes 2027', updatedAt: getKnownTrip(ID)!.updatedAt },
      merge: true,
    });
    expect(docs.get(META)?.config).toEqual(CONFIG);
  });

  it('a queued rename retried later sends only the name', async () => {
    await joinNewerTrip(CONFIG);
    online = false;
    await renameInHub('Andes', 'Andes 2027');
    await vi.waitFor(() => expect(readTripSyncQueue().meta).toEqual([ID]));
    expect(writes).toEqual([]);

    online = true;
    await flushPendingTripSync();
    expect(writes).toHaveLength(1);
    expect(writes[0].data).toEqual({ name: 'Andes 2027', updatedAt: getKnownTrip(ID)!.updatedAt });
    expect(docs.get(META)).toEqual({ ...writes[0].data, config: CONFIG });
  });

  it('the start-up push over an older name sends only the name', async () => {
    await joinNewerTrip(CONFIG);
    renameKnownTrip(ID, 'Andes 2027');
    runTripMetaSelfHeal();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].path).toBe(META);
    expect(writes[0].data).toEqual({ name: 'Andes 2027', updatedAt: getKnownTrip(ID)!.updatedAt });
    expect(docs.get(META)).toEqual({ ...writes[0].data, config: CONFIG });
  });

  it('the trip-list merge keeps them, whichever side holds the trip', async () => {
    const entry = { id: ID, name: 'Andes', joinedAt: 1, updatedAt: 1000, config: clone(CONFIG) } as TripMeta;
    const pushedConfig = () => (writes.at(-1)!.data.trips as TripMeta[]).find((t) => t.id === ID)?.config;
    setSyncCode('tok-list');

    docs.set(LIST, { version: 1, trips: [entry] });
    await pushTripList('tok-list');
    expect(pushedConfig()).toEqual(CONFIG);

    importRemoteTrips([entry]);
    docs.set(LIST, { version: 1, trips: [] });
    await pushTripList('tok-list');
    expect(pushedConfig()).toEqual(CONFIG);
  });
});

describe('sanitizeTripConfig output is stable', () => {
  it.each([NEWER, UNDATED])('sanitising twice, or from another key order, gives identical text', (config) => {
    const once = JSON.stringify(sanitizeTripConfig(config));
    expect(JSON.stringify(sanitizeTripConfig(JSON.parse(once)))).toBe(once);
    const reversed = Object.fromEntries(Object.entries(config).reverse());
    expect(JSON.stringify(sanitizeTripConfig(reversed))).toBe(once);
  });

  it('a newer stamp on an unchanged config is not reported as a change when only this device has coordinates', async () => {
    await joinNewerTrip();
    setTripConfig(ID, { ...getKnownTrip(ID)!.config!, cityCoords: { Lima: { latitude: -12, longitude: -77 } } }, false);
    docs.set(META, { ...docs.get(META)!, updatedAt: 2000 });
    expect(applyRemoteTripMeta(ID, (await fetchTripMeta(ID))!)).toBe(false);
    expect(getKnownTrip(ID)?.config?.cityCoords).toEqual({ Lima: { latitude: -12, longitude: -77 } });
  });
});

describe('a peer config keeps the places this device looked up', () => {
  const LIMA = { latitude: -12.04318, longitude: -77.02824 };
  const CUSCO = { latitude: -13.53188, longitude: -71.96701 };
  const at = (c: typeof LIMA) => ({ tz: 'America/Lima', countryCode: 'PE', lat: c.latitude, lng: c.longitude });
  const PLAIN = {
    start: '2027-05-01',
    end: '2027-05-10',
    destinations: ['Lima', 'Cusco'],
    vibe: 'none',
    updatedAt: 5,
    stops: [
      { date: '2027-05-01', city: 'Lima' },
      { date: '2027-05-05', city: 'Cusco' },
    ],
  };
  const FILLED = {
    ...PLAIN,
    cityCoords: { Lima: LIMA, Cusco: CUSCO },
    stops: [
      { ...PLAIN.stops[0], ...at(LIMA) },
      { ...PLAIN.stops[1], ...at(CUSCO) },
    ],
  };
  const apply = (config: object, updatedAt = 2000) =>
    applyRemoteTripMeta(ID, { name: 'Andes', updatedAt, config: sanitizeTripConfig(config)! });

  async function joinAndFill(): Promise<void> {
    await joinNewerTrip(PLAIN);
    setTripConfig(ID, FILLED, false);
  }

  it.each([
    ['none of them', PLAIN],
    ['the coordinates only', { ...PLAIN, cityCoords: { Cusco: CUSCO, Lima: LIMA } }],
    ['one of the coordinates', { ...PLAIN, cityCoords: { Cusco: CUSCO } }],
    ['all of them', FILLED],
  ])('a newer stamp on a config with %s is not a change', async (_label, config) => {
    await joinAndFill();
    expect(apply(config)).toBe(false);
    expect(getKnownTrip(ID)?.updatedAt).toBe(2000);
    expect(getKnownTrip(ID)?.config).toEqual(FILLED);
  });

  it('a rename is still taken, without losing them', async () => {
    await joinAndFill();
    applyRemoteTripMeta(ID, { name: 'Andes 2027', updatedAt: 2000, config: sanitizeTripConfig(PLAIN)! });
    expect(getKnownTrip(ID)?.name).toBe('Andes 2027');
    expect(getKnownTrip(ID)?.config).toEqual(FILLED);
  });

  it('a city visited twice and filled on one stop only is not a change', async () => {
    const stops = [...FILLED.stops, { date: '2027-05-08', city: 'Lima' }];
    await joinNewerTrip({ ...FILLED, stops });
    expect(apply({ ...FILLED, stops })).toBe(false);
  });

  it('a coordinate both sides still hold for a removed city is not a change', async () => {
    const cityCoords = { Quito: { latitude: -0.22985, longitude: -78.52495 }, ...FILLED.cityCoords };
    await joinNewerTrip({ ...FILLED, cityCoords });
    expect(apply({ ...FILLED, cityCoords })).toBe(false);
  });

  it('what the peer has wins, and a city the peer removed goes', async () => {
    await joinAndFill();
    const moved = { ...at(CUSCO), tz: 'America/Bogota', lat: 5, lng: -74 };
    const theirs = {
      ...PLAIN,
      updatedAt: 6,
      destinations: ['Cusco'],
      cityCoords: { Cusco: { latitude: 5, longitude: -74 } },
      stops: [{ date: '2027-05-01', city: 'Cusco', ...moved }],
    };
    expect(apply(theirs)).toBe(true);
    expect(getKnownTrip(ID)?.config).toEqual(theirs);
  });
});

describe('the place fields on a stop', () => {
  const stopFrom = (fields: object) =>
    sanitizeTripConfig({
      start: '2027-05-01',
      end: '2027-05-10',
      destinations: ['Lima'],
      vibe: 'none',
      updatedAt: 5,
      stops: [{ date: '2027-05-01', city: 'Lima', ...fields }],
    })?.stops?.[0];
  const STOP = { date: '2027-05-01', city: 'Lima' };

  it.each([
    [{ countryCode: 'PE', lat: -12, lng: -77 }, { countryCode: 'PE', lat: -12, lng: -77 }],
    [{ countryCode: 'XK' }, { countryCode: 'XK' }],
    [{ countryCode: 'pe', lat: -12, lng: -77 }, { lat: -12, lng: -77 }],
    [{ countryCode: 'PER' }, {}],
    [{ countryCode: 'PE', lat: -12 }, { countryCode: 'PE' }],
    [{ lng: -77 }, {}],
    [{ lat: 91, lng: 0 }, {}],
    [{ lat: 0, lng: -181 }, {}],
    [{ lat: '-12', lng: '-77' }, {}],
    [{ lat: NaN, lng: 0 }, {}],
  ])('%j is stored as %j', (fields, kept) => {
    expect(stopFrom(fields)).toEqual({ ...STOP, ...kept });
  });

  it('are written after the zone and before unknown fields, and an older config gains nothing', () => {
    const text = JSON.stringify(stopFrom({ nights: 3, lng: -77, lat: -12, countryCode: 'PE', tz: 'America/Lima' }));
    expect(text).toBe(
      '{"date":"2027-05-01","city":"Lima","tz":"America/Lima","countryCode":"PE","lat":-12,"lng":-77,"nights":3}',
    );
    expect(JSON.stringify(stopFrom({}))).toBe('{"date":"2027-05-01","city":"Lima"}');
  });
});

describe('unknown config fields from hostile input are bounded', () => {
  const BASE = { start: '2027-05-01', end: '2027-05-10', destinations: ['Lima'], vibe: 'none', updatedAt: 5 };

  it('drops __proto__, and values that are not JSON', () => {
    const raw = JSON.parse(`{"__proto__":{"polluted":true},${JSON.stringify(BASE).slice(1)}`);
    const loop: Data = {};
    loop.self = loop;
    const out = sanitizeTripConfig({ ...raw, loop, big: BigInt(1), fn: () => 1, homeTz: 'UTC' });
    expect(out).toEqual({ ...BASE, homeTz: 'UTC' });

    const own = sanitizeTripConfig(raw)!;
    expect(Object.keys(own)).not.toContain('__proto__');
    expect((own as unknown as Data).polluted).toBeUndefined();
  });

  it('does not let a rejected declared field back in', () => {
    const out = sanitizeTripConfig({ ...BASE, currency: 7, cityCoords: 'x', stops: 'x' });
    expect(out).toEqual(BASE);
  });

  it('caps the total per config and keeps the fields that fit', () => {
    const out = sanitizeTripConfig({ ...BASE, a: 'x'.repeat(40_000), homeTz: 'UTC' });
    expect(out).toEqual({ ...BASE, homeTz: 'UTC' });

    const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, 'x'.repeat(1_000)]));
    const capped = sanitizeTripConfig({ ...BASE, ...many });
    const text = JSON.stringify(capped);
    expect(text.length).toBeGreaterThan(30_000);
    expect(text.length).toBeLessThan(33_000);
    expect(JSON.stringify(sanitizeTripConfig(capped))).toBe(text);
  });

  it('caps each stop on its own', () => {
    const out = sanitizeTripConfig({
      ...BASE,
      stops: [
        { date: '2027-05-01', city: 'Lima', note: 'x'.repeat(2_000), tz: 'America/Lima' },
        { date: '2027-05-02', city: 'Lima', tz: 'America/Lima' },
      ],
    });
    expect(out?.stops).toEqual([
      { date: '2027-05-01', city: 'Lima', tz: 'America/Lima' },
      { date: '2027-05-02', city: 'Lima', tz: 'America/Lima' },
    ]);
  });
});
