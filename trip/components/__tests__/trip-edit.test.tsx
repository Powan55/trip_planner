// @vitest-environment jsdom
// Changing the dates of the open trip on the trips page, with the real store and storage.
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { DayPlan } from '@/lib/trip-data';
import type { TripConfigBlock } from '@/core/trips/registry';
import { firebaseConfigMock } from '@/lib/__tests__/firebase-config-mock';

const ID = '11111111-2222-4333-8444-555566667777';
type Meta = { name: string; config?: TripConfigBlock; updatedAt?: number };
const remote = vi.hoisted(() => ({
  on: true,
  meta: (): Promise<unknown> => Promise.resolve(undefined),
  pushed: [] as [string, unknown][],
  planPushes: 0,
}));
vi.mock('@/lib/firebase-config', (io) => firebaseConfigMock(io, () => remote.on, '11111111-2222-4333-8444-555566667777'));
vi.mock('@/lib/trips-remote', () => ({
  fetchTripMeta: () => remote.meta(),
  pushTripMeta: async (id: string, meta: unknown) => void remote.pushed.push([id, meta]),
  pushTripList: async () => {},
}));
vi.mock('@/lib/itinerary-ports', async (original) => ({
  ...(await original<typeof import('@/lib/itinerary-ports')>()),
  itinerarySyncPort: { push: async () => void remote.planPushes++, subscribe: () => () => {}, isConfigured: () => remote.on },
}));
vi.mock('@/lib/expenses-ports', () => ({ expensesSyncPort: { push: async () => {} } }));
vi.mock('@/lib/budget-ports', () => ({ budgetSyncPort: { push: async () => {} } }));
vi.mock('@/components/itinerary-provider', async () => {
  const { useItinerary } = await import('@/hooks/use-itinerary');
  return { useItineraryContext: useItinerary };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ANDES: TripConfigBlock = {
  start: '2027-05-01',
  end: '2027-05-09',
  destinations: ['Lima', 'La Paz'],
  vibe: 'none',
  currency: 'PEN',
  legs: [
    { id: 'main', name: 'Peru', currency: 'PEN' },
    { id: 'bo', name: 'Bolivia', currency: 'BOB' },
  ],
  stops: [
    { date: '2027-05-01', city: 'Lima', legId: 'main', tz: 'America/Lima' },
    { date: '2027-05-06', city: 'La Paz', legId: 'bo' },
  ],
  updatedAt: 0,
};
const { start: _start, end: _end, ...rest } = ANDES;
const IDEA: TripConfigBlock = { ...rest, stops: ANDES.stops!.map(({ date: _date, ...s }) => s) };
const NO_DAY = '2099-12-31';

const PLANS = {
  '2027-05-01': [{ id: 'a', title: 'Museum', category: 'cultural' }],
  '2027-05-08': [
    { id: 'b', title: 'Hotel Sol', category: 'hotel', endDate: '2027-05-09', booking: { kind: 'stay' } },
    { id: 'c', title: 'Salt flats', category: 'nature' },
  ],
};

let root: Root | undefined;
const real = window.location;
const loc = { assign: vi.fn(), reload: vi.fn(), origin: 'http://localhost', pathname: '/trips/', search: '', href: '' };

/** Fresh modules, as after a page load, with what this browser has stored. */
async function page() {
  vi.resetModules();
  return {
    registry: await import('@/core/trips/registry'),
    gateway: await import('@/core/storage/gateway'),
    dates: await import('@/core/dates'),
    ...(await import('@/lib/itinerary-storage')),
    ...(await import('@/core/share/storage')),
    ...(await import('@/core/budget/storage')),
    ...(await import('@/core/budget/model')),
    ...(await import('@/core/budget/expenses')),
  };
}
let now: Awaited<ReturnType<typeof page>>;

async function open(config: TripConfigBlock | undefined, plans: object = PLANS): Promise<void> {
  const { registry, gateway } = await page();
  registry.joinTrip(ID, 'Andes');
  if (config) registry.setTripConfig(ID, config);
  gateway.setActiveTripId(ID);
  now = await page();
  now.savePlans(Object.entries(plans).map(([date, items]) => ({ date, city: 'Lima', country: 'main', items })) as DayPlan[]);
  const { default: TripsHub } = await import('@/components/trips-hub');
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root!.render(<TripsHub />));
}

const at = <T extends HTMLElement = HTMLInputElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const click = (id: string) => act(async () => at(id).click());
const fill = (id: string, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(at(id), value);
    at(id).dispatchEvent(new Event('input', { bubbles: true }));
  });
async function dates(start: string, end: string) {
  await fill('trips-hub-create-start', start);
  await fill('trips-hub-create-end', end);
}
const save = () =>
  act(async () => {
    at('trip-edit-save').click();
    await new Promise((r) => setTimeout(r, 0));
  });
