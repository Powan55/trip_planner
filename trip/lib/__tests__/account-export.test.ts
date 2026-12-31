// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

let authHandle: () => Promise<unknown> = () => Promise.reject(new Error('unset'));
const downloads: string[] = [];
vi.mock('@/lib/firebase-config', async (orig) => ({
  ...(await orig<typeof import('@/lib/firebase-config')>()),
  isRemoteConfigured: () => true,
}));
vi.mock('@/lib/firebase-remote', () => ({ getAuthHandle: () => authHandle() }));
vi.mock('@/lib/download-blob', () => ({ downloadBlob: (_b: Blob, name: string) => downloads.push(name) }));

import { buildAccountExport, downloadAccountExport } from '@/lib/account-export';
import { STORAGE_KEYS, keyFor, setActiveTripId, setSyncCode } from '@/core/storage/gateway';
import { saveIce } from '@/core/ice/ice';
import { buildTripBackup, importTripBackup } from '@/lib/trip-backup';
import { parseExpenseBackup } from '@/lib/expense-export';
import { makeInMemoryBlobStore } from '@/core/photos/blob-store';
import { decompressBlobOrText } from '@/core/vault/compression';
import { SHARED_TRIP_ID, SHARED_TRIP_USERNAMES } from '@/lib/shared-trip';

const ACCOUNT = '11111111-2222-4333-8444-555555555555';
const store: Record<string, Record<string, unknown>> = {};
const denied = new Set<string>();

const fail = (path: string) => {
  if (denied.has(path)) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
};
const fs = {
  doc: (_db: unknown, ...segs: string[]) => ({ path: segs.join('/') }),
  collection: (_db: unknown, ...segs: string[]) => ({ path: segs.join('/') }),
  getDoc: async (ref: { path: string }) => {
    fail(ref.path);
    return { exists: () => ref.path in store, data: () => store[ref.path] };
  },
  getDocs: async (ref: { path: string }) => {
    fail(ref.path);
    const rows = Object.keys(store)
      .filter((p) => p.startsWith(`${ref.path}/`) && !p.slice(ref.path.length + 1).includes('/'))
      .map((p) => ({ id: p.slice(ref.path.length + 1), data: () => store[p] }));
    return { forEach: (cb: (d: (typeof rows)[number]) => void) => rows.forEach(cb) };
  },
};
const handle = (email: string | null) =>
  ({ db: {}, fs, auth: { currentUser: { uid: 'uid-a', email } } }) as unknown as Parameters<
    typeof buildAccountExport
  >[0];

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  denied.clear();
  downloads.length = 0;
  localStorage.clear();
  store['users/uid-a'] = { username: SHARED_TRIP_USERNAMES[0].toLowerCase(), accountId: ACCOUNT };
  store[`trips/${ACCOUNT}/profile/identity`] = { name: SHARED_TRIP_USERNAMES[0] };
  store[`trips/${ACCOUNT}/profile/tripList`] = { version: 1, trips: [{ id: 'trip-a' }, { id: 'trip-b' }] };
  store[`trips/${ACCOUNT}/profile/journal_trip-a`] = { entries: { '2026-12-10': 'hi' } };
  store['trips/trip-a'] = { members: { 'uid-a': 'owner' } };
  store['trips/trip-a/meta/info'] = { name: 'A' };
  store['trips/trip-a/days/2026-12-10'] = { items: [] };
  store['trips/trip-b/meta/info'] = { name: 'B' };
});

