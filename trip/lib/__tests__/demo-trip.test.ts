// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ItineraryItem } from '@/lib/trip-data';
import { haversineKm, type LatLng } from '@/lib/day-anchor';
import { ALL_CATEGORIES } from '@/lib/itinerary-category';

const text = readFileSync(join(process.cwd(), 'public/demo-trip.json'), 'utf8');
const file = JSON.parse(text);
const { domains, trip, log } = file;
const days: { date: string; city: string; items: ItineraryItem[] }[] = domains.itinerary.payload;
const items = days.flatMap((d) => d.items);
const people = ['Jonas', 'Maya', 'Wen'];

const unique = <T,>(list: T[]) => [...new Set(list)].sort();
const strings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];

/** The app as it is after a page load with the demo trip open and nothing else stored. */
async function openApp() {
  localStorage.clear();
  const { setActiveTripId, setKnownTripsRaw, STORAGE_KEYS } = await import('@/core/storage/gateway');
  setKnownTripsRaw(JSON.stringify([{ id: file.tripId, joinedAt: 0, ...trip }]));
  setActiveTripId(file.tripId);
  localStorage.setItem(STORAGE_KEYS.userName, 'Maya');
  localStorage.setItem(STORAGE_KEYS.token, 'Maya');
  const { importTripBackup } = await import('@/lib/trip-backup');
  return {
    restore: await importTripBackup(new Blob([text])),
    ...(await import('@/core/budget/expenses')),
    ...(await import('@/core/budget/model')),
    ...(await import('@/core/budget/settlement')),
    ...(await import('@/core/budget/storage')),
    ...(await import('@/core/dates')),
    ...(await import('@/core/docs/storage')),
    ...(await import('@/core/journal/storage')),
    ...(await import('@/core/packing/storage')),
    ...(await import('@/core/trips/registry')),
    ...(await import('@/lib/itinerary-map')),
    ...(await import('@/lib/itinerary-storage')),
    ...(await import('@/lib/token-auth')),
    ...(await import('@/lib/tonights-stay')),
  };
}

let app: Awaited<ReturnType<typeof openApp>>;
beforeAll(async () => {
  app = await openApp();
});

describe('the demo trip is read back exactly as written', () => {
  it('every domain, through the restore and then its own store', () => {
    const readers: Record<string, () => unknown> = {
      itinerary: app.loadPlans,
      expenses: app.loadExpenses,
      budget: app.loadBudget,
      journal: app.loadJournal,
      docsChecklist: app.loadDocs,
      packing: app.loadPacking,
    };
    expect(app.restore).toEqual({
      ok: true,
      restored: expect.arrayContaining(Object.keys(readers)),
      photosSkipped: 0,
      refused: [],
      dropped: [],
    });
    expect(Object.keys(domains).sort()).toEqual(Object.keys(readers).sort());
    for (const [name, read] of Object.entries(readers)) {
      expect(read(), name).toEqual(name === 'itinerary' ? days : domains[name]);
    }
  });

  it('the trip and its three past trips', () => {
    expect(app.getKnownTrip('demo')).toEqual({ id: 'demo', joinedAt: 0, ...trip });
    for (const past of log) expect(app.sanitizeTripConfig(past.config), past.name).toEqual(past.config);
  });

  // The reader keeps a field it does not know, so the test above cannot tell a wrong value here.
  it('colours and the month of the undated trip have a known form', () => {
    const colours = ['vermilion', 'blue', 'green', 'ochre', 'magenta', 'teal', 'violet'];
    const configs = [trip, ...log].map((t) => t.config);
    expect(configs.map((c) => c.colour).filter((c) => !colours.includes(c))).toEqual([]);
    expect(configs.map((c) => c.when ?? `${c.start} ${c.end}`)).toEqual([
      '2001-01-01 2001-01-06',
      '2025-10-09 2025-10-17',
      '2025-02-18 2025-03-08',
      '2023-11',
    ]);
  });
});

