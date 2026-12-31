// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const { docs, log, resetServer, firebaseRemote, firebaseConfig } = await vi.hoisted(
  () => import('../../lib/__tests__/fake-firestore'),
);
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));
vi.mock('@/lib/firebase-remote', () => firebaseRemote);
vi.mock('@/lib/firebase-config', async (orig) => ({ ...(await orig<object>()), ...firebaseConfig }));

import type { TripConfigBlock, TripMeta } from '@/core/trips/registry';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ACCOUNT = '99999999-2222-4333-8444-555566667777';
const LIST = `trips/${ACCOUNT}/profile/tripList`;
const OPEN = '11111111-2222-4333-8444-555566667777';

const place = (
  name: string, admin1: string | undefined, country: string, country_code: string, feature_code: string,
  timezone: string, population: number | undefined, latitude: number, longitude: number,
) => ({ name, admin1, country, country_code, feature_code, timezone, population, latitude, longitude });
/** The first rows of the real replies (2026-12-31). */
const REPLIES: Record<string, object[]> = {
  Peru: [
    place('Peru', undefined, 'Peru', 'PE', 'PCLI', 'America/Lima', 34576665, -10, -75.25),
    place('Peru', 'Indiana', 'United States', 'US', 'PPLA2', 'America/Indiana/Indianapolis', 11060, 40.75365, -86.06888),
    place('Perugia', 'Umbria', 'Italy', 'IT', 'PPLA', 'Europe/Rome', 120137, 43.1122, 12.38878),
    place('Peru', 'Illinois', 'United States', 'US', 'PPL', 'America/Chicago', 9952, 41.32753, -89.12897),
    place('Peru', 'New York', 'United States', 'US', 'PPL', 'America/New_York', 1591, 44.57838, -73.5268),
    place('Peru', 'Maine', 'United States', 'US', 'PPL', 'America/New_York', 1575, 44.50673, -70.40534),
    place('Peru', 'Nebraska', 'United States', 'US', 'PPL', 'America/Chicago', 798, 40.47417, -95.73361),
    place('Peru', 'Kansas', 'United States', 'US', 'PPL', 'America/Chicago', 139, 37.08867, -96.09471),
    place('Peru', 'Vermont', 'United States', 'US', 'PPL', 'America/New_York', undefined, 43.2298, -72.89788),
    place('Peru', 'Paraíba', 'Brazil', 'BR', 'MT', 'America/Recife', undefined, -7.83333, -37.13333),
  ],
  Cusco: [place('Cusco', 'Cuzco Department', 'Peru', 'PE', 'PPLA', 'America/Lima', 428450, -13.53188, -71.96701)],
  'La Paz': [place('La Paz', 'La Paz Department', 'Bolivia', 'BO', 'PPLA', 'America/La_Paz', 812799, -16.5, -68.15)],
  UK: [
    place('Uk', 'Irkutsk Oblast', 'Russia', 'RU', 'PPL', 'Asia/Irkutsk', 2342, 55.079, 98.8586),
    place('Uk', 'Chelyabinsk Oblast', 'Russia', 'RU', 'PPL', 'Asia/Yekaterinburg', undefined, 54.9426, 57.2634),
  ],
  'United Kingdom': [
    place('United Kingdom', undefined, 'United Kingdom', 'GB', 'PCLI', 'Europe/London', 69487000, 54.75844, -2.69531),
  ],
  Bolivia: [place('Bolivia', undefined, 'Bolivia', 'BO', 'PCLI', 'America/La_Paz', 11353142, -17, -65)],
};

/** The modules of one page load. */
let app: typeof import('@/core/trips/registry') & typeof import('@/core/storage/gateway');
let host: HTMLDivElement;
let root: Root | undefined;
let online = true;

const at = <T extends HTMLElement = HTMLInputElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const box = () => at('trips-hub-create-destinations');
const texts = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent?.trim());
const problem = () => at('trips-hub-create-date-error')?.textContent;
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="trips-hub-list"] li')].find((li) => li.textContent?.startsWith(name))!;
const main = (name: string) => row(name).querySelector('button')!;
const labelled = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const logged = (): TripMeta[] => app.listKnownTrips().filter((t) => t.listOnly);
/** Everything the server saw outside the account's own documents. */
const elsewhere = () => log.filter((e) => !e.path.startsWith(`trips/${ACCOUNT}/`)).map((e) => `${e.op} ${e.path}`);
const keysOf = (id: string) => Object.keys(localStorage).filter((k) => k.includes(id));

