// @vitest-environment jsdom
//
// Itinerary ADOPTION of the offline outbox (D-150), against a FAKE Firestore + the
// real merge core. Proves the itinerary-specific pieces the generic outbox unit test (mocked
// pushChunk) cannot:
//   1. pushDayChunk pushes ONE present day through the merge-aware transactional write, and
//      REJECTS when the remote is unreachable (so the decorator keeps the chunk dirty).
//   2. pushDayChunk SKIPS a locally-absent day (resolve, NO write, never a deleteDoc).
//   3. The decorated itinerarySyncPort.push enqueues on an OFFLINE edit and drains on reconnect
//      via flushOutbox — the end-to-end reload fix with the REAL pushDayChunk.
//   4. The DIRTY-CHUNK MERGE EXCEPTION on the first snapshot: a dirty date is MERGED (the offline
//      edit survives) while a non-dirty date is authoritative — and with an EMPTY outbox the first
//      snapshot is authoritative VERBATIM (the D-091/D-018 zero-commit path, byte-identical).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { DayPlan, ItineraryItem } from '@/lib/trip-data';

const gate = vi.hoisted(() => ({ offline: false }));

vi.mock('@/lib/firebase-config', () => ({
  FIREBASE_CONFIG: { apiKey: 'k', projectId: 'p', appId: 'a' },
  isRemoteConfigured: () => true,
  // #10: mirrors isRemoteConfigured — every mocked getTripId here is non-empty, so the two gates agree.
  isTripRemoteConfigured: () => true,
  getTripId: () => 'nepal-japan-2026',
}));
vi.mock('@/lib/token-auth', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/token-auth')>();
  return { ...orig, getActiveTraveler: () => ({ name: 'Alex', token: 'Alex', accent: '#000' }) };
});

const TRIP_ID = 'nepal-japan-2026';
type DocData = Record<string, unknown>;

class FakeFirestore {
  docs = new Map<string, DocData>();
  snapshotListeners: Array<(snap: FakeQuerySnapshot) => void> = [];
  setDocData(path: string, data: DocData) {
    this.docs.set(path, JSON.parse(JSON.stringify(data)));
  }
  daysSnapshot(): FakeQuerySnapshot {
    const prefix = `trips/${TRIP_ID}/days/`;
    const docs = [...this.docs.entries()]
      .filter(([p]) => p.startsWith(prefix))
      .map(([p, data]) => ({ id: p.slice(prefix.length), data: () => data }));
    return { metadata: { fromCache: false, hasPendingWrites: false }, docs };
  }
  emitServerSnapshot() {
    const snap = this.daysSnapshot();
    for (const cb of this.snapshotListeners) cb(snap);
  }
}
interface FakeQuerySnapshot {
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
  docs: Array<{ id: string; data: () => DocData }>;
}

const fake = new FakeFirestore();
const writeLog: string[] = [];
const pathOf = (segs: string[]) => segs.join('/');

// #10 — `getRemote()` now signs the device in anonymously BEFORE it resolves (the rules grew an
// auth floor), so the auth module is faked here too. `queueMicrotask`, not `setTimeout`: the
// observer must resolve after the synchronous return of `onAuthStateChanged` (as the real SDK
// does) but WITHOUT depending on a timer, so a suite running under fake timers still gets a handle.
vi.mock('firebase/auth', () => ({
  getAuth: () => ({ currentUser: { email: 'fake@accounts.trip-planner.invalid', uid: 'device-uid-fake', getIdToken: async () => 'fake-id-token' } }),
  onAuthStateChanged: (_auth: unknown, next: (u: unknown) => void) => {
    queueMicrotask(() => next(null)); // no restored session ⇒ the anonymous sign-in below runs
    return () => {};
  },
  signInAnonymously: async () => ({ user: { uid: 'device-uid-fake' } }),
}));