async function saved(): Promise<TripConfigBlock> {
  await save();
  await act(() => vi.waitFor(() => expect(loc.assign).toHaveBeenCalledWith('/plan/')));
  return config()!;
}
const config = () => now.registry.getKnownTrip(ID)?.config;
const outside = () => at('trip-edit-outside').textContent!.trim();
const problem = () => at('trips-hub-create-date-error')?.textContent;
/** Live plans by day, as stored. */
const plans = () =>
  now
    .loadPlans()
    .flatMap((d) => d.items.filter((i) => !i.deleted).map((i) => `${d.date.slice(5)} ${i.title}`))
    .sort();
const AS_SEEDED = ['05-01 Museum', '05-08 Hotel Sol', '05-08 Salt flats'];

let listening: Mock<typeof window.addEventListener>;
beforeEach(() => {
  listening = vi.spyOn(window, 'addEventListener');
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.clear();
  localStorage.setItem('tripPlannerToken', 'Sam');
  localStorage.setItem('tripPlannerUserName', 'Sam');
  remote.on = true;
  remote.meta = async () => undefined;
  remote.pushed = [];
  remote.planPushes = 0;
  loc.assign.mockClear();
  loc.reload.mockClear();
  Object.defineProperty(window, 'location', { value: loc, configurable: true, writable: true });
}, 30_000);
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  Object.defineProperty(window, 'location', { value: real, configurable: true, writable: true });
  // A real page is gone after a save, and its listeners with it.
  for (const call of listening.mock.calls) window.removeEventListener(...call);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('new dates', { timeout: 30_000 }, () => {
  it('a trip that moves takes its plans, anchors and links along', async () => {
    await open(ANDES);
    const link = { title: 'Salt flats', receivedAt: '2027-02-01T12:00:00Z' };
    now.saveShareInbox([
      { ...link, id: 's1', day: '2027-05-08' },
      { ...link, id: 's2' },
    ]);
    now.gateway.dayAnchorStore.set({ '2027-05-01': 'm1' });
    const nameStamp = now.registry.getKnownTrip(ID)!.updatedAt;

    await click('trips-hub-edit-dates');
    expect(at('trip-edit-move')).toBeNull();
    await dates('2027-05-11', '2027-05-19');
    expect(at('trip-edit-move').checked).toBe(true);
    expect(at('trip-edit-move').labels![0].textContent).toBe('Move the plans too, 10 days later');
    expect(document.getElementById(at('trip-edit-move').getAttribute('aria-describedby')!)!.textContent).toBe(
      '1 of them is a booking. This does not change the booking itself.',
    );
    expect(outside()).toBe('The trip now ends on Wed, May 19.');

    const stored = await saved();
    expect(stored).toEqual({
      ...ANDES,
      start: '2027-05-11',
      end: '2027-05-19',
      stops: [{ ...ANDES.stops![0], date: '2027-05-11' }, { ...ANDES.stops![1], date: '2027-05-16' }],
      updatedAt: stored.updatedAt,
    });
    expect(stored.updatedAt).toBeGreaterThan(0);
    expect(remote.pushed).toEqual([[ID, { name: 'Andes', config: stored, updatedAt: nameStamp }]]);
    expect(now.registry.readTripSyncQueue().meta).toEqual([ID]);
    expect(plans()).toEqual(['05-11 Museum', '05-18 Hotel Sol', '05-18 Salt flats']);
    expect(remote.planPushes).toBe(1);
    expect(now.loadPlans().flatMap((d) => d.items).find((i) => !i.deleted && i.title === 'Hotel Sol')).toMatchObject({
      endDate: '2027-05-19',
      booking: { kind: 'stay' },
    });

    now = await page();
    expect(now.dates.getCityForDate('2027-05-16')).toBe('La Paz');
    expect(now.loadShareInbox().map((s) => [s.id, s.day])).toEqual([['s1', '2027-05-18'], ['s2', undefined]]);
    expect(now.gateway.dayAnchorStore.get({})).toEqual({ '2027-05-11': 'm1' });
  });

  it('a trip that is cut short keeps its plans where they are, and says how many fall outside', async () => {
    await open(ANDES);
    await click('trips-hub-edit-dates');
    await fill('trips-hub-create-end', '2027-05-07');
    expect(at('trip-edit-move')).toBeNull();
    expect(outside()).toBe('2 plans will be outside the dates. They are kept and listed on Plan.');
    expect((await saved()).end).toBe('2027-05-07');
    expect(plans()).toEqual(AS_SEEDED);
    expect(remote.planPushes).toBe(0);
  });

  it('the end follows the start while the trip keeps its length, so one change moves it a week', async () => {
    await open(ANDES);
    await click('trips-hub-edit-dates');
    // What a date field gives while someone types over it.
    for (const typed of ['', '0002-05-08', '0202-05-08']) await fill('trips-hub-create-start', typed);
    expect(at('trips-hub-create-end').value).toBe('2027-05-09');
    await fill('trips-hub-create-start', '2027-05-08');
    expect(at('trips-hub-create-end').value).toBe('2027-05-16');
    expect(at('trip-edit-move').checked).toBe(true);
    expect(outside()).toBe('The trip now ends on Sun, May 16.');
    await fill('trips-hub-create-end', '2027-05-15');
    await fill('trips-hub-create-start', '2027-05-07');
    expect(at('trips-hub-create-end').value).toBe('2027-05-15');
    await fill('trips-hub-create-start', '2027-05-08');
    await fill('trips-hub-create-end', '2027-05-16');
    expect(await saved()).toMatchObject({ start: '2027-05-08', end: '2027-05-16' });
    expect(plans()).toEqual(['05-08 Museum', '05-15 Hotel Sol', '05-15 Salt flats']);
  });

  it('an end set by hand stays, whatever start is passed on the way', async () => {
    await open(ANDES);
    await click('trips-hub-edit-dates');
    await fill('trips-hub-create-end', '2027-05-16');
    for (const start of ['2027-05-02', '2027-05-08', '2027-05-10']) await fill('trips-hub-create-start', start);
    expect(at('trips-hub-create-end').value).toBe('2027-05-16');
    expect(at('trip-edit-move').checked).toBe(false);
  });

  it('the page that saved says nothing about its own change', async () => {
    await open(ANDES);
    const notice = vi.fn();
    window.addEventListener('trips:changed', notice);
    window.dispatchEvent(new CustomEvent('trips:changed'));
    expect(notice).toHaveBeenCalledTimes(1);
    await click('trips-hub-edit-dates');
    await fill('trips-hub-create-end', '2027-05-10');
    await saved();
    window.dispatchEvent(new CustomEvent('trips:changed'));
    expect(notice).toHaveBeenCalledTimes(1);
    window.removeEventListener('trips:changed', notice);
  });

  it('the plans stay by default when the length changes, and a choice made by hand stays', async () => {
    await open(ANDES);
    await click('trips-hub-edit-dates');
    await dates('2027-05-02', '2027-05-09');
    expect(at('trip-edit-move').checked).toBe(false);
    expect(outside()).toBe('1 plan will be outside the dates. It is kept and listed on Plan.');
    await click('trip-edit-move');
    expect(outside()).toBe('');
    await fill('trips-hub-create-end', '2027-05-12');
    expect(at('trip-edit-move').checked).toBe(true);
    await saved();
    expect(plans()).toEqual(['05-02 Museum', '05-09 Hotel Sol', '05-09 Salt flats']);
  });

  it('a plan already outside the dates moves too, and one without a day does not', async () => {
    await open(ANDES, { '2027-04-20': [{ id: 'x', title: 'Early', category: 'free' }], [NO_DAY]: [{ id: 'y', title: 'Late', category: 'free' }] });
    await click('trips-hub-edit-dates');
    await dates('2027-04-20', '2027-04-28');
    expect(at('trip-edit-move').labels![0].textContent).toBe('Move the plans too, 11 days earlier');
    await saved();
    expect(plans()).toEqual(['04-09 Early', '12-31 Late']);
  });

  it('the first dates of a trip put its plans, anchor and links on the first day', async () => {
    await open(IDEA, { [NO_DAY]: PLANS['2027-05-08'].map(({ endDate: _e, ...p }: { endDate?: string }) => p) });
    now.gateway.dayAnchorStore.set({ [NO_DAY]: 'm1' });
    now.saveShareInbox([{ id: 's1', title: 'Salt flats', receivedAt: '2027-02-01T12:00:00Z', day: NO_DAY }]);
    await click('trips-hub-edit-dates');
    await click('trips-hub-create-undated');
    await save();
    expect(problem()).toBe('Choose both dates, or tick No dates yet.');
    expect(document.activeElement).toBe(at('trips-hub-create-start'));
    await dates('2027-05-01', '2027-05-09');
    expect(at('trip-edit-move')).toBeNull();
    expect(outside()).toBe('');
    expect((await saved()).stops!.map((s) => s.date)).toEqual(['2027-05-01', '2027-05-05']);
    expect(plans()).toEqual(['05-01 Hotel Sol', '05-01 Salt flats']);
    now = await page();
    expect(now.loadShareInbox()[0].day).toBe('2027-05-01');
    expect(now.gateway.dayAnchorStore.get({})).toEqual({ '2027-05-01': 'm1' });
  });

  it('a trip that loses its dates keeps its plans on their days', async () => {
    await open(ANDES);
    await click('trips-hub-edit-dates');
    await click('trips-hub-create-undated');
    expect(outside()).toBe('3 plans keep their dates and are listed on Plan.');
    expect(await saved()).toEqual({ ...IDEA, updatedAt: expect.any(Number) });
    expect(plans()).toEqual(AS_SEEDED);
    expect(remote.planPushes).toBe(0);
  });

  it('a place that would lose its days is refused, next to the number to change', async () => {
    await open(ANDES);
    await click('trips-hub-edit-dates');
    await fill('trips-hub-create-end', '2027-05-05');
    await save();
    expect(problem()).toBe('La Paz has no days left. Give the places before it fewer days.');
    expect(document.activeElement).toBe(document.getElementById('trips-hub-create-destinations-days-0'));
    expect(config()).toEqual(ANDES);
  });
});

