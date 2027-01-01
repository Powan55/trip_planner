// @vitest-environment jsdom
//
// #1302: switching trips moves the active-trip pointer before the page reloads, while the old
// trip's listeners are still open. Nothing they deliver late may reach the new trip.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The real getTripId runs here, so the config has to exist before firebase-config is evaluated.
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIREBASE_API_KEY = 'k';
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = 'p';
  process.env.NEXT_PUBLIC_FIREBASE_APP_ID = 'a';
});
vi.mock('@/lib/token-auth', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/token-auth')>();
  return { ...orig, getActiveTraveler: () => ({ name: 'Alex', token: 'Alex', accent: '#000' }) };
});

type Data = Record<string, unknown>;
type Ref = { path: string };
type Listener = Ref & { next: (snap: unknown) => void; error: (err: unknown) => void };
const listeners: Listener[] = [];
const writeLog: string[] = [];
const remote = new Map<string, Data>();
const hold: { marker: Promise<void> | null; setDoc: Promise<void> | null; offline: boolean } = { marker: null, setDoc: null, offline: false };

vi.mock('@/lib/firebase-remote', () => {
  const ref = (_db: unknown, ...segs: string[]): Ref => ({ path: segs.join('/') });
  const read = (r: Ref) => ({ exists: () => remote.has(r.path), data: () => remote.get(r.path) });
  const handle = {
    db: {},
    uid: 'uid-a',
    fs: {
      collection: ref,
      doc: ref,
      onSnapshot: (r: Ref, next: Listener['next'], error: Listener['error']) => {
        listeners.push({ ...r, next, error });
        return () => {};
      },
      getDoc: async (r: Ref) => {
        if (hold.offline) throw new Error('offline');
        return read(r);
      },
      getDocFromServer: async (r: Ref) => {
        await hold.marker;
        if (hold.offline) throw new Error('offline');
        return read(r);
      },
      setDoc: async (r: Ref) => {
        writeLog.push(r.path);
        await hold.setDoc;
      },
      serverTimestamp: () => 'TS',
      runTransaction: async (_db: unknown, body: (tx: unknown) => Promise<void>) =>
        body({ get: async (r: Ref) => read(r), set: (r: Ref) => void writeLog.push(r.path) }),
    },
  };
  return { getRemote: async () => handle, getSharedRemote: async () => handle };
});

import { setActiveTripId } from '@/core/storage/gateway';
import { isReadDenied, setReadDenied } from '@/core/sync/read-denied';
import type { SyncDomain } from '@/core/sync/outbox';
import { saveBudget, saveExpenses } from '@/core/budget/storage';
import { DEFAULT_BUDGET } from '@/core/budget/model';
import { saveDocs } from '@/core/docs/storage';
import { saveMyPlaces } from '@/core/places/storage';
import { savePlans } from '@/lib/itinerary-storage';
import { subscribeRemote } from '@/lib/itinerary-remote';
import { subscribeRemoteExpenses } from '@/lib/expenses-remote';
import { subscribeRemoteBudget } from '@/lib/budget-remote';
import { subscribeRemoteDocs } from '@/lib/docs-remote';
import { subscribeRemotePlaces } from '@/lib/places-remote';

const A = 'trip-a-0123456789abcdef';
const B = 'trip-b-0123456789abcdef';
const HLC = `${String(Date.now()).padStart(15, '0')}:000000:peer`;

const plan = (title: string) => [
  { date: '2026-12-09', city: 'Kathmandu', country: 'nepal', items: [{ id: title, activity: title, hlc: HLC, rev: 1 }] },
];
const expense = (id: string) => ({ id, leg: 'nepal', category: 'food', amount: 5, createdAt: 't', rev: 1, hlc: HLC });
const docItem = (id: string) => ({ id, section: 'critical', label: id, checked: true, rev: 1, hlc: HLC });
const place = (id: string) => ({ id, name: id, legId: 'nepal', addedAt: new Date().toISOString(), rev: 1, hlc: HLC });

/** `late` is what trip A's server holds, as (doc id, data) pairs. */
const stores: {
  domain: SyncDomain;
  subscribe: (onDead?: () => void) => () => void;
  save: (who: string) => unknown;
  late: [string, Data];
}[] = [
  {
    domain: 'itinerary',
    subscribe: subscribeRemote,
    save: (who) => savePlans(plan(who) as never),
    late: ['2026-12-09', plan('late')[0]],
  },
  {
    domain: 'expenses',
    subscribe: subscribeRemoteExpenses,
    save: (who) => saveExpenses([expense(who)] as never),
    late: ['nepal', { leg: 'nepal', items: [expense('late')] }],
  },
  {
    domain: 'budget',
    subscribe: subscribeRemoteBudget,
    save: (who) => saveBudget({ ...DEFAULT_BUDGET, legBudgets: { nepal: who.length, japan: 0 } }),
    late: ['model', { version: 1, fields: { 'legBudgets.nepal': { v: 999, hlc: HLC } } }],
  },
  {
    domain: 'docs',
    subscribe: subscribeRemoteDocs,
    save: (who) => saveDocs([docItem(who)] as never),
    late: ['checklist', { version: 1, items: [docItem('late')] }],
  },
  {
    domain: 'places',
    subscribe: subscribeRemotePlaces,
    save: (who) => saveMyPlaces([place(who)] as never),
    late: ['list', { version: 1, items: [place('late')] }],
  },
];

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
}