vi.mock('firebase/app', () => ({
  initializeApp: () => ({ name: 'fake' }),
  getApps: () => [],
  getApp: () => ({ name: 'fake' }),
}));
vi.mock('firebase/firestore', () => ({
  getFirestore: () => fake,
  initializeFirestore: () => fake,
  persistentLocalCache: () => ({}),
  collection: (_db: unknown, ...segs: string[]) => ({ __type: 'collection', path: pathOf(segs) }),
  doc: (_db: unknown, ...segs: string[]) => ({ __type: 'doc', path: pathOf(segs) }),
  onSnapshot: (_q: unknown, onNext: (snap: FakeQuerySnapshot) => void) => {
    fake.snapshotListeners.push(onNext);
    return () => {
      const i = fake.snapshotListeners.indexOf(onNext);
      if (i >= 0) fake.snapshotListeners.splice(i, 1);
    };
  },
  getDoc: async (ref: { path: string }) => {
    const data = fake.docs.get(ref.path);
    return { exists: () => data !== undefined, data: () => data };
  },
  getDocFromServer: async (ref: { path: string }) => {
    const data = fake.docs.get(ref.path);
    return { exists: () => data !== undefined, data: () => data };
  },
  setDoc: async (ref: { path: string }, data: DocData) => {
    writeLog.push(`set:${ref.path}`);
    fake.setDocData(ref.path, data);
  },
  deleteDoc: async (ref: { path: string }) => {
    writeLog.push(`delete:${ref.path}`);
    fake.docs.delete(ref.path);
  },
  serverTimestamp: () => 'SERVER_TS',
  runTransaction: async (
    _db: unknown,
    update: (tx: {
      get: (ref: { path: string }) => Promise<{ exists: () => boolean; data: () => DocData | undefined }>;
      set: (ref: { path: string }, data: DocData) => void;
    }) => Promise<void>,
  ) => {
    // Offline is modeled as a transport error: the transaction rejects (getRemote is cached
    // resolved at module scope, so a sign-in-level offline model can't re-trigger).
    if (gate.offline) throw new Error('offline: transport unreachable');
    const tx = {
      get: async (ref: { path: string }) => {
        const data = fake.docs.get(ref.path);
        return { exists: () => data !== undefined, data: () => data };
      },
      set: (ref: { path: string }, data: DocData) => {
        writeLog.push(`tx-set:${ref.path}`);
        fake.setDocData(ref.path, data);
      },
    };
    await update(tx);
  },
}));

import { pushDayChunk, subscribeRemote } from '@/lib/itinerary-remote';
import { itinerarySyncPort } from '@/lib/itinerary-ports';
import { itineraryStoragePort, itineraryOutboxSync } from '@/lib/itinerary-ports';
import { flushOutbox, outboxDirty } from '@/core/sync/outbox';
import { loadPlans, savePlans } from '@/lib/itinerary-storage';
import { STORAGE_KEYS } from '@/core/storage/gateway';
import { serialize } from '@/core/sync/hlc';
import { doneKey } from '@/core/sync/merge-items';
import { stampFieldHlc, stampSyncCreated, stampSyncUpdated } from '@/core/sync/stamp';
import { createReactiveStore } from '@/hooks/create-reactive-store';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

function item(id: string, over: Partial<ItineraryItem> = {}): ItineraryItem {
  return { id, title: `Item ${id}`, category: 'sightseeing', ...over };
}
function day(date: string, items: ItineraryItem[]): DayPlan {
  return { date, city: 'Kathmandu', country: 'nepal', items };
}
const hlc = (pt: number, actor: string, ct = 0) => serialize({ pt, ct, actor });
const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  localStorage.clear();
  fake.docs.clear();
  fake.snapshotListeners = [];
  writeLog.length = 0;
  gate.offline = false;
});
afterEach(() => vi.restoreAllMocks());

describe('pushDayChunk — the itinerary ChunkSync write (present pushes, absent skips, offline rejects)', () => {
  it('pushes ONE present day through the merge-aware transactional write', async () => {
    const current = [day('2026-12-09', [item('A', { hlc: hlc(1000, 'me'), rev: 1 })])];
    await pushDayChunk(current, '2026-12-09', TRIP_ID);
    expect(writeLog).toContain(`tx-set:trips/${TRIP_ID}/days/2026-12-09`);
    const written = fake.docs.get(`trips/${TRIP_ID}/days/2026-12-09`) as unknown as DayPlan;
    expect(written.items.map((i) => i.id)).toEqual(['A']);
  });

  it('SKIPS a locally-absent day: resolves, issues NO write, never a deleteDoc', async () => {
    const current = [day('2026-12-09', [item('A')])];
    await expect(pushDayChunk(current, '2026-12-31', TRIP_ID)).resolves.toBeUndefined();
    expect(writeLog).toEqual([]); // no tx-set, no delete
  });

  it('REJECTS when the remote is unreachable (so the outbox decorator keeps the chunk dirty)', async () => {
    gate.offline = true;
    const current = [day('2026-12-09', [item('A')])];
    await expect(pushDayChunk(current, '2026-12-09', TRIP_ID)).rejects.toThrow();
  });
});

