// @vitest-environment jsdom
// A backup file read, opened as a new trip, and added to the open one: what is in the file is on the
// device and on the server afterwards, or it is counted, and a stopped import leaves nothing behind.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Env = Record<string, unknown>;
const h = vi.hoisted(() => ({
  sync: true,
  blobs: new Map<string, Blob>(),
  beforeDelete: null as null | (() => void),
  /** Runs before a picture is stored. */
  beforePut: null as null | ((id: string) => void | Promise<unknown> | { ok: false; reason: 'quota' | 'unavailable' }),
}));

vi.mock('@/lib/firebase-remote', async () => (await import('./fake-firestore')).firebaseRemote);
vi.mock('@/lib/firebase-config', async (orig) => ({
  ...(await orig<typeof import('@/lib/firebase-config')>()),
  isRemoteConfigured: () => h.sync,
  isTripRemoteConfigured: () => h.sync,
}));
vi.mock('@/core/photos/blob-store', async (orig) => ({
  ...(await orig<typeof import('@/core/photos/blob-store')>()),
  defaultBlobStore: {
    get: async (id: string) => h.blobs.get(id) ?? null,
    list: async () => [...h.blobs.keys()],
    delete: async (id: string) => {
      h.beforeDelete?.();
      h.blobs.delete(id);
    },
    putWithId: async (id: string, blob: Blob) => {
      const stop = await h.beforePut?.(id);
      if (stop) return stop;
      h.blobs.set(id, blob);
      return { ok: true, id };
    },
  },
}));

import '@/lib/firebase-remote';
import { docs, forgetWrites, log, resetServer, server } from './fake-firestore';

const OPEN = 'open-trip-0000-0000-0000';
const LIST = 'tripPlannerKnownTrips';
const IMPORT = 'tripPlannerImport';
const FROZEN = readFileSync(join(__dirname, '__fixtures__/trip-backup-v7.10.3.json'), 'utf8').replace(/\r\n/g, '\n');
const PICTURE = 'data:image/jpeg;base64,AQIDBAUGBwg=';
const at = '2026-11-20T09:00:00.000Z';

/** A page load: fresh modules over the same storage and server. */
async function load() {
  vi.resetModules();
  const open = await import('@/lib/open-backup');
  const registry = await import('@/core/trips/registry');
  return { ...open, ...registry };
}
type App = Awaited<ReturnType<typeof load>>;
let app: App;

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
/** Blobs of the page and of Node are not the same class. */
const isFile = (v: unknown): v is Blob => typeof (v as Blob | null)?.arrayBuffer === 'function';
const file = (env: unknown) => new Blob([typeof env === 'string' ? env : JSON.stringify(env)]);
const env = (domains: Env, more: Env = {}): Env => ({
  format: 'nepal-japan-trip-backup',
  version: 1,
  exportedAt: '2030-01-02T03:04:05.000Z',
  tripId: 'source-trip-0000-0000-0000',
  remoteId: 'source-trip-0000-0000-0000',
  domains,
  photos: { meta: [], blobs: {} },
  ...more,
});
const item = (id: string, more: Env = {}) => ({ id, title: `Plan ${id}`, category: 'food', ...more });
const day = (date: string, city: string, country: string, ...items: unknown[]) => ({ date, city, country, items });
const plan = (...days: unknown[]) => ({ schemaVersion: 5, updatedAt: at, payload: days });
const cost = (id: string, leg: string, more: Env = {}) => ({ id, leg, category: 'food', amount: 10, createdAt: at, ...more });
const photo = (id: string, owner: Env = { kind: 'journal', date: '2031-05-03' }) => ({
  id, owner, altText: id, w: 4, h: 3, bytes: 8, createdAt: at,
});
const entry = (date: string, text: string, updatedAt = at) => ({ date, text, createdAt: at, updatedAt });

async function preview(raw: unknown) {
  const read = await app.readBackup(isFile(raw) ? raw : file(raw));
  if ('error' in read) throw new Error(read.error);
  return read;
}
type Preview = Awaited<ReturnType<typeof preview>>;
const answers = (p: Preview, more: Env = {}) => ({
  name: p.name || 'A trip',
  photos: true,
  countries: p.history.countries,
  cities: true,
  currencies: Object.fromEntries(p.ask.currencies.map((c) => [c.legId, 'EUR'])),
  ...(p.ask.place ? { place: 'Port Alder' } : {}),
  ...more,
});
async function openTrip(raw: unknown, more: Env = {}) {
  const p = await preview(raw);
  const res = await app.openAsNewTrip(p, answers(p, more));
  if (!res.ok) throw new Error(res.error);
  return { ...res, p };
}
const slot = (id: string, name: string) => JSON.parse(localStorage.getItem(`trip:${id}:${name}`) ?? 'null');
const image = () => ({ ...localStorage }) as Record<string, string>;
const put = (saved: Record<string, string>) => {
  localStorage.clear();
  for (const [k, v] of Object.entries(saved)) localStorage.setItem(k, v);
};
const listed = () => (JSON.parse(localStorage.getItem(LIST) ?? '[]') as { id: string; name: string }[]).map((t) => t.id);

/** The first load of a trip: listeners first, then what is queued, as slow as it can be. */
async function firstLoad(id: string) {
  app.joinTrip(id);
  app = await load();
  const ports = [
    ['itinerary', 'itineraryOutboxSync', 'itineraryStoragePort', 'itinerarySyncPort'],
    ['expenses', 'expensesOutboxSync', 'expensesStoragePort', 'expensesSyncPort'],
    ['budget', 'budgetOutboxSync', 'budgetStoragePort', 'budgetSyncPort'],
    ['docs', 'docsOutboxSync', 'docsStoragePort', 'docsSyncPort'],
    ['places', 'placesOutboxSync', 'myPlacesStoragePort', 'placesSyncPort'],
  ];
  const modules = await Promise.all([
    import('@/lib/itinerary-ports'),
    import('@/lib/expenses-ports'),
    import('@/lib/budget-ports'),
    import('@/lib/docs-ports'),
    import('@/lib/places-ports'),
  ]);
  const { flushOutbox } = await import('@/core/sync/outbox');
  const stops = ports.map(([, , , sync], i) => (modules[i] as never as Record<string, { subscribe: () => () => void }>)[sync].subscribe());
  await wait(60);
  for (const [i, [, chunk, storage]] of ports.entries()) {
    const m = modules[i] as never as Record<string, never>;
    await flushOutbox(m[chunk], m[storage]);
  }
  await (await import('@/lib/trips-remote')).flushPendingTripSync();
  await (await import('@/lib/journal-remote')).flushPendingJournal();
  await wait();
  stops.forEach((stop) => stop());
}
/** What the app shows of the open trip. */
async function shown() {
  const { loadPlans } = await import('@/lib/itinerary-storage');
  const { loadBudget, loadExpenses } = await import('@/core/budget/storage');
  const { loadDocs } = await import('@/core/docs/storage');
  const { loadMyPlaces } = await import('@/core/places/storage');
  return {
    plans: Object.fromEntries(loadPlans().filter((d) => d.items.length).map((d) => [d.date, d.items.map((i) => i.id)])),
    expenses: loadExpenses().filter((e) => !e.deleted).map((e) => e.id).sort(),
    budget: loadBudget(),
    documents: loadDocs(),
    places: loadMyPlaces().map((p) => p.id),
  };
}
const cloudRows = (id: string, path: string) => (docs.get(`trips/${id}/${path}`)?.items ?? []) as { id: string; deleted?: boolean }[];

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  h.sync = true;
  h.blobs.clear();
  h.beforePut = null;
  h.beforeDelete = null;
  resetServer();
  localStorage.setItem('tripPlannerToken', 'Wren');
  localStorage.setItem('tripPlannerUserName', 'Wren');
  localStorage.setItem('tripPlannerSyncCode', 'account-code');
  localStorage.setItem('nepal_japan_device_id', 'device-a');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  app = await load();
});

