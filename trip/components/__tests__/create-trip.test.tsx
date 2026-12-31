// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const pushTripMeta = vi.hoisted(() => vi.fn(async (_id: string, _meta: { name: string; config?: unknown }) => {}));
vi.mock('@/lib/trips-remote', () => ({
  seedAccountDocs: async () => {},
  pushTripList: async () => {},
  pushTripMeta,
  fetchTripMeta: async () => undefined,
  subscribeTripList: () => () => {},
  createTripDoc: async () => {},
}));
const broken = vi.hoisted(() => ({ config: false }));
vi.mock('@/lib/trip-draft', async (original) => {
  const real = await original<typeof import('@/lib/trip-draft')>();
  return {
    ...real,
    draftConfig: (...args: Parameters<typeof real.draftConfig>) =>
      broken.config ? { ...real.draftConfig(...args), destinations: [] } : real.draftConfig(...args),
  };
});

import TripsHub from '@/components/trips-hub';
import { getActiveTripId } from '@/core/storage/gateway';
import { tripPhase } from '@/core/trips/custom';
import { getKnownTrip, joinTrip, listKnownTrips } from '@/core/trips/registry';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (name: string, admin1: string, country_code: string, timezone: string, latitude: number, longitude: number) => ({
  results: [{ name, admin1, country_code, timezone, latitude, longitude, feature_code: 'PPL' }],
});
const REPLIES: Record<string, unknown> = {
  Lima: row('Lima', 'Lima Province', 'PE', 'America/Lima', -12.04318, -77.02824),
  'La Paz': row('La Paz', 'La Paz', 'BO', 'America/La_Paz', -16.5, -68.15),
  Cusco: row('Cusco', 'Cuzco Department', 'PE', 'America/Lima', -13.53188, -71.96701),
};

let container: HTMLDivElement;
let root: Root;

const at = <T extends HTMLElement = HTMLInputElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const labelled = <T extends HTMLElement = HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!;
const texts = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent?.trim());
const daysIn = (city: string) => {
  const label = [...document.querySelectorAll('label')].find((l) => l.textContent === `Days in ${city}`)!;
  return document.getElementById(label.htmlFor) as HTMLInputElement;
};
const when = () => texts('[data-testid="destination-when"]');
const status = () => at('destination-status').textContent;
const box = () => at('trips-hub-create-destinations');
const currencies = () =>
  [...document.querySelectorAll<HTMLSelectElement>('select[data-testid^="trips-hub-create-currency"]')].map((s) => [
    s.labels![0].textContent,
    s.value,
  ]);

function setValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}
const fill = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => setValue(el, value));
const click = (el: HTMLElement) => act(async () => el.click());
async function press(el: HTMLElement, key: string): Promise<boolean> {
  let native = true;
  await act(async () => {
    native = el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  return native;
}
const type = async (text: string) => {
  await fill(box(), text);
  await press(box(), 'Enter');
};
async function pick(...cities: string[]) {
  for (const city of cities) {
    await fill(box(), city);
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
    await press(box(), 'ArrowDown');
    await press(box(), 'Enter');
  }
}

async function mount() {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<TripsHub />));
}
function unmount() {
  act(() => root.unmount());
  container.remove();
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem('tripPlannerToken', 'Sam');
  localStorage.setItem('tripPlannerUserName', 'Sam');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(REPLIES[new URL(url).searchParams.get('name')!] ?? {}),
  );
  pushTripMeta.mockClear();
  broken.config = false;
  await mount();
  await act(async () => box().focus());
  await fill(at('trips-hub-create-name'), 'Andes');
  await fill(at('trips-hub-create-start'), '2027-05-01');
  await fill(at('trips-hub-create-end'), '2027-05-09');
});

afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const submit = () => click(at('trips-hub-create'));
async function save() {
  vi.useRealTimers();
  await submit();
  await act(async () => vi.waitFor(() => expect(pushTripMeta).toHaveBeenCalled()));
  const [id, meta] = pushTripMeta.mock.calls[0];
  return { id, meta, stored: getKnownTrip(id)! };
}

