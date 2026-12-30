// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { BudgetFields } from '@/core/sync/merge-budget';
import type { BudgetModel } from '@/core/budget/model';
import type { Expense } from '@/core/budget/expenses';

const h = vi.hoisted(() => ({
  expenses: [] as unknown[],
  addExpense: vi.fn(),
  updateExpense: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/hooks/use-expenses', () => ({ useExpenses: () => ({ ...h, hydrated: true }) }));
vi.mock('@/hooks/use-active-traveler', () => ({ useActiveTraveler: () => ({ traveler: null }) }));
vi.mock('@/hooks/use-photos', () => ({
  usePhotos: () => ({ repointExpense: vi.fn(), photosFor: () => [], removePhoto: vi.fn() }),
}));
vi.mock('@/hooks/use-packing', () => ({ usePacking: () => ({ progress: { checked: 0, total: 0 }, hydrated: true }) }));
vi.mock('@/hooks/use-docs', () => ({ useDocs: () => ({ completion: { done: 0, total: 0 }, hydrated: true }) }));
vi.mock('@/hooks/use-travel-mode', () => ({ useEnterTravelMode: () => vi.fn() }));
vi.mock('@/components/itinerary-provider', () => ({
  useItineraryContext: () => ({ plans: [], getDayPlan: () => ({ items: [] }), hydrated: true }),
}));
vi.mock('@/components/photo-attach', () => ({ default: () => null }));
vi.mock('@/components/expense-log-host', () => ({ EXPENSE_OPEN_EVENT: 'expense:open' }));
vi.mock('framer-motion', async (orig) => ({
  ...(await orig<typeof import('framer-motion')>()),
  useInView: () => true,
  useReducedMotion: () => true,
  m: { div: ({ initial, animate, exit, transition, ...rest }: Record<string, unknown>) => createElement('div', rest) },
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));

const PEER ='000000000005000:000000:peer';

/** The budget modules as loaded by a build with these legs, and with extra categories if given. */
async function build(legs: Record<string, string>, ...newCategories: string[]) {
  vi.resetModules();
  vi.doMock('@/core/trips', () => ({
    getActiveTrip: () => ({ legs: Object.entries(legs).map(([id, currency]) => ({ id, currency })) }),
  }));
  const model = await import('@/core/budget/model');
  (model.BUDGET_CATEGORIES as unknown as string[]).push(...newCategories);
  return {
    ...model,
    ...(await import('@/core/budget/flatten')),
    ...(await import('@/core/budget/expenses')),
    ...(await import('@/core/budget/settlement')),
    ...(await import('@/core/sync/merge-budget')),
  };
}
type Build = Awaited<ReturnType<typeof build>>;

const throughDisk = (d: Build, m: BudgetModel) => d.normalizeModel(JSON.parse(JSON.stringify(m)));
const takeSnapshot = (d: Build, m: BudgetModel, remote: BudgetFields) =>
  throughDisk(d, d.fieldsToModel(d.mergeBudget(d.modelToFields(m), remote)));

const row = (over: Partial<Expense> = {}): Expense => ({
  id: 'e1', leg: 'la', category: 'food', amount: 10, createdAt: 't', ...over,
});

let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.expenses = [];
  h.addExpense.mockClear();
  h.updateExpense.mockClear();
  vi.doUnmock('@/core/trips');
  vi.resetModules();
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('a budget value this build cannot hold is never overwritten or cleared', () => {
  const cases: [string, string, string | number | null][] = [
    ['a home currency outside the chooser', 'homeCurrency', 'CHF'],
    ['a home value of a form this build replaces', 'homeCurrency', 'EUR-2'],
    ['a rate', 'rates.VND', 26026],
    ['a category from a newer build', 'categoryBudgets.la.laundry', 250],
    ['a real clear', 'categoryBudgets.la.food', null],
  ];

  describe.each(cases)('%s', (_name, path, v) => {
    const doc: BudgetFields = { [path]: { v, hlc: PEER } };
    const expectKept = (d: Build, m: BudgetModel) => {
      const mine = d.modelToFields(m);
      expect(d.mergeBudget(mine, doc)[path]).toEqual({ v, hlc: PEER });
      expect(d.mergeBudget(doc, mine)[path]).toEqual({ v, hlc: PEER });
    };

    it('stays on the server when it arrives before the update', async () => {
      const old = await build({ la: 'USD' });
      const behind = takeSnapshot(old, throughDisk(old, old.DEFAULT_BUDGET), doc);
      expectKept(old, behind);
      const edited = old.stampBudgetChanges(behind, { ...behind, legBudgets: { la: 5 } }, 9000, 'me');
      expectKept(old, throughDisk(old, edited));

      const now = await build({ la: 'USD' }, 'laundry');
      for (const m of [behind, edited]) {
        expectKept(now, throughDisk(now, m));
        expectKept(now, takeSnapshot(now, m, doc));
      }
    });

    it('stays on the server when it arrives after the update', async () => {
      const old = await build({ la: 'USD' });
      const stored = throughDisk(old, old.DEFAULT_BUDGET);
      const now = await build({ la: 'USD' }, 'laundry');
      expectKept(now, takeSnapshot(now, stored, doc));
    });
  });

  it('is shown by a build that knows it', async () => {
    const now = await build({ la: 'USD' }, 'laundry');
    const m = takeSnapshot(now, now.DEFAULT_BUDGET, {
      homeCurrency: { v: 'CHF', hlc: PEER },
      'rates.VND': { v: 26026, hlc: PEER },
      'categoryBudgets.la.laundry': { v: 250, hlc: PEER },
    });
    expect(m).toMatchObject({ homeCurrency: 'CHF', rates: { VND: 26026 }, categoryBudgets: { la: { laundry: 250 } } });
  });

  it('clearing a rate sends null, never 0', async () => {
    const d = await build({ la: 'USD' });
    const had = d.normalizeModel({ rates: { VND: 26026, NPR: 140 } });
    const next = d.stampBudgetChanges(had, { ...had, rates: { ...had.rates, VND: 0, NPR: 0 } }, 9000, 'me');
    const fields = d.modelToFields(next);
    expect(fields['rates.VND']).toEqual({ v: null, hlc: next.sync!.fieldHlc['rates.VND'] });
    expect(fields['rates.NPR']).toEqual({ v: null, hlc: next.sync!.fieldHlc['rates.NPR'] });
  });
});

describe('the currency of a row', () => {
  it('is kept when well formed, dropped when not, and never added to an old row', async () => {
    const { sanitizeExpense, addExpense } = await import('@/core/budget/expenses');
    for (const opts of [{}, { keepUnknownKeys: true }]) {
      expect(sanitizeExpense(row({ currency: 'VND' }), opts)?.currency).toBe('VND');
      for (const bad of ['vnd', 'VNDX', '', 5, null]) {
        expect(sanitizeExpense({ ...row(), currency: bad }, opts)).not.toHaveProperty('currency');
      }
      expect(sanitizeExpense(row(), opts)).not.toHaveProperty('currency');
    }
    const { id, createdAt, ...old } = row();
    expect(addExpense([], old, id, createdAt)[0]).toStrictEqual(row());
  });

  it('survives remote read, save, reload and push', async () => {
    const { chunkDocToRows, pushChunkMerged } = await import('@/lib/expenses-remote');
    const { loadExpenses, saveExpenses } = await import('@/core/budget/storage');
    saveExpenses(chunkDocToRows({ items: [row({ leg: 'nepal', currency: 'VND', hlc: PEER })] }));
    const loaded = loadExpenses();
    expect(loaded[0].currency).toBe('VND');

    const set = vi.fn();
    const fs = {
      doc: () => ({}),
      runTransaction: (_db: unknown, fn: (tx: unknown) => unknown) =>
        fn({ get: async () => ({ exists: () => false }), set }),
    };
    await pushChunkMerged({} as never, fs as never, 'nepal', loaded, [], 'trip-1');
    expect(set.mock.calls[0][1].items[0]).toMatchObject({ currency: 'VND', amount: 10 });
  });

  it('wins over the same row without it at the same stamp', async () => {
    const { mergeItems } = await import('@/core/sync/merge-items');
    const full = row({ currency: 'VND', hlc: PEER });
    const { currency: _dropped, ...stripped } = full;
    expect(mergeItems([full], [stripped])).toEqual([full]);
    expect(mergeItems([stripped], [full])).toEqual([full]);
  });
});

describe('counting money in another currency', () => {
  const total = (d: Build, model: BudgetModel, rows: Expense[]) =>
    d.rollUp(model, d.expensesToSpent(rows, model.rates));
  const isSet = (roll: ReturnType<Build['rollUp']>) => roll.legs.some((l) => l.budgetLocal > 0);

  it('converts a row to its leg, and leaves it out by name without a rate', async () => {
    const d = await build({ la: 'USD' });
    const rows = [row(), row({ id: 'e2', amount: 260260, currency: 'VND' })];
    const known = total(d, d.normalizeModel({ legBudgets: { la: 100 }, rates: { VND: 26026 } }), rows);
    expect(known).toMatchObject({ totalSpentHome: 20, totalBudgetHome: 100 });
    expect(known).not.toHaveProperty('missingRates');

    const missing = total(d, d.normalizeModel({ legBudgets: { la: 100 } }), rows);
    expect(missing).toMatchObject({ totalSpentHome: 10, totalBudgetHome: 100, missingRates: ['VND'] });
    expect(isSet(missing)).toBe(true);
  });

  it('converts a row on an unknown leg to USD; one without a currency still counts as USD', async () => {
    const d = await build({ la: 'USD' });
    const model = d.normalizeModel({ rates: { JPY: 200 } });
    const rows = [row({ leg: 'lb', amount: 5000, currency: 'JPY' }), row({ id: 'e2', leg: 'lb', amount: 7 })];
    expect(total(d, model, rows)).toMatchObject({ totalSpentHome: 32, unassignedSpentHome: 32 });
    const missing = total(d, model, [row({ leg: 'lb', amount: 5000, currency: 'VND' }), rows[1]]);
    expect(missing).toMatchObject({ totalSpentHome: 7, missingRates: ['VND'] });
  });

  it('a leg with no rate keeps its own figures and its budget still counts as set', async () => {
    const d = await build({ la: 'VND' });
    const roll = total(d, d.normalizeModel({ legBudgets: { la: 500000 } }), [row({ amount: 20000 })]);
    expect(roll).toMatchObject({ totalBudgetHome: 0, totalSpentHome: 0, missingRates: ['VND'] });
    expect(roll.legs[0]).toMatchObject({ currency: 'VND', budgetLocal: 500000, spentLocal: 20000 });
    expect(isSet(roll)).toBe(true);
    // The same code on both sides needs no rate.
    const home = total(d, d.normalizeModel({ homeCurrency: 'VND', legBudgets: { la: 500000 } }), []);
    expect(home.totalBudgetHome).toBe(500000);
    expect(home).not.toHaveProperty('missingRates');
  });

  it('a home currency with no rate is named too, and an unused leg is not', async () => {
    const d = await build({ la: 'USD', lb: 'KWD' });
    const roll = total(d, d.normalizeModel({ homeCurrency: 'CHF', legBudgets: { la: 100 } }), []);
    expect(roll).toMatchObject({ home: 'CHF', totalBudgetHome: 0, missingRates: ['CHF'] });
  });

  it('day, recap and wrapped figures use the rate, and leave the row out without one', async () => {
    const { expensesByDate } = await import('@/core/budget/burn-rate');
    const { sumExpensesForDate } = await import('@/core/recap/model');
    const { deriveWrapped } = await import('@/core/recap/wrapped');
    const date = '2026-12-10';
    const rows = [
      row({ leg: 'nepal', amount: 100, date }),
      row({ id: 'e2', leg: 'nepal', amount: 52052, currency: 'VND', date }),
    ];
    const rates = { NPR: 100, VND: 26026 };
    const wrapped = (r?: typeof rates) =>
      deriveWrapped(
        { plans: [], expenses: rows, rates: r, journalEntries: [], photos: [], packingItems: [], docItems: [] },
        date,
      ).spend.nepal.total;
    expect([expensesByDate(rows, rates)[date], sumExpensesForDate(rows, date, 'nepal', rates), wrapped(rates)])
      .toEqual([300, 300, 300]);
    expect([expensesByDate(rows)[date], sumExpensesForDate(rows, date, 'nepal'), wrapped()]).toEqual([100, 100, 100]);
  });
});

describe('settling up', () => {
  const split = { paidBy: 'Ana', split: ['Ana', 'Bo', 'Cy'] };

  it('pays the smallest KWD unit and still sums to 0', async () => {
    const d = await build({ la: 'KWD' });
    const [tiny] = d.settle([row({ amount: 0.001, ...split })]);
    expect(tiny.transfers).toEqual([{ from: 'Cy', to: 'Ana', amount: 0.001 }]);
    const [ten] = d.settle([row({ amount: 10, ...split })]);
    expect(Object.values(ten.balances).reduce((a, b) => a + b, 0)).toBeCloseTo(0, 9);
    expect(ten.transfers.reduce((s, t) => s + t.amount, 0)).toBeCloseTo(ten.balances.Ana, 9);
  });

  it('keeps two currencies on one leg apart, the leg’s own first', async () => {
    const d = await build({ la: 'USD' });
    const out = d.settle([
      row({ amount: 30000, currency: 'VND', ...split }),
      row({ id: 'e2', amount: 30, ...split }),
      row({ id: 'e3', amount: 60, currency: 'USD', ...split }),
    ]);
    expect(out.map((s) => [s.leg, s.currency, s.balances.Ana])).toEqual([['la', 'USD', 60], ['la', 'VND', 20000]]);
  });
});

describe('decimals and symbols', () => {
  it('rounds and prints each currency in its own unit', async () => {
    const { currencyDigits, formatMoney, parseAmountInput } = await import('@/core/budget/model');
    expect(['NPR', 'INR', 'THB', 'JPY', 'VND'].map(currencyDigits)).toEqual([0, 0, 0, 0, 0]);
    expect(['USD', 'CHF', 'IDR', 'PKR', 'COP', 'KWD'].map(currencyDigits)).toEqual([2, 2, 2, 2, 2, 3]);
    expect(parseAmountInput('1500.4', 'VND')).toBe(1500);
    expect(parseAmountInput('1.2344', 'KWD')).toBe(1.234);
    expect(formatMoney(1500.4, 'VND')).toBe('₫1,500');
    expect(formatMoney(2, 'KWD')).toBe('KWD 2');
    expect(formatMoney(1.5, 'KWD')).toBe('KWD 1.500');
    expect(formatMoney(1200.5, 'CHF')).toBe('CHF 1,200.50');
    expect(formatMoney(5, 'NZD')).toBe('NZ$5');
    expect(formatMoney(5, 'QQQ')).toBe('QQQ 5');
  });
});

describe('samples saved by v7.10.3', () => {
  async function open(name: string, fetched: Record<string, number> = {}) {
    const dump = JSON.parse(readFileSync(join(__dirname, '__fixtures__', `storage-${name}-v7.10.3.json`), 'utf8'));
    for (const [key, value] of Object.entries(dump.localStorage)) localStorage.setItem(key, value as string);
    for (const [key, value] of Object.entries(dump.sessionStorage)) sessionStorage.setItem(key, value as string);
    const { loadBudget, loadExpenses } = await import('@/core/budget/storage');
    const { rollUp } = await import('@/core/budget/model');
    const { expensesToSpent } = await import('@/core/budget/expenses');
    const { settle } = await import('@/core/budget/settlement');
    const budget = loadBudget();
    const expenses = loadExpenses();
    const rates = { ...fetched, ...budget.rates };
    return {
      roll: rollUp(budget, expensesToSpent(expenses, rates), rates),
      settlements: settle(expenses).map((s) => ({ ...s, balances: { ...s.balances } })),
    };
  }

  it('the built-in trip totals and settles exactly as before', async () => {
    const { roll, settlements } = await open('built-in', { NPR: 1, JPY: 1 });
    expect(roll).toStrictEqual({
      home: 'USD',
      legs: [
        {
          leg: 'nepal',
          currency: 'NPR',
          categories: [
            {
              category: 'food',
              budgetLocal: 30000,
              budgetHome: 196.46365422396858,
              spentLocal: 1850,
              spentHome: 12.115258677144729,
              remainingLocal: 28150,
              remainingHome: 184.34839554682384,
            },
          ],
          budgetLocal: 90000,
          budgetHome: 589.3909626719058,
          spentLocal: 1850,
          spentHome: 12.115258677144729,
          remainingLocal: 88150,
          remainingHome: 577.275703994761,
        },
        {
          leg: 'japan',
          currency: 'JPY',
          categories: [
            {
              category: 'transportation',
              budgetLocal: 60000,
              budgetHome: 376.8844221105528,
              spentLocal: 7200,
              spentHome: 45.22613065326634,
              remainingLocal: 52800,
              remainingHome: 331.65829145728645,
            },
          ],
          budgetLocal: 240000,
          budgetHome: 1507.5376884422112,
          spentLocal: 7200,
          spentHome: 45.22613065326634,
          remainingLocal: 232800,
          remainingHome: 1462.3115577889448,
        },
      ],
      totalBudgetHome: 2096.928651114117,
      totalSpentHome: 57.34138933041107,
      totalRemainingHome: 2039.587261783706,
    });
    expect(settlements).toStrictEqual([
      {
        leg: 'japan',
        currency: 'JPY',
        balances: { Wren: 4800, Tobin: -2400, Isla: -2400 },
        transfers: [
          { from: 'Isla', to: 'Wren', amount: 2400 },
          { from: 'Tobin', to: 'Wren', amount: 2400 },
        ],
      },
    ]);
  });

  it('a custom trip totals exactly as before at the same rate', async () => {
    const { roll, settlements } = await open('custom', { EUR: 0.9 });
    const line = (spentLocal: number, spentHome: number) => ({
      budgetLocal: 0, budgetHome: 0, spentLocal, spentHome, remainingLocal: -spentLocal, remainingHome: -spentHome,
    });
    expect(roll).toStrictEqual({
      home: 'USD',
      legs: [
        {
          leg: 'main',
          currency: 'EUR',
          categories: [
            { category: 'sightseeing', ...line(12, 13.333333333333332) },
            { category: 'food', ...line(24.5, 27.22222222222222) },
          ],
          ...line(36.5, 40.55555555555556),
        },
      ],
      totalBudgetHome: 0,
      totalSpentHome: 40.55555555555556,
      totalRemainingHome: -40.55555555555556,
    });
    expect(settlements).toStrictEqual([]);
  });

  it('a custom trip follows the rate, and without one names it and keeps its own figures', async () => {
    const { roll } = await open('custom', { EUR: 0.93534 });
    expect(roll.totalSpentHome).toBeCloseTo(39.02, 2);
    const without = (await open('custom')).roll;
    expect(without).toMatchObject({ totalSpentHome: 0, missingRates: ['EUR'] });
    expect(without.legs[0].spentLocal).toBe(36.5);
  });
});

describe('the screens', () => {
  const q = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
  const click = (id: string) => act(() => q(id).click());
  function type(id: string, value: string) {
    const el = q(id);
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  function render(component: unknown, props: Record<string, unknown> = {}) {
    const container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    act(() => root!.render(createElement(component as ComponentType<Record<string, unknown>>, props)));
  }
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  async function openDialog(expense?: Expense) {
    const { default: ExpenseDialog } = await import('@/components/expense-dialog');
    render(ExpenseDialog, { open: true, presetLeg: expense?.leg ?? 'japan', expense, onClose: vi.fn() });
  }
  const saved = () => h.updateExpense.mock.calls[0][1];

  it('a note edit keeps the currency and the amount', async () => {
    await openDialog(row({ leg: 'japan', amount: 1500.5, currency: 'VND' }));
    expect(document.body.textContent).toContain('Amount (VND)');
    type('expense-note-input', 'lunch');
    click('expense-save');
    expect(saved()).toMatchObject({ currency: 'VND', amount: 1500.5, note: 'lunch' });
  });

  it('tapping a leg, even the current one, takes that leg’s currency', async () => {
    await openDialog(row({ leg: 'japan', currency: 'VND' }));
    click('expense-leg-japan');
    expect(document.body.textContent).toContain('Amount (JPY)');
    click('expense-leg-nepal');
    click('expense-save');
    expect(saved()).toMatchObject({ leg: 'nepal', currency: 'NPR' });
  });

  it('an edit on a leg this device does not know adds no currency and drops none', async () => {
    await openDialog(row({ leg: 'lb' }));
    type('expense-note-input', 'lunch');
    click('expense-save');
    expect(saved().currency).toBeUndefined();
    act(() => root!.unmount());
    h.updateExpense.mockClear();
    await openDialog(row({ leg: 'lb', currency: 'VND' }));
    click('expense-save');
    expect(saved().currency).toBe('VND');
  });

  it('a new expense stores its currency, from the dialog and from the quick add', async () => {
    await openDialog();
    type('expense-amount-input', '900');
    click('expense-save');
    expect(h.addExpense.mock.calls[0][0]).toMatchObject({ leg: 'japan', currency: 'JPY', amount: 900 });
    act(() => root!.unmount());
    const { default: QuickAdd } = await import('@/components/travel-expense-quickadd');
    render(QuickAdd, { date: '2026-12-10' });
    click('travel-expense-quickadd-trigger');
    type('travel-expense-quickadd-amount', '450');
    click('travel-expense-quickadd-save');
    expect(h.addExpense.mock.calls[1][0]).toMatchObject({ leg: 'nepal', currency: 'NPR', amount: 450 });
  });

  it('Budget and Home name the missing rate instead of a total or a pace', async () => {
    const { saveBudget } = await import('@/core/budget/storage');
    const { normalizeModel } = await import('@/core/budget/model');
    saveBudget(normalizeModel({ rates: { NPR: 152.7 }, legBudgets: { nepal: 1000 } }));
    const split = { paidBy: 'Ana', split: ['Ana', 'Bo'] };
    h.expenses = [
      row({ leg: 'nepal', amount: 500, ...split }),
      row({ id: 'e2', leg: 'nepal', amount: 50000, currency: 'VND', ...split }),
    ];
    const notice = 'No rate for VND, so it is not in the total. Type one in Settings.';

    const { default: BudgetPanel } = await import('@/components/budget-panel');
    render(BudgetPanel);
    await settle();
    expect(q('budget-no-rate').textContent).toBe(notice);
    expect(q('budget-grand-total-value').textContent).toBe('—');
    expect(q('budget-grand-total-spent')).not.toBeNull();
    expect(q('budget-grand-total-remaining')).toBeNull();
    expect(q('burn-rate-no-rate').textContent).toBe(notice);
    expect(q('budget-no-rate').querySelector('a')!.getAttribute('href')).toMatch(/^\/settings\b/);
    expect(q('burn-rate')).toBeNull();
    expect(q('budget-ledger-total').lastElementChild!.textContent).toBe('—');
    expect(q('expense-item-e2-amount').textContent).toContain('₫50,000');
    expect(q('settle-up-leg-nepal').textContent).toContain('NPR');
    expect(q('settle-up-leg-nepal-VND').textContent).toContain('₫25,000');
    act(() => root!.unmount());

    const { default: HomeBento } = await import('@/components/home-bento');
    render(HomeBento);
    await settle();
    expect(q('home-bento-budget').textContent).toBe(`Budget—${notice}`);
  });

  describe('a budget whose home total is 0 for want of a rate still counts as set', () => {
    beforeEach(async () => {
      const { saveBudget } = await import('@/core/budget/storage');
      const { normalizeModel } = await import('@/core/budget/model');
      saveBudget(normalizeModel({ homeCurrency: 'CHF', rates: { NPR: 152.7 }, legBudgets: { nepal: 1000 } }));
    });

    it('on Home', async () => {
      const { default: HomeBento } = await import('@/components/home-bento');
      render(HomeBento);
      await settle();
      expect(q('home-bento-budget').textContent).toBe('Budget—No rate for CHF, so it is not in the total. Type one in Settings.');
    });

    it('on Readiness', async () => {
      const { default: HomeReadiness } = await import('@/components/home-readiness');
      render(HomeReadiness);
      expect(q('home-readiness-budget').dataset.status).toBe('ready');
    });
  });
});
