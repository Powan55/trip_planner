// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { HARBOUR_LOOP, tripStorage } from './__fixtures__/harbour-loop';

it('Harbour Loop loads through storage as the open trip', async () => {
  for (const [key, value] of Object.entries(tripStorage(HARBOUR_LOOP))) localStorage.setItem(key, value);
  const { meta, plans, expenses } = HARBOUR_LOOP;

  const { buildDayShells, getActiveTrip } = await import('@/core/trips');
  const trip = getActiveTrip();
  expect(trip.label).toBe('Harbour Loop');
  expect(trip.legs.map((l) => [l.id, l.currency])).toEqual([['main', 'EUR'], ['l1a2b3c4', 'JPY']]);
  expect(buildDayShells(trip)).toEqual(plans.map((day) => ({ ...day, items: [] })));

  const { getKnownTrip } = await import('@/core/trips/registry');
  expect(getKnownTrip(meta.id)).toEqual(meta);

  const { loadPlans } = await import('@/lib/itinerary-storage');
  expect(loadPlans()).toEqual(plans);
  expect(plans.flatMap((day) => day.items)).toHaveLength(3);

  const { loadExpenses } = await import('@/core/budget/storage');
  expect(loadExpenses()).toEqual(expenses);
});