describe('end-to-end: offline edit → dirty slot → reconnect flush pushes once', () => {
  it('itinerarySyncPort.push enqueues while offline; flushOutbox drains on reconnect', async () => {
    savePlans([day('2026-12-09', [item('A', { hlc: hlc(1000, 'me'), rev: 1 })])]);

    // OFFLINE edit: the decorated push enqueues (write-ahead) then the real pushDayChunk rejects.
    gate.offline = true;
    await itinerarySyncPort.push([], loadPlans());
    // The offline edit is recorded, not lost.
    expect(outboxDirty('itinerary')).toEqual(['2026-12-09']);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.syncOutbox)!)).toEqual({
      version: 1,
      dirty: { itinerary: ['2026-12-09'] },
      seq: { itinerary: { '2026-12-09': 1 } },
    });
    expect(writeLog).toEqual([]); // nothing reached the server

    // RECONNECT: a flush trigger drains the dirty set with the freshest local state.
    gate.offline = false;
    await flushOutbox(itineraryOutboxSync, itineraryStoragePort);

    expect(writeLog).toContain(`tx-set:trips/${TRIP_ID}/days/2026-12-09`); // pushed once
    expect(outboxDirty('itinerary')).toEqual([]); // acked → dirty cleared
    // The ack stamps a lastAckAt on the slot, so the key persists (holding {dirty:{},
    // lastAckAt}) instead of being removed outright — see core-sync-outbox.test.ts for the
    // dedicated lastAckAt/outboxSnapshot() coverage.
    const slot = JSON.parse(localStorage.getItem(STORAGE_KEYS.syncOutbox)!);
    expect(slot.dirty).toEqual({});
    expect(typeof slot.lastAckAt).toBe('string');
  });
});

