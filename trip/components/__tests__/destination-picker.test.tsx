// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const pushTripMeta = vi.hoisted(() => vi.fn(async (_id: string, _meta: { config?: unknown }) => {}));
vi.mock('@/lib/trips-remote', () => ({
  seedAccountDocs: async () => {},
  pushTripList: async () => {},
  pushTripMeta,
  fetchTripMeta: async () => undefined,
  subscribeTripList: () => () => {},
  createTripDoc: async () => {},
}));

import TripsHub from '@/components/trips-hub';
import { listKnownTrips } from '@/core/trips/registry';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (
  name: string,
  admin1: string | undefined,
  country_code: string,
  timezone: string,
  latitude: number,
  longitude: number,
  feature_code = 'PPL',
) => ({ name, admin1, country_code, timezone, latitude, longitude, feature_code });

const REPLIES: Record<string, unknown[]> = {
  Cusco: [
    row('Cusco', 'Cuzco Department', 'PE', 'America/Lima', -13.53188, -71.96701, 'PPLA'),
    row('Cusco Airport', 'Cuzco Department', 'PE', 'America/Lima', -13.53572, -71.93878, 'AIRP'),
  ],
  Springfield: [
    row('Springfield', 'Missouri', 'US', 'America/Chicago', 37.21533, -93.29824),
    row('Springfield', 'Illinois', 'US', 'America/Chicago', 39.80172, -89.64371),
  ],
  Peru: [
    row('Peru', undefined, 'PE', 'America/Lima', -10, -75.25, 'PCLI'),
    row('Peru', 'Indiana', 'US', 'America/Indiana/Indianapolis', 40.75365, -86.06888, 'PPLA2'),
  ],
  'Hong Kong': [
    row('Hong Kong', undefined, 'HK', 'Asia/Hong_Kong', 22.27832, 114.17469, 'PPLC'),
    row('Hong Kong', undefined, 'HK', 'Asia/Hong_Kong', 22.25, 114.16667, 'PCLS'),
    row('Hong Kong', undefined, 'HK', 'Asia/Hong_Kong', 22.26, 114.18, 'ISL'),
    { name: 'Hong Kong', latitude: 1, longitude: 1, feature_code: 'PPL' },
  ],
};

const fetchMock = vi.fn<typeof fetch>();
let container: HTMLDivElement;
let root: Root;

const at = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const box = () => at<HTMLInputElement>('trips-hub-create-destinations');
const texts = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent?.trim());
const options = () => texts('[role="option"]');
const chosen = () => texts('[data-testid="destination-name"]');
const status = () => at('destination-status').textContent;
const asked = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('name'));

function setValue(el: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const type = (value: string) => act(async () => setValue(box(), value));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const search = async (value: string) => {
  await type(value);
  await wait(300);
};
/** False when the form handled the key itself. */
async function press(key: string, init: KeyboardEventInit = {}): Promise<boolean> {
  let native = true;
  await act(async () => {
    native = box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
  return native;
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem('tripPlannerToken', 'Sam');
  localStorage.setItem('tripPlannerUserName', 'Sam');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  pushTripMeta.mockClear();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url) =>
    Response.json({ results: REPLIES[new URL(String(url)).searchParams.get('name')!] }),
  );
  vi.stubGlobal('fetch', fetchMock);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<TripsHub />));
  await act(async () => box().focus());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function createTrip() {
  await act(async () => {
    setValue(at<HTMLInputElement>('trips-hub-create-name'), 'Two weeks away');
    setValue(at<HTMLInputElement>('trips-hub-create-start'), '2027-02-01');
    setValue(at<HTMLInputElement>('trips-hub-create-end'), '2027-02-08');
  });
  vi.useRealTimers();
  await act(async () => {
    at<HTMLButtonElement>('trips-hub-create').click();
    await vi.waitFor(() => expect(pushTripMeta).toHaveBeenCalled());
  });
  return listKnownTrips().find((t) => t.name === 'Two weeks away')!.config!;
}

