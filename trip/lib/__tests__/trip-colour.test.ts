// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

type Data = Record<string, unknown>;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const docs = new Map<string, Data>();
const writes: { path: string; data: Data }[] = [];
let online = true;

function write(ref: { path: string }, data: Data, opts?: { merge?: boolean; mergeFields?: string[] }): void {
  writes.push({ path: ref.path, data: clone(data) });
  docs.set(ref.path, opts?.merge || opts?.mergeFields ? { ...docs.get(ref.path), ...clone(data) } : clone(data));
}
const snapshot = (ref: { path: string }) => ({ exists: () => docs.has(ref.path), data: () => clone(docs.get(ref.path)) });
const fs = {
  doc: (_db: unknown, ...segs: string[]) => ({ path: segs.join('/') }),
  getDoc: async (ref: { path: string }) => snapshot(ref),
  setDoc: async (ref: { path: string }, data: Data, opts?: { merge?: boolean }) => {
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

import { nextTripColour, TRIP_COLOURS, tripColour } from '@/core/trips/colour';
import {
  applyRemoteTripMeta,
  getKnownTrip,
  importRemoteTrips,
  joinTrip,
  queueTripMeta,
  renameKnownTrip,
  sanitizeTripConfig,
  type TripMeta,
} from '@/core/trips/registry';
import { getKnownTripsRaw, setKnownTripsRaw, setSyncCode } from '@/core/storage/gateway';
import { fetchTripMeta, flushPendingTripSync, pushTripList } from '@/lib/trips-remote';

const ID = '11111111-2222-4333-8444-555566667777';
const META = `trips/${ID}/meta/info`;
const LIST = 'trips/tok-list/profile/tripList';
const PLAIN = {
  start: '2027-05-01',
  end: '2027-05-10',
  destinations: ['Lima'],
  vibe: 'none',
  updatedAt: 5,
  stops: [{ date: '2027-05-01', city: 'Lima' }],
};
const STORED = { ...PLAIN, colour: 'coral-9', homeTz: 'America/Lima' };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  docs.clear();
  writes.length = 0;
  online = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('tripColour', () => {
  it('the names and their order never change', () => {
    expect(TRIP_COLOURS.slice(0, 7)).toEqual(['vermilion', 'blue', 'green', 'ochre', 'magenta', 'teal', 'violet']);
  });

  it.each(TRIP_COLOURS)('%s is itself', (colour) => {
    expect(tripColour({ id: 'nepal-japan-2026', config: { colour } })).toBe(colour);
  });

  it.each([
    ['nepal-japan-2026', 'blue'],
    ['trip-b', 'green'],
    ['11111111-1111-4111-8111-111111111111', 'teal'],
  ])('%s without a usable colour is %s', (id, expected) => {
    expect(tripColour({ id })).toBe(expected);
    for (const colour of [undefined, '', 'Blue', 'constructor', 42, 'coral-9']) {
      expect(tripColour({ id, config: { colour: colour as string } })).toBe(expected);
    }
  });
});

describe('nextTripColour', () => {
  const trips = (...colours: string[]) => colours.map((colour, i) => ({ id: `t${i}`, joinedAt: i, config: { colour } }));
  it.each([
    ['the first when there are no trips', [], 'vermilion'],
    ['the first one nobody has', ['blue', 'vermilion', 'teal'], 'green'],
    ['the one used longest ago when all are used', ['green', 'blue', 'vermilion', 'ochre', 'magenta', 'teal', 'violet', 'green'], 'blue'],
  ])('is %s', (_label, used, expected) => {
    expect(nextTripColour(trips(...used))).toBe(expected);
    expect(nextTripColour(trips(...used).reverse())).toBe(expected);
  });

  it('counts the colour a trip without its own is shown in', () => {
    const shown = { id: 'nepal-japan-2026', joinedAt: 0 };
    expect(nextTripColour([shown, ...trips('vermilion')])).toBe('green');
  });
});

describe('the stored colour', () => {
  it.each(['blue', 'coral-9', 'Blue', ' teal ', 'x'.repeat(40)])('%j is kept exactly', (colour) => {
    expect(sanitizeTripConfig({ ...PLAIN, colour })?.colour).toBe(colour);
  });

  it.each([['41 characters', 'x'.repeat(41)], ['empty', ''], ['a number', 42], ['null', null], ['an object', { a: 1 }]])(
    '%s is dropped and the trip is kept',
    (_label, colour) => {
      expect(sanitizeTripConfig({ ...PLAIN, colour })).toStrictEqual(PLAIN);
    },
  );

  it('sits after the stops and before unknown fields', () => {
    expect(Object.keys(sanitizeTripConfig(STORED)!).slice(-3)).toEqual(['stops', 'colour', 'homeTz']);
  });

  it('a trip without one is written back byte for byte', () => {
    setKnownTripsRaw(JSON.stringify([{ id: ID, name: 'Andes', joinedAt: 1, config: sanitizeTripConfig(PLAIN) }]));
    const before = getKnownTripsRaw()!;
    renameKnownTrip(ID, 'Peru');
    const { updatedAt: _at, ...entry } = JSON.parse(getKnownTripsRaw()!)[0];
    expect(JSON.stringify([{ ...entry, name: 'Andes' }])).toBe(before);
    expect(before).not.toContain('colour');
  });
});

describe('a name this version does not know', () => {
  async function join(): Promise<void> {
    docs.set(META, { name: 'Andes', updatedAt: 1000, config: clone(STORED) });
    joinTrip(ID);
    applyRemoteTripMeta(ID, (await fetchTripMeta(ID))!);
  }

  it('survives being read, then a rename', async () => {
    await join();
    expect(getKnownTrip(ID)?.config).toEqual(STORED);
    renameKnownTrip(ID, 'Peru');
    expect(getKnownTrip(ID)?.config).toEqual(STORED);
    expect(TRIP_COLOURS).toContain(tripColour(getKnownTrip(ID)!));
  });

  it('is sent as it is by a queued rename that is retried', async () => {
    await join();
    renameKnownTrip(ID, 'Peru');
    queueTripMeta(ID);
    online = false;
    await flushPendingTripSync();
    expect(writes).toEqual([]);

    online = true;
    await flushPendingTripSync();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ path: META, data: { name: 'Peru' } });
    expect(docs.get(META)!.config).toEqual(STORED);
  });

  it('is sent as it is by the trip-list merge, whichever side holds the trip', async () => {
    const entry = { id: ID, name: 'Andes', joinedAt: 1, updatedAt: 1000, config: clone(STORED) } as TripMeta;
    const pushed = () => (writes.at(-1)!.data.trips as TripMeta[]).find((t) => t.id === ID)?.config;
    setSyncCode('tok-list');

    docs.set(LIST, { version: 1, trips: [entry] });
    await pushTripList('tok-list');
    expect(pushed()).toEqual(STORED);

    importRemoteTrips([entry]);
    docs.set(LIST, { version: 1, trips: [] });
    await pushTripList('tok-list');
    expect(writes).toHaveLength(2);
    expect(pushed()).toEqual(STORED);
  });
});