describe('first-snapshot dirty-chunk merge exception (the reload guard)', () => {
  it('a DIRTY date is MERGED (offline edit survives) while a non-dirty date is authoritative', async () => {
    // Local holds an unpushed offline edit on Dec 09 (item A) and nothing on Dec 10.
    savePlans([day('2026-12-09', [item('A', { title: 'A local', hlc: hlc(3000, 'me'), rev: 1 })])]);
    // Outbox marks Dec 09 dirty (the offline edit that never round-tripped).
    localStorage.setItem(
      STORAGE_KEYS.syncOutbox,
      JSON.stringify({ version: 1, dirty: { itinerary: ['2026-12-09'] } }),
    );
    // Remote (a synced group — trip marker present): peer's B on Dec 09, peer's C on Dec 10.
    fake.setDocData(`trips/${TRIP_ID}`, { schemaVersion: 1 });
    fake.setDocData(`trips/${TRIP_ID}/days/2026-12-09`, {
      ...day('2026-12-09', [item('B', { title: 'B remote', hlc: hlc(2000, 'friend'), rev: 1 })]),
    });
    fake.setDocData(`trips/${TRIP_ID}/days/2026-12-10`, {
      ...day('2026-12-10', [item('C', { title: 'C remote', hlc: hlc(2000, 'friend'), rev: 1 })]),
    });

    const unsub = subscribeRemote();
    await flush();
    fake.emitServerSnapshot(); // FIRST snapshot — authoritative, but with the dirty exception
    await flush();

    const plans = loadPlans();
    const d09 = plans.find((d) => d.date === '2026-12-09')!;
    const d10 = plans.find((d) => d.date === '2026-12-10')!;
    // Dec 09 is dirty → MERGED: the offline A AND the peer's B both survive (A was NOT clobbered).
    expect(d09.items.map((i) => i.id).sort()).toEqual(['A', 'B']);
    // Dec 10 is NOT dirty → authoritative verbatim.
    expect(d10.items.map((i) => i.id)).toEqual(['C']);
    expect(writeLog).toEqual([]); // snapshot path never pushes (echo-suppression, D-039)
    unsub();
  });

  it('with an EMPTY outbox the first snapshot is authoritative VERBATIM (D-091/D-018 zero-commit path)', async () => {
    // Same local A on Dec 09, but NO outbox entry (the delete-all-stays-empty / no-commit path).
    savePlans([day('2026-12-09', [item('A', { title: 'A local', hlc: hlc(3000, 'me'), rev: 1 })])]);
    expect(outboxDirty('itinerary')).toEqual([]); // empty outbox
    fake.setDocData(`trips/${TRIP_ID}`, { schemaVersion: 1 });
    fake.setDocData(`trips/${TRIP_ID}/days/2026-12-09`, {
      ...day('2026-12-09', [item('B', { title: 'B remote', hlc: hlc(2000, 'friend'), rev: 1 })]),
    });

    const unsub = subscribeRemote();
    await flush();
    fake.emitServerSnapshot();
    await flush();

    // Authoritative verbatim: only the remote B — the local A is NOT resurrected (byte-identical
    // to today's behavior; the merge exception did not fire because the outbox was empty).
    const d09 = loadPlans().find((d) => d.date === '2026-12-09')!;
    expect(d09.items.map((i) => i.id)).toEqual(['B']);
    unsub();
  });

  describe('#1124: EMPTY outbox, same id on both sides', () => {
    const firstSnapshot = async (localHlc: string, remoteHlc: string) => {
      savePlans([day('2026-12-09', [item('A', { title: 'A local', hlc: localHlc, rev: 1 })])]);
      expect(outboxDirty('itinerary')).toEqual([]);
      fake.setDocData(`trips/${TRIP_ID}`, { schemaVersion: 1 });
      fake.setDocData(`trips/${TRIP_ID}/days/2026-12-09`, {
        ...day('2026-12-09', [item('A', { title: 'A remote', hlc: remoteHlc, rev: 1 })]),
      });
      const unsub = subscribeRemote();
      await flush();
      fake.emitServerSnapshot();
      await flush();
      unsub();
      return loadPlans().find((d) => d.date === '2026-12-09')!;
    };

    it('a strictly newer local row survives and is pushed', async () => {
      const d09 = await firstSnapshot(hlc(3000, 'me'), hlc(2000, 'friend'));
      expect(d09.items.map((i) => i.title)).toEqual(['A local']);
      expect(writeLog).toContain(`tx-set:trips/${TRIP_ID}/days/2026-12-09`);
      const written = fake.docs.get(`trips/${TRIP_ID}/days/2026-12-09`) as unknown as DayPlan;
      expect(written.items.map((i) => i.title)).toEqual(['A local']);
    });

    it('an older local row loses and nothing is pushed', async () => {
      const d09 = await firstSnapshot(hlc(1000, 'me'), hlc(2000, 'friend'));
      expect(d09.items.map((i) => i.title)).toEqual(['A remote']);
      expect(writeLog).toEqual([]);
      expect(outboxDirty('itinerary')).toEqual([]);
    });

    it('an empty remote over a non-empty local is still refused by the floor', async () => {
      savePlans([day('2026-12-09', [item('A', { hlc: hlc(3000, 'me'), rev: 1 })])]);
      fake.setDocData(`trips/${TRIP_ID}`, { schemaVersion: 1 });
      const unsub = subscribeRemote();
      await flush();
      fake.emitServerSnapshot();
      await flush();
      expect(loadPlans().find((d) => d.date === '2026-12-09')!.items.map((i) => i.id)).toEqual(['A']);
      unsub();
    });

    it('a local-only id is dropped', async () => {
      savePlans([day('2026-12-09', [item('A', { hlc: hlc(3000, 'me'), rev: 1 })])]);
      fake.setDocData(`trips/${TRIP_ID}`, { schemaVersion: 1 });
      fake.setDocData(`trips/${TRIP_ID}/days/2026-12-09`, {
        ...day('2026-12-09', [item('B', { hlc: hlc(2000, 'friend'), rev: 1 })]),
      });
      const unsub = subscribeRemote();
      await flush();
      fake.emitServerSnapshot();
      await flush();
      expect(loadPlans().find((d) => d.date === '2026-12-09')!.items.map((i) => i.id)).toEqual(['B']);
      unsub();
    });

    describe('the server copy is the same row with its map keys sorted', () => {
      const DAY = `trips/${TRIP_ID}/days/2026-12-09`;
      // The same stamping use-itinerary's updateItem applies.
      const edit = (prev: ItineraryItem, patch: Partial<ItineraryItem>, pt: number): ItineraryItem => {
        const next = stampSyncUpdated({ ...prev, ...patch }, pt, 'me');
        return { ...next, doneHlc: 'done' in patch ? next.hlc : doneKey(prev), fieldHlc: stampFieldHlc(prev, next) };
      };
      const synced = edit(
        edit(stampSyncCreated(item('A', { notes: 'first' }), 1000, 'me'), { notes: 'edited' }, 2000),
        { done: true, doneBy: 'me', doneAt: '2026-12-09T08:00:00.000Z' },
        3000,
      );
      const sortKeys = (v: unknown): unknown =>
        Array.isArray(v)
          ? v.map(sortKeys)
          : v && typeof v === 'object'
            ? Object.fromEntries(
                Object.entries(v)
                  .sort(([a], [b]) => (a < b ? -1 : 1))
                  .map(([k, x]) => [k, sortKeys(x)]),
              )
            : v;
      const pushes = () => writeLog.filter((l) => l === `tx-set:${DAY}`);
      const written = () => (fake.docs.get(DAY) as unknown as DayPlan).items[0];

      const firstSnapshot = async (local: ItineraryItem, remote = synced) => {
        await pushDayChunk([day('2026-12-09', [remote])], '2026-12-09', TRIP_ID);
        fake.setDocData(DAY, sortKeys(fake.docs.get(DAY)) as DocData);
        fake.setDocData(`trips/${TRIP_ID}`, { schemaVersion: 1 });
        writeLog.length = 0;
        savePlans([day('2026-12-09', [local])]);
        expect(outboxDirty('itinerary')).toEqual([]);
        const unsub = subscribeRemote();
        await flush();
        fake.emitServerSnapshot();
        await flush();
        unsub();
      };

      it('an unchanged row is not pushed again', async () => {
        expect(synced).toMatchObject({ done: true, ord: expect.any(String), doneHlc: expect.any(String) });
        expect(Object.keys(synced.fieldHlc!)).not.toEqual(Object.keys(synced.fieldHlc!).sort());
        await firstSnapshot(synced);
        expect(pushes()).toEqual([]);
        expect(outboxDirty('itinerary')).toEqual([]);
      });

      it('an unchanged row from v7.10.3, with only its five stamps, is not pushed and gains none', async () => {
        const { title, time, duration, notes, location } = synced.fieldHlc!;
        const old = { ...synced, fieldHlc: { title, time, duration, notes, location } };
        await firstSnapshot(old, old);
        expect(pushes()).toEqual([]);
        expect(outboxDirty('itinerary')).toEqual([]);
        expect(loadPlans().find((d) => d.date === '2026-12-09')!.items[0].fieldHlc).toEqual(old.fieldHlc);
      });

      it('a newer local body is pushed once', async () => {
        await firstSnapshot(edit(synced, { title: 'Retitled' }, 4000));
        expect(pushes()).toHaveLength(1);
        expect(written().title).toBe('Retitled');
      });

      it('a newer local tick alone is pushed once', async () => {
        await firstSnapshot({ ...synced, done: false, doneHlc: hlc(4000, 'me') });
        expect(pushes()).toHaveLength(1);
        expect(written().done).toBe(false);
      });

      it('a newer local notes stamp alone is pushed once', async () => {
        await firstSnapshot({ ...synced, notes: 'newer', fieldHlc: { ...synced.fieldHlc, notes: hlc(4000, 'me') } });
        expect(pushes()).toHaveLength(1);
        expect(written().notes).toBe('newer');
      });

      it('a newer local notes stamp with the same text is pushed once', async () => {
        const stamp = hlc(4000, 'me');
        await firstSnapshot({ ...synced, fieldHlc: { ...synced.fieldHlc, notes: stamp } });
        expect(pushes()).toHaveLength(1);
        expect(written().fieldHlc?.notes).toBe(stamp);
      });
    });
  });
});