describe('new places and currencies', { timeout: 30_000 }, () => {
  const found = (name: string, country_code: string, timezone: string, latitude: number, longitude: number) => ({
    name, country_code, timezone, latitude, longitude, feature_code: 'PPL',
  });
  const PLACES: Record<string, unknown> = {
    Lima: found('Lima', 'PE', 'America/Lima', -12.04, -77.03),
    'La Paz': found('La Paz', 'BO', 'America/La_Paz', -16.5, -68.15),
    Cusco: found('Cusco', 'PE', 'America/Lima', -13.53, -71.97),
    Santiago: found('Santiago', 'CL', 'America/Santiago', -33.46, -70.65),
    Queenstown: found('Queenstown', 'NZ', 'Pacific/Auckland', -45.03, 168.66),
  };
  const RATES: Record<string, number> = { PEN: 3.7, BOB: 6.9, CLP: 950, EUR: 0.9 };
  let rates = true;
  beforeEach(() => {
    rates = true;
    vi.stubGlobal('fetch', async (url: string) => {
      const name = new URL(url).searchParams.get('name');
      if (url.includes('frankfurter')) {
        if (!rates) throw new Error('offline');
        return Response.json(Object.entries(RATES).map(([quote, rate]) => ({ base: 'USD', quote, rate, date: '2026-12-26' })));
      }
      return Response.json({ results: PLACES[name!] ? [PLACES[name!]] : [] });
    });
  });

  /** These places over nine days, as the create form stores them. */
  async function made(...cities: string[]): Promise<TripConfigBlock> {
    const { draftConfig } = await import('@/lib/trip-draft');
    const { parsePlaces } = await import('@/lib/city-geocode');
    const places = cities.map((city) => ({ city, match: parsePlaces({ results: PLACES[city] ? [PLACES[city]] : [] })[0] }));
    return draftConfig({ undated: false, start: '2027-05-01', end: '2027-05-09', places, text: '', currencies: {} }, 'none');
  }
  const expense = (id: string, leg: string, amount: number, currency?: string) => ({
    id, leg, amount, category: 'food', createdAt: 't', ...(currency ? { currency } : {}),
  });
  type Money = { rows?: ReturnType<typeof expense>[]; legBudgets?: Record<string, number>; categoryBudgets?: object };
  /** The editor, open on this trip with this money. */
  async function edit(trip: TripConfigBlock, { rows = [], ...budget }: Money = {}) {
    await open(trip);
    await act(async () => {
      now.saveExpenses(rows);
      now.saveBudget(now.normalizeModel({ homeCurrency: 'USD', ...budget }));
      window.dispatchEvent(new CustomEvent('expenses:changed'));
      window.dispatchEvent(new CustomEvent('budget:changed'));
    });
    await click('trips-hub-edit-dates');
  }
  const until = (check: () => void) =>
    vi.waitFor(async () => {
      await act(async () => {});
      check();
    });
  const box = () => at('trips-hub-create-destinations');
  const press = (key: string) =>
    act(async () => void box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  async function pick(city: string) {
    await act(async () => box().focus());
    await fill('trips-hub-create-destinations', city);
    await until(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
    await press('ArrowDown');
    await press('Enter');
  }
  const remove = (city: string) => act(async () => document.querySelector<HTMLElement>(`[aria-label="Remove ${city}"]`)!.click());
  const currencies = () => [...document.querySelectorAll('select')].map((s) => [s.labels![0].textContent, s.value]);
  const choose = (id: string, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(at(id), value);
      at(id).dispatchEvent(new Event('change', { bubbles: true }));
    });
  const FIRST = 'trips-hub-create-currency';
  const text = (id: string) => at(id).textContent;
  const names = () => [...document.querySelectorAll('[data-testid="destination-name"]')].map((el) => el.textContent);
  const spent = (p = now, r = { ...RATES }) => p.rollUp(p.loadBudget(), p.expensesToSpent(p.loadExpenses(), r), r);

  it('a country more and another currency: opened again, every day, section and total is right', async () => {
    const trip = await made('Lima', 'La Paz', 'Cusco');
    const bolivia = trip.legs![1].id;
    await edit(trip, {
      rows: [expense('old', 'main', 37), expense('new', 'main', 74, 'PEN'), expense('b', bolivia, 69)],
      legBudgets: { main: 1000, [bolivia]: 690 },
      categoryBudgets: { main: { food: 370, hotel: 74 } },
    });
    const was = spent();
    expect([was.totalSpentHome, was.legs[0].spentHome]).toEqual([40, 30]);

    await pick('Santiago');
    expect(currencies()).toEqual([['Peru', 'PEN'], ['Bolivia', 'BOB'], ['Chile', 'CLP']]);
    await choose(FIRST, 'USD');
    await until(() =>
      expect(text(`${FIRST}-note`)).toBe(
        'The budget of 1,000 PEN becomes 270.27 USD, at the rate of 26 Dec 2026. 2 category budgets are converted too.',
      ),
    );
    const stored = await saved();
    const chile = stored.legs![2].id;
    expect(remote.pushed.at(-1)).toMatchObject([ID, { config: stored }]);
    expect(plans()).toEqual(AS_SEEDED);

    now = await page();
    const { buildDayShells, getActiveTrip } = await import('@/core/trips');
    expect(buildDayShells(getActiveTrip()).map((d) => `${d.date.slice(8)} ${d.city} ${d.country}`)).toEqual([
      '01 Lima main', '02 Lima main', '03 Lima main',
      `04 La Paz ${bolivia}`, `05 La Paz ${bolivia}`, `06 La Paz ${bolivia}`,
      '07 Cusco main', `08 Santiago ${chile}`, `09 Santiago ${chile}`,
    ]);
    expect(now.dates.getCityForDate('2027-05-09')).toBe('Santiago');
    expect(now.LEGS.map((l) => [l, now.legCurrency(l)])).toEqual([['main', 'USD'], [bolivia, 'BOB'], [chile, 'CLP']]);
    expect(now.loadExpenses().map((e) => [e.id, e.currency])).toEqual([['old', 'PEN'], ['new', 'PEN'], ['b', undefined]]);
    const after = spent();
    expect(after.totalSpentHome).toBeCloseTo(40, 6);
    expect(after).not.toHaveProperty('unassignedSpentHome');
    expect(after.legs[0]).toMatchObject({ budgetLocal: 270.27, currency: 'USD' });
    expect(after.legs[0].categories.map((c) => [c.category, c.budgetLocal])).toEqual([['food', 100], ['hotel', 20]]);
    expect(after.legs[1]).toEqual(was.legs[1]);
  });

  it.each([
    ['an expense', (leg: string) => ({ rows: [expense('b', leg, 69)] })],
    ['a budget', (leg: string) => ({ legBudgets: { [leg]: 690 } })],
    ['a category budget', (leg: string) => ({ categoryBudgets: { [leg]: { food: 5 } } })],
  ])('a country that is removed stays in Money with %s', async (_label, money) => {
    const trip = await made('Lima', 'La Paz', 'Cusco');
    await edit(trip, money(trip.legs![1].id));
    expect(text('trip-edit-stays')).toBe('');
    await remove('La Paz');
    expect(text('trip-edit-stays')).toBe('Bolivia stays in Money because it has expenses or a budget.');
    expect(currencies()).toEqual([['Peru', 'PEN']]);
    const stored = await saved();
    expect(stored.legs).toEqual(trip.legs);
    expect(stored.stops!.map((s) => s.legId)).toEqual(['main', 'main']);
    const was = spent();
    now = await page();
    expect(spent()).toEqual(was);
  });

  it('a country that is removed without money is gone, unless some arrives before the save', async () => {
    const trip = await made('Lima', 'La Paz', 'Cusco');
    const bolivia = trip.legs![1].id;
    await edit(trip);
    await remove('La Paz');
    expect(text('trip-edit-stays')).toBe('');
    remote.meta = async () => void now.saveExpenses([expense('b', bolivia, 69)] as never);
    expect((await saved()).legs).toEqual(trip.legs);

    act(() => root!.unmount());
    loc.assign.mockClear();
    localStorage.removeItem('tripPlannerKnownTrips');
    remote.meta = async () => undefined;
    await edit(trip);
    await remove('La Paz');
    expect((await saved()).legs).toEqual([trip.legs![0]]);
  });

  it('a new currency is refused without a rate, under its field, and goes through without a budget', async () => {
    rates = false;
    const trip = await made('Lima', 'Cusco');
    await edit(trip, { rows: [expense('old', 'main', 37)], legBudgets: { main: 1000 } });
    const before = JSON.stringify([config(), now.loadExpenses(), now.loadBudget()]);
    await choose(FIRST, 'EUR');
    const refusal =
      'There is no rate between PEN and EUR yet. Go online and try again, or clear this country’s budget first.';
    await until(() => expect(text(`${FIRST}-note`)).toBe(refusal));
    await save();
    expect(problem()).toBe(refusal);
    expect(document.activeElement).toBe(at(FIRST));
    expect(at(FIRST).getAttribute('aria-describedby')).toContain('trips-hub-create-problem');
    expect(JSON.stringify([config(), now.loadExpenses(), now.loadBudget()])).toBe(before);
    expect(loc.assign).not.toHaveBeenCalled();

    await act(async () => {
      now.saveBudget(now.DEFAULT_BUDGET);
      window.dispatchEvent(new CustomEvent('budget:changed'));
    });
    expect((await saved()).currency).toBe('EUR');
    expect(now.loadExpenses()[0].currency).toBe('PEN');
  });

  describe('while the money of the trip has not loaded', () => {
    const NOT_LOADED = 'The money of this trip has not loaded yet. Go online and try again.';
    const arrive = () => {
      now.saveExpenses([expense('old', 'main', 37)] as never);
      now.saveBudget(now.normalizeModel({ legBudgets: { main: 1000 } }));
      window.dispatchEvent(new CustomEvent('expenses:changed'));
      window.dispatchEvent(new CustomEvent('budget:changed'));
    };

    it('a new currency is refused, also on the device that made the trip, and goes through once it has', async () => {
      await open(await made('Lima', 'La Paz'));
      now.gateway.markTripCreatedHere(ID);
      const before = [config(), [now.expensesStoragePort.has(), now.budgetStoragePort.has()]];
      expect(before[1]).toEqual([false, false]);
      await click('trips-hub-edit-dates');
      await choose(FIRST, 'USD');
      expect(text(`${FIRST}-note`)).toBe(NOT_LOADED);
      await save();
      expect(problem()).toBe(NOT_LOADED);
      expect(document.activeElement).toBe(at(FIRST));
      expect([config(), [now.expensesStoragePort.has(), now.budgetStoragePort.has()]]).toEqual(before);
      expect(remote.pushed).toEqual([]);

      // Only the expenses are not enough.
      await act(async () => {
        now.saveExpenses([]);
        window.dispatchEvent(new CustomEvent('expenses:changed'));
      });
      await save();
      expect(problem()).toBe(NOT_LOADED);

      await act(async () => arrive());
      await choose(FIRST, 'USD');
      await until(() => expect(text(`${FIRST}-note`)).toContain('becomes 270.27 USD'));
      expect((await saved()).currency).toBe('USD');
      expect(now.loadExpenses()[0].currency).toBe('PEN');
      expect(now.loadBudget().legBudgets.main).toBe(270.27);
    });

    it('is judged when it is saved, not when it was shown', async () => {
      await open(await made('Lima', 'La Paz'));
      await click('trips-hub-edit-dates');
      await fill('trips-hub-create-end', '2027-05-10');
      await remove('La Paz');
      expect(text('trip-edit-stays')).toContain('Bolivia stays in Money');
      remote.meta = async () => arrive();
      expect((await saved()).legs!.map((l) => l.name)).toEqual(['Peru']);
    });

    it('a country that is removed keeps its section, with sections or without', async () => {
      const trip = await made('Lima', 'La Paz');
      await open(trip);
      await click('trips-hub-edit-dates');
      await remove('La Paz');
      expect((await saved()).legs).toEqual(trip.legs);

      act(() => root!.unmount());
      loc.assign.mockClear();
      localStorage.removeItem('tripPlannerKnownTrips');
      await open(await made('Lima'));
      await click('trips-hub-edit-dates');
      await remove('Lima');
      await pick('Santiago');
      expect((await saved()).legs!.map((l) => [l.name, l.currency])).toEqual([['Peru', 'PEN'], ['Chile', 'CLP']]);
    });

    it('a trip that does not sync has nothing to wait for', async () => {
      remote.on = false;
      await open(await made('Lima'));
      await click('trips-hub-edit-dates');
      await choose(FIRST, 'USD');
      expect((await saved()).currency).toBe('USD');
    });
  });

  it.each(['expenses', 'budget'])('storage has no room for the %s: the trip keeps its currency', async (slot) => {
    const trip = await made('Lima', 'Cusco');
    await edit(trip, { rows: [expense('old', 'main', 37)], legBudgets: { main: 1000 } });
    await choose(FIRST, 'USD');
    await until(() => expect(text(`${FIRST}-note`)).toContain('270.27 USD'));
    const was = [config(), now.loadBudget(), spent()];
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.endsWith(`:${slot}`)) throw new Error('QuotaExceededError');
      write.call(this, key, value);
    });
    await save();
    expect(problem()).toBe('Could not save. Please try again.');
    expect([config(), now.loadBudget(), spent()]).toEqual(was);
    expect(remote.pushed).toEqual([]);
    expect(loc.assign).not.toHaveBeenCalled();
  });

  it('a place that was only a guess is filled in when it is picked again', async () => {
    const trip = await made('Lima', 'Queenstown');
    const { legs: _legs, ...one } = trip;
    const guess = {
      ...one,
      cityCoords: { ...trip.cityCoords, Queenstown: { latitude: -31.9, longitude: 26.88 } },
      stops: [trip.stops![0], { date: '2027-05-05', city: 'Queenstown', note: 'kept' }].map(({ ...s }) => (delete (s as { legId?: string }).legId, s)),
    };
    await edit(guess as TripConfigBlock);
    expect(names()).toEqual(['Lima Peru', 'Queenstown Best guess. Search for it again to set its country and time zone.']);
    await pick('Queenstown');
    expect(names()).toEqual(['Lima Peru', 'Queenstown New Zealand']);
    expect(text('destination-status')).toBe('Found Queenstown.');
    const stored = await saved();
    expect(stored.stops![1]).toEqual({
      date: '2027-05-05', city: 'Queenstown', legId: stored.legs![1].id, tz: 'Pacific/Auckland', countryCode: 'NZ', lat: -45.03, lng: 168.66, note: 'kept',
    });
    expect(stored.cityCoords!.Queenstown).toEqual({ latitude: -45.03, longitude: 168.66 });
    expect(stored.legs!.map((l) => l.name)).toEqual(['Peru', 'New Zealand']);
  });

  it('calls a country that is a place of the trip a country, and takes no new one', async () => {
    await edit({
      ...IDEA, destinations: ['Peru', 'Bolivia'], legs: undefined,
      stops: [{ city: 'Peru', countryCode: 'PE', lat: -10, lng: -75.25 }, { city: 'Bolivia', countryCode: 'BO' }],
    });
    await fill('trips-hub-create-destinations', 'Chile, ');
    await press('Enter');
    expect(names().slice(0, 2)).toEqual(['Peru Country', 'Bolivia Country']);
    expect(names()[2]).toMatch(/^Chile Not found yet\./);
  });

  it('a place still in the box counts, shares the days of the last one, and one there already keeps its name', async () => {
    await edit(await made('Lima', 'Cusco'));
    await pick('Lima');
    expect(names()).toEqual(['Lima Peru', 'Cusco Peru', 'Lima Peru']);
    await fill('trips-hub-create-destinations', 'Nowhereville');
    const stored = await saved();
    expect(stored.stops!.map((s) => [s.date, s.city])).toEqual([
      ['2027-05-01', 'Lima'], ['2027-05-05', 'Cusco'], ['2027-05-06', 'Lima'], ['2027-05-08', 'Nowhereville'],
    ]);
    expect(stored).not.toHaveProperty('legs');
  });

  it('an edit gives a trip no colour it did not have, and keeps the one it has', async () => {
    const trip = await made('Lima', 'Cusco');
    await edit(trip);
    await remove('Cusco');
    expect(await saved()).not.toHaveProperty('colour');
    act(() => root!.unmount());
    localStorage.removeItem('tripPlannerKnownTrips');
    loc.assign.mockClear();
    await edit({ ...trip, colour: 'coral-9' });
    await remove('Cusco');
    expect((await saved()).colour).toBe('coral-9');
  });
});

