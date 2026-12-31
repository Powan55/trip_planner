// @vitest-environment jsdom
import { describe, it, expect, beforeEach, onTestFinished, vi } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { DayPlan } from '@/lib/trip-data';
import type { TripConfigBlock } from '@/core/trips/registry';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = 'trip-under-test';

/** A fresh module graph with this trip active, as after a page load. No config means the built-in trip. */
async function load(config?: unknown) {
  localStorage.clear();
  vi.resetModules();
  const registry = await import('@/core/trips/registry');
  if (config) {
    registry.setTripConfig(ID, config as TripConfigBlock);
    (await import('@/core/storage/gateway')).setActiveTripId(ID);
  }
  const trips = await import('@/core/trips');
  const dates = await import('@/core/dates');
  return {
    trip: trips.getActiveTrip(),
    stored: registry.getKnownTrip(ID)?.config,
    shells: trips.buildDayShells(trips.getActiveTrip()),
    ...dates,
    ...(await import('@/lib/journey-legs')),
    ...(await import('@/lib/city-palette')),
    ...(await import('@/lib/visit-autocount')),
  };
}

/** What the app shows for these stored days. */
async function shownPlans(days: DayPlan[]): Promise<DayPlan[]> {
  (await import('@/lib/itinerary-storage')).savePlans(days);
  const { useItinerary } = await import('@/hooks/use-itinerary');
  let plans: DayPlan[] = [];
  const Probe = () => {
    plans = useItinerary().plans;
    return null;
  };
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Probe)));
  act(() => root.unmount());
  return plans;
}

const day = (date: string, city: string, country: string): DayPlan => ({ date, city, country, items: [] });

const ONE_LEG = {
  start: '2027-03-01',
  end: '2027-03-06',
  destinations: ['Bali', 'Lombok'],
  vibe: 'beach',
  currency: 'JPY',
  updatedAt: 1000,
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
});

describe('trips without stored legs', () => {
  it('give the recorded output', async () => {
    const out: Record<string, unknown> = {};
    for (const [name, config, stale] of [
      ['built-in', undefined, [day('2026-12-09', 'JFK', 'nepal'), day('2026-12-20', 'Hakone', 'nepal')]],
      ['custom', ONE_LEG, [day('2027-03-05', 'Java', 'nepal')]],
      [
        'custom with stops',
        { ...ONE_LEG, stops: [{ date: '2027-03-03', city: 'Lombok' }, { date: '2027-03-05', city: 'Bali' }] },
        [day('2027-03-03', 'Java', 'main')],
      ],
    ] as const) {
      const t = await load(config);
      const around = ['2020-01-01', ...t.TRIP_DATES, '2090-01-01'];
      out[name] = {
        trip: JSON.stringify(t.trip),
        stored: JSON.stringify(t.stored),
        label: t.TRIP_DATE_LABEL,
        days: around.map((d) => `${d} ${t.getCityForDate(d)} / ${t.getCountryForDate(d)}`),
        shells: t.shells.map((s) => JSON.stringify(s)),
        journey: t.journeyLegs(),
        shades: around.map((d) => JSON.stringify(t.dayShade(d))),
        visits: t.allTripPlaces(),
        plans: await shownPlans([...stale]),
      };
    }
    await expect(JSON.stringify(out, null, 2) + '\n').toMatchFileSnapshot('./__fixtures__/trips-without-legs.json');
  });
});

const ANDES = {
  start: '2027-05-01',
  end: '2027-05-09',
  destinations: ['Lima', 'La Paz', 'Cusco'],
  vibe: 'none',
  currency: 'USD',
  legs: [
    { id: 'main', name: 'Peru', currency: 'PEN' },
    { id: 'bo', name: 'Bolivia', currency: 'BOB' },
  ],
  stops: [
    { date: '2027-05-01', city: 'Lima', legId: 'main' },
    { date: '2027-05-04', city: 'La Paz', legId: 'bo' },
    { date: '2027-05-07', city: 'Cusco', legId: 'main' },
  ],
  updatedAt: 1000,
};