describe('a v7.10.3 file on an empty device', () => {
  it('asks for the currency and a name, then holds everything the file has under a new id', async () => {
    const p = await preview(FROZEN);
    expect(p.ask).toEqual({ place: false, currencies: [{ legId: 'main', name: 'Port Alder × Merrow Bay' }] });
    expect(p.config).toMatchObject({ start: '2031-05-03', end: '2031-05-06', destinations: ['Port Alder', 'Merrow Bay'] });
    expect(p.unreadable).toEqual({});
    const before = image();
    expect(await app.openAsNewTrip(p, answers(p, { name: ' ' }))).toEqual({ ok: false, error: 'Give the trip a name.' });
    expect(await app.openAsNewTrip(p, answers(p, { currencies: {} }))).toMatchObject({ ok: false });
    expect(image()).toEqual(before);

    const res = await app.openAsNewTrip(p, answers(p, { name: 'Coast' }));
    if (!res.ok) throw new Error(res.error);
    expect(res.counts).toEqual(p.counts);
    expect(res.counts).toEqual({
      plans: 4, daysWithPlans: 4, expenses: 1, budgets: 1, documentsTicked: 1, documents: 1, places: 1, packing: 1,
      favourites: 1, links: 1, anchors: 1, journal: 1, photos: 1, pictures: 1, card: 0,
    });
    const { domains } = JSON.parse(FROZEN);
    expect(slot(res.id, 'itinerary').payload.flatMap((d: { items: Env[] }) => d.items.map((i) => i.id))).toEqual([
      'it-1', 'it-2', 'it-3', 'it-4',
    ]);
    expect(slot(res.id, 'expenses')[0]).toMatchObject(domains.expenses[0]);
    expect(slot(res.id, 'journal')).toEqual(domains.journal);
    expect(slot(res.id, 'packing')).toEqual(domains.packing);
    expect(slot(res.id, 'favorites')).toEqual(domains.favorites);
    expect(slot(res.id, 'dayAnchors')).toEqual(domains.dayAnchors);
    expect(slot(res.id, 'shareInbox')).toEqual(domains.shareInbox);
    expect(slot(res.id, 'myPlaces')[0]).toMatchObject(domains.myPlaces[0]);
    expect([...new Uint8Array(await h.blobs.get('ph-1')!.arrayBuffer())]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(app.getKnownTrip(res.id)).toMatchObject({ name: 'Coast', config: { currency: 'EUR', updatedAt: 0, colour: expect.any(String) } });
    expect(localStorage.getItem(IMPORT)).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.startsWith('nepal_japan_')).sort()).toEqual([
      'nepal_japan_device_id', 'nepal_japan_trips_created_here',
    ]);
  });

  it('is an ordinary synced trip after one load, with nothing left to send', async () => {
    const { id } = await openTrip(FROZEN, { name: 'Coast' });
    await firstLoad(id);
    expect(docs.get(`trips/${id}`)).toMatchObject({ members: { uid: 'owner' } });
    expect(docs.get(`trips/${id}/meta/info`)).toMatchObject({ name: 'Coast', config: { currency: 'EUR' } });
    expect(cloudRows(id, 'days/2031-05-05').map((i) => i.id)).toEqual(['it-3']);
    expect(docs.get(`trips/account-code/profile/journal_${id}`)).toMatchObject({
      entries: { '2031-05-03': { text: 'Fog lifted at noon', updatedAt: at } },
    });
    expect(app.unsyncedEditCount()).toBe(0);
    expect((await shown()).plans['2031-05-03']).toEqual(['it-1']);
  });
});

describe('the built-in trip of v7.10.3', () => {
  async function builtIn() {
    const dump = JSON.parse(readFileSync(join(__dirname, '__fixtures__/storage-built-in-v7.10.3.json'), 'utf8'));
    for (const [key, value] of Object.entries<string>(dump.localStorage)) localStorage.setItem(key, value);
    app = await load();
    const { exportTripBackup } = await import('@/lib/trip-backup');
    return { blob: await exportTripBackup(), raw: (key: string) => JSON.parse(dump.localStorage[key]) };
  }

  it('gets its sections, currencies, dates and cities from its days, and is itself unchanged', async () => {
    const { blob, raw } = await builtIn();
    const before = image();
    const p = await preview(blob);
    expect(p.ask).toEqual({ place: false, currencies: [] });
    const { id, counts } = await openTrip(blob);
    expect(counts).toEqual(p.counts);
    const { config } = app.getKnownTrip(id)!;
    expect(config!.legs).toEqual([
      { id: 'nepal', name: 'Nepal', currency: 'NPR' },
      { id: 'japan', name: 'Japan', currency: 'JPY' },
    ]);
    expect(config!.stops!.some((s) => 'countryCode' in s || 'tz' in s || 'lat' in s)).toBe(false);
    for (const [key, value] of Object.entries(before)) {
      if (!key.startsWith('tripPlanner') && !key.includes('created_here')) expect([key, localStorage.getItem(key)]).toEqual([key, value]);
    }

    app.joinTrip(id);
    app = await load();
    const { getActiveTrip, cityForDate, legForDate } = await import('@/core/trips');
    const { expenseCurrency } = await import('@/core/budget/expenses');
    const { loadExpenses, loadBudget } = await import('@/core/budget/storage');
    const { loadPacking } = await import('@/core/packing/storage');
    const trip = getActiveTrip();
    const days = raw('nepal_japan_itinerary').payload as { date: string; city: string; country: string }[];
    expect([trip.start, trip.end]).toEqual([days[0].date, days[days.length - 1].date]);
    for (const d of days) expect([cityForDate(trip, d.date), legForDate(trip, d.date).id]).toEqual([d.city, d.country]);
    expect(loadExpenses().map((e) => [e.id, e.amount, expenseCurrency(e), e.paidBy, e.split])).toEqual([
      ['be-1', 1850, 'NPR', undefined, undefined],
      ['be-2', 7200, 'JPY', 'Wren', ['Wren', 'Tobin', 'Isla']],
    ]);
    expect(loadBudget()).toMatchObject(raw('nepal_japan_budget'));
    expect(loadPacking().map((i) => [i.id, i.checked])).toEqual(
      (raw('nepal_japan_packing') as { id: string; checked: boolean }[]).map((i) => [i.id, i.checked]),
    );
  });
});

const RICH = () =>
  env(
    {
      itinerary: plan(
        day('2031-05-03', 'Port Alder', 'main', item('c', { createdBy: 'Isla', updatedBy: 'Isla', updatedAt: at }), item('a'), item('b')),
        day('2031-05-04', 'Port Alder', 'main', item('z', { done: true, doneBy: 'Isla', doneAt: at }), item('y')),
      ),
      expenses: [cost('ex-1', 'main', { paidBy: 'Isla', split: ['Isla', 'Wren'], createdBy: 'Isla' }), cost('ex-2', 'main')],
      budget: { version: 1, homeCurrency: 'EUR', rates: { JPY: 150 }, legBudgets: { main: 900 }, categoryBudgets: { main: { food: 200 } } },
      docsChecklist: [{ id: 'passport', section: 'critical', label: 'Passport', checked: true, note: 'in the drawer' }],
      myPlaces: [{ id: 'pl-1', name: 'Lantern Cafe', legId: 'main', addedAt: at, later: 1 }],
      journal: [entry('2031-05-03', 'Fog')],
    },
    {
      trip: {
        name: 'Quiet coast',
        config: { start: '2031-05-03', end: '2031-05-05', destinations: ['Port Alder'], vibe: 'none', currency: 'EUR', colour: 'teal', later: 'x', updatedAt: 7 },
      },
    },
  );

async function expectRich(id: string) {
  expect(await shown()).toMatchObject({
    plans: { '2031-05-03': ['c', 'a', 'b'], '2031-05-04': ['z', 'y'] },
    expenses: ['ex-1', 'ex-2'],
    budget: { homeCurrency: 'EUR', rates: { JPY: 150 }, legBudgets: { main: 900 }, categoryBudgets: { main: { food: 200 } } },
    documents: expect.arrayContaining([expect.objectContaining({ id: 'passport', checked: true, note: 'in the drawer' })]),
    places: ['pl-1'],
  });
  expect(cloudRows(id, 'days/2031-05-03').map((i) => i.id)).toEqual(['c', 'a', 'b']);
  expect(cloudRows(id, 'expenses/main').map((i) => i.id).sort()).toEqual(['ex-1', 'ex-2']);
  expect(docs.get(`trips/${id}/budget/model`)).toMatchObject({
    fields: { homeCurrency: { v: 'EUR' }, 'legBudgets.main': { v: 900 }, 'categoryBudgets.main.food': { v: 200 } },
  });
  expect(cloudRows(id, 'docs/checklist')).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'passport', checked: true })]));
  expect(cloudRows(id, 'places/list')).toEqual([expect.objectContaining({ id: 'pl-1', later: 1 })]);
}