const settle = (ms = 20) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const click = (el: HTMLElement) => act(async () => el.click());
const fill = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = (el: HTMLElement, key: string) =>
  act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
const type = async (text: string) => {
  await fill(box(), text);
  await press(box(), 'Enter');
};
/** Picks the option with this text. */
async function pick(name: string, option: string) {
  await act(async () => box().focus());
  await fill(box(), name);
  for (let i = 0; i < 40 && !texts('[role="option"]').includes(option); i++) await settle(50);
  for (let i = 0; i <= texts('[role="option"]').indexOf(option); i++) await press(box(), 'ArrowDown');
  await press(box(), 'Enter');
}

async function load() {
  act(() => root?.unmount());
  document.body.replaceChildren();
  vi.resetModules();
  app = { ...(await import('@/core/trips/registry')), ...(await import('@/core/storage/gateway')) };
  const { default: TripsHub } = await import('@/components/trips-hub');
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(<TripsHub />));
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  resetServer();
  online = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  vi.stubGlobal('fetch', async (url: string) => {
    const params = new URL(url).searchParams;
    return Response.json({ results: REPLIES[params.get('name')!]?.slice(0, Number(params.get('count'))) });
  });
  localStorage.setItem('tripPlannerToken', 'Sam');
  localStorage.setItem('tripPlannerUserName', 'Sam');
  localStorage.setItem('tripPlannerSyncCode', ACCOUNT);
  await load();
  app.joinTrip(OPEN, 'Open trip');
  await load();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An entry made elsewhere, with the page loaded after it. */
async function withEntry(name: string, config: Partial<TripConfigBlock>, note?: string): Promise<string> {
  const { id } = app.logTrip(name, { destinations: [name], vibe: 'none', updatedAt: 0, when: '2014', ...config }, note)!;
  await load();
  await settle();
  log.length = 0;
  return id;
}

async function stampsCollected() {
  const { default: Passport } = await import('@/components/passport-stamps');
  const { ItineraryProvider } = await import('@/components/itinerary-provider');
  const { LazyMotion, domAnimation } = await import('framer-motion');
  await act(async () =>
    root!.render(<LazyMotion features={domAnimation}><ItineraryProvider><Passport /></ItineraryProvider></LazyMotion>),
  );
  for (let i = 0; i < 100 && !at('passport-count'); i++) await settle(50);
  return at('passport-count').textContent;
}

