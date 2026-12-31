// @vitest-environment jsdom
// Two devices, each with its own localStorage, over one Firestore: a rename on one and a change of
// dates on the other both survive, in any order and whoever was offline.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Data = Record<string, unknown>;
type Ref = { path: string };
type SetOptions = { merge?: boolean; mergeFields?: string[] };

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const isMap = (v: unknown): v is Data => typeof v === 'object' && v !== null && !Array.isArray(v);
const deepMerge = (old: Data, next: Data): Data => {
  const out = { ...old };
  for (const [k, v] of Object.entries(next)) out[k] = isMap(out[k]) && isMap(v) ? deepMerge(out[k] as Data, v) : v;
  return out;
};

const docs = new Map<string, Data>();
let writes = 0;
let online = true;
/** While set, a push waits here before it reads or writes anything. */
let hold: Promise<void> | null = null;
/** Plain writes land in the order they were made. A transaction does not wait for them. */
let line: Promise<void> = Promise.resolve();

function set(ref: Ref, data: Data, { merge, mergeFields }: SetOptions = {}): void {
  writes += 1;
  const old = docs.get(ref.path) ?? {};
  if (mergeFields) docs.set(ref.path, { ...old, ...Object.fromEntries(mergeFields.map((k) => [k, clone(data[k])])) });
  else docs.set(ref.path, merge ? deepMerge(old, clone(data)) : clone(data));
}
const snapshot = (ref: Ref) => ({ exists: () => docs.has(ref.path), data: () => clone(docs.get(ref.path)) });
const fs = {
  doc: (_db: unknown, ...segs: string[]) => ({ path: segs.join('/') }),
  getDoc: async (ref: Ref) => snapshot(ref),
  setDoc: async (ref: Ref, data: Data, opts?: SetOptions) => {
    if (!online) throw new Error('unavailable');
    const held = hold;
    line = line.then(() => held ?? undefined).then(() => set(ref, data, opts));
    return line;
  },
  runTransaction: async (_db: unknown, fn: (tx: unknown) => Promise<void>) => {
    if (!online) throw new Error('unavailable');
    await hold;
    return fn({ get: async (ref: Ref) => snapshot(ref), set });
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

import { fetchTripMeta, flushPendingTripSync, pushTripMeta } from '@/lib/trips-remote';
import {
  applyRemoteTripMeta,
  editTripConfig,
  getKnownTrip,
  joinTrip,
  mergeTripLists,
  queueTripMeta,
  readTripSyncQueue,
  renameKnownTrip,
  setTripConfig,
  SHARED_NAME,
  type TripConfigBlock,
} from '@/core/trips/registry';
import { tripMetaSelfHealGuard } from '@/core/storage/gateway';
import { resolveAndCacheCityCoords } from '@/lib/city-geocode';
import { runTripMetaSelfHeal } from '@/components/itinerary-provider';
import TripsHub from '@/components/trips-hub';

const ID = '11111111-2222-4333-8444-555566667777';
const META = `trips/${ID}/meta/info`;
const CONFIG: TripConfigBlock = {
  start: '2027-05-01',
  end: '2027-05-09',
  destinations: ['Lima', 'La Paz'],
  vibe: 'none',
  currency: 'PEN',
  legs: [
    { id: 'main', name: 'Peru', currency: 'PEN' },
    { id: 'bo', name: 'Bolivia', currency: 'BOB' },
  ],
  stops: [
    { date: '2027-05-01', city: 'Lima', legId: 'main' },
    { date: '2027-05-05', city: 'La Paz', legId: 'bo' },
  ],
  updatedAt: 0,
};

type Device = 'A' | 'B';
let images: Partial<Record<Device, Record<string, string>>>;
let current: Device;
/** Put one device's storage away and get the other's out. Every switch is a second later. */
function on(device: Device): void {
  images[current] = { ...localStorage };
  localStorage.clear();
  for (const [k, v] of Object.entries(images[device] ?? {})) localStorage.setItem(k, v);
  current = device;
  vi.setSystemTime(Date.now() + 1000);
}

const trip = () => getKnownTrip(ID)!;
const see = () => [trip().name, trip().config?.start];
const stored = () => docs.get(META) as { name: string; updatedAt: number; config: TripConfigBlock };
const tick = () => new Promise((r) => setTimeout(r, 0));

async function load(): Promise<void> {
  const remote = await fetchTripMeta(ID);
  if (remote) applyRemoteTripMeta(ID, remote);
}
function rename(name: string): Promise<void> {
  renameKnownTrip(ID, name);
  return pushTripMeta(ID, { name, updatedAt: trip().updatedAt });
}
function pushConfig(): Promise<void> {
  queueTripMeta(ID);
  return pushTripMeta(ID, { name: trip().name, config: trip().config, updatedAt: trip().updatedAt });
}
function edit(change: Partial<TripConfigBlock>): Promise<void> {
  editTripConfig(ID, { ...trip().config!, ...change });
  return pushConfig();
}
const moveTo = (start: string) => edit({ start, end: '2027-05-20', stops: [{ date: start, city: 'Lima', legId: 'main' }] });

/** Both devices are back online, retry what is queued and load the trip, twice. */
async function settle(): Promise<void> {
  online = true;
  for (const device of ['A', 'B', 'A', 'B'] as const) {
    on(device);
    await flushPendingTripSync();
    await load();
  }
}
/** What A, B and the shared document hold in the end; nothing may be left waiting. */
async function everywhere(): Promise<unknown[]> {
  await settle();
  const out: unknown[] = [];
  for (const device of ['A', 'B'] as const) {
    on(device);
    out.push(see());
    expect(readTripSyncQueue().meta).toEqual([]);
  }
  return [...out, [stored().name, stored().config.start]];
}
function holdPushes(): () => void {
  let release!: () => void;
  hold = new Promise<void>((r) => (release = r));
  return () => {
    hold = null;
    release();
  };
}
const thrice = <T,>(v: T): T[] => [v, v, v];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2027, 0, 1) });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.clear();
  sessionStorage.clear();
  docs.clear();
  online = true;
  hold = null;
  line = Promise.resolve();
  images = {};
  current = 'A';
  joinTrip(ID, 'Andes');
  setTripConfig(ID, CONFIG);
  await pushConfig();
  on('B');
  joinTrip(ID);
  await load();
  expect(see()).toEqual(['Andes', '2027-05-01']);
  writes = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a rename on A and new dates on B both survive', () => {
  const orders: Device[][] = [['A', 'B'], ['B', 'A']];
  const cases = orders.flatMap((order) => ['nobody', 'A', 'B', 'AB'].map((offline) => ({ order, offline })));

  it.each(cases)('$order in turn, offline: $offline', async ({ order, offline }) => {
    for (const device of order) {
      on(device);
      online = !offline.includes(device);
      await (device === 'A' ? rename('Andes 2027') : moveTo('2027-05-11'));
    }
    expect(await everywhere()).toEqual(thrice(['Andes 2027', '2027-05-11']));
  });

  it.each(orders)('in the synced trip list, %s first', async (first) => {
    online = false;
    const rows = {} as Record<Device, ReturnType<typeof trip>>;
    for (const device of first === 'A' ? (['A', 'B'] as const) : (['B', 'A'] as const)) {
      on(device);
      await (device === 'A' ? rename('Andes 2027') : moveTo('2027-05-11'));
      rows[device] = trip();
    }
    for (const [local, remote] of [[rows.A, rows.B], [rows.B, rows.A]]) {
      for (const opts of [{}, { keepUnknownKeys: true }]) {
        const [row] = mergeTripLists([local], [remote], [], [], opts).merged;
        expect([row.name, row.config?.start]).toEqual(['Andes 2027', '2027-05-11']);
      }
    }
  });

  it('when an older version renames the trip from an old copy, the next start puts the dates back', async () => {
    on('B');
    await moveTo('2027-05-11');
    docs.set(META, { name: 'Old copy', updatedAt: Date.now() + 5, config: clone(CONFIG) });

    on('B');
    tripMetaSelfHealGuard.markRun(ID); // no page reload here
    runTripMetaSelfHeal();
    await vi.waitFor(() => expect(stored().config.start).toBe('2027-05-11'));
    expect(await everywhere()).toEqual(thrice(['Old copy', '2027-05-11']));
  });
});