describe('another device', () => {
  it('that opens the trip first cannot replace it with its empty days and defaults', async () => {
    const { id } = await openTrip(RICH());
    const first = image();

    localStorage.clear();
    localStorage.setItem('tripPlannerToken', 'Wren');
    localStorage.setItem('tripPlannerSyncCode', 'account-code');
    localStorage.setItem('nepal_japan_device_id', 'device-b');
    app = await load();
    const { subscribeTripList } = await import('@/lib/trips-remote');
    const stop = subscribeTripList('account-code');
    await wait();
    stop();
    expect(listed()).toContain(id);
    await firstLoad(id);
    expect(cloudRows(id, 'days/2031-05-03')).toEqual([]);
    expect(docs.has(`trips/${id}/budget/model`)).toBe(true);
    const second = image();

    put(first);
    app = await load();
    await firstLoad(id);
    await expectRich(id);

    put(second);
    app = await load();
    await firstLoad(id);
    expect((await shown()).plans).toEqual({ '2031-05-03': ['c', 'a', 'b'], '2031-05-04': ['z', 'y'] });
    expect((await shown()).budget.homeCurrency).toBe('EUR');
  });

  it('gets every part when the import was made offline', async () => {
    server.online = false;
    const { id } = await openTrip(RICH());
    expect(docs.size).toBe(0);
    expect(app.readTripSyncQueue().meta).toEqual([id]);
    server.online = true;
    await firstLoad(id);
    await expectRich(id);
    expect(docs.get(`trips/${id}/meta/info`)).toMatchObject({ name: 'Quiet coast' });
    expect(docs.get(`trips/account-code/profile/journal_${id}`)).toMatchObject({ entries: { '2031-05-03': { text: 'Fog' } } });
  });
});

