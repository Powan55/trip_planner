// @vitest-environment jsdom
// Files made by v7.10.3. Every later version must open them, so they are never edited.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const read = (name: string) =>
  readFileSync(join(__dirname, '__fixtures__', `${name}-v7.10.3.json`), 'utf8').replace(/\r\n/g, '\n');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
});

it.each([
  ['trip-backup', 'c2950d6ae71cd4b2d58c9e72b7df5dfa067813ee214bd32e2fcd18e8a8a42f64'],
  ['storage-built-in', '7ef434a462d53e6ae7f3731baee1c3142ac2d24780937d972488c6624a7ed0fe'],
  ['storage-custom', 'a9dd8a5b8a034ff66309dbe80933611312b6de635c63f147bf4f840869c27cb3'],
  ['meta-info', '0514bebf6c6232ef3af5370d5985ce9ef79e5832131ef8cd2fc358e0bb432c25'],
])('%s is unchanged', (name, hash) => {
  expect(createHash('sha256').update(read(name)).digest('hex')).toBe(hash);
});

type Row = { id: string; checked?: boolean };
type Money = Row & { leg: string; amount: number };
type Day = { date: string; items: Row[] };

const planIds = (days: Day[]) => days.flatMap((d) => d.items.map((i) => `${d.date} ${i.id}`));
const money = (rows: Money[]) => rows.map((e) => `${e.id} ${e.leg} ${e.amount}`);
const ids = (rows: Row[]) => rows.map((r) => r.id);
const ticks = (rows: Row[]) => ids(rows.filter((r) => r.checked));

async function loaded() {
  const { loadPlans } = await import('@/lib/itinerary-storage');
  const { loadBudget, loadExpenses } = await import('@/core/budget/storage');
  const { loadPacking } = await import('@/core/packing/storage');
  const { loadDocs } = await import('@/core/docs/storage');
  const { loadJournal } = await import('@/core/journal/storage');
  return {
    plans: loadPlans(),
    budget: loadBudget(),
    expenses: loadExpenses(),
    packing: loadPacking(),
    docs: loadDocs(),
    journal: loadJournal(),
  };
}

function openStorage(name: string) {
  const dump = JSON.parse(read(name)) as Record<'localStorage' | 'sessionStorage', Record<string, string>>;
  for (const [key, value] of Object.entries(dump.localStorage)) localStorage.setItem(key, value);
  for (const [key, value] of Object.entries(dump.sessionStorage)) sessionStorage.setItem(key, value);
  return (key: string) => JSON.parse(dump.localStorage[key]);
}

describe('today’s code opens', () => {
  it('the built-in trip’s storage', async () => {
    const raw = openStorage('storage-built-in');
    const now = await loaded();

    expect(planIds(now.plans)).toEqual(planIds(raw('nepal_japan_itinerary').payload));
    expect(planIds(now.plans)).toHaveLength(5);
    expect(money(now.expenses)).toEqual(money(raw('nepal_japan_expenses')));
    expect(now.expenses[1]).toMatchObject({ paidBy: 'Wren', split: ['Wren', 'Tobin', 'Isla'] });
    expect(now.budget).toMatchObject(raw('nepal_japan_budget'));
    expect(ids(now.packing)).toEqual(ids(raw('nepal_japan_packing')));
    expect(ticks(now.packing)).toEqual(['universal-toiletries', 'nepal-down-jacket', 'japan-ic-card']);
    expect(ids(now.docs)).toEqual(ids(raw('nepal_japan_docs_checklist')));
    expect(ticks(now.docs)).toEqual(['passport-validity', 'travel-insurance']);
    expect(now.journal).toEqual(raw('nepal_japan_journal'));
  });

  it('a custom trip’s storage', async () => {
    const raw = openStorage('storage-custom');
    const now = await loaded();
    const trip = 'trip:sample-quiet-coast-week';
    const [entry] = raw('tripPlannerKnownTrips');

    const { getKnownTrip, sanitizeTripConfig } = await import('@/core/trips/registry');
    expect(getKnownTrip('sample-quiet-coast-week')).toEqual(entry);
    expect(sanitizeTripConfig(sanitizeTripConfig(entry.config))).toEqual(entry.config);
    expect(planIds(now.plans)).toEqual(planIds(raw(`${trip}:itinerary`).payload));
    expect(planIds(now.plans)).toHaveLength(2);
    expect(money(now.expenses)).toEqual(money(raw(`${trip}:expenses`)));
    expect(now.expenses).toHaveLength(2);
    expect(ids(now.packing)).toEqual(ids(raw(`${trip}:packing`)));
    expect(ticks(now.packing)).toEqual(['universal-power-adapter', 'universal-first-aid']);
  });

  it('a synced trip record', async () => {
    const info = JSON.parse(read('meta-info'));
    const { applyRemoteTripMeta, getKnownTrip, sanitizeTripConfig } = await import('@/core/trips/registry');
    expect(sanitizeTripConfig(sanitizeTripConfig(info.config))).toEqual(info.config);
    expect(applyRemoteTripMeta('sample-quiet-coast-week', info)).toBe(true);
    expect(getKnownTrip('sample-quiet-coast-week')).toMatchObject(info);
  });

  it('a backup file', async () => {
    const { tripId, domains } = JSON.parse(read('trip-backup'));
    localStorage.setItem('tripPlannerActiveTrip', tripId);
    const { importTripBackup } = await import('@/lib/trip-backup');
    const { makeInMemoryBlobStore } = await import('@/core/photos/blob-store');

    const result = await importTripBackup(new Blob([read('trip-backup')]), makeInMemoryBlobStore());
    expect(result).toMatchObject({ ok: true, refused: [], dropped: [] });
    const now = await loaded();
    expect(planIds(now.plans)).toEqual(planIds(domains.itinerary.payload));
    expect(planIds(now.plans)).toHaveLength(4);
    expect(money(now.expenses)).toEqual(money(domains.expenses));
    expect(ticks(now.packing)).toEqual(['pk-1']);
    expect(ticks(now.docs)).toEqual(['passport']);
    expect(now.journal).toEqual(domains.journal);
  });
});
