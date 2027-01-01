// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const text = readFileSync(join(process.cwd(), 'public/demo-trip.json'), 'utf8');
const HOUR = 3_600_000;
const FLAG = 'tripPlannerDemo';
const NOON = '2027-05-12T12:00:00Z';

const remoteLoaded = vi.fn();
vi.mock('@/lib/firebase-remote', () => {
  remoteLoaded();
  return {};
});

const network = vi.fn(async (_input: RequestInfo | URL) => new Response(text));
const entries = (s: Storage) => Object.entries({ ...s }).sort(([a], [b]) => (a < b ? -1 : 1));
const demoKeys = () => Object.keys({ ...sessionStorage }).filter((k) => k.startsWith('demo:'));

/** A signed-in person with a trip of their own, an unsent edit and a travel record. */
function seedPerson() {
  const id = '11111111-1111-4111-8111-111111111111';
  const config = { start: '2027-05-01', end: '2027-05-20', destinations: ['Oslo'], vibe: 'none', updatedAt: 1 };
  const slots: Record<string, unknown> = {
    tripPlannerUserName: 'Robin',
    tripPlannerToken: 'Robin',
    tripPlannerSyncCode: '22222222-2222-4222-8222-222222222222',
    tripPlannerActiveTrip: id,
    tripPlannerKnownTrips: [{ id, name: 'Mine', joinedAt: 1, config }],
    tripPlannerLifetimeVisits: { cities: ['Oslo'], countries: ['Norway'] },
    nepal_japan_trip_sync_queue: { meta: [id] },
    [`trip:${id}:syncOutbox`]: { version: 1, dirty: { itinerary: ['2027-05-02'] } },
    [`trip:${id}:itinerary`]: { schemaVersion: 5, updatedAt: '', payload: [] },
    [`trip:${id}:expenses`]: [],
  };
  for (const [key, value] of Object.entries(slots)) {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
}

const load = () => vi.resetModules();

/** Open the demo from the person's page, then load the next page. */
async function enterDemo() {
  load();
  const { startDemo } = await import('@/lib/demo');
  expect(await startDemo()).toBe(true);
  load();
}

const setLocation = (path: string) => window.history.replaceState(null, '', path);

const askLocation = vi.fn();
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_FIREBASE_API_KEY', 'k');
  vi.stubEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID', 'p');
  vi.stubEnv('NEXT_PUBLIC_FIREBASE_APP_ID', 'a');
  vi.stubEnv('NEXT_PUBLIC_CONCIERGE_URL', 'https://worker.test');
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition: askLocation },
  });
  vi.useFakeTimers({ now: new Date(NOON), toFake: ['Date'] });
  localStorage.clear();
  sessionStorage.clear();
  setLocation('/');
  vi.clearAllMocks();
  seedPerson();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  process.env.TZ = 'America/New_York';
});