describe('what is kept as it is', () => {
  it('authors, payers and edit times; an import is not an edit', async () => {
    const { id } = await openTrip(RICH());
    const [first] = slot(id, 'itinerary').payload[0].items;
    expect(first).toMatchObject({ createdBy: 'Isla', updatedBy: 'Isla', updatedAt: at });
    expect(slot(id, 'itinerary').payload[0].items[1]).not.toHaveProperty('createdBy');
    expect(slot(id, 'itinerary').payload[1].items[0]).toMatchObject({ done: true, doneBy: 'Isla', doneAt: at });
    expect(slot(id, 'expenses')[0]).toMatchObject({ paidBy: 'Isla', split: ['Isla', 'Wren'], createdBy: 'Isla' });
    expect(app.getKnownTrip(id)!.config).toMatchObject({ colour: 'teal', later: 'x', updatedAt: 7 });
  });

  it('carries no stamp of the file, and none at all without sync', async () => {
    const stamped = { hlc: '253402300799999:000000:x', ord: '253402300799999:000000:x', rev: 9, fieldHlc: { title: 'x' }, doneHlc: 'x', deleted: false };
    const raw = env({
      itinerary: plan(day('2031-05-03', 'Port Alder', 'main', item('a', stamped))),
      expenses: [cost('ex-1', 'main', { ...stamped, currency: 'EUR' })],
      budget: { version: 1, homeCurrency: 'EUR', rates: {}, legBudgets: { main: 5 }, categoryBudgets: {}, sync: { fieldHlc: { homeCurrency: stamped.hlc } } },
    });
    const { id } = await openTrip(raw);
    expect(JSON.stringify([slot(id, 'itinerary'), slot(id, 'expenses'), slot(id, 'budget')])).not.toContain('253402300799999');
    expect(slot(id, 'expenses')[0]).toMatchObject({ rev: 1 });

    localStorage.clear();
    resetServer();
    localStorage.setItem('tripPlannerToken', 'Wren');
    h.sync = false;
    app = await load();
    const local = await openTrip(raw);
    expect(slot(local.id, 'itinerary').payload[0].items).toEqual([item('a')]);
    expect(slot(local.id, 'budget')).not.toHaveProperty('sync');
    expect(localStorage.getItem(`trip:${local.id}:syncOutbox`)).toBeNull();
    expect(localStorage.getItem(`trip:${local.id}:journalSync`)).toBeNull();
    expect(docs.size).toBe(0);
  });

  it('shared links keep their day, and the budget gets no section of the open trip', async () => {
    const { id, p } = await openTrip(
      env({
        itinerary: plan(day('2031-05-03', 'Port Alder', 'main')),
        shareInbox: [{ id: 's', receivedAt: at, title: 'Tour', day: '2031-05-03' }],
        budget: { version: 1, homeCurrency: 'EUR', rates: {}, legBudgets: { main: 5 }, categoryBudgets: {} },
      }),
    );
    expect(slot(id, 'shareInbox')[0].day).toBe('2031-05-03');
    expect(slot(id, 'budget').legBudgets).toEqual({ main: 5 });
    expect(p.unreadable).toEqual({});
  });

  it('both money slots are stored, but a budget the file does not have is not marked as unsent', async () => {
    const { id } = await openTrip(env({ itinerary: plan(day('2031-05-03', 'Port Alder', 'main', item('a'))) }));
    expect(slot(id, 'expenses')).toEqual([]);
    expect(slot(id, 'budget')).toEqual({ version: 1, homeCurrency: 'USD', rates: {}, legBudgets: {}, categoryBudgets: {} });
    expect(slot(id, 'syncOutbox').dirty).toEqual({ itinerary: ['2031-05-03'] });
  });

  it('no id of the source trip is stored or sent', async () => {
    const { id } = await openTrip(env({ itinerary: plan(day('2031-05-03', 'Port Alder', 'main', item('a'))) }));
    await firstLoad(id);
    expect(JSON.stringify([image(), [...docs]])).not.toContain('source-trip');
    expect(app.getKnownTrip(id)!.config!.importedFrom).toEqual({
      file: expect.stringMatching(/^[0-9a-f]{32}$/),
      trip: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
  });
});

describe('the same file twice', () => {
  it('is refused with the name of the trip, packed or not, and changes nothing', async () => {
    const { id } = await openTrip(FROZEN, { name: 'Coast' });
    const before = image();
    const { compressToBlob } = await import('@/core/vault/compression');
    const p = await preview(await compressToBlob(FROZEN));
    expect(app.recognise(p).sameFile?.id).toBe(id);
    expect(await app.openAsNewTrip(p, answers(p, { name: 'Again' }))).toEqual({
      ok: false,
      error: 'You already opened this file as Coast.',
    });
    expect(image()).toEqual(before);
  });

  it('is recognised on another device that got the trip through the list', async () => {
    const { id } = await openTrip(FROZEN);
    await wait();
    localStorage.clear();
    localStorage.setItem('tripPlannerToken', 'Wren');
    localStorage.setItem('tripPlannerSyncCode', 'account-code');
    app = await load();
    (await import('@/lib/trips-remote')).subscribeTripList('account-code');
    await wait();
    const p = await preview(FROZEN);
    expect(app.recognise(p)).toMatchObject({ sameFile: { id }, sameTrip: { id }, isOpen: false });
    app.joinTrip(id);
    app = await load();
    expect(app.recognise(p)).toMatchObject({ isOpen: true, journalOutsideDates: 0 });
  });

  it('a later backup of the same trip is a warning, not a refusal, and also by the id of a trip here', async () => {
    const { id } = await openTrip(FROZEN);
    const later = await preview({ ...JSON.parse(FROZEN), exportedAt: '2026-12-24T12:00:00.000Z' });
    expect(app.recognise(later).sameFile).toBeUndefined();
    expect(app.recognise(later).sameTrip?.id).toBe(id);
    const own = await preview(env({ itinerary: plan(day('2031-05-03', 'Port Alder', 'main')) }, { tripId: id, remoteId: id }));
    expect(app.recognise(own).sameTrip?.id).toBe(id);
    expect((await app.openAsNewTrip(later, answers(later))).ok).toBe(true);
  });

  it('with the built-in trip open and its new trip only listed, my things go nowhere until that one is open', async () => {
    const { DEFAULT_TRIP_ID } = await import('@/core/storage/gateway');
    const ids = { tripId: DEFAULT_TRIP_ID, remoteId: 'shared-trip-0000-0000-00' };
    const { id } = await openTrip(env({ itinerary: plan(day('2031-05-03', 'Port Alder', 'main')) }, ids), { name: 'Coast' });
    const MINE = env({ journal: [entry('2031-05-03', 'Fog')], favorites: ['m-1'] }, {
      ...ids,
      photos: { meta: [photo('p1')], blobs: { p1: PICTURE } },
      history: { countries: ['Peru'], cities: [], confirmed: [] },
    });
    const p = await preview(MINE);
    expect(app.recognise(p)).toMatchObject({ sameTrip: { id }, isOpen: false });
    await wait();
    const before = image();
    forgetWrites();
    for (const photos of [true, false]) {
      expect(await app.addMyThings(p, answers(p, { photos }))).toMatchObject({ ok: false, error: 'Open Coast first.' });
    }
    expect(image()).toEqual(before);
    expect([h.blobs.size, log.filter((l) => l.op === 'write')]).toEqual([0, []]);

    app.joinTrip(id);
    app = await load();
    expect(app.recognise(p)).toMatchObject({ sameTrip: { id }, isOpen: true });
    expect(await app.addMyThings(p, answers(p))).toMatchObject({ ok: true, added: { photos: 1, pictures: 1, journal: 1, favourites: 1 } });
    expect(slot(id, 'journal')).toHaveLength(1);
  });

  it('opened a second time from one preview after a failure, the pictures are all there', async () => {
    const p = await preview(env({ itinerary: plan(day('2031-05-03', 'Port Alder', 'main')) }, {
      photos: { meta: [photo('p1'), photo('p2')], blobs: { p1: PICTURE, p2: PICTURE } },
    }));
    h.beforePut = (id) => (id === 'p2' ? { ok: false, reason: 'quota' } : undefined);
    expect(await app.openAsNewTrip(p, answers(p))).toEqual({
      ok: false,
      error: 'There is not enough space on this device. Nothing was added.',
    });
    expect(h.blobs.size).toBe(0);
    h.beforePut = null;
    expect(await app.openAsNewTrip(p, answers(p))).toMatchObject({ ok: true, counts: { photos: 2, pictures: 2 } });
  });
});

describe('stopped half way', () => {
  const FILE = () => {
    const raw = JSON.parse(FROZEN);
    raw.photos.meta.push(photo('ph-2'), photo('ph-3'));
    raw.photos.blobs['ph-2'] = PICTURE;
    return raw;
  };
  const open = { id: OPEN, name: 'Open', joinedAt: 1 };
  /** The open trip shares ph-1, and ph-3 is a picture no list names. */
  beforeEach(() => {
    localStorage.setItem(LIST, JSON.stringify([open]));
    localStorage.setItem('tripPlannerActiveTrip', OPEN);
    localStorage.setItem(`trip:${OPEN}:photos`, JSON.stringify([photo('ph-1')]));
    h.blobs.set('ph-1', new Blob(['ours']));
    h.blobs.set('ph-3', new Blob(['ours']));
  });
  const ownTrips = () => [...new Set(Object.keys(localStorage).flatMap((k) => /^trip:([^:]+):/.exec(k)?.[1] ?? []))];

  it('at any write, the next visit leaves one whole trip or none, and the other pictures alone', async () => {
    const p = await preview(FILE());
    const moments: { storage: Record<string, string>; blobs: Map<string, Blob> }[] = [];
    const setItem = Storage.prototype.setItem;
    const removeItem = Storage.prototype.removeItem;
    const note = () => moments.push({ storage: { ...localStorage }, blobs: new Map(h.blobs) });
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      note();
    };
    Storage.prototype.removeItem = function (k) {
      removeItem.call(this, k);
      note();
    };
    h.beforePut = () => void note();
    const res = await app.openAsNewTrip(p, answers(p));
    Storage.prototype.setItem = setItem;
    Storage.prototype.removeItem = removeItem;
    h.beforePut = null;
    if (!res.ok) throw new Error(res.error);
    expect(res.counts).toMatchObject({ photos: 3, pictures: 3 });
    expect(await h.blobs.get('ph-1')!.text()).toBe('ours');

    const seen = { none: 0, whole: 0 };
    for (const moment of moments) {
      put(moment.storage);
      h.blobs.clear();
      moment.blobs.forEach((blob, id) => h.blobs.set(id, blob));
      app = await load();
      await app.clearStoppedImport();
      expect(localStorage.getItem(IMPORT)).toBeNull();
      expect(await h.blobs.get('ph-1')?.text()).toBe('ours');
      expect(await h.blobs.get('ph-3')?.text()).toBe('ours');
      const made = JSON.parse(localStorage.getItem('nepal_japan_trips_created_here') ?? '[]');
      if (listed().includes(res.id)) {
        seen.whole += 1;
        expect(app.readTripSyncQueue().meta.concat(docs.has(`trips/${res.id}/meta/info`) ? res.id : [])).toContain(res.id);
        expect(slot(res.id, 'itinerary').payload).toHaveLength(4);
        expect(slot(res.id, 'syncOutbox').dirty.itinerary).toHaveLength(4);
        expect([...h.blobs.keys()].sort()).toEqual(['ph-1', 'ph-2', 'ph-3']);
        expect(made).toEqual([res.id]);
      } else {
        seen.none += 1;
        expect(ownTrips()).toEqual([OPEN]);
        expect([...h.blobs.keys()].sort()).toEqual(['ph-1', 'ph-3']);
        expect(made).toEqual([]);
      }
    }
    expect(seen.none).toBeGreaterThan(15);
    expect(seen.whole).toBeGreaterThan(1);
  });

  it('while it is being undone, the next visit removes the rest', async () => {
    const raw = FILE();
    raw.photos.meta.push(photo('ph-4'), photo('ph-5'));
    Object.assign(raw.photos.blobs, { 'ph-4': PICTURE, 'ph-5': PICTURE });
    const p = await preview(raw);
    const moments: { storage: Record<string, string>; blobs: Map<string, Blob> }[] = [];
    const note = () => void moments.push({ storage: image(), blobs: new Map(h.blobs) });
    const { setItem, removeItem } = Storage.prototype;
    h.beforePut = (id) => {
      if (id !== 'ph-5') return;
      Storage.prototype.setItem = function (k, v) {
        setItem.call(this, k, v);
        note();
      };
      Storage.prototype.removeItem = function (k) {
        removeItem.call(this, k);
        note();
      };
      h.beforeDelete = note;
      note();
      return { ok: false, reason: 'quota' };
    };
    const res = await app.openAsNewTrip(p, answers(p));
    Object.assign(Storage.prototype, { setItem, removeItem });
    h.beforePut = h.beforeDelete = null;
    expect(res.ok).toBe(false);
    const sizes = moments.map((m) => m.blobs.size);
    expect(sizes.filter((n) => n === 4).length).toBeGreaterThan(10);
    expect(sizes).toEqual(expect.arrayContaining([3, 2]));
    for (const moment of moments) {
      put(moment.storage);
      h.blobs.clear();
      moment.blobs.forEach((blob, id) => h.blobs.set(id, blob));
      app = await load();
      await app.clearStoppedImport();
      expect([...h.blobs.keys()].sort()).toEqual(['ph-1', 'ph-3']);
      expect([listed(), ownTrips(), localStorage.getItem(IMPORT)]).toEqual([[OPEN], [OPEN], null]);
      expect(JSON.parse(localStorage.getItem('nepal_japan_trips_created_here') ?? '[]')).toEqual([]);
    }
  });

  const CHANGED = 'Something else changed the data on this device.';
  const newSlot = (name: string) => Object.keys(localStorage).find((k) => k.endsWith(`:${name}`) && !k.includes(OPEN))!;
  it.each<[string, (twin: Env) => void, string]>([
    ['signs in as someone else', () => localStorage.setItem('tripPlannerSyncCode', 'other-account'), CHANGED],
    ['removes a part that was stored', () => localStorage.removeItem(newSlot('expenses')), CHANGED],
    ['clears the import away', () => localStorage.removeItem(IMPORT), CHANGED],
    ['opens the same file first', (twin) => localStorage.setItem(LIST, JSON.stringify([open, twin])), 'This file was just opened in another tab.'],
  ])('when another tab %s meanwhile, the trip is not listed', async (_, change, error) => {
    const p = await preview(FILE());
    const other = { id: 'other', name: 'Other', joinedAt: 1 };
    localStorage.setItem(LIST, JSON.stringify([open, other]));
    h.beforePut = () => change({ ...other, config: { ...p.config, currency: 'EUR' } });
    expect(await app.openAsNewTrip(p, answers(p))).toEqual({ ok: false, error: `${error} Nothing was added.` });
    expect(listed()).toEqual([OPEN, 'other']);
    expect(ownTrips()).toEqual([OPEN]);
    expect(h.blobs.has('ph-2')).toBe(false);
  });

  it('by a refused write, at any of them, nothing is left and nothing is claimed', async () => {
    const setItem = Storage.prototype.setItem;
    const before = image();
    let refusals = 0;
    for (let n = 1; ; n++) {
      put(before);
      h.blobs.delete('ph-2');
      app = await load();
      const p = await preview(FILE());
      let writes = 0;
      Storage.prototype.setItem = function (k, v) {
        writes += 1;
        if (writes === n) throw new DOMException('full', 'QuotaExceededError');
        setItem.call(this, k, v);
      };
      const res = await app.openAsNewTrip(p, answers(p));
      Storage.prototype.setItem = setItem;
      if (writes < n) break;
      if (res.ok) {
        // Refused after the commit: the trip is whole and the next visit sends what is missing.
        expect(listed()).toContain(res.id);
        await app.clearStoppedImport();
        expect(localStorage.getItem(IMPORT)).toBeNull();
        continue;
      }
      refusals += 1;
      expect(res.error).toBe('There is not enough space on this device. Nothing was added.');
      expect(listed()).toEqual([OPEN]);
      expect(ownTrips()).toEqual([OPEN]);
      expect(localStorage.getItem(IMPORT)).toBeNull();
      expect([...h.blobs.keys()].sort()).toEqual(['ph-1', 'ph-3']);
    }
    expect(refusals).toBeGreaterThan(12);
  });

  it('by a sign-out in another tab before the trip is listed: no trip', async () => {
    const p = await preview(FILE());
    const { signOut } = await import('@/lib/token-auth');
    h.beforePut = () => void signOut();
    expect((await app.openAsNewTrip(p, answers(p))).ok).toBe(false);
    expect(listed()).toEqual([]);
    expect(ownTrips()).toEqual([]);
    expect(localStorage.getItem(IMPORT)).toBeNull();
    expect(h.blobs.has('ph-2')).toBe(false);
    expect(h.blobs.has('ph-3')).toBe(true);
  });

  it('by a sign-out between two photos: the next one is not stored', async () => {
    const raw = FILE();
    raw.photos.blobs['ph-3'] = PICTURE;
    raw.photos.meta.push(photo('ph-4'), photo('ph-5'));
    Object.assign(raw.photos.blobs, { 'ph-4': PICTURE, 'ph-5': PICTURE });
    const p = await preview(raw);
    const stored: string[] = [];
    h.beforePut = (id) => {
      stored.push(id);
      localStorage.removeItem('tripPlannerToken');
    };
    expect(await app.openAsNewTrip(p, answers(p))).toEqual({ ok: false, error: `${CHANGED} Nothing was added.` });
    expect(stored).toEqual(['ph-2']);
    expect([listed(), ownTrips(), localStorage.getItem(IMPORT)]).toEqual([[OPEN], [OPEN], null]);
    expect([...h.blobs.keys()].sort()).toEqual(['ph-1', 'ph-3']);
  });

  it('without a place to store photos: the reason is named', async () => {
    const p = await preview(FILE());
    h.beforePut = () => ({ ok: false, reason: 'unavailable' });
    expect(await app.openAsNewTrip(p, answers(p))).toMatchObject({ error: 'This browser cannot store photos. Nothing was added.' });
    expect(await app.openAsNewTrip(p, answers(p, { photos: false }))).toMatchObject({ ok: true, counts: { photos: 0, plans: 4 } });
  });

  it('while another tab is at it: nothing is touched', async () => {
    const p = await preview(FILE());
    localStorage.setItem(IMPORT, JSON.stringify({ id: 'running', name: 'x', kept: [] }));
    localStorage.setItem('trip:running:journal', '[]');
    const before = image();
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: async (_: string, __: unknown, run: (lock: null) => unknown) => run(null) },
    });
    try {
      await app.clearStoppedImport();
      expect(await app.openAsNewTrip(p, answers(p))).toEqual({ ok: false, error: 'This is already running in another tab.' });
      expect((await app.addMyThings(p, answers(p))).ok).toBe(false);
      expect(image()).toEqual(before);
    } finally {
      delete (navigator as unknown as Env).locks;
    }
  });
});

