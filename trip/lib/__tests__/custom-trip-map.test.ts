// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react-dom/test-utils';
import { createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DayPlan, ItineraryItem } from '@/lib/trip-data';

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_BASE_PATH = '/site';
  return { mapOptions: [] as Record<string, unknown>[], plans: [] as unknown[] };
});

// The constructor options are all these tests need, so the fake map stops there.
vi.mock('maplibre-gl', () => ({
  getVersion: () => '0',
  setWorkerUrl: () => {},
  Map: class {
    constructor(options: Record<string, unknown>) {
      h.mapOptions.push(options);
      throw new Error('no WebGL here');
    }
  },
}));
vi.mock('@/components/itinerary-provider', () => ({
  useItineraryContext: () => ({ plans: h.plans, addItem: () => {}, findPlacements: () => [] }),
}));

import TripMap, { ItineraryStopPopupContent } from '@/components/trip-map';
import MapSection from '@/components/map-section';
import { MAP_MARKERS } from '@/lib/map-data';
import '@/lib/curated-markers';
import { cityCoord } from '@/lib/city-coords';
import { TRIP_DATES } from '@/core/dates';
import { buildItineraryPlacements, matchMarker, placementStops, resolvePlacement } from '@/lib/itinerary-map';
import { setTripConfig } from '@/core/trips/registry';
import { DEFAULT_TRIP_ID, setActiveTripId, setKnownTripsRaw } from '@/core/storage/gateway';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TRIP_ID = 'trip-lisbon';
const LISBON = { latitude: 38.7223, longitude: -9.1393 };
const LIMA = { latitude: -12.0464, longitude: -77.0428 };
const SICILY = { latitude: 37.0755, longitude: 15.2866 };
const WORLD = [
  [-170, -55],
  [190, 72],
];
const TITLES = ['Shibuya sushi bar', 'Garden of Dreams concert', 'Hakone restaurant'];

const config = (cityCoords?: unknown, destinations = ['Lisbon']) => ({
  start: '2027-05-01',
  end: '2027-05-05',
  destinations,
  vibe: 'city',
  updatedAt: 1,
  ...(cityCoords ? { cityCoords } : {}),
});
const saveCities = (
  cityCoords: Record<string, { latitude: number; longitude: number }>,
  destinations = Object.keys(cityCoords),
) => setTripConfig(TRIP_ID, config(cityCoords, destinations) as Parameters<typeof setTripConfig>[1]);
const box = (...cities: { latitude: number; longitude: number }[]) => [
  [Math.min(...cities.map((c) => c.longitude)), Math.min(...cities.map((c) => c.latitude))],
  [Math.max(...cities.map((c) => c.longitude)), Math.max(...cities.map((c) => c.latitude))],
];

const item = (over: Partial<ItineraryItem>): ItineraryItem => ({
  id: 'i1',
  title: 'Dinner',
  category: 'food',
  ...over,
});
const day = (city: string, items: ItineraryItem[] = []): DayPlan => ({
  date: '2027-05-01',
  city,
  country: 'main',
  items,
});

let root: Root | null = null;
let container: HTMLElement;

