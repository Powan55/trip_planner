// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { BudgetModel } from '@/core/budget/model';
import type { TripConfigBlock } from '@/core/trips/registry';

const h = vi.hoisted(() => ({ pushed: [] as unknown[] }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));
vi.mock('@/lib/firebase-config', async (orig) => ({
  ...(await orig<typeof import('@/lib/firebase-config')>()),
  isTripRemoteConfigured: () => true,
}));
vi.mock('@/lib/budget-ports', async (orig) => ({
  ...(await orig<typeof import('@/lib/budget-ports')>()),
  budgetSyncPort: {
    push: (_prev: unknown, next: unknown) => void h.pushed.push(next),
    subscribe: () => () => {},
    isConfigured: () => true,
  },
}));
vi.mock('@/hooks/use-photos', () => ({
  usePhotos: () => ({ repointExpense: vi.fn(), photosFor: () => [], removePhoto: vi.fn(), photos: [] }),
}));
vi.mock('@/hooks/use-packing', () => ({ usePacking: () => ({ progress: { checked: 0, total: 0 }, hydrated: true }) }));
vi.mock('@/hooks/use-docs', () => ({ useDocs: () => ({ completion: { done: 0, total: 0 }, hydrated: true }) }));
vi.mock('@/hooks/use-travel-mode', () => ({ useEnterTravelMode: () => vi.fn() }));
vi.mock('@/components/itinerary-provider', () => ({
  useItineraryContext: () => ({ plans: [], getDayPlan: () => ({ items: [] }), hydrated: true }),
}));
vi.mock('@/components/expense-log-host', () => ({ EXPENSE_OPEN_EVENT: 'expense:open' }));
vi.mock('framer-motion', async (orig) => ({
  ...(await orig<typeof import('framer-motion')>()),
  useInView: () => true,
  useReducedMotion: () => true,
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CACHE = 'nepal_japan_currency_rate_cache';
const BODY = [
  { date: '2026-12-26', base: 'USD', quote: 'VND', rate: 26026 },
  { date: '2026-12-24', base: 'USD', quote: 'NZD', rate: 1.857 },
  { date: '2026-12-26', base: 'USD', quote: 'NPR', rate: 148.61 },
  { date: '2026-12-25', base: 'USD', quote: 'JPY', rate: 161.95 },
];
const HOUR = 3_600_000;
const entry = (currency: string, rate: number, hoursAgo: number, asOf = '2026-12-20') => ({
  currency, rate, asOf, stale: false, fetchedAt: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
});
const seedCache = (...entries: ReturnType<typeof entry>[]) =>
  localStorage.setItem(CACHE, JSON.stringify(Object.fromEntries(entries.map((e) => [e.currency, e]))));

const request = vi.fn();
const answer = (body: unknown = BODY) =>
  request.mockImplementation(async () => ({ ok: true, status: 200, json: async () => body }));

let root: ReturnType<typeof createRoot> | null = null;
const q = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const text = (id: string) => q(id)?.textContent;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
async function type(id: string, value: string) {
  const el = q<HTMLInputElement>(id);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  await settle();
}
async function render(component: unknown) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root!.render(createElement(component as ComponentType)));
  await settle();
}
function unmount() {
  act(() => root?.unmount());
  root = null;
}

/** Make a trip with these legs the open one. */
async function openTrip(legs: Record<string, string>) {
  const list = Object.entries(legs).map(([id, currency]) => ({ id, name: id, currency }));
  const config = {
    start: '2027-05-01', end: '2027-05-09', destinations: ['Alder'], vibe: 'none',
    currency: list[0].currency, legs: list, stops: [], updatedAt: 1000,
  };
  (await import('@/core/trips/registry')).setTripConfig('trip-under-test', config as unknown as TripConfigBlock);
  (await import('@/core/storage/gateway')).setActiveTripId('trip-under-test');
  vi.resetModules();
}
async function save(budget: Partial<BudgetModel>) {
  const { saveBudget } = await import('@/core/budget/storage');
  const { normalizeModel } = await import('@/core/budget/model');
  saveBudget(normalizeModel(budget));
}
const stored = async () => (await import('@/core/budget/storage')).loadBudget();
const budgetPanel = async () => render((await import('@/components/budget-panel')).default);
const homeBento = async () => render((await import('@/components/home-bento')).default);
const settings = async () => render((await import('@/components/settings-panel')).CurrencyGroup);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
  h.pushed = [];
  request.mockReset();
  request.mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  unmount();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('a fetched rate stays out of the budget', () => {
  it('a budget edit while fetched rates are on screen stores and pushes no rate', async () => {
    answer();
    await budgetPanel();
    expect(text('budget-rate-date')).toBe('Rate of 25 Dec 2026');

    await type('budget-leg-japan-input', '16195');
    expect(text('budget-grand-total-value')).toBe('$100');

    const slot = JSON.parse(localStorage.getItem('nepal_japan_budget')!);
    expect(slot.legBudgets.japan).toBe(16195);
    expect(slot.rates).toEqual({});
    expect(h.pushed).toHaveLength(1);
    const next = h.pushed[0] as BudgetModel;
    expect(Object.keys(next.sync!.fieldHlc)).toEqual(['legBudgets.japan']);

    const { pushBudgetMerged } = await import('@/lib/budget-remote');
    const set = vi.fn();
    const fs = {
      doc: () => ({}),
      runTransaction: (_db: unknown, fn: (tx: unknown) => unknown) =>
        fn({ get: async () => ({ exists: () => false }), set }),
    };
    await pushBudgetMerged({} as never, fs as never, next, 'trip-1');
    const { fields } = set.mock.calls[0][1];
    expect(fields['legBudgets.japan'].v).toBe(16195);
    expect(Object.keys(fields).filter((k) => k.startsWith('rates'))).toEqual([]);
  });
});

describe('the rate request', () => {
  it('keeps the date of each row, and skips crypto, metals, bad rows and the old body', async () => {
    const { parseRates } = await import('@/lib/currency-rate');
    expect(
      parseRates([
        ...BODY.slice(0, 2),
        { date: '2026-12-26', base: 'USD', quote: 'BTC', rate: 0.00001 },
        { date: '2026-12-26', base: 'USD', quote: 'XAU', rate: 0.0002 },
        { date: '2026-12-26', base: 'EUR', quote: 'KWD', rate: 0.33 },
        { date: '2026-12-26', base: 'USD', quote: 'CHF', rate: 0 },
        { date: '2026-12-26', base: 'USD', quote: 'GBP', rate: '0.75' },
        { date: 'today', base: 'USD', quote: 'EUR', rate: 0.9 },
        { base: 'USD', quote: 'SEK', rate: 9 },
        null,
      ]),
    ).toEqual({ VND: { rate: 26026, asOf: '2026-12-26' }, NZD: { rate: 1.857, asOf: '2026-12-24' } });
    for (const bad of [{ base: 'USD', date: '2026-12-26', rates: { VND: 26026 } }, null, 'x']) {
      expect(parseRates(bad)).toEqual({});
    }
  });

  it('is one for all callers, and a code missing from the reply keeps its old entry', async () => {
    answer();
    seedCache(entry('KWD', 0.31, 48));
    const { fetchCurrencyRate, readRates, refreshRates } = await import('@/lib/currency-rate');
    await Promise.all([refreshRates(['VND', 'KWD']), refreshRates(['NZD']), fetchCurrencyRate('NPR')]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('https://api.frankfurter.dev/v2/rates?base=USD');
    expect(request.mock.calls[0][1]).toMatchObject({ cache: 'no-cache' });
    expect(readRates()).toMatchObject({ VND: { rate: 26026 }, NPR: { rate: 148.61 }, KWD: { rate: 0.31 } });
  });

  it('is not made for rates under 12 hours old, and is for older or damaged ones', async () => {
    const { refreshRates } = await import('@/lib/currency-rate');
    seedCache(entry('VND', 26000, 11));
    await refreshRates(['VND']);
    expect(request).not.toHaveBeenCalled();
    const damaged = { ...entry('VND', 26000, 1), rate: 'x' } as never;
    for (const old of [entry('VND', 26000, 13), entry('VND', 26000, -1), entry('VND', 26000, 1, 'soon'), damaged]) {
      request.mockClear();
      seedCache(old);
      await refreshRates(['VND']);
      expect(request).toHaveBeenCalledTimes(1);
    }
  });

  it('is not made when every leg is in the home currency, or its rate is saved', async () => {
    await openTrip({ main: 'VND' });
    await save({ homeCurrency: 'VND', legBudgets: { main: 500000 } });
    await budgetPanel();
    expect(text('budget-grand-total-value')).toBe('₫500,000');
    unmount();
    await save({ homeCurrency: 'USD', rates: { VND: 25000 }, legBudgets: { main: 500000 } });
    await budgetPanel();
    expect(text('budget-grand-total-value')).toBe('$20');
    unmount();
    await homeBento();
    expect(text('home-bento-budget')).toContain('of $20');
    expect(request).not.toHaveBeenCalled();
  });

  it('is not made by Home before a budget is set', async () => {
    await homeBento();
    expect(request).not.toHaveBeenCalled();
  });

  it('is not made offline, which shows the last rate with its date', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    seedCache(entry('NPR', 100, 48), entry('JPY', 200, 48, '2026-12-21'));
    await save({ legBudgets: { nepal: 1000 } });
    await budgetPanel();
    expect(text('budget-rate-date')).toBe('Last rate, 20 Dec 2026');
    expect(text('budget-grand-total-value')).toBe('$10');
    expect(request).not.toHaveBeenCalled();
  });
});

describe('a trip with a VND leg and an NZD leg', () => {
  const legBudgets = { main: 260260, isles: 18.57 };
  beforeEach(() => openTrip({ main: 'VND', isles: 'NZD' }));

  it('totals at saved rates', async () => {
    await save({ rates: { VND: 26026, NZD: 1.857 }, legBudgets });
    await budgetPanel();
    expect(text('budget-grand-total-value')).toBe('$20');
    expect(q('budget-rate-date')).toBeNull();
    expect(text('budget-ledger')).toContain('saved rates');
  });

  it('totals at cached rates, and a saved rate wins over the cached one', async () => {
    seedCache(entry('VND', 26026, 1), entry('NZD', 1.857, 1));
    await save({ legBudgets });
    await budgetPanel();
    expect(text('budget-grand-total-value')).toBe('$20');
    expect(text('budget-rate-date')).toBe('Rate of 20 Dec 2026');
    unmount();
    await save({ rates: { VND: 13013 }, legBudgets });
    await budgetPanel();
    expect(text('budget-grand-total-value')).toBe('$30');
  });

  it('names the one rate that is missing', async () => {
    seedCache(entry('VND', 26026, 1));
    await save({ legBudgets });
    await budgetPanel();
    expect(text('budget-grand-total-value')).toBe('—');
    expect(text('budget-no-rate')).toBe('No rate for NZD, so it is not in the total. Type one in Settings.');
    unmount();
    await homeBento();
    expect(text('home-bento-budget')).toContain('No rate for NZD');
  });

  it('says it is getting rates until the first reply, but not offline', async () => {
    let reply!: (res: unknown) => void;
    request.mockImplementation(() => new Promise((resolve) => (reply = resolve)));
    await save({ legBudgets });
    await budgetPanel();
    expect([text('budget-no-rate'), text('burn-rate-no-rate')]).toEqual(['Getting rates', 'Getting rates']);
    reply({ ok: false });
    await settle();
    expect(text('budget-no-rate')).toContain('Type one in Settings.');
    unmount();

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await budgetPanel();
    expect(text('budget-no-rate')).toContain('Type one in Settings.');
  });
});

describe('Settings', () => {
  const source = (code: string) => {
    const id = q(`budget-rate-${code}`).getAttribute('aria-describedby')!;
    return document.getElementById(id)!.textContent;
  };

  it('a rate can be typed, cleared, and handed back to the latest', async () => {
    answer();
    await settings();
    expect([...document.querySelectorAll('label')].map((l) => l.textContent)).toEqual([
      'Another currency', 'Rs (NPR) per $1', '¥ (JPY) per $1',
    ]);
    const npr = q<HTMLInputElement>('budget-rate-npr');
    expect([npr.value, npr.placeholder, source('npr')]).toEqual(['', '148.61', 'Rate of 26 Dec 2026']);

    await type('budget-rate-npr', '140');
    expect([npr.value, source('npr')]).toEqual(['140', 'Saved with this trip']);
    expect((await stored()).rates).toEqual({ NPR: 140 });

    await type('budget-rate-npr', '');
    expect([npr.value, source('npr')]).toEqual(['', 'Rate of 26 Dec 2026']);
    expect((await stored()).rates).toEqual({});
    const { modelToFields } = await import('@/core/budget/flatten');
    expect(modelToFields(h.pushed.at(-1) as BudgetModel)['rates.NPR'].v).toBeNull();

    await type('budget-rate-npr', '140');
    await type('budget-rate-jpy', '150');
    act(() => q('budget-rate-reset').click());
    await settle();
    expect(source('jpy')).toBe('Rate of 25 Dec 2026');
    expect((await stored()).rates).toEqual({});
  });

  it('offers the trip’s own currencies as chips and every other in a labelled list', async () => {
    await openTrip({ main: 'KWD' });
    await settings();
    const chips = () => [...q('budget-currency-toggle').children].map((c) => (c as HTMLElement).dataset.testid);
    expect(chips()).toEqual(['budget-currency-usd', 'budget-currency-kwd']);
    expect(source('kwd')).toBe('No rate. Type one.');
    expect(document.querySelector('label[for="budget-rate-kwd"]')!.textContent).toBe('KWD per $1');

    const list = q<HTMLSelectElement>('budget-currency-other');
    expect(list.labels![0].textContent).toBe('Another currency');
    const options = [...list.options].map((o) => o.textContent);
    expect(options).toHaveLength(1 + 153 - 2);
    expect(options).toContain('VND, Vietnamese Dong');

    list.value = 'VND';
    act(() => void list.dispatchEvent(new Event('change', { bubbles: true })));
    await settle();
    expect((await stored()).homeCurrency).toBe('VND');
    expect(chips()).toEqual(['budget-currency-usd', 'budget-currency-kwd', 'budget-currency-vnd']);
    expect(q('budget-currency-vnd').getAttribute('aria-pressed')).toBe('true');
    expect(list.value).toBe('VND');
  });
});
