// @vitest-environment jsdom
// Moving plans along with the dates of a trip, against the real store.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { ItineraryStore } from '@/hooks/use-itinerary';
import type { DayPlan, ItineraryItem } from '@/lib/trip-data';
import { firebaseConfigMock } from './firebase-config-mock';

const state = vi.hoisted(() => ({ sync: false, pushes: [] as DayPlan[][] }));
vi.mock('@/lib/firebase-config', (io) => firebaseConfigMock(io, () => state.sync, 'nepal-japan-2026'));
vi.mock('@/lib/itinerary-ports', async (original) => ({
  ...(await original<typeof import('@/lib/itinerary-ports')>()),
  itinerarySyncPort: {
    push: async (_prev: DayPlan[], next: DayPlan[]) => void state.pushes.push(next),
    subscribe: () => () => {},
    isConfigured: () => state.sync,
  },
}));

import { useItinerary } from '@/hooks/use-itinerary';
import { mergeDay } from '@/core/sync/merge-day';
import { loadPlans, savePlans } from '@/lib/itinerary-storage';
import { addDays } from '@/lib/booking';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const plan = (id: string, more: Partial<ItineraryItem> = {}): ItineraryItem => ({
  id,
  title: id.toUpperCase(),
  category: 'sightseeing',
  createdBy: 'Rina',
  updatedBy: 'Sam',
  updatedAt: '2027-01-01T00:00:00.000Z',
  rev: 3,
  hlc: `0000000000001:0000:${id}`,
  ...more,
});
const STAY = { kind: 'stay', ref: 'ABC', arriveDay: 1 } as const;
const DAYS: Record<string, ItineraryItem[]> = {
  '2027-03-26': [plan('a'), plan('b'), plan('c')],
  '2027-03-27': [plan('d', { category: 'hotel', endDate: '2027-03-29', booking: STAY })],
  '2027-03-28': [plan('e')],
};
const seed = (): DayPlan[] => Object.entries(DAYS).map(([date, items]) => ({ date, city: 'X', country: 'main', items }));

let store: ItineraryStore;
let root: Root;
const shownDays = () =>
  Object.fromEntries(
    store.plans.filter((d) => d.items.length > 0).map((d) => [d.date, d.items.map((i) => i.title)]).sort(),
  );
/** Move every live plan by `days`. */
async function shift(days: number): Promise<boolean> {
  const moves = store.plans.flatMap((d) =>
    d.items.map((i) => ({ itemId: i.id, fromDate: d.date, toDate: addDays(d.date, days) })),
  );
  let ok = false;
  await act(async () => void (ok = store.moveItemsTo(moves)));
  return ok;
}
const live = () => store.plans.flatMap((d) => d.items);

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('tripPlannerUserName', 'Alex');
  localStorage.setItem('tripPlannerToken', 'Alex');
  savePlans(seed());
  state.pushes = [];
  root = createRoot(document.createElement('div'));
  const Probe = () => {
    store = useItinerary();
    return null;
  };
  await act(async () => root.render(createElement(Probe)));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
});

describe.each([['sync on', true], ['sync off', false]])('%s', (_label, sync) => {
  beforeEach(() => void (state.sync = sync));

  it.each([
    [1, ['2027-03-27', '2027-03-28', '2027-03-29'], '2027-03-30'],
    [7, ['2027-04-02', '2027-04-03', '2027-04-04'], '2027-04-05'],
    [-1, ['2027-03-25', '2027-03-26', '2027-03-27'], '2027-03-28'],
  ])('moves every plan by %i days, in one commit', async (days, [one, two, three], lastNight) => {
    expect(await shift(days)).toBe(true);
    expect(shownDays()).toEqual({ [one]: ['A', 'B', 'C'], [two]: ['D'], [three]: ['E'] });
    expect(live().find((i) => i.title === 'D')).toMatchObject({ endDate: lastNight, booking: STAY });
    expect(state.pushes).toHaveLength(1);
  });

  it('records nobody as the editor', async () => {
    await shift(1);
    for (const item of loadPlans().flatMap((d) => d.items)) {
      expect(item).toMatchObject({ createdBy: 'Rina', updatedBy: 'Sam', updatedAt: '2027-01-01T00:00:00.000Z' });
    }
  });

  it('there and back gives the same plans', async () => {
    const content = () => live().map(({ id: _id, rev: _rev, hlc: _hlc, ...rest }) => rest);
    const before = content();
    await shift(-7);
    await shift(7);
    expect(shownDays()).toEqual({ '2027-03-26': ['A', 'B', 'C'], '2027-03-27': ['D'], '2027-03-28': ['E'] });
    expect(content()).toEqual(before);
  });

  it('changes nothing when the write is refused', async () => {
    const before = JSON.stringify(loadPlans());
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(await shift(1)).toBe(false);
    vi.restoreAllMocks();
    expect(JSON.stringify(loadPlans())).toBe(before);
    expect(state.pushes).toHaveLength(0);
  });

  it('does not write when there is nothing to move, and keeps a last night it cannot read', async () => {
    expect(store.moveItemsTo([])).toBe(true);
    expect(state.pushes).toHaveLength(0);
    savePlans([{ date: '2027-03-26', city: 'X', country: 'main', items: [plan('a', { endDate: 'soon' })] }]);
    await act(async () => void window.dispatchEvent(new CustomEvent('itinerary:changed')));
    await shift(1);
    expect(live()).toMatchObject([{ title: 'A', endDate: 'soon' }]);
  });
});

it('sync on: the old copies are deleted for everyone and the order survives a merge', async () => {
  state.sync = true;
  await shift(1);
  const day = loadPlans().find((d) => d.date === '2027-03-27')!;
  const merged = mergeDay(day, { ...day, items: [...day.items].reverse() });
  expect(merged.items.filter((i) => !i.deleted).map((i) => i.title)).toEqual(['A', 'B', 'C']);
  const stamps = day.items.filter((i) => !i.deleted).map((i) => i.hlc!);
  expect([...new Set(stamps)].sort()).toEqual(stamps); // each later than the one before
  expect(merged.items.filter((i) => i.deleted).map((i) => i.id)).toEqual(['d']);
  expect(live().some((i) => 'abcde'.includes(i.id))).toBe(false);
});