describe('only my things', () => {
  const SHARED = ['itinerary', 'expenses', 'budget', 'docsChecklist', 'myPlaces', 'syncOutbox'];
  const CONFIG = { start: '2031-05-03', end: '2031-05-06', destinations: ['Port Alder'], vibe: 'none', currency: 'EUR', updatedAt: 1 };
  const MINE = () =>
    env(
      {
        itinerary: plan(day('2031-05-03', 'Elsewhere', 'main', item('old'))),
        expenses: [cost('old', 'main')],
        budget: { version: 1, homeCurrency: 'JPY', rates: {}, legBudgets: { main: 1 }, categoryBudgets: {} },
        docsChecklist: [{ id: 'old', section: 'critical', label: 'Old', checked: true }],
        myPlaces: [{ id: 'old', name: 'Old', legId: 'main', addedAt: at }],
        journal: [entry('2031-05-03', 'Fog'), entry('2031-05-04', 'Mine'), entry('2030-01-01', 'Before')],
        packing: [
          { id: 'kite', label: 'Kite', category: 'universal', checked: true },
          { id: 'rope', label: 'Rope', category: 'universal', checked: true },
        ],
        favorites: ['m-1', 'm-2'],
        shareInbox: [{ id: 's', receivedAt: at, title: 'Tour' }],
        dayAnchors: { '2031-05-03': 'm-1' },
      },
      {
        photos: {
          meta: [photo('p-1'), photo('p-2'), photo('p-3', { kind: 'expense', expenseId: 'ex-1' }), photo('p-4', { kind: 'expense', expenseId: 'gone' })],
          blobs: { 'p-1': PICTURE, 'p-2': PICTURE, 'p-3': PICTURE, 'p-4': PICTURE },
        },
        ice: { bloodType: 'A+', hotel: 'Harbour Inn' },
        history: { countries: ['Peru', 'Norway'], cities: ['Lima', 'Oslo'], confirmed: [{ city: 'Oslo', country: 'Norway', at }] },
      },
    );
  beforeEach(async () => {
    localStorage.setItem(LIST, JSON.stringify([{ id: OPEN, name: 'Open', joinedAt: 1, config: CONFIG }]));
    localStorage.setItem('tripPlannerActiveTrip', OPEN);
    const slots: Record<string, unknown> = {
      itinerary: plan(day('2031-05-03', 'Port Alder', 'main', item('now'))),
      expenses: [cost('ex-1', 'main')],
      budget: { version: 1, homeCurrency: 'EUR', rates: {}, legBudgets: { main: 900 }, categoryBudgets: {} },
      docsChecklist: [{ id: 'passport', section: 'critical', label: 'Passport', checked: false }],
      myPlaces: [],
      syncOutbox: { version: 1, dirty: { itinerary: ['2031-05-03'] } },
      journal: [entry('2031-05-04', 'Ours')],
      packing: [{ id: 'kite', label: 'Kite', category: 'universal', checked: false }],
      favorites: ['m-2'],
      photos: [photo('p-1'), photo('p-2')],
      ice: { bloodType: 'B-' },
    };
    for (const [k, v] of Object.entries(slots)) localStorage.setItem(`trip:${OPEN}:${k}`, JSON.stringify(v));
    h.blobs.set('p-1', new Blob(['ours']));
    app = await load();
  });

  it('never writes the plan, money, documents, places, outbox or trip list, and sends only the own journal', async () => {
    const before = image();
    const p = await preview(MINE());
    forgetWrites();
    expect((await app.addMyThings(p, answers(p))).ok).toBe(true);
    const after = image();
    for (const name of SHARED) expect(after[`trip:${OPEN}:${name}`]).toBe(before[`trip:${OPEN}:${name}`]);
    expect(after[LIST]).toBe(before[LIST]);
    const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    expect(changed.sort()).toEqual(
      [
        ...['favorites', 'ice', 'journal', 'journalSync', 'packing', 'photos'].map((s) => `trip:${OPEN}:${s}`),
        'tripPlannerLifetimeVisits',
        'tripPlannerVisitConfirmations',
      ].sort(),
    );
    const sent = log.filter((l) => l.op === 'write').map((l) => l.path);
    expect([...new Set(sent)]).toEqual([`trips/account-code/profile/journal_${OPEN}`]);
  });

  it('adds what is missing, keeps what is there, and names what differs', async () => {
    const p = await preview(MINE());
    const res = await app.addMyThings(p, answers(p));
    expect(res).toEqual({
      ok: true,
      added: { photos: 2, pictures: 3, journal: 2, packing: 1, favourites: 1, card: 1 },
      journalKept: ['2031-05-04'],
      cardKept: 1,
      receiptsWithoutRow: 1,
      leftInFile: 2,
    });
    expect(slot(OPEN, 'journal').map((e: Env) => [e.date, e.text])).toEqual([
      ['2031-05-04', 'Ours'], ['2031-05-03', 'Fog'], ['2030-01-01', 'Before'],
    ]);
    expect(slot(OPEN, 'packing').map((r: Env) => [r.id, r.checked])).toEqual([['kite', false], ['rope', true]]);
    expect(slot(OPEN, 'favorites')).toEqual(['m-2', 'm-1']);
    expect(slot(OPEN, 'ice')).toEqual({ bloodType: 'B-', hotel: 'Harbour Inn' });
    expect(await h.blobs.get('p-1')!.text()).toBe('ours');
    expect([...h.blobs.keys()].sort()).toEqual(['p-1', 'p-2', 'p-3', 'p-4']);

    const once = image();
    const again = await preview(MINE());
    const second = await app.addMyThings(again, answers(again));
    expect(second.added).toEqual({ photos: 0, pictures: 0, journal: 0, packing: 0, favourites: 0, card: 0 });
    expect(image()).toEqual(once);
  });

  it('an unticked country leaves out the visits confirmed there', async () => {
    const p = await preview(MINE());
    await app.addMyThings(p, answers(p, { countries: ['Peru'] }));
    expect(JSON.parse(localStorage.getItem('tripPlannerLifetimeVisits')!)).toEqual({ cities: ['Lima'], countries: ['Peru'] });
    expect(localStorage.getItem('tripPlannerVisitConfirmations')).toBeNull();
  });

  it('takes the packing list of the file only over an untouched one', async () => {
    localStorage.removeItem(`trip:${OPEN}:packing`);
    app = await load();
    const p = await preview(MINE());
    await app.addMyThings(p, answers(p));
    expect(slot(OPEN, 'packing').map((r: Env) => r.id)).toEqual(['kite', 'rope']);
  });

  it('a day whose newer text is only in the account keeps that text, is named, and is not called added', async () => {
    const newer = `${String(Date.parse('2026-12-01T00:00:00Z')).padStart(15, '0')}:000000:other`;
    docs.set(`trips/account-code/profile/journal_${OPEN}`, {
      entries: { '2031-05-03': { hlc: newer, text: 'Later, on the tablet', createdAt: at, updatedAt: '2026-12-01T00:00:00.000Z' } },
    });
    localStorage.setItem(`trip:${OPEN}:journalSync`, JSON.stringify({ '2030-01-01': { hlc: newer, deletedAt: '2026-12-01T00:00:00.000Z' } }));
    const p = await preview(MINE());
    const res = await app.addMyThings(p, answers(p));
    expect(res).toMatchObject({ ok: true, added: { journal: 0 } });
    expect(res.journalKept.sort()).toEqual(['2030-01-01', '2031-05-03', '2031-05-04']);
    expect(slot(OPEN, 'journal').map((e: Env) => e.date)).not.toContain('2030-01-01');
    const { entries } = docs.get(`trips/account-code/profile/journal_${OPEN}`) as { entries: Record<string, Env> };
    expect(entries['2031-05-03'].text).toBe('Later, on the tablet');
    expect(slot(OPEN, 'journal').find((e: Env) => e.date === '2031-05-03').text).toBe('Later, on the tablet');
  });

  it('a day deleted on another device is not called added either, also when a later part is refused', async () => {
    const newer = `${String(Date.parse('2026-12-01T00:00:00Z')).padStart(15, '0')}:000000:other`;
    docs.set(`trips/account-code/profile/journal_${OPEN}`, {
      entries: { '2031-05-03': { hlc: newer, deletedAt: '2026-12-01T00:00:00.000Z' } },
    });
    const p = await preview(MINE());
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (k, v) {
      if (k.endsWith(':packing')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, k, v);
    };
    const res = await app.addMyThings(p, answers(p));
    Object.assign(Storage.prototype, { setItem });
    expect(res).toMatchObject({ ok: false, added: { journal: 1, packing: 0 }, journalKept: ['2031-05-04', '2031-05-03'] });
    expect(slot(OPEN, 'journal').map((e: Env) => e.date)).toEqual(['2031-05-04', '2030-01-01']);
  });

  it.each([
    ['tripPlannerSyncCode', 'other-account', 'p-2', 1],
    ['tripPlannerSyncCode', 'other-account', 'p-4', 3],
    ['tripPlannerActiveTrip', 'other-trip-0000-0000-00', 'p-2', 1],
    ['tripPlannerActiveTrip', 'other-trip-0000-0000-00', 'p-4', 3],
  ])('stops when %s becomes %s while %s is stored, and writes nothing for the other', async (key, value, during, tries) => {
    const p = await preview(MINE());
    const stored: string[] = [];
    h.beforePut = (id) => {
      stored.push(id);
      if (id === during) localStorage.setItem(key, value);
    };
    const before = image();
    expect(await app.addMyThings(p, answers(p))).toMatchObject({
      ok: false,
      error: 'The open trip changed in another tab. Open the file again to add the rest.',
      added: { journal: 0 },
    });
    expect(stored).toHaveLength(tries);
    const after = image();
    const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    expect(changed.sort()).toEqual([key, `trip:${OPEN}:photos`].sort());
  });

  it('stops when another trip is opened while the journal is sent', async () => {
    const p = await preview(MINE());
    const packing = localStorage.getItem(`trip:${OPEN}:packing`);
    server.hold = wait().then(() => localStorage.setItem('tripPlannerActiveTrip', 'other-trip-0000-0000-00'));
    const res = await app.addMyThings(p, answers(p));
    server.hold = null;
    expect(res).toMatchObject({ ok: false, added: { journal: 2, packing: 0 }, journalKept: ['2031-05-04'] });
    expect(localStorage.getItem(`trip:${OPEN}:packing`)).toBe(packing);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('trip:other'))).toEqual([]);
  });

  it('stops at a refused write, says what is in, and a second run finishes', async () => {
    const p = await preview(MINE());
    h.beforePut = (id) => (id === 'p-3' ? { ok: false, reason: 'quota' } : undefined);
    const res = await app.addMyThings(p, answers(p));
    expect(res).toMatchObject({
      ok: false,
      error: 'There is not enough space on this device. Open the file again to add the rest.',
      added: { photos: 2, pictures: 1, journal: 0 },
    });
    h.beforePut = null;
    expect(await app.addMyThings(p, answers(p))).toMatchObject({ ok: true, added: { photos: 0, pictures: 2, journal: 2 } });
  });

  it('receipts find the expense a new trip kept, and a file with only photos can be added', async () => {
    const { id } = await openTrip(env({
      itinerary: plan(day('2031-05-03', 'Port Alder', 'main')),
      expenses: [cost('ex-9', 'main', { currency: 'EUR' })],
    }));
    app.joinTrip(id);
    app = await load();
    const p = await preview(env({}, { photos: { meta: [photo('r', { kind: 'expense', expenseId: 'ex-9' })], blobs: { r: PICTURE } } }));
    expect(await app.addMyThings(p, answers(p))).toMatchObject({ ok: true, added: { photos: 1, pictures: 1 }, receiptsWithoutRow: 0 });
    expect(slot(id, 'photos')[0].id).toBe('r');
  });
});