describe('today is day 4', () => {
  const MOMENTS = [
    NOON,
    '2028-02-29T12:00:00Z',
    '2028-02-29T23:30:00Z',
    '2026-12-31T23:59:30Z',
    '2027-01-01T00:01:00Z',
    '2027-03-28T00:30:00Z',
    '2027-03-28T01:30:00Z',
    '2027-10-31T00:30:00Z',
    '2027-10-31T01:30:00Z',
    '2027-10-31T23:30:00Z',
    '2028-03-02T05:00:00Z',
  ];
  it.each([
    'Pacific/Honolulu',
    'America/Los_Angeles',
    'America/New_York',
    'Europe/Lisbon',
    'Asia/Tokyo',
    'Pacific/Auckland',
    'Pacific/Kiritimati',
  ])('in %s, also hours and days later without a reload', async (zone) => {
    process.env.TZ = zone;
    const wrong: string[] = [];
    for (const moment of MOMENTS) {
      vi.setSystemTime(new Date(moment));
      sessionStorage.clear();
      await enterDemo();
      const { getNow, getTodayInTrip, getTripDayDate } = await import('@/lib/trip-now');
      const lisbon = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', dateStyle: 'short' });
      const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', timeStyle: 'medium' });
      const day4 = lisbon.format(new Date());
      for (const hours of [0, 1, 5, 13, 24, 25, 24 * 9 + 7]) {
        const real = new Date(Date.parse(moment) + hours * HOUR);
        vi.setSystemTime(real);
        const now = getNow();
        const at = `${moment} +${hours}h`;
        const today = getTodayInTrip();
        if (today?.dayNumber !== 4 || today.city !== 'Coimbra' || getTripDayDate() !== day4) {
          wrong.push(`${at}: ${JSON.stringify(today)}`);
        }
        if (lisbon.format(real) === day4 ? now.getTime() !== real.getTime() : lisbon.format(now) !== day4) {
          wrong.push(`${at}: ${now.toISOString()}`);
        }
        // 01:30 does not exist on the spring night, so the time of day may move by that hour.
        if (clock.format(now) !== clock.format(real) && !moment.startsWith('2027-03-28')) {
          wrong.push(`${at}: ${clock.format(now)} for ${clock.format(real)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('ignores ?today=', async () => {
    await enterDemo();
    setLocation('/?today=2030-01-01');
    const { getNow, isClockOverridden } = await import('@/lib/trip-now');
    expect(getNow().toISOString()).toBe(new Date(NOON).toISOString());
    expect(isClockOverridden()).toBe(false);
  });
});

describe("the person's own data", () => {
  it('is byte-equal after a whole demo session, and nothing waits to be sent', async () => {
    const before = entries(localStorage);
    await enterDemo();

    const { createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react-dom/test-utils');
    const { useItinerary } = await import('@/hooks/use-itinerary');
    const { useExpenses } = await import('@/hooks/use-expenses');
    const { useJournal } = await import('@/hooks/use-journal');
    const { usePacking } = await import('@/hooks/use-packing');
    const { useDocs } = await import('@/hooks/use-docs');
    const { useBudget } = await import('@/hooks/use-budget');
    const useStores = () => ({
      plan: useItinerary(),
      expenses: useExpenses(),
      journal: useJournal(),
      packing: usePacking(),
      docs: useDocs(),
      budget: useBudget(),
    });
    let app!: ReturnType<typeof useStores>;
    const root = createRoot(document.createElement('div'));
    const Page = () => {
      app = useStores();
      return null;
    };
    await act(async () => root.render(createElement(Page)));

    const { loadPlans } = await import('@/lib/itinerary-storage');
    const { loadExpenses } = await import('@/core/budget/storage');
    const { loadJournal } = await import('@/core/journal/storage');
    const { loadPacking } = await import('@/core/packing/storage');
    const { TRIP_DATES } = await import('@/core/dates');
    const day4 = TRIP_DATES[3];
    const item = loadPlans()[3].items[0];
    const bag = loadPacking()[0];
    expect(loadPlans().flatMap((d) => d.items)).toHaveLength(33);
    expect(loadExpenses()).toHaveLength(12);

    const { signIn, signOut, getActiveTraveler, rosterForActiveTrip } = await import('@/lib/token-auth');
    expect(rosterForActiveTrip(loadExpenses())).toEqual(['Maya', 'Jonas', 'Wen']);
    await act(async () => {
      app.plan.updateItem(day4, item.id, { title: 'Changed', done: true });
      app.expenses.addExpense({ leg: 'main', category: 'food', amount: 5, date: day4, paidBy: 'Maya', split: ['Maya'] });
      app.journal.saveEntry(day4, { text: 'Written' });
      app.packing.toggleItem(bag.id);
      app.docs.toggleItem(app.docs.items[0].id);
      app.budget.commit((b) => ({ ...b, legBudgets: { main: 1 } }));
      signIn('Someone');
    });
    expect(loadPlans()[3].items.find((i) => i.id === item.id)?.title).toBe('Changed');
    expect(loadExpenses()).toHaveLength(13);
    expect(loadJournal().find((e) => e.date === day4)?.text).toBe('Written');
    expect(loadPacking()[0].checked).toBe(!bag.checked);
    expect(getActiveTraveler()?.name).toBe('Someone');

    const { addVisit, getVisited } = await import('@/core/places/visited');
    addVisit({ city: 'Bergen', country: 'Norway' });
    expect(getVisited().cities).toContain('Bergen');

    await import('@/app/chrome-islands');
    const { isRemoteConfigured, isTripRemoteConfigured } = await import('@/lib/firebase-config');
    const { outboxSnapshot } = await import('@/core/sync/outbox');
    const { queueTripMeta } = await import('@/core/trips/registry');
    const { isConciergeConfigured } = await import('@/lib/concierge-config');
    if (isRemoteConfigured()) queueTripMeta('demo');
    expect([isRemoteConfigured(), isTripRemoteConfigured(), isConciergeConfigured()]).toEqual([false, false, false]);
    expect(outboxSnapshot().dirty).toEqual({});
    expect(demoKeys().filter((k) => /outbox|queue/i.test(k))).toEqual([]);
    expect(entries(localStorage)).toEqual(before);

    signOut();
    expect(entries(localStorage)).toEqual(before);
    expect(entries(sessionStorage)).toEqual([]);
    await act(async () => root.unmount());
    expect(remoteLoaded).not.toHaveBeenCalled();
    load();
    expect((await import('@/lib/token-auth')).getActiveTraveler()?.name).toBe('Robin');
    expect((await import('@/lib/firebase-config')).isRemoteConfigured()).toBe(true);
  }, 60_000);

  it('every local key written in the demo is kept in the tab', async () => {
    const before = entries(localStorage);
    await enterDemo();
    const g = await import('@/core/storage/gateway');
    const keys = [...g.TRIP_SCOPED_SLOTS.map(g.keyFor), ...Object.values(g.STORAGE_KEYS)];
    for (const key of keys) {
      expect(g.writeString('local', key, 'x'), key).toBe(true);
      expect(sessionStorage.getItem(`demo:${key}`), key).toBe('x');
      expect(g.readString('local', key), key).toBe('x');
    }
    g.wipeAllTripData();
    for (const slot of g.TRIP_SCOPED_SLOTS) expect(g.hasKey('local', g.STORAGE_KEYS[slot]), slot).toBe(false);
    expect(entries(localStorage)).toEqual(before);
  });

  it('no other module opens localStorage by itself', () => {
    const uses = (path: string) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /window\.localStorage|\blocalStorage[.[]/.test(line));
    const files = ['app', 'components', 'core', 'hooks', 'lib'].flatMap((dir) =>
      (readdirSync(dir, { recursive: true }) as string[]).map((f) => join(dir, f).replaceAll('\\', '/')),
    );
    const code = files.filter((f) => /\.tsx?$/.test(f) && !/__tests__|\.test\./.test(f));
    expect(code.length).toBeGreaterThan(200);
    expect(code.filter(uses).sort()).toEqual([
      'core/photos/storage.ts',
      'core/storage/gateway.ts',
      'lib/account-export.ts',
      'lib/storage-quota.ts',
    ]);
  });
});

describe('opening and leaving', () => {
  it('the page that opens or leaves the demo keeps the store it loaded with', async () => {
    load();
    const own = await import('@/core/storage/gateway');
    const { startDemo } = await import('@/lib/demo');
    expect(await startDemo()).toBe(true);
    expect(own.isDemo()).toBe(false);
    own.writeString('local', 'late', 'mine');
    expect(localStorage.getItem('late')).toBe('mine');
    expect(sessionStorage.getItem('demo:late')).toBeNull();

    load();
    const demo = await import('@/core/storage/gateway');
    expect([demo.isDemo(), demo.demoStart()]).toEqual([true, '2027-05-09']);
    demo.closeDemo();
    demo.writeString('local', 'late', 'demo');
    expect(demo.isDemo()).toBe(true);
    expect(localStorage.getItem('late')).toBe('mine');
  });

  it('opening it again drops what was changed', async () => {
    await enterDemo();
    const first = entries(sessionStorage);
    const g = await import('@/core/storage/gateway');
    g.writeString('local', g.keyFor('expenses'), '[]');
    g.writeString('local', g.keyFor('favorites'), '["x"]');
    await enterDemo();
    expect(entries(sessionStorage)).toEqual(first);
    expect(JSON.stringify(first)).not.toContain('2001');
  });

  it.each([
    ['full', () => {
      const set = Storage.prototype.setItem;
      let left = 5;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
        if (left-- === 0) throw new DOMException('full', 'QuotaExceededError');
        set.call(this, k, v);
      });
    }],
    ['full at the last write', () => {
      const set = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
        if (k === FLAG) throw new DOMException('full', 'QuotaExceededError');
        set.call(this, k, v);
      });
    }],
    ['blocked', () => {
      vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
    }],
  ])('session storage %s: refused, nothing left', async (_name, breakStorage) => {
    const before = entries(localStorage);
    load();
    const { startDemo } = await import('@/lib/demo');
    breakStorage();
    expect(await startDemo()).toBe(false);
    vi.restoreAllMocks();
    expect(entries(sessionStorage)).toEqual([]);
    expect(entries(localStorage)).toEqual(before);
    load();
    expect((await import('@/core/storage/gateway')).isDemo()).toBe(false);
  });

  it.each([
    ['no network', () => network.mockRejectedValueOnce(new TypeError('offline'))],
    ['a missing file', () => network.mockResolvedValueOnce(new Response('', { status: 404 }))],
    ['a broken file', () => network.mockResolvedValueOnce(new Response('{}'))],
  ])('%s: refused, nothing left', async (_name, breakFile) => {
    load();
    breakFile();
    expect(await (await import('@/lib/demo')).startDemo()).toBe(false);
    expect(entries(sessionStorage)).toEqual([]);
  });

  it('the flag without a visitor is not a demo', async () => {
    await enterDemo();
    sessionStorage.removeItem('demo:tripPlannerToken');
    expect((await import('@/core/storage/gateway')).isDemo()).toBe(false);
    expect(entries(sessionStorage)).toEqual([]);
  });

  it.each([
    ['/?trip=abc', false],
    ['/trip_planner/?trip=abc&invite=def', false],
    ['/share/?title=A', false],
    ['/trip_planner/share/?url=https%3A%2F%2Fexample.com', false],
    ['/share/', true],
    ['/budget/?title=A', true],
  ])('%s, demo still open: %s', async (path, open) => {
    await enterDemo();
    setLocation(path);
    expect((await import('@/core/storage/gateway')).isDemo()).toBe(open);
    expect(demoKeys().length > 0).toBe(open);
  });

  it('a page from the back button reloads when the demo was opened or closed meanwhile', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const mount = async () => {
      load();
      const { createElement } = await import('react');
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react-dom/test-utils');
      const { useCrossTabReload } = await import('@/hooks/use-cross-tab-reload');
      const root = createRoot(document.createElement('div'));
      await act(async () => root.render(createElement(() => (useCrossTabReload(), null))));
      return () => act(() => root.unmount());
    };
    const restore = () => {
      const event = new Event('pageshow');
      Object.defineProperty(event, 'persisted', { value: true });
      window.dispatchEvent(event);
    };
    const signedOutElsewhere = () =>
      window.dispatchEvent(new StorageEvent('storage', { key: 'tripPlannerToken', oldValue: 'Robin', newValue: null }));

    let unmount = await mount();
    restore();
    expect(reload).not.toHaveBeenCalled();
    await (await import('@/lib/demo')).startDemo();
    restore();
    expect(reload).toHaveBeenCalledTimes(1);
    unmount();

    reload.mockClear();
    unmount = await mount();
    signedOutElsewhere();
    restore();
    expect(reload).not.toHaveBeenCalled();
    (await import('@/core/storage/gateway')).closeDemo();
    restore();
    expect(reload).toHaveBeenCalledTimes(1);
    unmount();
  });
});

describe('nothing leaves the page', () => {
  it('leaves requests alone outside the demo', async () => {
    seedPerson();
    load();
    await import('@/app/chrome-islands');
    expect(window.fetch).toBe(network);
  });

  it('passes the app itself and map tiles, refuses the rest without looking offline', async () => {
    await enterDemo();
    await import('@/app/chrome-islands');
    const { createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react-dom/test-utils');
    const { useOnline } = await import('@/hooks/use-online');
    let online: boolean | undefined;
    const Page = () => {
      online = useOnline();
      return null;
    };
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(Page)));
    network.mockClear();

    const through = ['/font/a.pbf', `${window.location.origin}/demo-trip.json`, 'https://tiles.openfreemap.org/planet'];
    for (const url of through) await fetch(url);
    await fetch(new URL(through[2]));
    await fetch(new Request(through[2]));
    expect(network).toHaveBeenCalledTimes(5);

    network.mockClear();
    const refused = [
      'https://api.open-meteo.com/v1/forecast',
      'https://air-quality-api.open-meteo.com/v1/air-quality',
      'https://geocoding-api.open-meteo.com/v1/search',
      'https://api.frankfurter.dev/v2/rates',
      'https://nominatim.openstreetmap.org/search',
      'https://worker.test/',
      'https://firestore.googleapis.com/',
      'https://tiles.openfreemap.org.example.com/',
      '//example.com/x',
    ];
    await act(async () => {
      for (const url of refused) await expect(fetch(url), url).rejects.toMatchObject({ name: 'AbortError' });
      await expect(fetch(new Request(refused[0]))).rejects.toMatchObject({ name: 'AbortError' });
    });
    expect(network).not.toHaveBeenCalled();
    expect(online).toBe(true);
    act(() => root.unmount());
  });

  it('does not report a simulated clock left over from before', async () => {
    await enterDemo();
    sessionStorage.setItem((await import('@/core/storage/gateway')).STORAGE_KEYS.todayOverride, '2026-12-20');
    const { readClockChecks } = await import('@/lib/preflight');
    expect(JSON.stringify(readClockChecks())).not.toContain('Simulated clock');
  });

  it('answers a world search with a sentence', async () => {
    await enterDemo();
    const { searchWorldPlaces, WORLD_SEARCH_MESSAGES } = await import('@/lib/world-search');
    const fetchImpl = vi.fn();
    expect(await searchWorldPlaces('Oslo', { fetchImpl })).toEqual({ status: 'demo' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(WORLD_SEARCH_MESSAGES.demo).toContain('off in the demo');
  });

  it('counts the visited stops without asking for a location', async () => {
    load();
    (await import('@/lib/visit-autocount')).runVisitAutocount();
    expect(askLocation).toHaveBeenCalledTimes(1);
    const before = entries(localStorage);

    await enterDemo();
    askLocation.mockClear();
    (await import('@/lib/visit-autocount')).runVisitAutocount();
    expect(askLocation).not.toHaveBeenCalled();
    expect((await import('@/core/places/visited')).getVisited().cities).toEqual(['Lisbon', 'Coimbra']);
    expect(entries(localStorage)).toEqual(before);
  });
});

it('the trip list is the demo and its past trips', async () => {
  await enterDemo();
  const { listKnownTrips } = await import('@/core/trips/registry');
  const { logPlaces, pastTrips } = await import('@/lib/travel-log');
  const { getTripDayDate } = await import('@/lib/trip-now');
  const file = JSON.parse(text);
  const trips = listKnownTrips();
  expect(trips.map((t) => t.id)).toEqual(['demo', 'demo-past-1', 'demo-past-2', 'demo-past-3']);
  expect(trips.map((t) => t.name)).toEqual([file.trip.name, ...file.log.map((t: { name: string }) => t.name)]);
  expect(trips.slice(1).map((t) => [t.listOnly, t.note?.text])).toEqual(
    file.log.map((t: { note: string }) => [true, t.note]),
  );
  const past = pastTrips(trips, getTripDayDate());
  expect(past).toHaveLength(3);
  const places = logPlaces(past);
  expect(places).toHaveLength(8);
  expect(new Set(places.map((p) => p.countryCode)).size).toBe(4);
});

describe('screens', () => {
  async function render(load: () => Promise<{ default: ComponentType<never> }>, props = {}) {
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react-dom/test-utils');
    const Screen = (await load()).default as ComponentType<object>;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(createElement(Screen, props)));
    return {
      host,
      close: () => {
        act(() => root.unmount());
        host.remove();
      },
    };
  }

  it.each([
    ['sign out', () => import('@/components/sign-out-confirm'), { testId: 'x', children: createElement('button') }],
    ['add a photo', () => import('@/components/photo-attach'), { owner: { kind: 'journal', date: '2027-05-12' } }],
  ] as [string, () => Promise<{ default: ComponentType<never> }>, object][])(
    'has no way to %s',
    async (_name, screen, props) => {
      load();
      const real = await render(screen, props);
      expect(real.host.innerHTML).not.toBe('');
      real.close();
      await enterDemo();
      const demo = await render(screen, props);
      expect(demo.host.innerHTML).toBe('');
      demo.close();
    },
  );

  it('never asks to keep storage, and warns about nothing', async () => {
    const persisted = vi.fn(async () => true);
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persisted, persist: persisted } });
    vi.doMock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
    const screen = () =>
      import('@/components/storage-persistence').then((m) => ({ default: m.StoragePersistence as ComponentType<never> }));
    load();
    const real = await render(screen);
    window.dispatchEvent(new Event('pointerdown'));
    expect(persisted).toHaveBeenCalled();
    real.close();
    await enterDemo();
    persisted.mockClear();
    const demo = await render(screen);
    window.dispatchEvent(new Event('pointerdown'));
    expect(persisted).not.toHaveBeenCalled();
    demo.close();
    vi.doUnmock('next/navigation');
    Reflect.deleteProperty(navigator, 'storage');
  });

  it('its loader is fetched on a press, never with a page', () => {
    const files = ['app', 'components', 'core', 'hooks', 'lib'].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.tsx?$/.test(f) && !/__tests__|\.test\./.test(f))
        .map((f) => join(dir, f)),
    );
    const named = files.filter((f) => /['"](@\/lib|\.|\.\.\/lib)\/demo['"]/.test(readFileSync(f, 'utf8')));
    expect(named.map((f) => f.replaceAll('\\', '/'))).toEqual(['hooks/use-start-demo.ts']);
    expect(readFileSync(named[0], 'utf8')).toMatch(/await import\('@\/lib\/demo'\)/);
  });
});