const EUROPE = {
  ...ANDES,
  destinations: ['Porto', 'Madrid', 'Paris'],
  legs: [
    { id: 'main', name: 'Portugal', currency: 'EUR' },
    { id: 'es', name: 'Spain', currency: 'EUR' },
    { id: 'fr', name: 'France', currency: 'EUR' },
    { id: 'it', name: 'Italy', currency: 'EUR' },
  ],
  stops: [
    { date: '2027-05-03', city: 'Porto' },
    { date: '2027-05-04', city: 'Madrid', legId: 'es' },
    { date: '2027-05-06', city: 'Paris', legId: 'fr' },
  ],
};

const placeOn = (t: Awaited<ReturnType<typeof load>>, d: string) => `${t.getCityForDate(d)} / ${t.getCountryForDate(d)}`;
const spans = (t: Awaited<ReturnType<typeof load>>) => t.trip.legs.map((l) => `${l.id} ${l.start} ${l.end} ${l.fallbackCity}`);

describe('a trip that returns to its first country', () => {
  it('places every day by its stop and counts each day once', async () => {
    const t = await load(ANDES);
    expect(t.shells.map((s) => `${s.date.slice(8)} ${s.city} / ${s.country}`)).toEqual([
      '01 Lima / main', '02 Lima / main', '03 Lima / main',
      '04 La Paz / bo', '05 La Paz / bo', '06 La Paz / bo',
      '07 Cusco / main', '08 Cusco / main', '09 Cusco / main',
    ]);
    expect(spans(t)).toEqual(['main 2027-05-01 2027-05-09 Lima', 'bo 2027-05-04 2027-05-06 La Paz']);

    const journey = t.journeyLegs();
    expect(journey.map((l) => [l.label, l.days, l.cities])).toEqual([
      ['Peru', 6, ['Lima', 'Cusco']],
      ['Bolivia', 3, ['La Paz']],
    ]);
    expect(journey.reduce((n, l) => n + l.days, 0)).toBe(9);

    expect(t.trip.legs.map((l) => l.currency)).toEqual(['PEN', 'BOB']);
    expect(t.dayShade('2027-05-07').legIndex).toBe(0);
    expect(t.dayShade('2027-05-05').legIndex).toBe(1);
  });

  it('shows the stop on a stored day that says otherwise, only inside the trip', async () => {
    await load(ANDES);
    const plans = await shownPlans([
      day('2027-04-20', 'Miami', 'main'),
      day('2027-05-05', 'Lima', 'main'),
      day('2027-05-08', '', 'gone'),
    ]);
    expect(plans.map((p) => [p.city, p.country])).toEqual([['Miami', 'main'], ['La Paz', 'bo'], ['Cusco', 'main']]);
  });
});