describe('a file that is damaged or meant to harm', () => {
  const day3 = (...items: unknown[]) => day('2031-05-03', 'Port Alder', 'main', ...items);

  it('counts every row it cannot read and opens with the rest', async () => {
    const p = await preview(
      env(
        {
          itinerary: plan(
            day('a/b', 'X', 'main', item('p1'), item('p2')),
            day('2031-13-45', 'X', 'main', item('p3')),
            day3(item('p4'), item('p4'), { id: 'p5' }, 'x', item('gone', { deleted: true })),
            day3(item('p6')),
            'not a day',
          ),
          expenses: [
            cost('e1', 'main'), cost('e1', 'main', { amount: 20 }), cost('e2', 'main', { amount: 'much' }), { id: 'e3' },
            cost('e4', 'main', { amount: '7.5' }), cost('e5', 'main', { deleted: true }),
          ],
          budget: { version: 1, homeCurrency: 'EUR', rates: { JPY: 'x' }, legBudgets: { main: 5, l2: 'lots' }, categoryBudgets: { main: { food: 1, submarine: 4 } } },
          docsChecklist: { passport: true },
          myPlaces: [{ id: 'ok', name: 'Ok', legId: 'main', addedAt: at }, { id: 'bad' }],
          packing: [1, 2],
          favorites: ['a', 4],
          dayAnchors: { a: 'b', c: 3 },
          mealPlans: [1],
          shareInbox: [{ id: 's' }],
          journal: [entry('2031-05-03', 'one'), entry('2031-05-03', 'two'), entry('someday', 'x')],
        },
        { ideas: [1], photos: { meta: [photo('ok'), { id: 'bad' }, photo('text'), photo('none')], blobs: { ok: PICTURE, text: 'data:,%%%', stray: PICTURE } } },
      ),
    );
    expect(p.unreadable).toEqual({
      plans: 6, expenses: 2, budgets: 3, documents: 1, places: 1, packing: 2, favourites: 1, anchors: 1, links: 1, journal: 2, photos: 2, pictures: 1, other: 2,
    });
    expect(p.photosWithoutPicture).toBe(1);
    expect(p.counts).toMatchObject({ plans: 3, expenses: 3, budgets: 2, places: 1, journal: 1, photos: 3, pictures: 1 });
    const { id, counts } = await openTrip(p.file);
    expect(counts).toEqual(p.counts);
    const ids = slot(id, 'itinerary').payload.flatMap((d: { items: Env[] }) => d.items.map((i) => i.id));
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids).toEqual(expect.arrayContaining(['p4', 'p6']));
    expect(slot(id, 'expenses').map((e: Env) => e.amount)).toEqual([10, 20, 7.5]);
    expect(new Set(slot(id, 'expenses').map((e: Env) => e.id)).size).toBe(3);
    // A list nothing could be read from is not stored: the trip starts with the usual one.
    expect(slot(id, 'packing')).toBeNull();
    await firstLoad(id);
    expect(Object.values((await shown()).plans).flat()).toHaveLength(3);
    expect((await shown()).expenses).toHaveLength(3);
  });

  it.each<[string, unknown, string[], number]>([
    ['a bad row and its own picture', [{ id: 'bad' }], ['bad'], 1],
    ['a bad row and a picture no row names', [{ id: 'bad' }], ['stray'], 2],
    ['no usable list, with pictures', { a: 1 }, ['x', 'y'], 2],
    ['no usable list, without pictures', 7, [], 1],
  ])('counts each lost photo once: %s', async (_, meta, ids, lost) => {
    const blobs = Object.fromEntries(ids.map((id) => [id, PICTURE]));
    expect((await preview(env({}, { photos: { meta, blobs } }))).unreadable).toEqual({ photos: lost });
  });

  it('takes ids no trip can have without losing the rows', async () => {
    const raw = JSON.stringify(env({
      itinerary: plan(day('2031-05-03', 'Port Alder', 'a/b', item('__proto__')), day('2031-05-04', 'Port Alder', '__proto__', item('x'))),
      expenses: [cost('__proto__', 'a/b', { currency: 'EUR' })],
      budget: { version: 1, homeCurrency: 'EUR', rates: {}, legBudgets: { 'a/b': 40 }, categoryBudgets: {} },
    }, { photos: { meta: [photo('__proto__')], blobs: { PROTO: PICTURE } } })).replace('PROTO', '__proto__');
    const { id, p, counts } = await openTrip(raw);
    expect(p.unreadable).toEqual({});
    expect(counts).toMatchObject({ plans: 2, expenses: 1, budgets: 1, photos: 1, pictures: 1 });
    const { legs, stops } = app.getKnownTrip(id)!.config!;
    expect(legs!.map((l) => l.name)).toEqual(['a/b', '__proto__']);
    expect(slot(id, 'expenses')[0].leg).toBe(legs![0].id);
    expect(slot(id, 'budget').legBudgets).toEqual({ [legs![0].id]: 40 });
    expect(stops!.map((s) => s.legId)).toEqual(legs!.map((l) => l.id));
    await firstLoad(id);
    expect(app.unsyncedEditCount()).toBe(0);
    expect(cloudRows(id, `expenses/${legs![0].id}`).map((e) => e.id)).toEqual(['__proto__']);
  });

  it('a stamp from the future does not lock the trip, and a page dressed as a photo is an image', async () => {
    const { id } = await openTrip(env(
      { journal: [entry('2031-05-03', 'x', '9999-01-01T00:00:00.000Z')] },
      {
        trip: { name: 'T', config: { start: '2031-05-03', end: '2031-05-04', destinations: ['Port Alder'], vibe: 'none', currency: 'EUR', updatedAt: 1e300, importedFrom: { file: 'f'.repeat(32), trip: 'source' } } },
        photos: { meta: [photo('html')], blobs: { html: `data:text/html;base64,${btoa('<script>1</script>')}` } },
      },
    ));
    const { config } = app.getKnownTrip(id)!;
    expect(config!.updatedAt).toBeLessThanOrEqual(Date.now());
    expect(config!.importedFrom!.file).not.toBe('f'.repeat(32));
    expect(app.sanitizeTripConfig({ ...config, importedFrom: { file: 'source', trip: 'source' } })).not.toHaveProperty('importedFrom');
    expect(app.editTripConfig(id, { ...config!, end: '2031-05-09' })!.updatedAt).toBeGreaterThan(config!.updatedAt);
    expect(Number(slot(id, 'journalSync')['2031-05-03'].hlc.split(':')[0])).toBeLessThanOrEqual(Date.now());
    expect(h.blobs.get('html')!.type).toBe('image/jpeg');
  });

  it('refuses what is not a readable backup, and reading never writes', async () => {
    const { compressToBlob } = await import('@/core/vault/compression');
    const packed = await compressToBlob(FROZEN);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const before = image();
    const newer = 'That backup was made by a newer version of this app, so this version cannot read it safely. No changes were made to your trip.';
    const cases: [Blob, string][] = [
      [file('nonsense'), 'That file is not valid JSON. No changes were made to your trip.'],
      [file('{"a":1}'), 'That file is not a recognized trip export. No changes were made to your trip.'],
      [file({ ...env({}), domains: [] }), 'That file is not a recognized trip export. No changes were made to your trip.'],
      [file({ ...env({}), version: 2 }), newer],
      [file({ ...env({}), version: '1' }), newer],
      [file({ ...env({}), version: undefined }), newer],
      [packed.slice(0, 200), 'Could not read that backup file. No changes were made to your trip.'],
      [{ size: 65 * 1024 * 1024 } as Blob, 'That file is too large to open (over 64 MB). No changes were made to your trip.'],
    ];
    for (const [blob, error] of cases) expect(await app.readBackup(blob)).toEqual({ error });

    const odd = [1, 'x', null, [], {}, [null], [[]], { a: null }, true];
    for (const v of odd) {
      const domains = Object.fromEntries(
        ['itinerary', 'expenses', 'budget', 'docsChecklist', 'packing', 'favorites', 'dayAnchors', 'shareInbox', 'myPlaces', 'journal'].map((k) => [k, v]),
      );
      for (const more of [{ photos: v, trip: v, history: v, ice: v }, { photos: { meta: v, blobs: v }, trip: { name: v, config: v }, history: { countries: v, cities: v, confirmed: v } }]) {
        expect(await app.readBackup(file(env(domains, more)))).toHaveProperty('counts');
        for (const version of [3, 5, 9]) {
          expect(await app.readBackup(file(env({ itinerary: { schemaVersion: version, payload: [v, { items: v }, day3(v, item('a'))] } })))).toMatchObject({ counts: { plans: 1 } });
        }
      }
    }
    expect(setItem).not.toHaveBeenCalled();
    expect(image()).toEqual(before);
    setItem.mockRestore();
  });

  it('opens the demo file and an old export of the plan alone', async () => {
    const demo = await preview(readFileSync(join(__dirname, '../../public/demo-trip.json'), 'utf8'));
    // Its past trips are not part of the trip.
    expect(demo.unreadable).toEqual({ other: 1 });
    expect(demo).toMatchObject({ name: 'Portugal by train', ask: { place: false, currencies: [] } });
    const old = await preview([day('2031-05-03', 'Port Alder', 'main', item('a', { time: '9:00 AM' }))]);
    expect(old).toMatchObject({ counts: { plans: 1, expenses: 0 }, ask: { currencies: [{ legId: 'main' }] }, tripIds: [] });
    const { id } = await openTrip(old.file);
    expect(slot(id, 'itinerary').payload[0].items[0]).toMatchObject({ id: 'a', startMinutes: 540 });
    expect(app.getKnownTrip(id)!.config!.importedFrom).toEqual({ file: expect.any(String) });
  });
});

