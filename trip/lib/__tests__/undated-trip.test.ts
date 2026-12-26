// @vitest-environment jsdom
// A trip without dates: what is stored, which phase it is in, and that no screen shows a day for it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { mergeTripLists, sanitizeTripConfig, type TripConfigBlock, type TripMeta } from '@/core/trips/registry';
import { customTripConfig, tripPhase } from '@/core/trips/custom';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));
let search = '';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = '11111111-2222-4333-8444-555566667777';
const IDEA = {
  destinations: ['Lima', 'La Paz'],
  vibe: 'none',
  updatedAt: 5,
  currency: 'PEN',
  legs: [
    { id: 'main', name: 'Peru', currency: 'PEN' },
    { id: 'bo', name: 'Bolivia', currency: 'BOB' },
  ],
  stops: [
    { city: 'Lima', legId: 'main', tz: 'America/Lima' },
    { city: 'La Paz', legId: 'bo' },
    { city: 'Lima', legId: 'main' },
  ],
};
const DATED = { ...IDEA, stops: undefined, start: '2027-05-01', end: '2027-05-04' };

describe('a stored trip without dates', () => {
  it('keeps everything, with no date keys and the stops in order', () => {
    const clean = sanitizeTripConfig(IDEA)!;
    expect(clean).toStrictEqual(IDEA);
    expect(sanitizeTripConfig(clean)).toStrictEqual(IDEA);
  });

  it('drops dates left on its stops', () => {
    const stops = IDEA.stops.map((s) => ({ ...s, date: '2027-05-01' }));
    expect(sanitizeTripConfig({ ...IDEA, stops })).toStrictEqual(IDEA);
  });

  it.each([
    { start: '2027-05-01' },
    { end: '2027-05-01' },
    { start: '2027-05-01', end: 'soon' },
    { start: null, end: null },
    { start: '', end: '' },
    { start: '2027-05-02', end: '2027-05-01' },
  ])('is not what a config with bad dates becomes: %j', (dates) => {
    expect(sanitizeTripConfig({ ...IDEA, ...dates })).toBeUndefined();
  });

  it('still needs a destination', () => {
    expect(sanitizeTripConfig({ ...IDEA, destinations: [] })).toBeUndefined();
    expect(sanitizeTripConfig({ ...IDEA, destinations: undefined })).toBeUndefined();
  });

  it('keeps its config through a list merge, whichever side is newer', () => {
    const entry = (updatedAt: number) => ({ id: ID, name: `v${updatedAt}`, joinedAt: 1, updatedAt, config: IDEA }) as TripMeta;
    for (const [local, remote] of [[1, 2], [2, 1]]) {
      const { merged } = mergeTripLists([entry(local)], [entry(remote)], [], [], { keepUnknownKeys: true });
      expect(merged).toStrictEqual([entry(2)]);
    }
  });

  it('opens on one placeholder day, first leg and city, without stops', () => {
    const trip = customTripConfig({ id: ID, name: 'Andes', joinedAt: 1, config: sanitizeTripConfig(IDEA) })!;
    expect(trip.undated).toBe(true);
    expect(trip).not.toHaveProperty('stops');
    expect(trip.legs.map((l) => [l.id, l.start === trip.start, l.end === trip.end, l.fallbackCity])).toEqual([
      ['main', true, true, 'Lima'],
      ['bo', true, true, 'La Paz'],
    ]);
    expect(customTripConfig({ id: ID, name: 'Andes', joinedAt: 1, config: DATED })).not.toHaveProperty('undated');
  });
});

describe('tripPhase', () => {
  it.each([
    ['2027-04-30', 'upcoming'],
    ['2027-05-01', 'active'],
    ['2027-05-04', 'active'],
    ['2027-05-05', 'past'],
  ])('on %s a dated trip is %s', (today, phase) => {
    expect(tripPhase(DATED, today)).toBe(phase);
  });

  it('is an idea without dates, stored or opened, on any day', () => {
    for (const today of ['2027-05-01', '2099-12-31', '2100-01-01']) {
      expect(tripPhase(IDEA as TripConfigBlock, today)).toBe('idea');
      expect(tripPhase(customTripConfig({ id: ID, name: 'Andes', joinedAt: 1, config: IDEA })!, today)).toBe('idea');
      expect(tripPhase(customTripConfig({ id: ID, name: 'Andes', joinedAt: 1 })!, today)).toBe('idea');
    }
  });
});