describe('#982: an edit the outbox could not record', () => {
  it('is refused rather than kept on screen and erased by the first snapshot after a reload', async () => {
    const synced = day('2026-12-09', [item('A', { hlc: hlc(1000, 'friend'), rev: 1 })]);
    savePlans([synced]);
    fake.setDocData(`trips/${TRIP_ID}`, { schemaVersion: 1 });
    fake.setDocData(`trips/${TRIP_ID}/days/2026-12-09`, { ...synced });
    gate.offline = true;
    const realSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === STORAGE_KEYS.syncOutbox) throw new DOMException('full', 'QuotaExceededError');
      realSet.call(this, k, v);
    });

    const useStore = createReactiveStore({ eventName: 'itinerary:changed', storageKeys: [], storage: itineraryStoragePort, sync: itinerarySyncPort });
    const ref = { current: null as unknown as ReturnType<typeof useStore> };
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(() => ((ref.current = useStore()), null))));
    let committed = false;
    await act(async () => {
      committed = ref.current.commit((cur) => cur.map((d) => ({ ...d, items: [...d.items, item('B', { hlc: hlc(2000, 'me'), rev: 1 })] })));
    });
    act(() => root.unmount());

    // Reload: fresh modules, so nothing held in memory survives.
    vi.resetModules();
    const remote = await import('@/lib/itinerary-remote');
    const storage = await import('@/lib/itinerary-storage');
    const unsub = remote.subscribeRemote();
    await flush();
    fake.emitServerSnapshot();
    await flush();

    // What commit reported is what the device still holds once the server has spoken.
    const ids = storage.loadPlans().find((d) => d.date === '2026-12-09')!.items.map((i) => i.id);
    expect(ids.includes('B')).toBe(committed);
    expect(committed).toBe(false);
    unsub();
  });
});