describe('two changes of dates', () => {
  it.each(['nobody', 'A', 'B', 'AB'])('the later one wins whole, offline: %s', async (offline) => {
    on('A');
    online = !offline.includes('A');
    await edit({ start: '2027-04-01', currency: 'USD' });
    on('B');
    online = !offline.includes('B');
    await moveTo('2027-05-11');
    const later = trip().config;

    expect(await everywhere()).toEqual(thrice(['Andes', '2027-05-11']));
    expect(stored().config).toEqual(later);
    on('A');
    expect(trip().config).toEqual(later);
  });

  it('an edit made after one from a device whose clock runs ahead still wins', async () => {
    on('A');
    const now = Date.now();
    vi.setSystemTime(now + 3_600_000);
    await moveTo('2027-05-11');
    await rename('Ahead');
    vi.setSystemTime(now);

    on('B');
    await load();
    await moveTo('2027-05-12');
    await rename('Behind');
    expect(await everywhere()).toEqual(thrice(['Behind', '2027-05-12']));
  });
});

describe('an edit made while a push is on its way stays queued', () => {
  it.each([
    ['config', pushConfig],
    ['rename', () => rename('Andes 2027')],
  ])('%s', async (_kind, push) => {
    const release = holdPushes();
    const first = push();
    await tick();
    online = false;
    await moveTo('2027-05-11');
    release();
    await first;
    expect(stored().config.start).toBe('2027-05-01');
    expect(readTripSyncQueue().meta).toEqual([ID]);

    online = true;
    await flushPendingTripSync();
    expect(stored().config.start).toBe('2027-05-11');
    expect(readTripSyncQueue().meta).toEqual([]);
  });

  it('retry', async () => {
    online = false;
    await moveTo('2027-05-11');
    online = true;
    const release = holdPushes();
    const flush = flushPendingTripSync();
    await tick();
    editTripConfig(ID, { ...trip().config!, start: '2027-05-12' });
    queueTripMeta(ID);
    release();
    await flush;
    expect(stored().config.start).toBe('2027-05-11');
    expect(readTripSyncQueue().meta).toEqual([ID]);

    await flushPendingTripSync();
    expect(stored().config.start).toBe('2027-05-12');
  });

  it('a rename sent while dates are still waiting does not clear them', async () => {
    online = false;
    await moveTo('2027-05-11');
    online = true;
    await rename('Andes 2027');
    expect(readTripSyncQueue().meta).toEqual([ID]);
    expect(await everywhere()).toEqual(thrice(['Andes 2027', '2027-05-11']));
  });
});