describe('adding an old trip', () => {
  it.each([true, false])('takes a typed country, a year and a note in one press (online: %s)', async (isOnline) => {
    online = isOnline;
    await click(at('trips-hub-log'));
    expect(document.activeElement?.textContent).toBe('Add an old trip');
    expect(at('trips-hub-create')).toBeNull();
    expect(at('trips-hub-join')).toBeNull();
    await fill(box(), 'Peru');
    await fill(at('log-trip-year'), '2014');
    await fill(at('log-trip-note'), 'Rain at the ruins');
    await click(at('log-trip-save'));

    expect(logged()).toHaveLength(1);
    const { id, name, note } = logged()[0];
    expect({ name, note: note?.text }).toEqual({ name: 'Peru', note: 'Rain at the ruins' });
    expect(at('trips-hub-status').textContent).toBe('Added Peru, 2014.');
    expect(document.activeElement).toBe(main('Peru'));
    expect(row('Peru').textContent).toContain('2014 · Peru');
    expect(row('Peru').textContent).toContain('Rain at the ruins');
    await settle();
    const config = logged()[0].config!;
    expect(config).toMatchObject({ when: '2014', destinations: ['Peru'], vibe: 'none', currency: 'PEN', updatedAt: 0 });
    // The middle of the country and no zone, never the town in Indiana.
    expect(config.stops).toEqual([{ city: 'Peru', countryCode: 'PE', ...(isOnline ? { lat: -10, lng: -75.25 } : {}) }]);
    expect(config).not.toHaveProperty('days');
    expect(app.getActiveTripId()).toBe(OPEN);
    expect(keysOf(id)).toEqual([]);
    expect(elsewhere()).toEqual([]);
    expect(JSON.stringify(docs.get(LIST))).toContain(id);
    expect(app.readTripSyncQueue()).toEqual({ meta: [] });
    expect(await stampsCollected()).toBe('1country');
  }, 30_000);

  it('finds the place once the connection is back', async () => {
    online = false;
    await click(at('trips-hub-log'));
    await fill(box(), 'Peru, 2014');
    await click(at('log-trip-save'));
    expect(logged()[0].config!.stops![0]).not.toHaveProperty('lat');
    online = true;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(logged()[0].config!.stops![0]).toMatchObject({ countryCode: 'PE', lat: -10 });
  });

  it.each(['Enter', 'the button'])('reads "Peru, 2014" as one place and the year, with %s', async (how) => {
    await click(at('trips-hub-log'));
    if (how === 'Enter') {
      await type('Peru, 2014');
      expect(texts('[data-testid="destination-name"]')).toEqual(['Peru Country']);
      expect(at('log-trip-year').value).toBe('2014');
      expect(logged()).toEqual([]);
    } else await fill(box(), 'Peru, 2014');
    await click(at('log-trip-save'));
    expect(logged()[0].config).toMatchObject({ destinations: ['Peru'], when: '2014' });
  });

  it('reads UK as the country, never as the town in Siberia', async () => {
    await click(at('trips-hub-log'));
    await fill(box(), 'UK, 2015');
    await click(at('log-trip-save'));
    await settle();
    expect(row('UK').textContent).toContain('2015 · United Kingdom');
    expect(logged()[0].config!.stops).toEqual([{ city: 'UK', countryCode: 'GB', lat: 54.75844, lng: -2.69531 }]);
  });

  it('keeps a number that is no year of the past as a place', async () => {
    await click(at('trips-hub-log'));
    await fill(at('log-trip-year'), '2014');
    await type('1770');
    await type('2999');
    expect(at('log-trip-year').value).toBe('2014');
    expect(texts('[data-testid="destination-name"]').map((t) => t!.slice(0, 4))).toEqual(['1770', '2999']);
  });

  it('stores a picked city and a picked country as two countries', async () => {
    await click(at('trips-hub-log'));
    await pick('Cusco', 'Cusco Cuzco Department, Peru');
    await pick('Bolivia', 'Bolivia Country');
    expect(texts('[data-testid="destination-name"]')).toEqual(['Cusco Cuzco Department, Peru', 'Bolivia Country']);
    await fill(at('log-trip-year'), '2014');
    await fill(at('log-trip-days'), '16');
    await click(at('log-trip-save'));
    const { name, config } = logged()[0];
    expect(name).toBe('Cusco and Bolivia');
    expect(config).toMatchObject({ when: '2014', days: 16, currency: 'PEN' });
    expect(config!.legs!.map((l) => [l.name, l.currency])).toEqual([['Peru', 'PEN'], ['Bolivia', 'BOB']]);
    expect(config!.stops!.map((s) => [s.city, s.countryCode, s.legId, s.tz])).toEqual([
      ['Cusco', 'PE', 'main', 'America/Lima'],
      ['Bolivia', 'BO', config!.legs![1].id, undefined],
    ]);
    expect(row('Cusco and Bolivia').textContent).toContain('2014 · Peru and Bolivia');
  });

  it('says one thing at a time, at the field it is about, and stores nothing', async () => {
    await click(at('trips-hub-log'));
    const refused = async (text: string, field: HTMLInputElement) => {
      await click(at('log-trip-save'));
      expect(texts('[role="alert"]')).toEqual([text]);
      expect(document.activeElement).toBe(field);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')!.split(' ')).toContain(document.querySelector('[role="alert"]')!.id);
    };
    await refused('Add at least one place.', box());
    await fill(box(), 'x'.repeat(81));
    await refused('A place name can have 80 characters at most.', box());
    await fill(box(), 'Peru');
    await refused('Enter the year, like 2014.', at('log-trip-year'));
    await fill(at('log-trip-year'), String(new Date().getFullYear() + 1));
    await refused('That year is still to come.', at('log-trip-year'));
    await fill(at('log-trip-year'), '1899');
    await refused('The earliest year is 1900.', at('log-trip-year'));
    await fill(at('log-trip-year'), '1900');
    for (const days of ['0', '731', '1.5', '1e2', 'ten']) {
      await fill(at('log-trip-days'), days);
      await refused('Days must be a number from 1 to 730.', at('log-trip-days'));
    }
    expect(logged()).toEqual([]);
    await fill(at('log-trip-days'), '730');
    expect(problem()).toBeUndefined();
    await click(at('log-trip-save'));
    expect(logged()[0].config).toMatchObject({ when: '1900', days: 730 });
  });

  it('cuts the note at 280 characters and cleans it', async () => {
    await click(at('trips-hub-log'));
    await fill(at('log-trip-note'), `\u202E${'a'.repeat(400)}`);
    await fill(box(), 'Peru, 2014');
    await click(at('log-trip-save'));
    expect(logged()[0].note!.text).toBe('a'.repeat(279));
  });

  it('refuses the trip after the 500th, and says when nothing could be stored', async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `${OPEN}-${i}`, name: `Trip ${i}`, joinedAt: 1 }));
    localStorage.setItem('tripPlannerKnownTrips', JSON.stringify([{ id: OPEN, name: 'Open trip', joinedAt: 1 }, ...rows(499)]));
    await click(at('trips-hub-log'));
    await fill(box(), 'Peru, 2014');
    await click(at('log-trip-save'));
    expect(problem()).toBe('Your list is full: 500 trips.');
    expect(app.listKnownTrips()).toHaveLength(501); // with the built-in one

    localStorage.setItem('tripPlannerKnownTrips', JSON.stringify([{ id: OPEN, name: 'Open trip', joinedAt: 1 }, ...rows(498)]));
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await click(at('log-trip-save'));
    expect(problem()).toBe('Could not save. Please try again.');
    setItem.mockRestore();
    await click(at('log-trip-save'));
    expect(at('trips-hub-status').textContent).toBe('Added Peru, 2014.');
  });

  it('goes back to its button on Cancel', async () => {
    await click(at('trips-hub-log'));
    await fill(box(), 'Peru, 2014');
    await click(at('log-trip-cancel'));
    expect(document.activeElement).toBe(at('trips-hub-log'));
    expect(at('trips-hub-create')).not.toBeNull();
    expect(logged()).toEqual([]);
  });
});

