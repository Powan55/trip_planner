// @vitest-environment jsdom
// A booking through the real store, backup file and assistant, on a custom trip.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Booking, DayPlan, ItineraryItem } from '@/lib/trip-data';
import type { ItineraryStore } from '@/hooks/use-itinerary';
import type { Op } from '@/lib/concierge-ops';
import { firebaseConfigMock } from './firebase-config-mock';
import { HARBOUR_LOOP, tripStorage } from './__fixtures__/harbour-loop';

const gate = vi.hoisted(() => ({ on: true }));
vi.mock('@/lib/firebase-config', (io) => firebaseConfigMock(io, () => gate.on, 'sample-harbour-loop-trip'));
vi.mock('@/lib/itinerary-ports', async (orig) => ({
  ...(await orig<typeof import('@/lib/itinerary-ports')>()),
  itinerarySyncPort: { push: async () => {}, subscribe: () => () => {}, isConfigured: () => gate.on },
}));
vi.mock('@/lib/token-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/token-auth')>()),
  getActiveTraveler: () => ({ name: 'Alex', token: 'Alex', accent: '#000' }),
}));
vi.mock('@/lib/concierge-config', () => ({ CONCIERGE_URL: 'https://concierge.test', isConciergeConfigured: () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = '2027-03-15';
const OTHER = '2027-03-17';
const BOOKING = {
  kind: 'flight',
  provider: 'Kestrel Air',
  ref: 'QX7PLM',
  from: { name: 'Port Alder', tz: 'America/New_York', gate: 'B2' },
  to: { name: 'Merrow Bay', tz: 'Pacific/Chatham' },
  arriveDay: 2,
  arriveMinutes: 765,
  group: 'outbound',
  meal: 'none',
} as Booking;
const ITEM: ItineraryItem = { id: 'bk', title: 'Fly out', category: 'transportation', time: '21:00', startMinutes: 1260, booking: BOOKING };
const PLANS: DayPlan[] = HARBOUR_LOOP.plans.map((d) => (d.date === DAY ? { ...d, items: [ITEM] } : d));

// Loaded after the trip is stored, because the trip is read when these modules load.
async function modules() {
  return {
    react: await import('react'),
    dom: await import('react-dom/client'),
    act: (await import('react-dom/test-utils')).act,
    useItinerary: (await import('@/hooks/use-itinerary')).useItinerary,
    freshCopyOf: (await import('@/hooks/use-itinerary')).freshCopyOf,
    useConciergeChat: (await import('@/hooks/use-concierge-chat')).useConciergeChat,
    ...(await import('@/lib/concierge-ops')),
    ...(await import('@/lib/itinerary-storage')),
    ...(await import('@/lib/trip-backup')),
    ...(await import('@/core/photos/blob-store')),
    ...(await import('@/core/sync/conflict-store')),
    ...(await import('@/core/sync/merge-day')),
    ...(await import('@/core/sync/stamp')),
  };
}
let m: Awaited<ReturnType<typeof modules>>;

const seed = () => {
  localStorage.clear();
  for (const [key, value] of Object.entries(tripStorage({ ...HARBOUR_LOOP, plans: PLANS }))) localStorage.setItem(key, value);
};
beforeAll(async () => {
  seed();
  m = await modules();
}, 30_000);
beforeEach(() => {
  seed();
  gate.on = true;
});

async function withStore(run: (store: () => ItineraryStore, step: (fn: () => unknown) => Promise<void>) => Promise<void>) {
  let store!: ItineraryStore;
  const root = m.dom.createRoot(document.createElement('div'));
  const Probe = () => {
    store = m.useItinerary();
    return null;
  };
  await m.act(async () => root.render(m.react.createElement(Probe)));
  await run(
    () => store,
    (fn) =>
      m.act(async () => {
        await fn();
      }),
  );
  m.act(() => root.unmount());
}
/** The live items of a day as a reload would read them. */
const stored = (date: string) => m.loadPlans().find((d) => d.date === date)!.items.filter((i) => i.deleted !== true);

describe('a booking stays on its item under sync', () => {
  it('when it is moved, one at a time or in bulk', async () => {
    await withStore(async (store, step) => {
      let id: string | undefined;
      await step(() => (id = store().moveItem('bk', DAY, OTHER)));
      expect(stored(DAY)).toEqual([]);
      expect(id).not.toBe('bk');
      expect(stored(OTHER)).toMatchObject([{ id, booking: BOOKING }]);
      await step(() => store().moveItems([{ itemId: id!, fromDate: OTHER }], DAY));
      expect(stored(DAY).map((i) => i.booking)).toEqual([BOOKING]);
    });
  });

  it('when its day is copied or it is duplicated', async () => {
    await withStore(async (store, step) => {
      await step(() => store().copyDay(DAY, OTHER));
      await step(() => store().addItem(OTHER, m.freshCopyOf(ITEM)));
      expect(stored(OTHER).map((i) => i.booking)).toEqual([BOOKING, BOOKING]);
    });
  });

  it('when it is deleted and brought back', async () => {
    await withStore(async (store, step) => {
      await step(() => store().removeItem(DAY, 'bk'));
      expect(stored(DAY)).toEqual([]);
      await step(() => store().restoreItem(DAY, ITEM));
      expect(stored(DAY).map((i) => i.booking)).toEqual([BOOKING]);
    });
  });

  it('when the trip is restored from a backup file', async () => {
    const file = await m.exportTripBackup(m.makeInMemoryBlobStore());
    await withStore(async (store, step) => {
      await step(() => store().clearAll());
      expect(stored(DAY)).toEqual([]);
      await step(async () => {
        const res = await m.importTripBackup(file, m.makeInMemoryBlobStore(), store().restorePlans);
        expect(res.ok).toBe(true);
      });
      expect(stored(DAY).map((i) => i.booking)).toEqual([BOOKING]);
      expect(stored(DAY)[0].id).not.toBe('bk');
    });
  });

  it('when "Put mine back" returns the booking another person replaced', async () => {
    const edit = (item: ItineraryItem, booking: Booking, pt: number, who: string) => {
      const next = m.stampSyncUpdated({ ...item, booking }, pt, who);
      return PLANS.map((d) => (d.date === DAY ? { ...d, items: [{ ...next, fieldHlc: m.stampFieldHlc(item, next) }] } : d));
    };
    const base = m.stampSyncCreated({ ...ITEM, booking: { kind: 'flight' } }, 100, 'Alex');
    const mine = edit(base, BOOKING, 200, 'Alex');
    const merged = m.mergeDays(mine, edit(base, { kind: 'train' }, 300, 'Sam'));
    m.recordConflicts(mine, merged, 'Alex');
    m.savePlans(merged);
    expect(stored(DAY)[0].booking).toEqual({ kind: 'train' });
    await withStore(async (store, step) => {
      await step(() => store().restoreConflict('bk'));
      expect(stored(DAY)[0].booking).toEqual(BOOKING);
      expect(m.listConflicts()).toEqual([]);
    });
  });
});

it('a backup file brings every booking back exactly', async () => {
  gate.on = false;
  const before = m.loadPlans();
  expect(before).toEqual(PLANS);
  const file = await m.exportTripBackup(m.makeInMemoryBlobStore());
  m.savePlans([]);
  expect(await m.importTripBackup(file, m.makeInMemoryBlobStore())).toMatchObject({ ok: true, dropped: [], refused: [] });
  expect(m.loadPlans()).toEqual(before);
});

describe('the assistant', () => {
  it('keeps a booking through a time edit, a title edit, an undo and a move, and cannot write one', async () => {
    await withStore(async (store, step) => {
      const apply = async (op: object) => {
        let undo!: () => void;
        await step(() => (undo = m.applyOp(op as Op, store(), store().plans).undo));
        return undo;
      };
      await apply({ type: 'updateItem', itemId: 'bk', startMinutes: 1200, booking: { kind: 'bus', ref: 'MADE-UP' } });
      expect(stored(DAY)).toMatchObject([{ startMinutes: 1200, booking: BOOKING }]);
      const undo = await apply({ type: 'updateItem', itemId: 'bk', title: 'Fly to the isles' });
      expect(stored(DAY)).toMatchObject([{ title: 'Fly to the isles', booking: BOOKING }]);
      await step(undo);
      expect(stored(DAY)).toMatchObject([{ title: 'Fly out', booking: BOOKING }]);
      const back = await apply({ type: 'moveItem', itemId: 'bk', toDate: OTHER });
      expect(stored(OTHER).map((i) => i.booking)).toEqual([BOOKING]);
      await step(back);
      expect(stored(DAY).map((i) => i.booking)).toEqual([BOOKING]);
      const restore = await apply({ type: 'removeItem', itemId: stored(DAY)[0].id });
      await step(restore);
      expect(stored(DAY).map((i) => i.booking)).toEqual([BOOKING]);
    });
  });

  it('is sent the item but nothing of its booking', async () => {
    const fetchStub = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({ reply: 'ok', ops: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    let chat!: ReturnType<typeof m.useConciergeChat>;
    const root = m.dom.createRoot(document.createElement('div'));
    const Probe = () => {
      chat = m.useConciergeChat(fetchStub as unknown as typeof fetch);
      return null;
    };
    await m.act(async () => root.render(m.react.createElement(Probe)));
    await m.act(async () => {
      await chat.send('what is next?');
    });
    m.act(() => root.unmount());
    const sent = String(fetchStub.mock.calls[0][1]!.body);
    expect(sent).toContain('Fly out');
    for (const secret of ['QX7PLM', 'Kestrel', 'outbound']) expect(sent).not.toContain(secret);
  });
});