describe('the plan', () => {
  it('has 33 items on six days, in all ten categories', () => {
    expect(days.map((d) => d.items.length)).toEqual([5, 6, 5, 6, 6, 5]);
    expect(days.map((d) => d.date)).toEqual(app.TRIP_DATES);
    expect(days.map((d) => d.city)).toEqual(app.TRIP_DATES.map(app.getCityForDate));
    expect(unique(items.map((i) => i.category))).toEqual([...ALL_CATEGORIES].sort());
    expect(new Set(items.map((i) => i.id)).size).toBe(33);
  });

  it('pins every item near one of the stops or the airport', () => {
    const rows = app.buildItineraryPlacements(app.loadPlans());
    expect(rows.filter((r) => r.placement.kind === 'exact' && r.placement.via === 'pin')).toHaveLength(33);
    const airport = { lat: 41.2481, lng: -8.6814 };
    const stops: LatLng[] = trip.config.stops;
    const far = items.filter((i) => {
      const at = { lat: i.lat!, lng: i.lng! };
      return haversineKm(airport, at) > 3 && stops.every((s) => haversineKm(s, at) > 8);
    });
    expect(far.map((i) => i.title)).toEqual([]);
  });

  it('never overlaps, and each train arrives when its item ends', () => {
    for (const { items: list } of days) {
      list.slice(1).forEach((next, n) => {
        const end = list[n].startMinutes! + list[n].durationMinutes!;
        expect(next.startMinutes, next.title).toBeGreaterThanOrEqual(end);
      });
    }
    const trains = items.filter((i) => i.booking?.kind === 'train');
    expect(trains.map((i) => i.booking!.number)).toEqual(['EX 1', 'EX 2']);
    for (const t of trains) expect(t.booking!.arriveMinutes).toBe(t.startMinutes! + t.durationMinutes!);
  });

  it('names the right stay for each night', () => {
    const on = (date: string) => days.find((d) => d.date === date)?.items ?? [];
    const nights = app.TRIP_DATES.map((d) => app.selectTonightsStay(on, app.TRIP_DATES, d));
    expect(nights.map((s) => s && app.stayName(s))).toEqual([
      ...Array(3).fill('Casa do Exemplo'),
      ...Array(2).fill('Pensão Imaginária'),
      null,
    ]);
  });

  it('is done up to day 3, by all three people, and open from day 4', () => {
    const before = days.slice(0, 3).flatMap((d) => d.items);
    expect(before.every((i) => i.done === true && !!i.doneAt)).toBe(true);
    expect(unique(before.map((i) => i.doneBy))).toEqual(people);
    expect(days.slice(3).flatMap((d) => d.items).filter((i) => 'done' in i || 'doneBy' in i || 'doneAt' in i)).toEqual([]);
  });
});

describe('the money', () => {
  it('adds up per category and in total', () => {
    const expenses = app.loadExpenses();
    const rollup = app.rollUp(app.loadBudget(), app.expensesToSpent(expenses));
    expect(expenses).toHaveLength(12);
    expect(rollup.home).toBe('EUR');
    expect(rollup.missingRates).toBeUndefined();
    expect(rollup.totalBudgetHome).toBe(1560);
    expect(rollup.totalSpentHome).toBeCloseTo(833.1, 6);
    const lines = rollup.legs[0].categories.map((c) => [c.category, c.budgetLocal, Number(c.spentLocal.toFixed(2))]);
    expect(lines.sort()).toEqual([
      ['cultural', 150, 88.5],
      ['food', 330, 115.5],
      ['hotel', 610, 360],
      ['nature', 80, 75],
      ['nightlife', 80, 36],
      ['shopping', 75, 18],
      ['sightseeing', 45, 0],
      ['transportation', 190, 140.1],
    ]);
  });

  it('settles between the three', () => {
    const expenses = app.loadExpenses();
    const [only, ...rest] = app.settle(expenses, app.rosterForActiveTrip(expenses));
    expect(rest).toEqual([]);
    expect(only.currency).toBe('EUR');
    expect(only.balances).toEqual({
      Maya: expect.closeTo(145.3, 6),
      Jonas: expect.closeTo(-63.2, 6),
      Wen: expect.closeTo(-82.1, 6),
    });
    expect(only.transfers).toEqual([
      { from: 'Wen', to: 'Maya', amount: expect.closeTo(82.1, 6) },
      { from: 'Jonas', to: 'Maya', amount: expect.closeTo(63.2, 6) },
    ]);
  });
});

