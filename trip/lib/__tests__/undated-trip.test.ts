// @vitest-environment jsdom
// A trip without dates: what is stored, which phase it is in, and that no screen shows a day for it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, type ComponentType, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { mergeTripLists, sanitizeTripConfig, type TripConfigBlock, type TripMeta } from '@/core/trips/registry';
import { customTripConfig, tripPhase } from '@/core/trips/custom';
import type { MapMarker } from '@/lib/map-data';
import type { AssignDayOption } from '@/components/trip-map';
import type { DayStop } from '@/lib/itinerary-map';

interface TripMapProps {
  assignDays?: AssignDayOption[];
  onAssignDay?: (marker: MapMarker, date: string) => void;
  routeStops?: DayStop[];
}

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
  'share inbox': [/Salt flats/, async () => {
    (await import('@/core/share/storage')).saveShareInbox([{ id: 's1', title: 'Salt flats', receivedAt: '2027-02-01T12:00:00Z' }]);
    return import('@/components/share-inbox');
  }],
};

/** The page text with a space between elements. */
function spacedText(): string {
  const text: string[] = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) text.push(walk.currentNode.textContent ?? '');
  return text.join(' ').replace(/\s+/g, ' ');
}

let root: Root | undefined;
/** Renders `ui` inside the app's providers and waits until the page says `ready`. */
async function show(ui: ReactElement, ready: RegExp) {
  const { ItineraryProvider } = await import('@/components/itinerary-provider');
  const { LazyMotion, domAnimation } = await import('framer-motion');
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root!.render(createElement(LazyMotion, { features: domAnimation, children: createElement(ItineraryProvider, null, ui) })),
  );
  await vi.waitFor(
    async () => {
      await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
      expect(spacedText()).toMatch(ready);
    },
    { timeout: 20_000, interval: 10 },
  );
}

/** Every word on the screen, spoken labels included. */
async function wordsOn(screen: string): Promise<string> {
  const [ready, load] = SCREENS[screen];
  await show(createElement((await load()).default), ready);
  // Travel's two forms start closed.
  for (const form of ['travel-expense-quickadd', 'travel-log-different']) {
    await act(async () => document.querySelector<HTMLElement>(`[data-testid="${form}-trigger"]`)?.click());
  }
  const labels = [...document.body.querySelectorAll('*')].flatMap((el) =>
    ['aria-label', 'title', 'alt', 'placeholder'].map((a) => el.getAttribute(a) ?? ''),
  );
  // The day strip's plan count can sit right before Travel's "Day —", which is not one day.
  return [document.body.textContent, spacedText(), ...labels].join('\n').replace(/\s+/g, ' ').replace(/1 ?Day —/g, 'Day —');
}