/** Fresh modules with this trip open and one plan on its first day, as after a page load. */
async function open(config?: object) {
  localStorage.clear();
  vi.resetModules();
  const registry = await import('@/core/trips/registry');
  registry.upsertKnownTrip(ID, 'Andes');
  if (config) registry.setTripConfig(ID, config as TripConfigBlock);
  (await import('@/core/storage/gateway')).setActiveTripId(ID);
  (await import('@/lib/token-auth')).signIn('tok-undated');
  const { buildDayShells, getActiveTrip } = await import('@/core/trips');
  const [day] = buildDayShells(getActiveTrip());
  (await import('@/lib/itinerary-storage')).savePlans([
    { ...day, items: [{ id: 'i1', title: 'Night bus', category: 'transportation', sourceId: 'place-1' }] },
  ]);
  return day.date;
}

/** Each screen with words it shows only once its data has loaded. The journey bar is empty without dates, so it waits for the tour. */
const SCREENS: Record<string, [ready: RegExp, load: () => Promise<{ default: ComponentType }>]> = {
  'home hero': [/Open Planner/, () => import('@/components/hero-section')],
  'home stats': [/Cities visited/, () => import('@/components/home-stat-row')],
  'home journey bar': [/Step 1 of 5/, () => import('@/components/home-journey-bar')],
  'home dashboard': [/Night bus/, () => import('@/components/home-bento')],
  'home readiness': [/of 4 ready/, () => import('@/components/home-readiness')],
  footer: [/No dates yet|not loaded yet|2027/, () => import('@/components/footer')],
  planner: [/Night bus/, () => import('@/components/calendar-planner')],
  'print sheet': [/Night bus/, () => import('@/components/print-itinerary')],
  budget: [/ leg\b/, () => import('@/components/budget-panel')],
  'spending pace': [/Spending pace/, async () => {
    const { default: BurnRateView } = await import('@/components/burn-rate-view');
    return { default: () => createElement(BurnRateView, { budgetHome: 100, spentHome: 10, home: 'USD', now: new Date() }) };
  }],
  bookings: [/Night bus/, () => import('@/components/trip-bookings')],
  map: [/1 plan\b/, () => import('@/components/map-section')],
  passport: [/1 item\b/, () => import('@/components/passport-stamps')],
  recap: [/Your story unlocks/, () => import('@/components/trip-story-recap')],
  wrapped: [/Days lived/, () => import('@/components/wrapped-story')],
  travel: [/1 thing planned/, () => import('@/components/travel-date-picker')],
  trips: [/Andes/, () => import('@/components/trips-hub')],
};

/** The page text with a space between elements. */
function spacedText(): string {
  const text: string[] = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) text.push(walk.currentNode.textContent ?? '');
  return text.join(' ').replace(/\s+/g, ' ');
}

let root: Root | undefined;
/** Every word on the screen, spoken labels included. */
async function wordsOn(screen: string): Promise<string> {
  const [ready, load] = SCREENS[screen];
  const { default: Screen } = await load();
  const { ItineraryProvider } = await import('@/components/itinerary-provider');
  const { LazyMotion, domAnimation } = await import('framer-motion');
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(LazyMotion, { features: domAnimation, children: createElement(ItineraryProvider, null, createElement(Screen)) }),
    ),
  );
  await vi.waitFor(
    async () => {
      await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
      expect(spacedText(), screen).toMatch(ready);
    },
    { timeout: 20_000, interval: 10 },
  );
  const labels = [...document.body.querySelectorAll('*')].flatMap((el) =>
    ['aria-label', 'title', 'alt', 'placeholder'].map((a) => el.getAttribute(a) ?? ''),
  );
  // The day strip's plan count can sit right before Travel's "Day —", which is not one day.
  return [document.body.textContent, spacedText(), ...labels].join('\n').replace(/\s+/g, ' ').replace(/1 ?Day —/g, 'Day —');
}

