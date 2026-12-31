// @vitest-environment jsdom
// The passport, the recap and Home's numbers for a trip that is over.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { TripConfigBlock } from '@/core/trips/registry';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = '11111111-2222-4333-8444-555566667777';
const PLACES = { destinations: ['Lima', 'Cusco'], vibe: 'none', updatedAt: 0 };
const IN_2014: TripConfigBlock = {
  ...PLACES,
  start: '2014-07-01',
  end: '2014-07-03',
  stops: [{ date: '2014-07-01', city: 'Lima', countryCode: 'PE' }, { date: '2014-07-03', city: 'Cusco', countryCode: 'PE' }],
};
const YEAR_ONLY: TripConfigBlock = {
  ...PLACES,
  when: '2014',
  stops: [{ city: 'Lima', countryCode: 'PE' }, { city: 'Cusco', countryCode: 'PE' }],
};

const SCREENS: Record<string, [ready: RegExp, load: () => Promise<{ default: ComponentType }>]> = {
  passport: [/Stamps collected/, () => import('@/components/passport-stamps')],
  'recap header': [/Trip Story/, () => import('@/components/recap-header')],
  recap: [/(unlocks after|cover to cover).*Days lived|^This trip has no dates[^.]*\. Set them[^.]*\.$/, async () => {
    const { default: Story } = await import('@/components/trip-story-recap');
    const { default: Wrapped } = await import('@/components/wrapped-story');
    return { default: () => <><Story /><Wrapped /></> };
  }],
  home: [/Cities visited/, () => import('@/components/home-stat-row')],
};

let root: Root | undefined;
let host: HTMLElement;
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Fresh modules with this trip open, as after a page load. Without a config, the built-in trip. */
async function open(config?: TripConfigBlock) {
  vi.resetModules();
  localStorage.clear();
  if (config) {
    const registry = await import('@/core/trips/registry');
    registry.upsertKnownTrip(ID, 'Andes');
    registry.setTripConfig(ID, config);
    (await import('@/core/storage/gateway')).setActiveTripId(ID);
  }
  (await import('@/core/storage/gateway')).tourStore.markTourSeen();
  (await import('@/lib/token-auth')).signIn('tok-finished');
}

async function show(screen: string): Promise<string> {
  const [ready, load] = SCREENS[screen];
  const { default: Screen } = await load();
  const { ItineraryProvider } = await import('@/components/itinerary-provider');
  const { LazyMotion, domAnimation } = await import('framer-motion');
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <LazyMotion features={domAnimation}>
        <ItineraryProvider>
          <Screen />
        </ItineraryProvider>
      </LazyMotion>,
    ),
  );
  await vi.waitFor(
    async () => {
      await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
      expect(host.textContent).toMatch(ready);
    },
    { timeout: 20_000, interval: 10 },
  );
  return host.textContent!;
}
function close(): void {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T12:00:00Z') });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([
  ['with dates in 2014', IN_2014],
  ['with only a year', YEAR_ONLY],
  ['the built-in one', undefined],
])('a finished trip is never "not yet valid": %s', async (_kind, config) => {
  await open(config);
  for (const screen of Object.keys(SCREENS)) {
    const words = await show(screen);
    expect(words, screen).not.toMatch(/not yet valid|unlocks (once|after)|−/i);
    if (screen === 'passport') expect(words).toContain('Trip over');
    close();
  }
}, 90_000);

it('one with only a year shows the year, its country and no day', async () => {
  await open(YEAR_ONLY);
  const words = await show('passport');
  expect(byId('passport-visa-main')!.textContent).toBe('Lima × Cusco2014Trip over');
  expect(byId('passport-count')!.textContent).toBe('1country');
  expect(byId('passport-stamp-Peru')).not.toBeNull();
  expect(byId('passport-slots')).toBeNull();
  expect(words).not.toMatch(/2099|No date|The slots/);
  close();

  expect(await show('home')).not.toMatch(/Days travelled/);
  expect(byId('home-stat-live')!.textContent).toBe('2014Year');
  close();

  expect(await show('recap')).toBe('This trip has no dates. Set them to see its story day by day.');
  expect(byId('wrapped-story')).toBeNull();
}, 60_000);

it('its country is new once, and is not written to the lifetime record', async () => {
  await open(IN_2014);
  localStorage.setItem('tripPlannerPassportStamps', '[]');
  await show('passport');
  expect(byId('passport-stamp-Peru')!.dataset.fresh).toBe('true');
  expect(byId('passport-slots')).not.toBeNull();
  close();
  await show('passport');
  expect(byId('passport-stamp-Peru')!.dataset.fresh).toBeUndefined();
  expect(localStorage.getItem('tripPlannerLifetimeVisits')).toBeNull();
}, 60_000);

it('a trip still to come keeps "not yet valid", and one that began has arrived', async () => {
  const from = (start: string) => ({ ...IN_2014, start, end: '2027-05-09', stops: [{ date: start, city: 'Lima', countryCode: 'PE' }] });
  await open(from('2027-05-01'));
  expect(await show('passport')).toContain('T−89 · not yet valid');
  expect(byId('passport-count')!.textContent).toBe('0countries');
  close();
  expect(await show('recap')).toMatch(/Not yet valid.*unlocks after/);
  close();

  await open(from('2027-01-30'));
  expect(await show('passport')).toContain('Arrived');
}, 60_000);