describe('the dates shown for a leg', () => {
  const CHILE = { id: 'cl', name: 'Chile', currency: 'CLP' };
  const PERU_DATES = 'Sat, May 1 – Mon, May 3 and Fri, May 7 – Sun, May 9';

  async function render(ui: ReactElement, ready: RegExp) {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    (await import('@/lib/token-auth')).signIn('tok-legs');
    const { ItineraryProvider } = await import('@/components/itinerary-provider');
    const { LazyMotion, domAnimation } = await import('framer-motion');
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    onTestFinished(() => {
      act(() => root.unmount());
      document.body.replaceChildren();
      vi.unstubAllGlobals();
    });
    await act(async () =>
      root.render(createElement(LazyMotion, { features: domAnimation, children: createElement(ItineraryProvider, null, ui) })),
    );
    await vi.waitFor(async () => {
      await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
      expect(document.body.textContent).toMatch(ready);
    }, 10_000);
  }

  it('list each visit, a one-day visit as one date, and nothing for a leg no stop reaches', async () => {
    const t = await load({ ...ANDES, legs: [...ANDES.legs, CHILE] });
    expect(['main', 'bo', 'cl'].map(t.legDates)).toEqual([PERU_DATES, 'Tue, May 4 – Thu, May 6', '']);
    const short = await load({ ...ANDES, end: '2027-05-07' });
    expect(short.legDates('main')).toBe('Sat, May 1 – Mon, May 3 and Fri, May 7');
  });

  it('are the first and last day of each leg on the built-in trip', async () => {
    const t = await load();
    expect(t.trip.legs.map((l) => t.legDates(l.id))).toEqual(
      t.trip.legs.map((l) => `${t.formatDate(l.start)} – ${t.formatDate(l.end)}`),
    );
  });

  it('are on the budget cards', async () => {
    await load({ ...ANDES, legs: [...ANDES.legs, CHILE] });
    await render(createElement((await import('@/components/budget-panel')).default), /Peru leg/);
    const subtitles = [...document.querySelectorAll('h3')]
      .filter((h) => / leg$/.test(h.textContent ?? ''))
      .map((h) => h.nextElementSibling?.textContent);
    expect(subtitles).toEqual([`${PERU_DATES} · Lima`, 'Tue, May 4 – Thu, May 6 · La Paz', 'No days yet']);
  }, 30_000);

  it('are on the Home journey bar', async () => {
    await load(ANDES);
    await render(createElement((await import('@/components/home-journey-bar')).default), /The journey/);
    expect(document.querySelector('[data-testid="home-journey-leg-main"] .mt')?.textContent).toBe(PERU_DATES);
  }, 30_000);

  it('do not hide saved places: every leg is in one list, known or not', async () => {
    await load(ANDES);
    (await import('@/core/places/storage')).saveMyPlaces(
      ['main', 'bo', 'gone'].map((legId) => ({ id: legId, name: `Place ${legId}`, legId, addedAt: '2027-01-01T00:00:00.000Z' })),
    );
    await render(createElement((await import('@/components/custom-trip-my-places')).default), /My places/);
    expect([...document.querySelectorAll('[data-testid^="myplace-card-"]')].map((c) => c.getAttribute('data-testid'))).toEqual([
      'myplace-card-main', 'myplace-card-bo', 'myplace-card-gone',
    ]);
    expect([...document.querySelectorAll('h2')].filter((h) => h.textContent?.includes('My places'))).toHaveLength(1);
  }, 30_000);
});

describe('a trip over three countries', () => {
  it('uses the first leg before the first stop and for a stop without a leg, and the last stop after the end', async () => {
    const t = await load(EUROPE);
    expect(['2020-01-01', '2027-05-01', '2027-05-03', '2027-05-04', '2027-05-06', '2090-01-01'].map((d) => placeOn(t, d))).toEqual([
      'Porto / main', 'Porto / main', 'Porto / main', 'Madrid / es', 'Paris / fr', 'Paris / fr',
    ]);
    expect(t.journeyLegs().map((l) => [l.id, l.days])).toEqual([['main', 3], ['es', 2], ['fr', 4]]);
  });

  it('gives a leg no stop reaches the whole trip, and keeps stops outside the trip out of the spans', async () => {
    const t = await load({
      ...EUROPE,
      stops: [
        { date: '2027-04-01', city: 'Porto', legId: 'it' },
        { date: '2027-04-20', city: 'Madrid', legId: 'es' },
        { date: '2027-05-05', city: 'Paris', legId: 'fr' },
        { date: '2027-06-01', city: 'Porto', legId: 'main' },
      ],
    });
    expect(spans(t)).toEqual([
      'main 2027-05-01 2027-05-09 Porto',
      'es 2027-05-01 2027-05-04 Madrid',
      'fr 2027-05-05 2027-05-09 Paris',
      'it 2027-05-01 2027-05-09 Porto',
    ]);
    expect(t.journeyLegs().map((l) => [l.id, l.days])).toEqual([['es', 4], ['fr', 5]]);
  });

  it('stays on the first leg when there are no stops', async () => {
    const t = await load({ ...EUROPE, stops: undefined });
    expect(placeOn(t, '2027-05-08')).toBe('Porto / main');
    expect(t.journeyLegs().map((l) => [l.id, l.days])).toEqual([['main', 9]]);
  });
});