/** A day nobody chose: the placeholder in any form, a one-day trip, or a count towards it. */
const MADE_UP = /2099|\bDec(ember)? 31\b|\bThu(rsday)?,? (Dec|31)|\b1 ?(trip )?days?\b|\/ ?1\b|T−|\bNaN\b|Invalid Date|undefined|\bon No date|countdown is on/i;

describe('screens of a trip without dates', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-02-01T12:00:00Z'));
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Element.prototype.scrollTo = () => {};
    vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    search = '';
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** What `pattern` finds on each screen of a trip with this config, '' for nothing. */
  async function sweep(config: object | undefined, pattern: RegExp): Promise<Record<string, string>> {
    search = `date=${await open(config)}`;
    const found: Record<string, string> = {};
    for (const screen of Object.keys(SCREENS)) {
      found[screen] = (await wordsOn(screen)).match(pattern)?.[0] ?? '';
      act(() => root?.unmount());
      document.body.replaceChildren();
    }
    return found;
  }
  const NOTHING = Object.fromEntries(Object.keys(SCREENS).map((screen) => [screen, '']));

  it.each([
    ['without dates', IDEA],
    ['still loading', undefined],
  ])('a trip %s shows no made-up day anywhere', async (_kind, config) => {
    expect(await sweep(config, MADE_UP)).toEqual(NOTHING);
  }, 90_000);

  it('the same sweep finds the days of a dated trip', async () => {
    const found = await sweep(DATED, /\bMay \d|\b4 (trip )?days\b|\bSat 1\b|\/ ?4\b|T−\d+|\b89 ?Days to go/i);
    const { trips: _t, ...dated } = found;
    expect(Object.entries(dated).filter(([, day]) => !day)).toEqual([]);
  }, 90_000);

  it('the date label tells an idea from a trip still loading', async () => {
    await open(IDEA);
    expect((await import('@/core/dates')).TRIP_DATE_LABEL).toBe('No dates yet');
    await open();
    expect((await import('@/core/dates')).TRIP_DATE_LABEL).toBe('Trip details not loaded yet');
  });

  it('the assistant summary names no date, and the trip descriptor is still sent', async () => {
    await open(IDEA);
    const chat = await import('@/hooks/use-concierge-chat');
    const digest = chat.buildTripDigest();
    expect(digest).toContain('Trip: No dates yet.');
    expect(digest).toContain('No date yet Lima: transportation Night bus #i1');
    expect(digest).toContain('Today is 2027-02-01');
    expect(digest).not.toMatch(MADE_UP);
    expect(chat.buildTripDescriptor()?.label).toBe('Andes');
  });

  it('a place on the plan is marked without a day', async () => {
    const placeholder = await open(IDEA);
    const { formatPlacementSummary } = await import('@/lib/itinerary-adapter');
    expect(formatPlacementSummary([{ date: placeholder }])).toBe('In your plan');
  });

  it('a new expense gets no date, even with the placeholder day selected in the planner', async () => {
    const placeholder = await open(IDEA);
    const { resolveDate } = await import('@/components/expense-log-host');
    expect(resolveDate()).toBeUndefined();
    (await import('@/lib/selected-day')).setSelectedDay(placeholder);
    expect(resolveDate()).toBeUndefined();

    await open(DATED);
    expect((await import('@/components/expense-log-host')).resolveDate()).toBe('2027-05-01');
  });

  it('an expense logged in Travel gets no date either', async () => {
    const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="travel-expense-quickadd-${id}"]`)!;
    const log = async (config: object) => {
      const date = await open(config);
      const { default: QuickAdd } = await import('@/components/travel-expense-quickadd');
      root = createRoot(document.body.appendChild(document.createElement('div')));
      await act(async () => root!.render(createElement(QuickAdd, { date })));
      await act(async () => byId('trigger').click());
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(byId('amount'), '12');
        byId('amount').dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => byId('save').click());
      act(() => root!.unmount());
      root = undefined;
      return (await import('@/core/budget/storage')).loadExpenses().map((e) => [e.amount, e.date]);
    };
    expect(await log(IDEA)).toEqual([[12, undefined]]);
    expect(await log(DATED)).toEqual([[12, '2027-05-01']]);
  });

  it('Travel names its agenda without a day number', async () => {
    search = `date=${await open(IDEA)}`;
    expect(await wordsOn('travel')).toContain('Agenda — Day —, Lima');
  }, 30_000);
});