describe('a save that must not go through', { timeout: 30_000 }, () => {
  it('nothing changed: nothing is written, and focus returns to the button', async () => {
    await open(ANDES);
    const before = JSON.stringify(localStorage);
    remote.meta = vi.fn(async () => undefined);
    await click('trips-hub-edit-dates');
    expect(document.activeElement?.textContent).toBe('Edit trip');
    expect(document.activeElement?.tagName).toBe('H3');
    expect(at('trips-hub-create')).toBeNull();
    await dates('2027-05-02', '2027-05-10');
    await dates('2027-05-01', '2027-05-09');
    await save();
    expect(at('trip-edit')).toBeNull();
    expect(at('trips-hub-create')).not.toBeNull();
    expect(document.activeElement).toBe(at('trips-hub-edit-dates'));
    expect(JSON.stringify(localStorage)).toBe(before);
    expect(remote.meta).not.toHaveBeenCalled();
    expect([remote.pushed.length, remote.planPushes, loc.assign.mock.calls.length]).toEqual([0, 0, 0]);
  });

  it('someone else changed the dates meanwhile: theirs are shown, and nothing moves until the next save', async () => {
    await open(ANDES);
    const theirs = { ...ANDES, end: '2027-05-12', updatedAt: 500 };
    remote.meta = async (): Promise<Meta> => ({ name: 'Andes', config: theirs });
    await click('trips-hub-edit-dates');
    await dates('2027-05-11', '2027-05-19');
    await save();
    expect(problem()).toBe(
      'Someone changed this trip while you were editing. Their dates and places are shown now. Check them and save again.',
    );
    expect([at('trips-hub-create-start').value, at('trips-hub-create-end').value]).toEqual(['2027-05-01', '2027-05-12']);
    expect(config()).toEqual(theirs);
    expect(plans()).toEqual(AS_SEEDED);
    expect(remote.pushed).toEqual([]);

    await dates('2027-05-02', '2027-05-13');
    expect(await saved()).toMatchObject({ start: '2027-05-02', end: '2027-05-13' });
    expect(plans()).toEqual(['05-02 Museum', '05-09 Hotel Sol', '05-09 Salt flats']);
  });

  it('cancel after that reloads, and a plain cancel does not', async () => {
    await open(ANDES);
    await click('trips-hub-edit-dates');
    await click('trip-edit-cancel');
    expect(loc.reload).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(at('trips-hub-edit-dates'));

    remote.meta = async (): Promise<Meta> => ({ name: 'Andes', config: { ...ANDES, end: '2027-05-12', updatedAt: 500 } });
    await click('trips-hub-edit-dates');
    await fill('trips-hub-create-end', '2027-05-10');
    await save();
    await click('trip-edit-cancel');
    expect(loc.reload).toHaveBeenCalledTimes(1);
  });

  it('a change that is taken back is none, also with a country that is only there for its money', async () => {
    await open({ ...ANDES, destinations: ['Lima'], stops: [ANDES.stops![0]] });
    await act(async () => {
      now.saveBudget(now.normalizeModel({ legBudgets: { bo: 690 } }));
      window.dispatchEvent(new CustomEvent('budget:changed'));
    });
    const before = config();
    await click('trips-hub-edit-dates');
    for (const value of ['USD', 'PEN']) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(at('trips-hub-create-currency'), value);
        at('trips-hub-create-currency').dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    await save();
    expect(at('trip-edit')).toBeNull();
    expect(config()).toEqual(before);
    expect(remote.pushed).toEqual([]);
  });

  it('storage is full: nothing changed', async () => {
    await open(ANDES);
    await click('trips-hub-edit-dates');
    await dates('2027-05-11', '2027-05-19');
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    await save();
    expect(problem()).toBe('Could not save. Please try again.');
    setItem.mockRestore();
    expect(config()).toEqual(ANDES);
    expect(plans()).toEqual(AS_SEEDED);
    expect(remote.pushed).toEqual([]);
  });

  it('only the plans cannot be stored: the dates are saved and every plan is still there', async () => {
    await open(ANDES);
    now.gateway.dayAnchorStore.set({ '2027-05-01': 'm1' });
    await click('trips-hub-edit-dates');
    await dates('2027-05-11', '2027-05-19');
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.endsWith(':itinerary')) throw new Error('QuotaExceededError');
      write.call(this, key, value);
    });
    expect((await saved()).start).toBe('2027-05-11');
    expect(plans()).toEqual(AS_SEEDED);
    expect(now.gateway.dayAnchorStore.get({})).toEqual({ '2027-05-01': 'm1' });
  });
});