describe('stored legs are cleaned', () => {
  const clean = async (over: object) => (await import('@/core/trips/registry')).sanitizeTripConfig({ ...ANDES, ...over })!;
  const leg = (id: unknown, name: unknown = 'X', currency: unknown = 'EUR') => ({ id, name, currency });

  it('refuses ids that are not safe keys and path segments, and keeps the first of a pair', async () => {
    const bad = ['constructor', '__proto__', 'toString', '__x__', 'a.b', 'a/b', 'a b', '.', '..', '', 'x'.repeat(41), 7, null];
    const out = await clean({
      legs: [...bad.map((id) => leg(id)), null, 'x', leg('ok', 'First'), leg('ok', 'Second'), leg('x'.repeat(40))],
      stops: [
        { date: '2027-05-01', city: 'Lima', legId: 'constructor' },
        { date: '2027-05-02', city: 'Lima', legId: 'ok' },
        { date: '2027-05-03', city: 'Lima', legId: 'gone' },
      ],
    });
    expect(out.legs).toEqual([leg('ok', 'First'), leg('x'.repeat(40))]);
    expect(out.stops).toEqual([
      { date: '2027-05-01', city: 'Lima' },
      { date: '2027-05-02', city: 'Lima', legId: 'ok' },
      { date: '2027-05-03', city: 'Lima' },
    ]);
  });

  it('keeps a leg with a bad name or currency', async () => {
    const legs = [leg('a', ' ', 'PEN'), leg('b', 7, null), leg('c', 'Chile', '')];
    expect((await clean({ legs, currency: 'JPY' })).legs).toEqual([
      leg('a', 'a', 'PEN'), leg('b', 'b', 'JPY'), leg('c', 'Chile', 'JPY'),
    ]);
    expect((await clean({ legs: [leg('b', 'B', 7)], currency: undefined })).legs).toEqual([leg('b', 'B', 'USD')]);
  });

  it('leaves no key when none survive, and stops at 50', async () => {
    for (const legs of [[], [leg('a.b')], 'x', { main: leg('main') }]) expect('legs' in (await clean({ legs }))).toBe(false);
    expect((await clean({ legs: Array.from({ length: 60 }, (_, i) => leg(`l${i}`)) })).legs).toHaveLength(50);
  });

  it('gives identical text twice and from another key order, with unknown fields kept', async () => {
    const legs = [{ countryCode: 'PE', ...ANDES.legs[0], big: 'x'.repeat(2_000) }, { currency: 'BOB', id: 'bo' }];
    const stops = ANDES.stops.map((s) => ({ tz: 'America/Lima', ...s, nights: 3 }));
    const once = await clean({ legs, stops, homeTz: 'America/New_York' });
    expect(once.legs![0]).toEqual({ ...ANDES.legs[0], countryCode: 'PE' });
    expect(once.stops![1]).toEqual({ ...ANDES.stops[1], tz: 'America/Lima', nights: 3 });
    const text = JSON.stringify(once);
    expect(JSON.stringify(await clean(JSON.parse(text)))).toBe(text);
    const reversed = Object.fromEntries(Object.entries(JSON.parse(text)).reverse());
    const { sanitizeTripConfig } = await import('@/core/trips/registry');
    expect(JSON.stringify(sanitizeTripConfig(reversed))).toBe(text);
  });
});

describe('the lifetime record', () => {
  it('takes a country from the stop, not from the leg\'s name', async () => {
    const [lima, laPaz, cusco] = ANDES.stops;
    const t = await load({
      ...ANDES,
      legs: [ANDES.legs[0], { id: 'bo', name: 'Altiplano week', currency: 'BOB' }],
      stops: [{ ...lima, countryCode: 'PE' }, { ...laPaz, countryCode: 'BO' }, cusco],
    });
    expect(t.allTripPlaces()).toEqual([
      { city: 'Lima', country: 'Peru' },
      { city: 'La Paz', country: 'Bolivia' },
      { city: 'Cusco', country: '' },
    ]);
  });
});