describe('a file that states its dates and places', () => {
  const CONFIG = { start: '2031-05-03', end: '2031-05-06', destinations: ['Port Alder'], vibe: 'none', updatedAt: 7 };
  const stated = (config: Env, expenses: unknown[] = []) =>
    env({ itinerary: plan(day('2031-05-03', 'Port Alder', 'main')), expenses }, { trip: { name: 'Coast', config: { ...CONFIG, ...config } } });

  it.each([[{}], [{ currency: 'dollars' }], [{ currency: 5 }]])('without a currency it can read (%o) asks for one', async (config) => {
    const p = await preview(stated(config));
    expect(p.ask.currencies).toEqual([{ legId: 'main', name: 'Port Alder' }]);
    expect(await app.openAsNewTrip(p, answers(p, { currencies: {} }))).toEqual({ ok: false, error: 'Choose a currency for Port Alder.' });
    const { id } = await openTrip(p.file);
    expect(app.getKnownTrip(id)!.config!.currency).toBe('EUR');
    const rows = await preview(stated(config, [cost('a', 'main', { currency: 'PEN' })]));
    expect([rows.config.currency, rows.ask.currencies]).toEqual(['PEN', []]);
  });

  it('a section without a currency has that of its country or its expenses, or is asked for', async () => {
    const legs = [{ id: 'l1', name: 'Japan' }, { id: 'l2', name: 'Coast', currency: 'euro' }, { id: 'l3', name: 'Hills' }];
    const p = await preview(stated({ legs }, [cost('a', 'l2', { currency: 'PEN' })]));
    expect(p.config.legs!.map((l) => l.currency)).toEqual(['JPY', 'PEN', '']);
    expect(p.ask.currencies).toEqual([{ legId: 'l3', name: 'Hills' }]);
    const { id } = await openTrip(p.file);
    const { config } = app.getKnownTrip(id)!;
    expect([config!.currency, config!.legs!.map((l) => l.currency)]).toEqual(['JPY', ['JPY', 'PEN', 'EUR']]);
  });

  it('keeps the currencies it states, whatever the country or the expenses say', async () => {
    const config = { currency: 'CHF', legs: [{ id: 'l1', name: 'Japan', currency: 'USD', later: 1 }, { id: 'l2', name: 'Coast', currency: 'NOK' }] };
    const p = await preview(stated(config, [cost('a', 'l2', { currency: 'PEN' })]));
    expect(p.ask.currencies).toEqual([]);
    const { id } = await openTrip(p.file);
    expect(app.getKnownTrip(id)!.config).toMatchObject(config);
    const noCode = await preview(stated({ legs: config.legs }, [cost('a', 'l1', { currency: 'PEN' })]));
    expect([noCode.config.currency, noCode.ask.currencies]).toEqual(['USD', []]);
  });
});