describe('buildAccountExport', () => {
  it('collects account docs, every listed trip, and only this app’s local keys', async () => {
    localStorage.setItem(STORAGE_KEYS.userName, SHARED_TRIP_USERNAMES[0]);
    localStorage.setItem('trip:trip-a:journal', '[]');
    localStorage.setItem('someOtherSite', 'x');
    const out = await buildAccountExport(handle(`${SHARED_TRIP_USERNAMES[0].toLowerCase()}@accounts.trip-planner.invalid`));
    expect(out.account.accountId).toBe(ACCOUNT);
    expect(out.profile.identity).toEqual({ name: SHARED_TRIP_USERNAMES[0] });
    expect(out.profile['journal_trip-a']).toBeTruthy();
    expect(Object.keys(out.trips).sort()).toEqual(['trip-a', 'trip-b']);
    expect(out.trips['trip-a'].days).toEqual({ '2026-12-10': { items: [] } });
    expect(out.local).toEqual({ [STORAGE_KEYS.userName]: SHARED_TRIP_USERNAMES[0], 'trip:trip-a:journal': '[]' });
    expect(out.errors).toEqual([]);
  });

  it('leaves out every copy of the emergency card and keeps the other rescued slots', async () => {
    const card = JSON.stringify({ contactName: 'Test Contact' });
    localStorage.setItem(STORAGE_KEYS.ice, card);
    localStorage.setItem('trip:trip-a:ice', card);
    localStorage.setItem(STORAGE_KEYS.localRescue, JSON.stringify({ ice: card, journal: '[broken' }));
    localStorage.setItem('trip:trip-a:localRescue', JSON.stringify({ ice: card }));
    localStorage.setItem('trip:trip-b:localRescue', '{"ice":"Test Contact');
    const out = await buildAccountExport(handle(null));
    expect(JSON.stringify(out)).not.toContain('Test Contact');
    expect(out.local).toEqual({ [STORAGE_KEYS.localRescue]: JSON.stringify({ journal: '[broken' }) });
  });

  it.each(['', 'sample-trip'])('leaves out a quarantined backup file that holds the card (trip "%s")', async (id) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setActiveTripId(id);
    saveIce({ contactName: 'Test Contact' });
    const blobs = makeInMemoryBlobStore();
    const file = await decompressBlobOrText((await buildTripBackup(blobs, undefined, true)).blob);
    expect((await importTripBackup(new Blob([file.slice(0, -1)]), blobs)).ok).toBe(false);
    expect(parseExpenseBackup(file).ok).toBe(false);
    const slots = [keyFor('itineraryCorrupt'), keyFor('expensesCorrupt')];
    for (const k of slots) expect(localStorage.getItem(k), k).toContain('Test Contact');

    const out = await buildAccountExport(handle(null));
    expect(JSON.stringify(out)).not.toContain('Test Contact');
    for (const k of slots) expect(out.local).not.toHaveProperty([k]);
  });

  it('leaves out a quarantined account export from a version that copied the card', async () => {
    const old = JSON.stringify({ local: { [STORAGE_KEYS.ice]: '{"contactName":"Test Contact"}' } });
    localStorage.setItem(STORAGE_KEYS.expensesCorrupt, old);
    expect((await buildAccountExport(handle(null))).local).toEqual({});
  });

  it('keeps other quarantined data', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = '{"price":1,"note":"ice"';
    parseExpenseBackup(text);
    expect((await buildAccountExport(handle(null))).local).toEqual({ [STORAGE_KEYS.expensesCorrupt]: text });
  });

  it('a refused trip is recorded and the rest still exports', async () => {
    denied.add('trips/trip-a');
    denied.add('trips/trip-a/days');
    const out = await buildAccountExport(handle(`${SHARED_TRIP_USERNAMES[0].toLowerCase()}@accounts.trip-planner.invalid`));
    expect(out.errors.map((e) => e.path).sort()).toEqual(['trips/trip-a', 'trips/trip-a/days']);
    expect(out.errors.every((e) => e.code === 'permission-denied')).toBe(true);
    expect(out.trips['trip-b']['meta/info']).toEqual({ name: 'B' });
  });

  it('a trip nobody opened is in the trip list and is not read on its own', async () => {
    const unopened = { id: 'trip-c', name: 'C', joinedAt: 1, listOnly: true };
    const openedHere = { id: 'trip-d', name: 'D', joinedAt: 1 };
    localStorage.setItem(STORAGE_KEYS.knownTrips, JSON.stringify([unopened, openedHere]));
    store[`trips/${ACCOUNT}/profile/tripList`] = { trips: [unopened, { ...openedHere, listOnly: true }, { id: 'trip-e', listOnly: true }] };
    for (const id of ['trip-c', 'trip-e']) denied.add(`trips/${id}`).add(`trips/${id}/days`).add(`trips/${ACCOUNT}/profile/journal_${id}`);
    const out = await buildAccountExport(handle(`${SHARED_TRIP_USERNAMES[0].toLowerCase()}@accounts.trip-planner.invalid`));
    expect(Object.keys(out.trips)).toEqual(['trip-d']);
    expect(out.errors).toEqual([]);
    expect(out.profile.tripList).toMatchObject({ trips: [unopened, {}, {}] });
  });

  it('an anonymous session falls back to this device’s key', async () => {
    setSyncCode(ACCOUNT);
    const out = await buildAccountExport(handle(null));
    expect(out.account.link).toBeNull();
    expect(out.account.accountId).toBe(ACCOUNT);
    expect(out.profile.identity).toEqual({ name: SHARED_TRIP_USERNAMES[0] });
  });

  it('an anonymous session skips the shared trip instead of logging its refusal', async () => {
    setSyncCode(ACCOUNT);
    store[`trips/${ACCOUNT}/profile/tripList`] = { trips: [{ id: SHARED_TRIP_ID }] };
    denied.add(`trips/${SHARED_TRIP_ID}`);
    const out = await buildAccountExport(handle(null));
    expect(out.trips[SHARED_TRIP_ID]).toBeUndefined();
    expect(out.errors).toEqual([]);
  });
});

describe('downloadAccountExport', () => {
  it('with no server, still downloads this browser’s data and says why', async () => {
    authHandle = () => Promise.reject(new Error('offline'));
    localStorage.setItem(STORAGE_KEYS.userName, SHARED_TRIP_USERNAMES[0]);
    const out = await downloadAccountExport();
    expect(out.errors).toEqual([{ path: '(server)', code: 'unavailable' }]);
    expect(out.local).toEqual({ [STORAGE_KEYS.userName]: SHARED_TRIP_USERNAMES[0] });
    expect(downloads).toHaveLength(1);
  });
});