async function render(el: ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(el);
  });
  await act(async () => {
    await vi.waitFor(() => expect(h.mapOptions).toHaveLength(1));
  });
  return h.mapOptions[0];
}
const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => {
  localStorage.clear();
  setActiveTripId(TRIP_ID);
  h.mapOptions.length = 0;
  h.plans = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('placing items on a custom trip', () => {
  it.each(TITLES)('"%s" is never pinned at the built-in place it resembles', (title) => {
    const plan = item({ title });
    expect(matchMarker(plan)).toBeNull();
    expect(resolvePlacement(plan, day('Lisbon')).kind).toBe('none');

    saveCities({ Lisbon: LISBON });
    expect(resolvePlacement(plan, day('Lisbon'))).toMatchObject({
      kind: 'approximate',
      via: 'city',
      lat: LISBON.latitude,
      lng: LISBON.longitude,
    });
  });

  it.each(TITLES)('"%s" keeps its exact pin on the built-in trip', (title) => {
    setActiveTripId(DEFAULT_TRIP_ID);
    expect(resolvePlacement(item({ title }), day('Kathmandu'))).toMatchObject({
      kind: 'exact',
      via: 'name',
    });
  });

  it('an item added from a curated place falls back to its city', () => {
    saveCities({ Lisbon: LISBON });
    const plan = item({ sourceId: MAP_MARKERS[0].id });
    expect(matchMarker(plan)).toBeNull();
    expect(resolvePlacement(plan, day('Lisbon'))).toMatchObject({ kind: 'approximate', via: 'city' });
  });

  it('an item added from a curated place is exact on the built-in trip', () => {
    setActiveTripId(DEFAULT_TRIP_ID);
    const mk = MAP_MARKERS[0];
    expect(resolvePlacement(item({ sourceId: mk.id }), day('Kathmandu'))).toMatchObject({
      kind: 'exact',
      via: 'source',
      lat: mk.lat,
      lng: mk.lng,
    });
  });

  it('a location that equals a built-in area name is ignored', () => {
    const p = resolvePlacement(item({ location: MAP_MARKERS[0].area }), day('Lisbon'));
    expect(p.kind).toBe('none');
  });

  it('saved city coordinates beat the static table, which still fills the gaps', () => {
    const kyoto = cityCoord('Kyoto')!;
    saveCities({ Syracuse: SICILY });
    expect(resolvePlacement(item({}), day('Syracuse'))).toMatchObject({
      lat: SICILY.latitude,
      lng: SICILY.longitude,
    });
    expect(resolvePlacement(item({}), day('Kyoto'))).toMatchObject({
      lat: kyoto.latitude,
      lng: kyoto.longitude,
    });
  });
});

describe('the opening view with no markers', () => {
  const open = () => render(createElement(TripMap, { markers: [] }));

  it('built-in trip: both countries, free to zoom out to its whole route', async () => {
    setActiveTripId(DEFAULT_TRIP_ID);
    expect(await open()).toMatchObject({
      bounds: [
        [83, 27],
        [141, 36.5],
      ],
      minZoom: 0,
    });
  });

  it('custom trip: its saved cities, free to zoom right out', async () => {
    saveCities({ Lisbon: LISBON, Lima: LIMA });
    expect(await open()).toMatchObject({ bounds: box(LISBON, LIMA), minZoom: 0 });
  });

  it('custom trip with nothing saved: its cities from the static table', async () => {
    saveCities({}, ['Kyoto']);
    expect(await open()).toMatchObject({ bounds: box(cityCoord('Kyoto')!), minZoom: 0 });
  });

  it('custom trip with some cities saved: saved first, the static table for the rest', async () => {
    saveCities({ Syracuse: SICILY }, ['Syracuse', 'Kyoto', 'Atlantis']);
    expect(await open()).toMatchObject({ bounds: box(SICILY, cityCoord('Kyoto')!) });
  });

  it('custom trip with no known city, or no config yet: the world', async () => {
    expect(await open()).toMatchObject({ bounds: WORLD, minZoom: 0 });
    act(() => root!.unmount());
    h.mapOptions.length = 0;
    saveCities({}, ['Atlantis']);
    expect(await open()).toMatchObject({ bounds: WORLD, minZoom: 0 });
  });

  it.each([
    ['only the good city', ['Lisbon', 'Porto', 'Faro'], { Lisbon: LISBON, Porto: { latitude: 'x' }, Faro: { latitude: 999, longitude: 0 } }, box(LISBON)],
    ['the static city when there is one', ['Kyoto'], { Kyoto: null }, box(cityCoord('Kyoto')!)],
    ['the world when none are usable', ['Porto'], { Porto: { latitude: null, longitude: 1 } }, WORLD],
    ['the world when it is not a map', ['Porto'], 'junk', WORLD],
  ])('malformed saved coordinates frame %s', async (_name, cities, coords, bounds) => {
    setKnownTripsRaw(
      JSON.stringify([{ id: TRIP_ID, name: 'Lisbon', joinedAt: 1, config: config(coords, cities) }]),
    );
    expect(await open()).toMatchObject({ bounds });
  });
});

describe('the map page on a custom trip', () => {
  it('finds a trip city that only has saved coordinates', async () => {
    saveCities({ Lisbon: LISBON });
    h.plans = [day('Lisbon')];
    await render(createElement(MapSection));
    act(() => byId('map-search-toggle')!.click());
    const input = byId('map-search-input') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'lis');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(byId('map-search-result-city-lisbon')).not.toBeNull();
  });

  it('the "set one" link for an unplaced item includes the base path', async () => {
    h.plans = [{ ...day('Lisbon', [item({})]), date: TRIP_DATES[0] }];
    await render(createElement(MapSection));
    act(() => byId(`map-day-target-${TRIP_DATES[0]}`)!.click());
    expect(byId('map-day-order-locate-i1')!.getAttribute('href')).toBe('/site/plan/');
  });

  it('the "set an exact pin" link on an approximate stop includes the base path', () => {
    const [stop] = placementStops(buildItineraryPlacements([day('Kyoto', [item({})])]));
    container = document.createElement('div');
    root = createRoot(container);
    act(() => root!.render(createElement(ItineraryStopPopupContent, { stop })));
    expect(byId('map-stop-set-pin')!.getAttribute('href')).toBe('/site/plan/');
  });
});