describe('two renames in a row on the trips page', () => {
  it('the second wins when the first is slow to land', async () => {
    const hub = document.body.appendChild(document.createElement('div'));
    const root = createRoot(hub);
    await act(async () => root.render(createElement(TripsHub)));
    const renameInHub = async (from: string, to: string) => {
      await act(async () => hub.querySelector<HTMLElement>(`[aria-label="Rename ${from}"]`)!.click());
      const input = hub.querySelector<HTMLInputElement>('[data-testid^="trips-hub-rename-input-"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, to);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await tick();
      });
    };
    const release = holdPushes();
    await renameInHub('Andes', 'First');
    hold = null; // only the first one is slow
    await renameInHub('First', 'Second');
    release();
    await act(() => vi.waitFor(() => expect(readTripSyncQueue().meta).toEqual([])));
    act(() => root.unmount());
    hub.remove();
    expect(await everywhere()).toEqual(thrice(['Second', '2027-05-01']));
  });
});

describe('a trip really named like the placeholder', () => {
  beforeEach(() => rename(SHARED_NAME));

  it('sends new dates made offline', async () => {
    online = false;
    await moveTo('2027-05-11');
    online = true;
    await flushPendingTripSync();
    expect(stored().config.start).toBe('2027-05-11');
  });

  it('sends newer dates at start-up', async () => {
    editTripConfig(ID, { ...trip().config!, start: '2027-05-02' });
    tripMetaSelfHealGuard.markRun(ID);
    runTripMetaSelfHeal();
    await vi.waitFor(() => expect(stored().config.start).toBe('2027-05-02'));
  });

  it('is published when it was made offline, and one without a config is not', async () => {
    docs.clear();
    queueTripMeta(ID);
    await flushPendingTripSync();
    expect(stored()).toMatchObject({ name: SHARED_NAME, config: CONFIG });

    const joined = '33333333-2222-4333-8444-555566667777';
    joinTrip(joined);
    queueTripMeta(joined);
    await flushPendingTripSync();
    expect(docs.has(`trips/${joined}/meta/info`)).toBe(false);
    expect(readTripSyncQueue().meta).toEqual([]);
  });
});

