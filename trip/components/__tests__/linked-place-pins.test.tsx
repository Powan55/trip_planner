// @vitest-environment jsdom
// Map, Travel and Plan each draw an item that only links to a saved place.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { MyPlace } from '@/core/places/model';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));
const dayStops = vi.hoisted(() => ({ last: null as unknown }));
vi.mock('@/components/plan-day-map', () => ({
  default: (props: { dayStops: unknown }) => {
    dayStops.last = props.dayStops;
    return null;
  },
}));
vi.mock('@/components/trip-map', () => ({ default: () => null, CATEGORY_STYLES: {} }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = '11111111-2222-4333-8444-555566667777';
const DAY = '2027-05-01';
const PLACE: MyPlace = { id: 'p1', name: 'Corner cafe', legId: 'main', addedAt: '2026-07-01T00:00:00.000Z', lat: 10, lng: 20 };

let screens: { map: ComponentType; travel: ComponentType<{ date: string }>; plan: ComponentType };
let wrap: (ui: React.ReactElement) => React.ReactElement;
let storage: typeof import('@/lib/itinerary-storage');
let places: typeof import('@/core/places/storage');

beforeAll(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  Element.prototype.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
  // The trip has to be open before any module reads its dates.
  const registry = await import('@/core/trips/registry');
  registry.upsertKnownTrip(ID, 'Harbour towns');
  registry.setTripConfig(ID, { destinations: ['Portville'], vibe: 'none', updatedAt: 5, start: DAY, end: '2027-05-03' });
  (await import('@/core/storage/gateway')).setActiveTripId(ID);
  (await import('@/lib/token-auth')).signIn('tok-linked');
  storage = await import('@/lib/itinerary-storage');
  places = await import('@/core/places/storage');
  screens = {
    map: (await import('@/components/map-section')).default,
    travel: (await import('@/components/travel-day-map')).default,
    plan: (await import('@/components/calendar-planner')).default,
  };
  const { ItineraryProvider } = await import('@/components/itinerary-provider');
  const { LazyMotion, domAnimation } = await import('framer-motion');
  wrap = (ui) => createElement(LazyMotion, { features: domAnimation, children: createElement(ItineraryProvider, null, ui) });
}, 30_000);

let root: Root;
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
async function show(ui: React.ReactElement) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(wrap(ui)));
  await settle();
}
async function click(id: string) {
  await vi.waitFor(async () => {
    await settle();
    expect(byId(id)).not.toBeNull();
  });
  await act(async () => byId(id)!.click());
  await settle();
}
async function movePlace(at: { lat: number; lng: number }) {
  const { MY_PLACES_CHANGED_EVENT } = await import('@/core/storage/events');
  await act(async () => {
    places.saveMyPlaces([{ ...PLACE, ...at }]);
    window.dispatchEvent(new CustomEvent(MY_PLACES_CHANGED_EVENT));
  });
}

beforeEach(() => {
  places.saveMyPlaces([PLACE]);
  storage.savePlans([
    { date: DAY, city: 'Portville', country: 'main', items: [{ id: 'i1', title: 'Coffee', category: 'food', sourceId: 'myplace-p1' }] },
  ]);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  dayStops.last = null;
});

describe('an item that only links to a saved place', () => {
  it('Map lists it as exact', async () => {
    await show(createElement(screens.map));
    await click(`map-day-target-${DAY}`);
    expect(byId('map-day-order-stop-i1')!.dataset).toMatchObject({ placement: 'exact', via: 'place', markerId: 'i1' });
  });

  it('Map follows the place when it changes', async () => {
    storage.savePlans([
      {
        date: DAY,
        city: 'Portville',
        country: 'main',
        items: [
          { id: 'i0', title: 'Start', category: 'food', startMinutes: 540, lat: 10, lng: 20 },
          { id: 'i1', title: 'Coffee', category: 'food', startMinutes: 600, sourceId: 'myplace-p1' },
        ],
      },
    ]);
    await show(createElement(screens.map));
    await click(`map-day-target-${DAY}`);
    const before = byId('map-day-order-seg-i1')?.textContent;
    await movePlace({ lat: 11, lng: 20 });
    expect(byId('map-day-order-seg-i1')?.textContent).toContain('111');
    expect(before ?? '').not.toContain('111');
  });

  it('Travel counts it as a stop and follows the place', async () => {
    await show(createElement(screens.travel, { date: DAY }));
    expect(byId('travel-day-map')!.dataset).toMatchObject({ stopCount: '1', stopIds: 'i1' });
    await movePlace({ lat: 95, lng: 20 });
    expect(byId('travel-day-map')!.dataset.stopCount).toBe('0');
  });

  it('Plan offers "show on map", draws the stop and follows the place', async () => {
    await show(createElement(screens.plan));
    await click('plan-map-toggle');
    expect(byId('calendar-item-locate-i1')).not.toBeNull();
    await vi.waitFor(async () => {
      await settle();
      expect(dayStops.last).toMatchObject([{ marker: { id: 'i1', lat: 10, lng: 20 } }]);
    });
    await movePlace({ lat: 11, lng: 20 });
    expect(dayStops.last).toMatchObject([{ marker: { lat: 11, lng: 20 } }]);
  });

  it("the editor's maps link uses the place, and saving copies nothing onto the item", async () => {
    await show(createElement(screens.plan));
    await click('calendar-item-edit-i1');
    expect(byId('calendar-editor-maps-link')!.getAttribute('href')).toContain('query=10,20');
    expect(byId('calendar-editor-pin-value')).toBeNull();
    await click('calendar-editor-save');
    const [item] = storage.loadPlans().find((d) => d.date === DAY)!.items;
    expect(item).toMatchObject({ id: 'i1', sourceId: 'myplace-p1' });
    expect(item.lat).toBeUndefined();
    expect(item.lng).toBeUndefined();
  });
});