describe('the shared copy', { timeout: 30_000 }, () => {
  it('is not waited for longer than three seconds', async () => {
    await open(ANDES);
    let answer!: (meta: Meta) => void;
    remote.meta = () => new Promise((resolve) => (answer = resolve as typeof answer));
    await click('trips-hub-edit-dates');
    await dates('2027-05-11', '2027-05-19');
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await act(async () => at('trip-edit-save').click());
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(at('trip-edit-save').getAttribute('aria-busy')).toBe('true');
    expect(at('trip-edit-save').textContent).toBe('Saving…');
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)));
    vi.useRealTimers();
    expect(config()!.start).toBe('2027-05-11');
    await act(async () => answer({ name: 'Andes', config: { ...ANDES, end: '2027-05-12', updatedAt: Date.now() + 9e6 } }));
    expect(config()!.end).toBe('2027-05-19');
  });

  it('is not read offline', async () => {
    await open(ANDES);
    remote.meta = vi.fn(async () => undefined);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await click('trips-hub-edit-dates');
    await dates('2027-05-11', '2027-05-19');
    await saved();
    expect(remote.meta).not.toHaveBeenCalled();
    expect(now.registry.readTripSyncQueue().meta).toEqual([ID]);
  });

  it('a device that only receives new dates moves no plan', async () => {
    await open(ANDES);
    now.registry.applyRemoteTripMeta(ID, {
      name: 'Andes',
      config: { ...ANDES, start: '2027-06-01', end: '2027-06-09', stops: [{ date: '2027-06-01', city: 'Lima' }], updatedAt: 500 },
    });
    const before = JSON.stringify(now.loadPlans());
    act(() => root!.unmount());
    now = await page();
    const { default: TripsHub } = await import('@/components/trips-hub');
    const { useItinerary } = await import('@/hooks/use-itinerary');
    const App = () => (useItinerary(), (<TripsHub />));
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root!.render(<App />));
    expect(now.dates.TRIP_DATES[0]).toBe('2027-06-01');
    expect(JSON.stringify(now.loadPlans())).toBe(before);
    expect(remote.planPushes).toBe(0);
  });
});

describe('the button', { timeout: 30_000 }, () => {
  it('is on the open trip only, and only once its dates are known', async () => {
    await open(ANDES);
    expect(document.querySelectorAll('[data-testid="trips-hub-edit-dates"]')).toHaveLength(1);
    act(() => root!.unmount());
    now.gateway.setActiveTripId(now.gateway.DEFAULT_TRIP_ID);
    root = createRoot(document.body.appendChild(document.createElement('div')));
    const { default: TripsHub } = await import('@/components/trips-hub');
    await act(async () => root!.render(<TripsHub />));
    expect(at('trips-hub-row-1').textContent).toContain('Andes');
    expect(at('trips-hub-edit-dates')).toBeNull();
    act(() => root!.unmount());

    localStorage.removeItem('tripPlannerKnownTrips');
    await open(undefined);
    expect(at('trips-hub-row-1').textContent).toContain('Current');
    expect(at('trips-hub-edit-dates')).toBeNull();
  });
});