describe('a trip over two countries', () => {
  it('is stored and pushed the same, and opens with the right cities, legs and totals', async () => {
    await pick('Lima', 'La Paz', 'Cusco');
    expect(when()).toEqual(['Sat, May 1 – Mon, May 3', 'Tue, May 4 – Thu, May 6', 'Fri, May 7 – Sun, May 9']);
    expect(daysIn('Lima').placeholder).toBe('3');
    await fill(daysIn('Lima'), '5');
    await click(labelled('Move Cusco up'));
    expect(when()).toEqual(['Sat, May 1 – Wed, May 5', 'Thu, May 6 – Fri, May 7', 'Sat, May 8 – Sun, May 9']);
    expect(currencies()).toEqual([['Peru', 'PEN'], ['Bolivia', 'BOB']]);

    const { id, meta, stored } = await save();
    const config = stored.config!;
    expect(JSON.stringify(meta.config)).toBe(JSON.stringify(config));
    // The first colour that the built-in trip, which is blue, does not have.
    expect(config.colour).toBe('vermilion');
    const bolivia = config.legs![1].id;
    expect(bolivia).toMatch(/^l[0-9a-f]{8}$/);
    expect(config).toMatchObject({
      start: '2027-05-01',
      end: '2027-05-09',
      destinations: ['Lima', 'Cusco', 'La Paz'],
      currency: 'PEN',
      legs: [
        { id: 'main', name: 'Peru', currency: 'PEN' },
        { id: bolivia, name: 'Bolivia', currency: 'BOB' },
      ],
      stops: [
        { date: '2027-05-01', city: 'Lima', legId: 'main', countryCode: 'PE', tz: 'America/Lima' },
        { date: '2027-05-06', city: 'Cusco', legId: 'main', countryCode: 'PE' },
        { date: '2027-05-08', city: 'La Paz', legId: bolivia, countryCode: 'BO', tz: 'America/La_Paz' },
      ],
    });

    vi.resetModules();
    const { buildDayShells, getActiveTrip } = await import('@/core/trips');
    const model = await import('@/core/budget/model');
    const { expensesToSpent } = await import('@/core/budget/expenses');
    const { legDates } = await import('@/lib/journey-legs');
    expect(getActiveTrip().id).toBe(id);
    expect(buildDayShells(getActiveTrip()).map((d) => `${d.date.slice(8)} ${d.city} ${d.country}`)).toEqual([
      '01 Lima main', '02 Lima main', '03 Lima main', '04 Lima main', '05 Lima main',
      '06 Cusco main', '07 Cusco main',
      `08 La Paz ${bolivia}`, `09 La Paz ${bolivia}`,
    ]);
    expect(model.LEGS).toEqual(['main', bolivia]);
    expect(model.LEGS.map(model.legCurrency)).toEqual(['PEN', 'BOB']);
    expect(model.LEGS.map(legDates)).toEqual(['Sat, May 1 – Fri, May 7', 'Sat, May 8 – Sun, May 9']);

    const rates = { PEN: 3.75, BOB: 7 };
    const expense = (leg: string, amount: number) => ({ id: leg, leg, amount, category: 'food', createdAt: '' });
    const totals = model.rollUp(
      { ...model.DEFAULT_BUDGET, legBudgets: { main: 900, [bolivia]: 700 } },
      expensesToSpent([expense('main', 75), expense(bolivia, 70)], rates),
      rates,
    );
    expect(totals.legs.map((l) => [l.budgetHome, l.spentHome])).toEqual([[240, 20], [100, 10]]);
    expect(totals).toMatchObject({ totalBudgetHome: 340, totalSpentHome: 30 });
    expect(totals).not.toHaveProperty('unassignedSpentHome');
  }, 30_000);

  it('keeps a currency chosen for a country when the places change order', async () => {
    await pick('Lima');
    expect(currencies()).toEqual([['Local currency', 'PEN']]);
    await pick('La Paz');
    await type('Nowhereville');
    await fill(at<HTMLSelectElement>('trips-hub-create-currency-BO'), 'USD');
    expect(texts('p').filter((t) => t?.startsWith('Also covers'))).toEqual(['Also covers Nowhereville.']);
    await click(labelled('Move La Paz up'));
    expect(currencies()).toEqual([['Bolivia', 'USD'], ['Peru', 'PEN']]);
    const { stored } = await save();
    expect(stored.config!.currency).toBe('USD');
    expect(stored.config!.legs!.map((l) => l.currency)).toEqual(['USD', 'PEN']);
  });

  it('is not created when its config is refused', async () => {
    broken.config = true;
    await pick('Lima');
    const before = JSON.stringify(localStorage);
    await submit();
    expect(at('trips-hub-create-date-error').textContent).toBe('Could not create the trip. Please try again.');
    expect(JSON.stringify(localStorage)).toBe(before);
    expect(pushTripMeta).not.toHaveBeenCalled();
  });
});

describe('no dates yet', () => {
  it('is saved, opened and listed as such, unlike a trip that is still loading', async () => {
    await pick('Lima', 'La Paz');
    await click(at('trips-hub-create-undated'));
    expect(document.querySelector('input[type="date"], input[type="number"]')).toBeNull();
    expect(document.getElementById(box().getAttribute('aria-describedby')!)?.textContent).toBe(
      'Places are kept in this order.',
    );
    await click(labelled('Move La Paz up'));

    const { id, meta, stored } = await save();
    expect(meta.config).toEqual(stored.config);
    expect(stored.config).not.toHaveProperty('start');
    expect(stored.config!.stops!.map((s) => [s.date, s.city])).toEqual([[undefined, 'La Paz'], [undefined, 'Lima']]);
    expect(tripPhase(stored.config!, '2027-05-01')).toBe('idea');
    expect(getActiveTripId()).toBe(id);

    joinTrip('11111111-2222-4333-8444-555566667777', 'Loading');
    unmount();
    await mount();
    const lines = texts('[data-testid="trips-hub-list"] li span.text-t-sm');
    expect(lines.map((l) => l!.startsWith('No dates yet · Joined '))).toEqual([false, true, false]);
  });

  it('brings the dates back when the box is unticked', async () => {
    await click(at('trips-hub-create-undated'));
    await click(at('trips-hub-create-undated'));
    expect([at('trips-hub-create-start').value, at('trips-hub-create-end').value]).toEqual(['2027-05-01', '2027-05-09']);
  });
});

