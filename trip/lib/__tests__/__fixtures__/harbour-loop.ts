import type { Expense } from '@/core/budget/expenses';
import type { TripMeta } from '@/core/trips/registry';
import type { DayPlan, ItineraryItem } from '@/lib/trip-data';

export interface SeededTrip {
  meta: TripMeta;
  plans: DayPlan[];
  expenses: Expense[];
}

const stops = [
  { date: '2027-03-08', city: 'Port Alder', legId: 'main', tz: 'America/New_York' },
  { date: '2027-03-16', city: 'Merrow Bay', legId: 'l1a2b3c4', tz: 'Pacific/Chatham' },
  { date: '2027-03-18', city: 'Port Alder', legId: 'main', tz: 'America/New_York' },
];

const items: Record<string, ItineraryItem[]> = {
  '2027-03-13': [
    { id: 'hl-1', title: 'Night harbour cruise', category: 'nightlife', time: '23:00', startMinutes: 1380, duration: '3h', durationMinutes: 180 },
  ],
  '2027-03-16': [
    { id: 'hl-2', title: 'Tide pool walk', category: 'sightseeing', time: '09:30', startMinutes: 570, duration: '2h', durationMinutes: 120 },
  ],
  '2027-03-18': [
    { id: 'hl-3', title: 'Lighthouse breakfast', category: 'food', time: '08:00', startMinutes: 480, duration: '1h', durationMinutes: 60 },
  ],
};

export const HARBOUR_LOOP: SeededTrip = {
  meta: {
    id: 'sample-harbour-loop-trip',
    name: 'Harbour Loop',
    joinedAt: 1,
    config: {
      start: '2027-03-08',
      end: '2027-03-19',
      destinations: ['Port Alder', 'Merrow Bay'],
      vibe: 'none',
      currency: 'EUR',
      legs: [
        { id: 'main', name: 'Alder Coast', currency: 'EUR' },
        { id: 'l1a2b3c4', name: 'Merrow Isles', currency: 'JPY' },
      ],
      stops,
      updatedAt: 1,
    },
  },
  plans: Array.from({ length: 12 }, (_, i) => {
    const date = `2027-03-${String(8 + i).padStart(2, '0')}`;
    const stop = stops.filter((s) => s.date <= date).at(-1)!;
    return { date, city: stop.city, country: stop.legId, items: items[date] ?? [] };
  }),
  expenses: [
    { id: 'hl-e1', leg: 'main', category: 'food', amount: 24.5, date: '2027-03-09', createdAt: '2027-01-05T09:00:00.000Z' },
    { id: 'hl-e2', leg: 'l1a2b3c4', category: 'transportation', amount: 3200, date: '2027-03-16', createdAt: '2027-01-05T09:05:00.000Z' },
  ],
};

/** The localStorage entries that make this the open trip. */
export function tripStorage({ meta, plans, expenses }: SeededTrip): Record<string, string> {
  return {
    tripPlannerActiveTrip: meta.id,
    tripPlannerKnownTrips: JSON.stringify([meta]),
    [`trip:${meta.id}:itinerary`]: JSON.stringify({ schemaVersion: 5, updatedAt: '2027-01-05T09:00:00.000Z', payload: plans }),
    [`trip:${meta.id}:expenses`]: JSON.stringify(expenses),
  };
}
