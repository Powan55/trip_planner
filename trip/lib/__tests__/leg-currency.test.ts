// @vitest-environment jsdom
// A trip section that gets another currency: every amount is worth the same before and after.
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firebaseConfigMock } from './firebase-config-mock';
import type { BudgetModel } from '@/core/budget/model';
import type { Expense } from '@/core/budget/expenses';

const ID = '11111111-2222-4333-8444-555566667777';
vi.mock('@/lib/firebase-config', (io) => firebaseConfigMock(io, () => true, '11111111-2222-4333-8444-555566667777'));
vi.mock('@/lib/expenses-ports', () => ({ expensesSyncPort: { push: async () => {} } }));
vi.mock('@/lib/budget-ports', () => ({ budgetSyncPort: { push: async () => {} } }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RATES = { PEN: 3.7, BOB: 6.9, KWD: 0.307, JPY: 151.3 };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Fresh modules on a trip whose first section has this currency, with what is stored. */
async function page(currency: string) {
  localStorage.setItem('tripPlannerActiveTrip', ID);
  const config = {
    start: '2027-05-01', end: '2027-05-09', destinations: ['Lima', 'La Paz'], vibe: 'none', currency, updatedAt: 0,
    legs: [{ id: 'main', name: 'Peru', currency }, { id: 'bo', name: 'Bolivia', currency: 'BOB' }],
  };
  localStorage.setItem('tripPlannerKnownTrips', JSON.stringify([{ id: ID, name: 'Andes', joinedAt: 1, config }]));
  vi.resetModules();
  const model = await import('@/core/budget/model');
  const { expensesToSpent } = await import('@/core/budget/expenses');
  const storage = await import('@/core/budget/storage');
  const { useExpenses } = await import('@/hooks/use-expenses');
  const { useBudget } = await import('@/hooks/use-budget');
  const store = {} as { expenses: ReturnType<typeof useExpenses>; budget: ReturnType<typeof useBudget> };
  const Probe = () => {
    store.expenses = useExpenses();
    store.budget = useBudget();
    return null;
  };
  act(() => root?.unmount());
  root = createRoot(document.createElement('div'));
  act(() => root!.render(createElement(Probe)));
  return {
    ...model, ...storage, store,
    ...(await import('@/core/budget/flatten')),
    ...(await import('@/core/sync/merge-budget')),
    ...(await import('@/core/sync/merge-items')),
    totals: () => model.rollUp(storage.loadBudget(), expensesToSpent(storage.loadExpenses(), RATES), RATES),
  };
}
type Page = Awaited<ReturnType<typeof page>>;

let root: Root | undefined;
beforeEach(() => localStorage.clear(), 30_000);
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});

const row = (id: string, over: Partial<Expense>): Expense => ({ id, leg: 'main', category: 'food', amount: 100, createdAt: 't', ...over });
const ROWS = [row('old', {}), row('new', { currency: 'PEN' }), row('usd', { currency: 'USD', amount: 7 }), row('other', { leg: 'bo' })];
const BUDGET = { homeCurrency: 'USD', legBudgets: { main: 1000, bo: 500 }, categoryBudgets: { main: { food: 333, hotel: 12 }, bo: { food: 9 } } };

function change(p: Page, to: string) {
  act(() => {
    expect(p.store.expenses.pinCurrency('main', 'PEN')).toBe(true);
    expect(p.store.budget.commit((m) => p.convertLegBudget(m, 'main', 'PEN', to, RATES)!)).toBe(true);
  });
}