/** One server snapshot that reads as either a document or a collection. */
function serverSnapshot(entry: [string, Data] | null) {
  return {
    metadata: { fromCache: false, hasPendingWrites: false },
    exists: () => entry !== null,
    data: () => entry?.[1],
    docs: entry ? [{ id: entry[0], data: () => entry[1] }] : [],
  };
}

const stored = () => Object.fromEntries(Object.entries({ ...localStorage }).sort());

/** Both trips hold their own data; A is open. */
function openTripA(s: (typeof stores)[number], onDead?: () => void) {
  setActiveTripId(B);
  s.save('mine-b');
  setActiveTripId(A);
  s.save('mine-a');
  return s.subscribe(onDead);
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
}

beforeEach(() => {
  localStorage.clear();
  listeners.length = 0;
  writeLog.length = 0;
  remote.clear();
  hold.marker = null;
  hold.setDoc = null;
  hold.offline = false;
});
afterEach(() => {
  for (const s of stores) setReadDenied(s.domain, false);
});

describe.each(stores)('$domain: a listener opened on trip A, after a switch to trip B', (s) => {
  it.each([
    ['holding data', s.late],
    ['empty', null],
  ])('a first snapshot %s changes neither trip and pushes nothing', async (_name, entry) => {
    remote.set(`trips/${A}`, { schemaVersion: 1 });
    const unsub = openTripA(s);
    await settle();
    expect(listeners.map((l) => l.path.startsWith(`trips/${A}/`))).toEqual([true]);

    setActiveTripId(B);
    const before = stored();
    listeners[0].next(serverSnapshot(entry));
    await settle();

    expect(stored()).toEqual(before);
    expect(writeLog).toEqual([]);
    unsub();
  });

  it('a later snapshot changes neither trip', async () => {
    remote.set(`trips/${A}`, { schemaVersion: 1 });
    const unsub = openTripA(s);
    await settle();
    listeners[0].next(serverSnapshot(s.late));
    await settle();

    setActiveTripId(B);
    writeLog.length = 0;
    const before = stored();
    listeners[0].next(serverSnapshot(s.late));
    await settle();

    expect(stored()).toEqual(before);
    expect(writeLog).toEqual([]);
    unsub();
  });

  it('a refusal is not reported against the new trip, and nothing asks to reopen', async () => {
    const onDead = vi.fn();
    const unsub = openTripA(s, onDead);
    await settle();
    setActiveTripId(B);
    listeners[0].error({ code: 'permission-denied' });
    listeners[0].error({ code: 'unavailable' });
    expect(isReadDenied()).toBe(false);
    expect(onDead).not.toHaveBeenCalled();
    unsub();
  });

  it('a setup still waiting for sign-in opens no listener', async () => {
    const unsub = openTripA(s);
    setActiveTripId(B);
    await settle();
    expect(listeners).toEqual([]);
    unsub();
  });
});

describe('itinerary first load: the switch lands during an await', () => {
  const itinerary = stores[0];

  it.each([
    ['marker present, days to apply', true, itinerary.late],
    ['marker present, no days', true, null],
    ['marker absent', false, null],
    ['read failed, days to apply', false, itinerary.late, true],
  ])('marker read (%s): nothing applied, nothing seeded', async (_name, marker, entry, offline = false) => {
    hold.offline = offline;
    if (marker) remote.set(`trips/${A}`, { schemaVersion: 1 });
    const d = deferred();
    hold.marker = d.promise;
    const unsub = openTripA(itinerary);
    await settle();
    listeners[0].next(serverSnapshot(entry));
    await settle();

    setActiveTripId(B);
    const before = stored();
    d.release();
    await settle();

    expect(stored()).toEqual(before);
    expect(writeLog).toEqual([]);
    unsub();
  });

  it("marker write: trip A's days are not queued or pushed for trip B", async () => {
    const d = deferred();
    hold.setDoc = d.promise;
    const unsub = openTripA(itinerary);
    await settle();
    listeners[0].next(serverSnapshot(null));
    await settle();
    expect(writeLog).toEqual([`trips/${A}`]);

    setActiveTripId(B);
    const before = stored();
    d.release();
    await settle();

    expect(stored()).toEqual(before);
    expect(writeLog).toEqual([`trips/${A}`]);
    unsub();
  });
});