describe('picking a destination', () => {
  it('stores and shares what was picked with the keyboard', async () => {
    await search('Cusco');
    expect(options()).toEqual(['Cusco Cuzco Department, Peru']);
    expect(box().getAttribute('aria-activedescendant')).toBeNull();
    await press('ArrowDown');
    const option = document.getElementById(box().getAttribute('aria-activedescendant')!);
    expect(option?.getAttribute('aria-selected')).toBe('true');
    expect(await press('Enter')).toBe(false);
    expect(chosen()).toEqual(['Cusco Cuzco Department, Peru']);
    expect(box().value).toBe('');
    expect(status()).toBe('Added Cusco.');

    const config = await createTrip();
    const stop = {
      date: '2027-02-01', city: 'Cusco', tz: 'America/Lima', countryCode: 'PE', lat: -13.53188, lng: -71.96701,
    };
    const cityCoords = { Cusco: { latitude: -13.53188, longitude: -71.96701 } };
    expect(config).toMatchObject({ destinations: ['Cusco'], stops: [stop], cityCoords });
    expect(pushTripMeta.mock.calls[0][1].config).toMatchObject({ destinations: ['Cusco'], stops: [stop], cityCoords });
    expect(asked()).toEqual(['Cusco']);
  });

  it('picks by click', async () => {
    await search('Springfield');
    await act(async () => document.querySelectorAll<HTMLElement>('[role="option"]')[1].click());
    expect(chosen()).toEqual(['Springfield Illinois, United States']);
  });

  it('keeps two places of one name apart, and a return visit together', async () => {
    for (const downs of [1, 2, 1]) {
      await search('Springfield');
      for (let i = 0; i < downs; i++) await press('ArrowDown');
      await press('Enter');
    }
    const config = await createTrip();
    expect(config.destinations).toEqual(['Springfield', 'Springfield, Illinois', 'Springfield']);
    expect(config.stops?.map((s) => s.lat)).toEqual([37.21533, 39.80172, 37.21533]);
  });

  it('fills in the name that was typed before, and keeps its place in the list and its days', async () => {
    await type('springfield, Lima');
    await press('Enter');
    const days = document.querySelector<HTMLInputElement>('input[type="number"]')!;
    await act(async () => setValue(days, '5'));
    await search('Springfield');
    await press('ArrowUp');
    await press('Enter');
    expect(chosen()[0]).toBe('springfield Illinois, United States');
    expect(chosen()).toHaveLength(2);
    expect(document.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe('5');
    expect(status()).toBe('Found springfield.');
    expect(box().value).toBe('');
  });

  it('gives a picked place its own name when the same one was typed twice, or found somewhere else', async () => {
    await type('Springfield, Springfield');
    await press('Enter');
    await search('Springfield');
    await press('ArrowUp');
    await press('Enter');
    expect(chosen().slice(0, 2).every((c) => c!.includes('Not found yet.'))).toBe(true);
    expect(chosen()[2]).toBe('Springfield, Illinois United States');
  });

  it('shows one line for places that read the same, and none for one that does not say where it is', async () => {
    await search('Hong Kong');
    expect(options()).toEqual(['Hong Kong Hong Kong']);
  });

  it('offers no country and reads none in a typed name: a plan needs a place to stay', async () => {
    await search('Peru');
    expect(options()).toEqual(['Peru Indiana, United States']);
    await press('Enter');
    expect(chosen()[0]).toMatch(/^Peru Not found yet\./);
    expect((await createTrip()).stops).toEqual([{ date: '2027-02-01', city: 'Peru' }]);
  });
});

describe('typing without picking', () => {
  it('adds the text on Enter without submitting, and stores nothing but the names', async () => {
    await search('Cusco');
    expect(options()).toHaveLength(1);
    expect(await press('Enter')).toBe(false);
    await type('Lima, Arequipa');
    await press('Enter');
    expect(listKnownTrips().some((t) => t.config)).toBe(false);
    expect(chosen()).toEqual(
      ['Cusco', 'Lima', 'Arequipa'].map(
        (city) => `${city} Not found yet. No weather, map position or time zone until it is.`,
      ),
    );
    fetchMock.mockRejectedValue(new Error('down'));
    const config = await createTrip();
    expect(config.destinations).toEqual(['Cusco', 'Lima', 'Arequipa']);
    expect(config.stops?.[0]).toEqual({ date: '2027-02-01', city: 'Cusco' });
    expect(config.cityCoords).toBeUndefined();
  });

  it('never submits on Enter, not even from an empty box', async () => {
    expect(box().required).toBe(true);
    await type('Lima');
    await press('Enter');
    expect(box().required).toBe(false);
    expect(await press('Enter')).toBe(false);
  });

  it('leaves the Enter that ends a composition alone', async () => {
    await type('Lima');
    await press('Enter', { isComposing: true });
    await press('Enter', { keyCode: 229 });
    expect(box().value).toBe('Lima');
  });

  it('closes on Escape and keeps the text, also before the search starts', async () => {
    await search('Cusco');
    await press('Escape');
    expect(options()).toEqual([]);
    expect(box().value).toBe('Cusco');
    expect(box().getAttribute('aria-expanded')).toBe('false');
    await type('Springfield');
    await press('Escape');
    await wait(1000);
    expect(asked()).toEqual(['Cusco']);
  });

  it('removes a place and returns to the box', async () => {
    await type('Lima, Arequipa');
    expect(status()).toBe('Commas separate places. This adds 2.');
    await press('Enter');
    await search('Cusco');
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Remove Lima"]')!.click());
    expect(chosen()).toHaveLength(1);
    expect(status()).toBe('Removed Lima.');
    expect(options()).toEqual([]);
    expect(document.activeElement).toBe(box());
  });
});

describe('requests', () => {
  it('sends one for quick typing and none for one letter or a list', async () => {
    await search('C');
    for (const text of ['Cu', 'Cus', 'Cusc', 'Cusco']) {
      await type(text);
      await wait(100);
    }
    await wait(300);
    await search('Cusco, Lima');
    expect(asked()).toEqual(['Cusco']);
  });

  it('drops an older reply that arrives late', async () => {
    let late: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    await search('Springfield');
    expect(status()).toBe('Searching…');
    await search('Cusco');
    expect(fetchMock.mock.calls[0][1]!.signal!.aborted).toBe(true);
    await act(async () => late(Response.json({ results: REPLIES.Springfield })));
    expect(options()).toEqual(['Cusco Cuzco Department, Peru']);
  });

  it('sends nothing offline and says so', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await act(async () => void window.dispatchEvent(new Event('offline')));
    await search('Cusco');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(status()).toBe('You are offline. Keep the name as typed.');
    await press('Enter');
    expect(chosen()[0]).toContain('We look it up when you are online.');
    await act(async () => void window.dispatchEvent(new Event('online')));
  });

  it('stays usable when the search fails', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 429 }));
    await search('Cusco');
    expect(status()).toContain('Search is not working right now.');
    const config = await createTrip();
    expect(config.destinations).toEqual(['Cusco']);
  });
});