describe('a new currency for a section', { timeout: 30_000 }, () => {
  it.each([['USD', 0.01], ['KWD', 0.01], ['JPY', 0.01]])('leaves every total what it was: %s', async (to, cent) => {
    const before = await page('PEN');
    before.saveExpenses(ROWS);
    before.saveBudget(before.normalizeModel(BUDGET));
    const was = before.totals();
    expect(was.totalSpentHome).toBeCloseTo(200 / 3.7 + 7 + 100 / 6.9, 6);
    change(before, to);

    const after = await page(to);
    expect(after.legCurrency('main')).toBe(to);
    const now = after.totals();
    expect(now.legs[1]).toEqual(was.legs[1]);
    expect(now.totalSpentHome).toBeCloseTo(was.totalSpentHome, 6);
    // A budget is rounded once, by at most half of the smallest amount shown.
    expect(Math.abs(now.totalBudgetHome - was.totalBudgetHome)).toBeLessThanOrEqual(cent);
    const food = (t: typeof was) => t.legs[0].categories.find((c) => c.category === 'food')!;
    expect(Math.abs(food(now).budgetHome - food(was).budgetHome)).toBeLessThanOrEqual(cent);
    expect(now).not.toHaveProperty('missingRates');
  });

  it('rounds like the amounts are shown, keeps the other section, and needs a rate only for a budget', async () => {
    const p = await page('PEN');
    const model = p.normalizeModel(BUDGET);
    const main = (m: BudgetModel | null) => [m!.legBudgets.main, m!.categoryBudgets.main];
    expect(main(p.convertLegBudget(model, 'main', 'PEN', 'KWD', RATES))).toEqual([82.973, { food: 27.63, hotel: 0.996 }]);
    expect(main(p.convertLegBudget(model, 'main', 'PEN', 'JPY', RATES))).toEqual([40892, { food: 13617, hotel: 491 }]);
    const usd = p.convertLegBudget(model, 'main', 'PEN', 'USD', RATES)!;
    expect(main(usd)).toEqual([270.27, { food: 90, hotel: 3.24 }]);
    expect({ ...usd, legBudgets: { ...usd.legBudgets, main: 1000 }, categoryBudgets: { ...usd.categoryBudgets, main: model.categoryBudgets.main } }).toEqual(model);

    expect(p.convertLegBudget(model, 'main', 'PEN', 'CLP', RATES)).toBeNull();
    expect(p.convertLegBudget(model, 'main', 'CLP', 'USD', RATES)).toBeNull();
    const empty = p.normalizeModel({ ...BUDGET, legBudgets: { bo: 500 }, categoryBudgets: {} });
    expect(p.convertLegBudget(empty, 'main', 'PEN', 'CLP', {})).toBe(empty);
  });

  it('arrives the same on a second device', async () => {
    const a = await page('PEN');
    a.saveExpenses(ROWS);
    act(() => void a.store.budget.commit(() => a.normalizeModel(BUDGET)));
    const theirs = clone({ rows: a.loadExpenses(), fields: a.modelToFields(a.loadBudget()) });
    const was = a.totals();
    change(a, 'USD');
    const sent = clone({ rows: a.loadExpenses(), fields: a.modelToFields(a.loadBudget()) });

    localStorage.clear();
    const b = await page('USD');
    for (const rows of [b.mergeItems(theirs.rows, sent.rows), b.mergeItems(sent.rows, theirs.rows)]) {
      b.saveExpenses(rows);
      b.saveBudget(b.fieldsToModel(b.mergeBudget(theirs.fields, sent.fields)));
      const now = b.totals();
      expect(now.totalSpentHome).toBeCloseTo(was.totalSpentHome, 6);
      expect(now.legs[0].budgetLocal).toBe(270.27);
      expect(now.legs[1]).toEqual(was.legs[1]);
    }
  });
});

describe('legsWithMoney', () => {
  it('counts live expenses, section budgets and category budgets, on any section', async () => {
    const { legsWithMoney } = await import('@/core/budget/expenses');
    const { normalizeModel } = await import('@/core/budget/model');
    const rows = [row('a', { leg: 'x', amount: 0 }), row('b', { leg: 'gone', deleted: true })];
    const budget = normalizeModel({ legBudgets: { y: 5, zero: 0 }, categoryBudgets: { z: { food: 1 }, none: { food: 0 } } });
    expect([...legsWithMoney(rows, budget)].sort()).toEqual(['x', 'y', 'z']);
  });
});
