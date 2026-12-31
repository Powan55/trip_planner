// @vitest-environment jsdom
// What reaches the server for a finished trip that is only in the trip list: nothing under its own id
// until it is opened, and never its note.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Hoisted, so the server is the same one after the modules are reset.
const { docs, log, resetServer, server, firebaseRemote, firebaseConfig } = await vi.hoisted(() => import('./fake-firestore'));
vi.mock('@/lib/firebase-remote', () => firebaseRemote);
vi.mock('@/lib/firebase-config', async (orig) => {
  const real = await orig<typeof import('@/lib/firebase-config')>();
  return { ...real, ...firebaseConfig, isTripRemoteConfigured: () => real.getTripId() !== '' };
});
vi.mock('@/lib/token-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/token-auth')>()),
  getActiveTraveler: () => ({ name: 'Alex', token: 'tok-alex' }),
}));

import type { TripConfigBlock } from '@/core/trips/registry';

const ACCOUNT = '99999999-2222-4333-8444-555566667777';
const LIST = `trips/${ACCOUNT}/profile/tripList`;
const WORD = 'quokka';
const CONFIG: TripConfigBlock = {
  destinations: ['Lima'],
  vibe: 'none',
  updatedAt: 0,
  stops: [{ city: 'Lima', countryCode: 'PE' }],
  when: '2014',
};

/** The app as a page load gives it: every module is new, storage and the server stay. */
async function load() {
  vi.resetModules();
  const [registry, remote, gateway, provider] = await Promise.all([
    import('@/core/trips/registry'),
    import('@/lib/trips-remote'),
    import('@/core/storage/gateway'),
    import('@/components/itinerary-provider'),
  ]);
  return { ...registry, ...remote, ...gateway, ...provider };
}
type App = Awaited<ReturnType<typeof load>>;

/** What the trips page does for a rename, a new note and a change of the trip itself. */
async function change(app: App, id: string, word: string): Promise<void> {
  const row = () => app.getKnownTrip(id)!;
  app.renameKnownTrip(id, `Peru ${word}`);
  await app.pushTripMeta(id, { name: row().name, updatedAt: row().updatedAt });
  await app.pushTripList(ACCOUNT);

  expect(app.setTripNote(id, `Saw a ${WORD} ${word}`)).toBe(true);
  await app.pushTripList(ACCOUNT);

  app.editTripConfig(id, { ...row().config!, days: word.length });
  app.queueTripMeta(id);
  await app.pushTripMeta(id, { name: row().name, config: row().config, updatedAt: row().updatedAt });
  await app.pushTripList(ACCOUNT);

  server.online = false;
  app.renameKnownTrip(id, `Peru, ${word}`);
  app.queueTripMeta(id);
  await app.pushTripList(ACCOUNT);
  server.online = true;
  await app.flushPendingTripSync();
  expect(app.readTripSyncQueue()).toEqual({ meta: [] });
}

/** Everything the app does for trip data when a page opens, given time to finish. */
async function start(app: App): Promise<void> {
  const { subscribeRemote } = await import('@/lib/itinerary-remote');
  const stop = [subscribeRemote(), app.subscribeTripList(ACCOUNT), app.runTripMetaSelfHeal()];
  await app.ensureKnownTripMemberships();
  await app.flushPendingTripSync();
  await new Promise((r) => setTimeout(r, 50));
  for (const end of stop) end();
}

const under = (id: string) => log.filter((e) => e.path.startsWith(`trips/${id}`));

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.clear();
  sessionStorage.clear();
  resetServer();
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('sends only the trip list before it is opened, and the note only there afterwards', async () => {
  let app = await load();
  app.setSyncCode(ACCOUNT);
  const { id } = app.logTrip('Peru', CONFIG, `A ${WORD} on the first day`)!;
  await app.pushTripList(ACCOUNT);
  await change(app, id, 'before');
  await start(await load());
  expect(new Set(log.map((e) => e.path))).toEqual(new Set([LIST]));
  expect(JSON.stringify(docs.get(LIST))).toContain(WORD);

  app = await load();
  expect(app.joinTrip(id)).toBe(true);
  app.queueTripMeta(id);
  app = await load();
  await start(app);
  expect(docs.get(`trips/${id}`)).toMatchObject({ members: { uid: 'owner' } });
  expect(docs.get(`trips/${id}/meta/info`)).toMatchObject({ name: 'Peru, before', config: { when: '2014', days: 6 } });
  expect([...docs.keys()].filter((p) => p.startsWith(`trips/${id}/days/`))).toHaveLength(1);

  await change(app, id, 'afterwards');
  await start(await load());
  expect(docs.get(`trips/${id}/meta/info`)).toMatchObject({ name: 'Peru, afterwards', config: { days: 10 } });
  expect((docs.get(LIST)!.trips as object[])[0]).not.toHaveProperty('listOnly');
  expect(JSON.stringify(docs.get(LIST))).toContain(`${WORD} afterwards`);
  expect(under(id).filter((e) => e.op === 'write').length).toBeGreaterThan(3);
  expect(JSON.stringify(under(id))).not.toContain(WORD);

  const { buildTripBackup } = await import('@/lib/trip-backup');
  const { makeInMemoryBlobStore } = await import('@/core/photos/blob-store');
  const { decompressBlobOrText } = await import('@/core/vault/compression');
  const file = await decompressBlobOrText((await buildTripBackup(makeInMemoryBlobStore())).blob);
  expect(file).toContain('Peru, afterwards');
  expect(file).not.toContain(WORD);
}, 60_000);

it.each([0, 1])('keeps the members of a trip another device opened first, with %i days there', async (days) => {
  let app = await load();
  app.setSyncCode(ACCOUNT);
  const { id } = app.logTrip('Peru', CONFIG)!;
  const members = { 'uid-one': 'owner', 'uid-two': 'member' };
  docs.set(`trips/${id}`, { schemaVersion: 1, members });
  if (days) docs.set(`trips/${id}/days/2099-12-31`, { date: '2099-12-31', city: 'Lima', country: 'main', items: [] });

  expect(app.joinTrip(id)).toBe(true);
  app.queueTripMeta(id);
  app = await load();
  await start(app);
  expect(docs.get(`trips/${id}`)!.members).toMatchObject(members);
  expect(under(id).some((e) => e.op === 'write')).toBe(true);
}, 60_000);