describe('the list of places', () => {
  it('shows the days that will be stored, with a name still in the box', async () => {
    await pick('Lima', 'Cusco');
    await fill(box(), 'Puno');
    expect(when()).toEqual(['Sat, May 1 – Mon, May 3', 'Tue, May 4 – Thu, May 6']);
    const { stored } = await save();
    expect(stored.config!.stops!.map((s) => s.date)).toEqual(['2027-05-01', '2027-05-04', '2027-05-07']);
  });

  it('says the days are shared evenly only until one is typed', async () => {
    await pick('Lima', 'Cusco');
    expect(document.body.textContent).toContain('the trip dates are split evenly');
    await fill(daysIn('Lima'), '5');
    expect(document.body.textContent).not.toContain('split evenly');
    expect(document.body.textContent).toContain('Places without a number share the days that are left.');
  });

  it('keeps focus on the place that moved, and stays put on the first row', async () => {
    await type('Lima, Lima, Cusco');
    await act(async () => labelled('Move Cusco up').focus());
    for (const position of [2, 1]) {
      await click(document.activeElement as HTMLElement);
      expect(document.activeElement).toBe(labelled('Move Cusco up'));
      expect(status()).toBe(`Cusco is now ${position} of 3.`);
    }
    const top = labelled('Move Cusco up');
    expect(top.getAttribute('aria-disabled')).toBe('true');
    await click(top);
    expect(document.activeElement).toBe(top);
    expect(texts('[data-testid="destination-name"]')[0]).toContain('Cusco');
    expect(status()).toBe('Cusco is now 1 of 3.');
  });

  it('keeps focus on the visit that moved when the city is listed twice in a row', async () => {
    await type('Lima, Lima');
    const [first, second] = document.querySelectorAll<HTMLElement>('[aria-label="Move Lima up"]');
    await act(async () => second.focus());
    await click(second);
    expect(document.activeElement).toBe(first);
  });

  it('takes whole days only, and Enter there does not create the trip', async () => {
    await type('Lima, Cusco');
    await fill(daysIn('Lima'), '9');
    expect(when()).toEqual(['Sat, May 1 – Sun, May 9', 'No days left for this place.']);
    expect(await press(daysIn('Lima'), 'Enter')).toBe(false);
    for (const value of ['', '0', '-2', '1.5']) {
      await fill(daysIn('Lima'), value);
      expect(when()[0]).toBe('Sat, May 1 – Tue, May 4');
    }
  });

  it('has no days and no move button for one place', async () => {
    await type('Lima');
    expect(when()).toEqual([]);
    expect(labelled('Move Lima up')).toBeNull();
  });

  it('keeps a name it cannot store in the box and says why', async () => {
    await type('Lima, ?!');
    expect(box().value).toBe('Lima, ?!');
    expect(status()).toBe('A place name needs a letter or a number.');
    expect(texts('[data-testid="destination-name"]')).toEqual([]);
    await fill(box(), 'Lima');
    expect(status()).toBe('');
  });
});

describe('a refused form', () => {
  const problem = () => at<HTMLElement>('trips-hub-create-date-error');
  const expectAt = (field: HTMLElement, text: string) => {
    expect(problem().textContent).toBe(text);
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')!.split(' ')).toContain(problem().id);
    expect(field.closest('li, div:not(.relative)')!.contains(problem())).toBe(true);
    expect(listKnownTrips()).toHaveLength(1);
  };

  it('goes to the end date', async () => {
    await type('Lima');
    await fill(at('trips-hub-create-start'), '');
    await fill(at('trips-hub-create-end'), '2020-01-01');
    await submit();
    expectAt(at('trips-hub-create-end'), 'End date must be on or after the start date.');
    await fill(at('trips-hub-create-end'), '');
    expect(problem()).toBeNull();
    expect(at('trips-hub-create-end').hasAttribute('aria-invalid')).toBe(false);
  });

  it('goes to the destinations', async () => {
    await fill(box(), ',');
    await submit();
    expectAt(box(), 'Add at least one destination.');
    await fill(box(), 'x'.repeat(81));
    expect(problem()).toBeNull();
    await submit();
    expectAt(box(), 'A place name can have 80 characters at most.');
  });

  it('goes to the days, also when the last place was only typed', async () => {
    await type('Lima, La Paz, Cusco');
    await fill(daysIn('Lima'), '8');
    await fill(daysIn('La Paz'), '4');
    await submit();
    expectAt(daysIn('La Paz'), 'These places need 12 days, but the trip has 9.');

    await click(labelled('Remove Cusco'));
    expect(problem()).toBeNull();
    await fill(box(), 'Nazca');
    await submit();
    expect(box().value).toBe('');
    expectAt(daysIn('La Paz'), 'These places need 12 days, but the trip has 9.');
  });
});