describe('dates, places and sections worked out from the days', () => {
  const NO_DAY = '2099-12-31';

  it('no days, or only the one without a date: a trip without dates that needs a place', async () => {
    for (const itinerary of [undefined, plan(), plan(day(NO_DAY, 'Somewhere', 'main', item('a')))]) {
      const p = await preview(env({ itinerary, expenses: [cost('e', 'main', { currency: 'EUR' })] }));
      expect(p.ask).toEqual({ place: true, currencies: [] });
      expect(p.config.start).toBeUndefined();
      expect(await app.openAsNewTrip(p, answers(p, { place: ' ' }))).toEqual({ ok: false, error: 'Add at least one place.' });
      expect(listed()).toEqual([]);
    }
    const { id } = await openTrip(env({ itinerary: plan(day(NO_DAY, 'Somewhere', 'main', item('a'))) }));
    expect(app.getKnownTrip(id)!.config).toMatchObject({ destinations: ['Port Alder'], stops: [{ city: 'Port Alder' }] });
    expect(slot(id, 'itinerary').payload[0]).toMatchObject({ date: NO_DAY, city: '' });
  });

  it('a day without a city has the one before it, and plans without a day are counted', async () => {
    const p = await preview(env({
      itinerary: plan(
        day('2031-05-05', 'Somewhere', 'main'), day('2031-05-03', ' Port\u202E Alder ', 'main', item('a')),
        day('2031-05-07', 'Merrow Bay', 'main'), day(NO_DAY, 'Somewhere', 'main', item('b'), item('c')),
      ),
    }));
    expect(p.config).toMatchObject({
      start: '2031-05-03', end: '2031-05-07',
      stops: [{ date: '2031-05-03', city: 'Port  Alder' }, { date: '2031-05-07', city: 'Merrow Bay' }],
    });
    expect([p.plansWithoutDay, p.plansOutsideDates]).toEqual([2, 0]);
  });

  it('too long a trip or too many places is cut and counted, not refused', async () => {
    const days = Array.from({ length: 60 }, (_, i) => day(new Date(Date.UTC(2031, 0, 1 + i)).toISOString().slice(0, 10), `City ${i}`, 'main'));
    const p = await preview(env({ itinerary: plan(...days, day('2035-01-01', 'Far', 'main', item('late'))) }));
    expect(p.config).toMatchObject({ start: '2031-01-01', end: '2032-12-30' });
    expect([p.stopsLeftOut, p.plansOutsideDates]).toEqual([10, 1]);
    const { id, counts } = await openTrip(p.file);
    expect(app.getKnownTrip(id)!.config!.stops).toHaveLength(50);
    expect(counts.plans).toBe(1);
  });

  it('a currency is taken only when nothing speaks against it', async () => {
    const ask = async (rows: unknown[], label?: string) => {
      const p = await preview(env({
        itinerary: plan({ ...day('2031-05-03', 'Lima', 'l1'), ...(label ? { countryLabel: label } : {}) }, day('2031-05-04', 'Oslo', 'norway')),
        expenses: rows,
      }));
      return [p.config.legs!.map((l) => [l.id, l.name, l.currency]), p.ask.currencies.map((c) => c.legId)];
    };
    expect(await ask([])).toEqual([[['l1', 'l1', ''], ['norway', 'Norway', 'NOK']], ['l1']]);
    expect(await ask([], 'Peru')).toEqual([[['l1', 'Peru', 'PEN'], ['norway', 'Norway', 'NOK']], []]);
    expect(await ask([cost('a', 'l1', { currency: 'PEN' })])).toEqual([[['l1', 'l1', 'PEN'], ['norway', 'Norway', 'NOK']], []]);
    expect((await ask([cost('a', 'l1', { currency: 'PEN' }), cost('b', 'l1')]))[1]).toEqual(['l1']);
    expect((await ask([cost('a', 'l1', { currency: 'PEN' }), cost('b', 'l1', { currency: 'USD' })]))[1]).toEqual(['l1']);
    expect((await ask([cost('a', 'norway', { currency: 'USD' })]))[1]).toEqual(['l1', 'norway']);
  });

  it('a label for one day spent elsewhere does not name the section', async () => {
    const p = await preview(env({
      itinerary: plan({ ...day('2031-05-03', 'Oslo', 'l1'), countryLabel: 'Norway' }, day('2031-05-04', 'Lima', 'l1')),
    }));
    expect(p.config.legs).toEqual([{ id: 'l1', name: 'l1', currency: '' }]);
  });
});

it('does nothing in the demo tab or signed out', async () => {
  const p = await preview(FROZEN);
  localStorage.removeItem('tripPlannerToken');
  const before = image();
  expect(await app.openAsNewTrip(p, answers(p))).toEqual({ ok: false, error: 'Sign in first.' });
  expect(await app.addMyThings(p, answers(p))).toMatchObject({ ok: false, error: 'Sign in first.' });
  localStorage.setItem('tripPlannerToken', 'Wren');
  sessionStorage.setItem('tripPlannerDemo', '2031-05-03');
  sessionStorage.setItem('demo:tripPlannerToken', 'Maya');
  app = await load();
  const tab = { ...sessionStorage };
  expect((await app.openAsNewTrip(p, answers(p))).ok).toBe(false);
  expect((await app.addMyThings(p, answers(p))).ok).toBe(false);
  await app.clearStoppedImport();
  expect({ ...sessionStorage }).toEqual(tab);
  expect(h.blobs.size).toBe(0);
  expect(image()).toEqual({ ...before, tripPlannerToken: 'Wren' });
});

it('signing out forgets a running import', async () => {
  localStorage.setItem(IMPORT, '{"id":"x"}');
  (await import('@/core/storage/gateway')).wipeAllTripData();
  expect(localStorage.getItem(IMPORT)).toBeNull();
});