describe('an entry nobody opened', () => {
  it('opens its form, not the trip, and cannot be shared', async () => {
    const id = await withEntry('Peru', { when: '2014-07', days: 12, stops: [{ city: 'Peru', countryCode: 'PE' }] }, 'Rain');
    expect(row('Peru').textContent).toContain('July 2014 · Peru · tap to edit');
    const names = [...row('Peru').querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? 'main');
    expect(names).toEqual(['main', 'Rename Peru', 'Delete Peru']);
    await click(main('Peru'));
    expect(document.activeElement?.textContent).toBe('Edit Peru');
    expect(texts('[data-testid="destination-name"]')).toEqual(['Peru Country']);
    expect(['log-trip-year', 'log-trip-days', 'log-trip-note'].map((t) => at(t).value)).toEqual(['2014', '12', 'Rain']);
    await click(at('log-trip-cancel'));
    expect(document.activeElement).toBe(main('Peru'));
    expect(app.getActiveTripId()).toBe(OPEN);
    expect(app.getKnownTrip(id)!.listOnly).toBe(true);
    expect(elsewhere()).toEqual([]);
  });

  it('is changed, renamed, retried and exported without a request for it', async () => {
    const id = await withEntry('Peru', { when: '2014-07', stops: [{ city: 'Peru', countryCode: 'PE' }] }, 'Rain');
    app.queueTripMeta(id);
    await click(main('Peru'));
    await fill(at('log-trip-note'), 'Sun');
    await click(at('log-trip-save'));
    expect(at('trips-hub-status').textContent).toBe('Saved Peru.');
    expect(document.activeElement).toBe(main('Peru'));
    expect(app.getKnownTrip(id)).toMatchObject({ note: { text: 'Sun' }, config: { when: '2014-07', updatedAt: 0 } });

    // More places: a new country, and the name follows.
    await click(main('Peru'));
    await pick('La Paz', 'La Paz La Paz Department, Bolivia');
    await click(at('log-trip-save'));
    await settle();
    const { name, config, listOnly } = app.getKnownTrip(id)!;
    expect([name, listOnly, config!.when]).toEqual(['Peru and La Paz', true, '2014-07']);
    expect(config!.legs!.map((l) => l.name)).toEqual(['Peru', 'Bolivia']);
    expect(config!.updatedAt).toBeGreaterThan(0);

    await click(labelled('Rename Peru and La Paz'));
    await fill(document.querySelector('[data-testid^="trips-hub-rename-input"]')!, 'Honeymoon');
    await click(document.querySelector('[data-testid^="trips-hub-rename-save"]')!);
    // Its own name stays, and a new year replaces the month.
    await click(main('Honeymoon'));
    await click(labelled('Remove Peru'));
    await fill(at('log-trip-year'), '2015');
    await click(at('log-trip-save'));
    await settle();
    expect(app.getKnownTrip(id)).toMatchObject({ name: 'Honeymoon', config: { when: '2015', destinations: ['La Paz'] } });
    expect(row('Honeymoon').textContent).toContain('2015 · Bolivia');

    const remote = await import('@/lib/trips-remote');
    await remote.flushPendingTripSync();
    await remote.ensureKnownTripMemberships();
    const { buildAccountExport } = await import('@/lib/account-export');
    const file = await buildAccountExport({ ...(await firebaseRemote.getRemote()), auth: { currentUser: null } } as never);
    expect(Object.keys(file.trips)).toEqual([OPEN]);
    expect(elsewhere().filter((e) => e.includes(id))).toEqual([]);
    expect(keysOf(id)).toEqual([]);
    expect(JSON.stringify(docs.get(LIST))).toContain('Honeymoon');
  }, 20_000);

  it('does not overwrite what another device changed meanwhile, and keeps the typed note', async () => {
    const id = await withEntry('Peru', { stops: [{ city: 'Peru', countryCode: 'PE' }] });
    await click(main('Peru'));
    await fill(at('log-trip-note'), 'Sun');
    await fill(at('log-trip-year'), '2013');
    app.editTripConfig(id, { ...app.getKnownTrip(id)!.config!, when: '2012' });
    await click(at('log-trip-save'));
    expect(problem()).toBe('This trip was changed on another device. Check it and save again.');
    expect([at('log-trip-year').value, at('log-trip-note').value]).toEqual(['2012', 'Sun']);
    expect(app.getKnownTrip(id)).not.toHaveProperty('note');
    await click(at('log-trip-save'));
    expect(app.getKnownTrip(id)).toMatchObject({ config: { when: '2012' }, note: { text: 'Sun' } });
  });

  /** The account's list as another device left it, with a newer note and maybe another year. */
  const elsewhereNoted = (id: string, when?: string) => {
    const trip = app.getKnownTrip(id)!;
    app.importRemoteTrips([
      {
        ...trip,
        config: { ...trip.config!, ...(when ? { when, updatedAt: Date.now() } : {}) },
        note: { text: 'Newer', updatedAt: Date.now() + 1000 },
      },
    ]);
  };

  it.each([undefined, '2012'])('keeps a newer note from another device when the note was not touched (year there: %s)', async (when) => {
    const id = await withEntry('Peru', {}, 'Old');
    await click(main('Peru'));
    elsewhereNoted(id, when);
    await fill(at('log-trip-days'), '12');
    await click(at('log-trip-save'));
    if (when) {
      expect(at('log-trip-note').value).toBe('Newer');
      await click(at('log-trip-save'));
    }
    expect(app.getKnownTrip(id)).toMatchObject({ note: { text: 'Newer' }, config: when ? { when } : { days: 12 } });
  });

  it('says that the trip is gone when it was deleted meanwhile', async () => {
    const id = await withEntry('Peru', {});
    await click(main('Peru'));
    app.removeKnownTrip(id);
    await click(at('log-trip-save'));
    expect(problem()).toBe('This trip was deleted, so it cannot be saved.');
    expect(app.getKnownTrip(id)).toBeUndefined();
  });

  it('can be saved again after storage refused a part of it, or the opening', async () => {
    const id = await withEntry('Peru', {});
    await click(main('Peru'));
    await fill(at('log-trip-year'), '2015');
    await fill(at('log-trip-note'), 'Sun');
    const real = Storage.prototype.setItem;
    let refuse: (key: string, value: string) => boolean = (_key, value) => value.includes('Sun');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (refuse(key, value)) throw new DOMException('full', 'QuotaExceededError');
      real.call(this, key, value);
    });
    await click(at('log-trip-save'));
    expect(problem()).toBe('Could not save. Please try again.');
    refuse = (key) => key === 'tripPlannerActiveTrip';
    await click(at('log-trip-open'));
    expect(problem()).toBe('Could not open it. Please try again.');
    await click(at('log-trip-save'));
    expect(problem()).toBeUndefined();
    expect(app.getKnownTrip(id)).toMatchObject({ listOnly: true, note: { text: 'Sun' }, config: { when: '2015' } });
  });

  it('becomes a trip only with "Open as a trip", with the changes in the form', async () => {
    const id = await withEntry('Peru', { stops: [{ city: 'Peru', countryCode: 'PE' }] }, 'Rain');
    await click(main('Peru'));
    await fill(at('log-trip-year'), '2015');
    expect(document.getElementById(at('log-trip-open').getAttribute('aria-describedby')!)!.textContent).toBe(
      'Adds days, money, journal and photos.',
    );
    await click(at('log-trip-open'));
    expect(app.getActiveTripId()).toBe(id);
    expect(app.getKnownTrip(id)).not.toHaveProperty('listOnly');
    expect(app.getKnownTrip(id)!.config!.when).toBe('2015');
    expect(app.readTripSyncQueue().meta).toEqual([id]);

    await load();
    expect(row('Peru').textContent).toContain('2015 · Peru');
    expect(labelled('Copy share link for Peru')).not.toBeNull();
    await click(labelled('Note for Peru'));
    expect(document.activeElement?.textContent).toBe('Note for Peru');
    expect(box()).toBeNull();
    expect(at('log-trip-open')).toBeNull();
    await fill(at('log-trip-note'), '');
    await click(at('log-trip-save'));
    expect(app.getKnownTrip(id)!.note!.text).toBe('');
    expect(row('Peru').textContent).not.toContain('Rain');
    expect(document.activeElement).toBe(labelled('Note for Peru'));
  });

  it('goes from the list and the totals when it is deleted', async () => {
    await withEntry('Peru', { stops: [{ city: 'Peru', countryCode: 'PE' }] });
    await click(labelled('Delete Peru'));
    const dialog = at('trips-hub-forget-confirm').textContent!;
    expect(dialog).toContain('Delete Peru?It goes from your list and your totals on every device where you are signed in. This cannot be undone.');
    expect(dialog).not.toMatch(/token|cloud|forget/i);
    await click(at('trips-hub-forget-action'));
    await settle();
    expect(logged()).toEqual([]);
    expect(app.listRemovedTrips()).toHaveLength(1);
    expect(at('trips-hub-status').textContent).toBe('Deleted Peru.');
    expect(document.activeElement).toBe(at('trips-hub-log'));
    expect(elsewhere()).toEqual([]);
    expect(await stampsCollected()).toBe('0countries');
  }, 30_000);
});

it('offers a note on a trip that is over by its dates, without a year', async () => {
  const id = await (async () => {
    const { id } = app.logTrip('Andes', { start: '2014-07-01', end: '2014-07-03', destinations: ['Lima'], vibe: 'none', updatedAt: 0 })!;
    app.joinTrip(id);
    app.joinTrip(OPEN);
    await load();
    return id;
  })();
  expect(document.querySelectorAll('[aria-label^="Note for"]')).toHaveLength(1);
  await click(labelled('Note for Andes'));
  expect([box(), at('log-trip-year'), at('log-trip-days')]).toEqual([null, null, null]);
  await fill(at('log-trip-note'), 'Snow');
  await click(at('log-trip-save'));
  await settle();
  expect(app.getKnownTrip(id)).toMatchObject({ note: { text: 'Snow' }, config: { start: '2014-07-01', updatedAt: 0 } });
  expect(JSON.stringify(log.filter((e) => e.path.includes(id)))).not.toContain('Snow');
});