describe('the lists', () => {
  it('packing, documents, journal and past trips are complete', () => {
    const ticked = (list: { checked: boolean }[]) => [list.length, list.filter((i) => i.checked).length];
    expect(ticked(domains.packing)).toEqual([10, 8]);
    expect(ticked(domains.docsChecklist)).toEqual([5, 4]);
    expect(domains.journal.map((j: { date: string; mood: string }) => [j.date, j.mood])).toEqual([
      ['2001-01-02', 'good'],
      ['2001-01-03', 'great'],
    ]);
    expect(log.map((t: { name: string }) => t.name)).toEqual(['Two medinas', 'Hanoi to Saigon', 'Over the Andes']);
    const stops: { city: string; countryCode: string }[] = log.flatMap((t: typeof trip) => t.config.stops);
    expect(stops.map((s) => s.city)).toEqual(log.flatMap((t: typeof trip) => t.config.destinations));
    expect(stops).toHaveLength(8);
    expect(unique(stops.map((s) => s.countryCode))).toEqual(['AR', 'CL', 'MA', 'VN']);
  });
});

describe('dates', () => {
  it('are days 1 to 6 of January 2001 in the trip, and real ones in the past trips', () => {
    const moving = JSON.stringify({ ...file, log: undefined });
    expect(moving.replace(/2001-01-0[1-6]/g, '')).not.toMatch(/\d{4}-\d{1,2}/);
    expect(JSON.stringify(log)).not.toContain('2001');
  });

  // Day 4 begins at 23:00 UTC in summer. A later stamp would be in the future for an early visitor.
  it('no time stamp is later than the evening of day 3', () => {
    const stamps = strings(file).filter((s) => /T\d\d:/.test(s));
    expect(stamps.length).toBeGreaterThan(30);
    expect(stamps.filter((s) => !(s < '2001-01-03T23:00:00.000Z'))).toEqual([]);
  });
});

describe('fit for a public page', () => {
  it('has only the fields it needs', () => {
    expect(Object.keys(file).sort()).toEqual(['domains', 'exportedAt', 'format', 'log', 'photos', 'trip', 'tripId', 'version']);
    for (const past of log) expect(Object.keys(past).sort()).toEqual(['config', 'name', 'note']);
    expect(file.photos).toEqual({ meta: [], blobs: {} });
    expect(unique(items.flatMap((i) => Object.keys(i)))).toEqual(
      ['booking', 'category', 'done', 'doneAt', 'doneBy', 'durationMinutes', 'endDate', 'id', 'lat', 'lng', 'location', 'notes', 'startMinutes', 'title'],
    );
    expect(text).not.toMatch(/"(ref|remoteId|history|ice|createdBy|updatedBy|hlc|rev)":/);
  });

  it('splits every expense between the three travellers only', () => {
    const rows: { paidBy: string; split: string[] }[] = domains.expenses;
    expect(unique(rows.flatMap((e) => [e.paidBy, ...e.split]))).toEqual(people);
  });

  it('has no address, contact or link', () => {
    const contact = [
      /:\/\/|www\.|\b[\w-]+\.(com|net|org|io|pt|eu)\b/i,
      /@/,
      /\d[\d ()-]{7,}\d/,
      /\b(rua|avenida|travessa|largo|calçada)\b/i,
      /\b(praça|street|road|avenue|square)\b[^.]*\d|\d+\s+(\S+\s+){1,3}(street|road|avenue|square)\b/i,
      /\b\d{4}-\d{3}\b/,
    ];
    const prose = strings(file).filter((s) => !/^\d{4}-\d{2}(-\d{2}(T[\d:.]+Z)?)?$/.test(s));
    expect(prose.length).toBeGreaterThan(200);
    expect(prose.filter((s) => contact.some((re) => re.test(s)))).toEqual([]);
  });

  it('fits any season and promises no price', () => {
    expect(text).not.toMatch(/sunset|summer|christmas|current price/i);
  });
});
