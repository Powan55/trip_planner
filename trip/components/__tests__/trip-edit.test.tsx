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

describe('a save that must not go through', { timeout: 30_000 }, () => {
  it('nothing changed: nothing is written, and focus returns to the button', async () => {
    await open(ANDES);
    const before = JSON.stringify(localStorage);
    remote.meta = vi.fn(async () => undefined);
    await click('trips-hub-edit-dates');
    expect(document.activeElement?.textContent).toBe('Edit dates');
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
      'Someone changed this trip while you were editing. Their dates are shown now. Check them and save again.',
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