/** A day nobody chose: the placeholder in any form, a one-day trip, or a count towards it. The planner's "On this day" heading sits right before "1 item". */
const MADE_UP = /2099|(?<!this )\bDay 1\b|\bDec(ember)? 31\b|\bThu(rsday)?,? (Dec|31)|\b1 ?(trip )?days?\b|\/ ?1\b|T−|\bNaN\b|Invalid Date|undefined|\b(on|to|from|for|over) No date|countdown is on/i;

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

  it.each([
    ['without dates', IDEA, '', ''],
    ['with dates', DATED, ' for Saturday, May 1, 2027', ' on Saturday, May 1, 2027'],
  ])('the Travel forms name the day only when there is one: a trip %s', async (_kind, config, forDay, onDay) => {
    search = `date=${await open(config)}`;
    await wordsOn('travel');
    const label = (id: string) => (byId(id) as unknown as HTMLInputElement).labels![0].textContent;
    expect(byId('travel-expense-quickadd-slot').querySelector('p')!.textContent).toBe(`Log an expense${forDay}`);
    expect(label('travel-expense-quickadd-amount')).toBe(`Amount (PEN)${forDay}`);
    expect(label('travel-expense-quickadd-category')).toBe(`Category for the expense${onDay}`);
    expect(label('travel-expense-quickadd-note')).toBe(`Optional note for the expense${onDay}`);
    expect(byId('travel-log-different-category').getAttribute('aria-label')).toBe(`Category for what you logged${onDay}`);
    expect(byId('travel-log-different-input').getAttribute('aria-label')).toBe(
      `Log something you already did${onDay} — type a title, press Enter`,
    );
  }, 30_000);

  it.each([
    ['without dates', IDEA, {
      option: 'Your plan',
      button: 'Your plan 1 plan · 0 exact',
      label: 'Your plan, 1 plan, 0 exact. ',
      caveat: '',
      panel: 'Your plan· plans in time order',
      position: 'stop 1 of 1',
      popup: 'Stop 11 plan here',
      added: 'Added Salt flats to your plan · distances now from here',
      again: 'Your plan is re-anchored around Salt flats',
    }],
    ['with dates', DATED, {
      option: 'Day 1 · Sat, May 1',
      button: 'Day 1 May 1 1 plan · 0 exact',
      label: 'Day 1, May 1, 1 plan, 0 exact. ',
      caveat: 'Showing Day 1 only — tap that day again for the whole trip. ',
      panel: 'Day 1· plans in time order',
      position: 'stop 1 of 1, Day 1',
      popup: 'Day 1 · Stop 11 plan here',
      added: 'Added Salt flats to Day 1 · distances now from here',
      again: 'Day 1 re-anchored around Salt flats',
    }],
  ])('the map says your plan instead of a day number: a trip %s', async (_kind, config, words) => {
    const date = await open({ ...config, cityCoords: { Lima: { latitude: -12, longitude: -77 } } });
    let props!: TripMapProps;
    vi.doMock('@/components/trip-map', async (original) => ({
      ...(await original<object>()),
      default: (p: TripMapProps) => ((props = p), null),
    }));
    try {
      await wordsOn('map');
      expect(props.assignDays![0].label).toBe(words.option);
      const button = byId(`map-day-target-${date}`);
      expect(button.textContent).toBe(words.button);
      expect(button.getAttribute('aria-label')).toMatch(new RegExp(`^${words.label}`));

      await act(async () => button.click());
      expect(byId('map-route-caveat').textContent).toBe(
        `${words.caveat}Lines are schematic connections between stops — not driving or transit routes.`,
      );
      expect(byId('map-day-order').querySelector('p')!.textContent).toBe(words.panel);
      expect(byId('map-day-order-stop-i1').getAttribute('aria-label')!.split(' — ').pop()).toBe(words.position);

      const said = vi.spyOn((await import('sonner')).toast, 'success');
      const place = { id: 'salt', name: 'Salt flats', category: 'Attraction', lat: -20, lng: -67 } as MapMarker;
      const [stop] = props.routeStops!;
      await act(async () => props.onAssignDay!(place, date));
      expect(said).toHaveBeenLastCalledWith(words.added);
      await act(async () => props.onAssignDay!(place, date));
      expect(said).toHaveBeenLastCalledWith(words.again);
      act(() => root!.unmount());

      const { ItineraryStopPopupContent } = await import('@/components/trip-map');
      await show(createElement(ItineraryStopPopupContent, { stop }), /here/);
      expect(document.querySelector('[data-testid="map-stop-popup"] h3')!.textContent).toBe(words.popup);
    } finally {
      vi.doUnmock('@/components/trip-map');
    }
  }, 30_000);

  it('Travel names its agenda without a day number', async () => {
    search = `date=${await open(IDEA)}`;
    expect(await wordsOn('travel')).toContain('Agenda — Day —, Lima');
  }, 30_000);

  const byId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;

  it.each([
    ['without dates', IDEA, ['Overview', 'Dashboard']],
    ['still loading', undefined, ['Overview', 'Dashboard']],
    ['with dates', DATED, ['Overview', 'Journey', 'Dashboard']],
  ])('Home links to the journey only when it is there: a trip %s', async (_kind, config, links) => {
    await open(config);
    await show(createElement((await import('@/components/home-section-nav')).default), /Overview/);
    expect([...document.querySelectorAll('nav .v')].map((el) => el.textContent)).toEqual(links);
  });

  it('the planner has no day number, and clearing speaks of the plan', async () => {
    await open(IDEA);
    expect(await wordsOn('planner')).not.toMatch(/\bDay 1\b/);
    await act(async () => byId('calendar-clear-day').click());
    expect(byId('calendar-clear-confirm').textContent).toContain(
      'This removes all 1 item in your plan. You can undo it right after.',
    );
  }, 30_000);

  describe('plans outside the dates, in the planner', () => {
    const outside = () => document.querySelector('[data-testid="calendar-outside"]');
    async function planner(config?: object) {
      await open(config);
      localStorage.setItem('nepal_japan_first_run_tour_seen', '1'); // the tour takes focus
      const { loadPlans, savePlans } = await import('@/lib/itinerary-storage');
      const plan = (id: string) => ({ id, title: id, category: 'free' as const });
      savePlans([
        ...loadPlans(),
        { date: '2027-05-20', city: 'La Paz', country: 'bo', items: [plan('late')] },
        { date: '2027-04-29', city: 'Lima', country: 'main', items: [plan('early'), plan('earlier')] },
        { date: '2027-04-28', city: 'Lima', country: 'main', items: [] },
      ]);
      await wordsOn('planner');
    }

    it.each([
      ['with dates', DATED, 'Outside your trip dates', 'Outside your dates · Lima, Peru'],
      ['without dates', IDEA, 'Plans that still have a date', 'Lima, Peru'],
    ])('are listed on a trip %s, and one press opens the day', async (_kind, config, title, line) => {
      await planner(config);
      expect(outside()?.querySelector('h3')?.textContent).toBe(title);
      expect([...outside()!.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
        'Thu, Apr 29 · 2 plans',
        'Thu, May 20 · 1 plan',
      ]);
      expect(byId('calendar-quick-add')).not.toBeNull();
      await act(async () => {
        byId('calendar-outside-2027-04-29').click();
        await new Promise((r) => requestAnimationFrame(r));
      });
      const heading = document.activeElement!;
      expect(heading.textContent).toBe('Thursday, April 29, 2027');
      expect(heading.nextElementSibling?.textContent).toBe(line);
      expect(document.body.textContent).not.toMatch(/Day 0|\b0 \/ /);
      expect(byId('calendar-quick-add')).toBeNull();
      expect(byId('calendar-item-early')).not.toBeNull();
      expect(document.querySelectorAll('[data-testid="day-strip"] [tabindex="0"]')).toHaveLength(1);
      await act(async () => byId('calendar-next-day').click());
      expect(byId('calendar-quick-add')).not.toBeNull();
    }, 30_000);

    it.each([
      ['that starts inside the dates of a trip', DATED, '2027-05-01'],
      ['on a trip without dates', IDEA, '2027-05-06'],
    ])('a stay %s keeps its last night when only its title is edited', async (_kind, config, date) => {
      await open(config);
      localStorage.setItem('nepal_japan_first_run_tour_seen', '1');
      const { loadPlans, savePlans } = await import('@/lib/itinerary-storage');
      savePlans([
        ...loadPlans().filter((d) => d.date !== date),
        { date, city: 'Lima', country: 'main', items: [{ id: 'stay', title: 'Night bus hotel', category: 'hotel', endDate: '2027-05-09' }] },
      ]);
      search = 'focus=stay';
      Element.prototype.scrollIntoView = () => {};
      await show(createElement((await import('@/components/calendar-planner')).default), /Night bus hotel/);
      await act(async () => byId('calendar-item-edit-stay').click());
      const input = document.querySelector<HTMLInputElement>('[data-testid="calendar-editor-title-input"]')!;
      const nights = document.querySelector<HTMLSelectElement>('[data-testid="calendar-editor-span-select"]')!;
      expect(nights.selectedOptions[0].textContent).toBe('Sunday, May 9, 2027');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Hotel Sol');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => byId('calendar-editor-save').click());
      const stored = loadPlans().find((d) => d.date === date)!.items;
      expect(stored).toMatchObject([{ title: 'Hotel Sol', endDate: '2027-05-09' }]);
    }, 30_000);

    it('are not listed while the trip is loading', async () => {
      await planner();
      expect(outside()).toBeNull();
    }, 30_000);
  });

  it('a place is added to your plan, from its card or from a link', async () => {
    await open(IDEA);
    const said = vi.spyOn((await import('sonner')).toast, 'success');
    const { default: AddDialog } = await import('@/components/add-to-itinerary-dialog');
    const draft = { title: 'Cusco market', category: 'food', sourceId: 'm1', sourceType: 'recommendation' } as const;
    await show(createElement(AddDialog, { open: true, draft, existingPlacements: [], onClose() {} }), /Cusco market/);
    await act(async () => byId('add-item-confirm').click());
    expect(said).toHaveBeenLastCalledWith('Added “Cusco market” to your plan');
    act(() => root!.unmount());

    const { default: ImportSheet } = await import('@/components/import-place-sheet');
    await show(createElement(ImportSheet, { open: true, onClose() {} }), /Name/);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(byId('import-place-name-input'), 'Salt flats');
      byId('import-place-name-input').dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => byId('import-place-toggle-plan').click());
    await act(async () => byId('import-place-confirm').click());
    expect(said).toHaveBeenLastCalledWith('Saved “Salt flats” and added it to your plan');
  }, 30_000);

  it('a drag over the only day is read out as your plan', async () => {
    const date = await open(IDEA);
    const { makeAnnouncements } = await import('@/hooks/use-calendar-dnd');
    const drop = { active: { id: 'x' }, over: { id: `day-${date}` } } as never;
    expect(makeAnnouncements([]).onDragEnd(drop)).toBe('item was dropped over your plan.');
  });

  describe('in Settings', () => {
    const NOTE = 'Plans without a date are not in the file.';
    const showData = async () =>
      show(createElement((await import('@/components/settings-panel')).DataGroup), /Export to calendar/);

    it('there is no calendar file without a dated plan, and clearing names no day count', async () => {
      await open(IDEA);
      await showData();
      const button = byId('settings-export-itinerary-ics');
      await vi.waitFor(() => expect(document.body.textContent).toContain(NOTE));
      expect(button.disabled).toBe(true);
      expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe(NOTE);
      await act(async () => byId('settings-clear-itinerary').click());
      expect(document.body.textContent).toContain('This removes every planned activity. On a shared trip');
    }, 30_000);

    it.each([
      ['loading', undefined],
      ['dated', DATED],
    ])('the calendar file of a %s trip has its dated plans only', async (_, config) => {
      await open(config);
      const { savePlans } = await import('@/lib/itinerary-storage');
      savePlans([
        { date: '2027-05-02', city: 'Lima', country: 'main', items: [{ id: 'i2', title: 'Ceviche class', category: 'food' }] },
        { date: '2099-12-31', city: 'Lima', country: 'main', items: [{ id: 'i1', title: 'Night bus', category: 'transportation' }] },
      ]);
      const files: Blob[] = [];
      Object.assign(URL, { createObjectURL: (b: Blob) => `blob:${files.push(b)}`, revokeObjectURL() {} });
      await showData();
      await vi.waitFor(() => expect(byId('settings-export-itinerary-ics').disabled).toBe(false));
      expect(document.body.textContent).toContain(NOTE);
      await act(async () => byId('settings-export-itinerary-ics').click());
      const text = await new Promise((done) => {
        const reader = new FileReader();
        reader.onload = () => done(reader.result);
        reader.readAsText(files[0]);
      });
      expect(text).toContain('SUMMARY:Ceviche class');
      expect(text).not.toMatch(/Night bus|2099/);
    }, 30_000);

    it('a dated trip has no note', async () => {
      await open(DATED);
      await showData();
      await vi.waitFor(() => expect(byId('settings-export-itinerary-ics').disabled).toBe(false));
      expect(document.body.textContent).not.toContain(NOTE);
      expect(byId('settings-export-itinerary-ics').hasAttribute('aria-describedby')).toBe(false);
    }, 30_000);
  });
});
