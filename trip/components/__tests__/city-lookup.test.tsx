// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import TravelModeMounts from '@/components/travel-mode-mounts';
import { DEFAULT_TRIP_ID, setActiveTripId } from '@/core/storage/gateway';
import { getKnownTrip, joinTrip, setTripConfig } from '@/core/trips/registry';

vi.mock('@/components/travel-mode-relaunch', () => ({ default: () => null }));
vi.mock('@/components/travel-arrival-toast', () => ({ default: () => null }));
vi.mock('@/components/visit-autocount', () => ({ default: () => null }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = '11111111-2222-4333-8444-555566667777';
const REPLY = {
  results: [
    {
      name: 'Cusco',
      latitude: -13.53188,
      longitude: -71.96701,
      feature_code: 'PPLA',
      country_code: 'PE',
      timezone: 'America/Lima',
      population: 428450,
    },
  ],
};

let root: Root;
const fetchMock = vi.fn(async () => new Response(JSON.stringify(REPLY)));
const setOnline = (value: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
const goOnline = async () => {
  setOnline(true);
  await act(async () => void window.dispatchEvent(new Event('online')));
};

async function mount(): Promise<void> {
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<TravelModeMounts />));
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('tripPlannerToken', 'Sam');
  localStorage.setItem('tripPlannerUserName', 'Sam');
  joinTrip(ID, 'Andes');
  setTripConfig(ID, {
    start: '2027-05-01',
    end: '2027-05-05',
    destinations: ['Cusco'],
    vibe: 'none',
    stops: [{ date: '2027-05-01', city: 'Cusco' }],
    updatedAt: 0,
  });
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('city lookup on load', () => {
  // The dynamic import has settled by the time a signed-out or built-in run would have fetched.
  const settle = () => act(async () => void (await import('@/lib/city-geocode')));

  it.each([
    ['signed out', () => localStorage.removeItem('tripPlannerToken')],
    ['on the built-in trip', () => setActiveTripId(DEFAULT_TRIP_ID)],
  ])('sends nothing %s', async (_label, arrange) => {
    arrange();
    await mount();
    await goOnline();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('finds the cities of a trip made offline once the connection is back', async () => {
    setOnline(false);
    await mount();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();

    await goOnline();
    await vi.waitFor(() =>
      expect(getKnownTrip(ID)?.config?.cityCoords).toEqual({ Cusco: { latitude: -13.53188, longitude: -71.96701 } }),
    );
    expect(getKnownTrip(ID)?.config?.stops?.[0]).toMatchObject({ tz: 'America/Lima', countryCode: 'PE' });

    await goOnline();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