describe('the shared document', () => {
  it('gets the dates when it holds only a name', async () => {
    docs.set(META, { name: 'Andes', updatedAt: trip().updatedAt });
    await pushConfig();
    expect(stored().config).toEqual(CONFIG);
  });

  it('takes a plain rename without leaving the trip queued', async () => {
    await rename('Andes 2027');
    expect(stored()).toMatchObject({ name: 'Andes 2027', config: CONFIG });
    expect(readTripSyncQueue().meta).toEqual([]);
  });

  it('keeps a later config this version cannot read', async () => {
    const unreadable = { shape: 'new', updatedAt: Date.now() + 60_000 };
    docs.set(META, { ...stored(), config: unreadable });
    await moveTo('2027-05-11');
    await rename('Andes 2027');
    await flushPendingTripSync();
    expect(stored()).toMatchObject({ name: 'Andes 2027', config: unreadable });
    expect(stored().config).toEqual(unreadable);
  });

  it('loses the section and the stop an edit removed', async () => {
    await edit({ destinations: ['Lima'], legs: [CONFIG.legs![0]], stops: [CONFIG.stops![0]], currency: undefined });
    expect(stored().config).toEqual(trip().config);
    expect(stored().config.legs).toEqual([CONFIG.legs![0]]);
    expect(stored().config).not.toHaveProperty('currency');
  });

  it('is not written when neither part is newer', async () => {
    await pushConfig();
    expect(writes).toBe(0);
    expect(readTripSyncQueue().meta).toEqual([]);
  });
});

describe('what counts as an edit', () => {
  it('finding a location changes no stamp and queues nothing', async () => {
    const before = trip();
    const results = [{ name: 'Lima', latitude: -12, longitude: -77, population: 9_000_000, feature_code: 'PPLC', country_code: 'PE' }];
    const fetchImpl = (async () => ({ ok: true, json: async () => ({ results }) })) as unknown as typeof fetch;
    await resolveAndCacheCityCoords(ID, ['Lima'], { fetchImpl });
    expect(trip().config?.cityCoords).toEqual({ Lima: { latitude: -12, longitude: -77 } });
    expect([trip().updatedAt, trip().config?.updatedAt]).toEqual([before.updatedAt, 0]);
    expect(readTripSyncQueue().meta).toEqual([]);
  });

  it('new dates move the stamp of the config, not the one of the name', () => {
    const before = trip().updatedAt;
    const saved = editTripConfig(ID, { ...trip().config!, start: '2027-05-02' });
    expect(saved).toEqual(trip().config);
    expect(saved?.updatedAt).toBe(Date.now());
    expect(trip().updatedAt).toBe(before);
  });

  it('nothing is saved for an unknown trip, an invalid config or a refused write', () => {
    expect(editTripConfig('22222222-2222-4333-8444-555566667777', CONFIG)).toBeUndefined();
    expect(getKnownTrip('22222222-2222-4333-8444-555566667777')).toBeUndefined();
    expect(editTripConfig(ID, { ...CONFIG, destinations: [] })).toBeUndefined();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(editTripConfig(ID, { ...CONFIG, start: '2027-05-02' })).toBeUndefined();
    expect(trip().config).toEqual(CONFIG);
  });
});
