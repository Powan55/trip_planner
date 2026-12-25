import { describe, it, expect, vi, afterEach } from 'vitest';
import type { BudgetFields } from '@/core/sync/merge-budget';
import type { BudgetModel } from '@/core/budget/model';

const PEER = '000000000005000:000000:peer';

/** The budget modules as loaded by a device whose trip has these legs. */
async function deviceWith(...ids: string[]) {
  vi.resetModules();
  vi.doMock('@/core/trips', () => ({
    getActiveTrip: () => ({ legs: ids.map((id) => ({ id, currency: 'USD' })) }),
  }));
  return {
    ...(await import('@/core/budget/model')),
    ...(await import('@/core/budget/flatten')),
    ...(await import('@/core/budget/expenses')),
    ...(await import('@/core/budget/settlement')),
    ...(await import('@/core/sync/merge-budget')),
  };
}
type Device = Awaited<ReturnType<typeof deviceWith>>;

const throughDisk = (d: Device, m: BudgetModel) => d.normalizeModel(JSON.parse(JSON.stringify(m)));
const takeSnapshot = (d: Device, m: BudgetModel, remote: BudgetFields) =>
  throughDisk(d, d.fieldsToModel(d.mergeBudget(d.modelToFields(m), remote)));

const doc: BudgetFields = {
  homeCurrency: { v: 'USD', hlc: PEER },
  'legBudgets.lb': { v: 900, hlc: PEER },
  'categoryBudgets.lb.food': { v: 250, hlc: PEER },
};

afterEach(() => {
  vi.doUnmock('@/core/trips');
  vi.resetModules();
});

describe('a budget on a leg this device does not know', () => {
  it('survives when the budget arrives before the leg', async () => {
    const old = await deviceWith('la');
    const behind = takeSnapshot(old, throughDisk(old, old.DEFAULT_BUDGET), doc);
    expect(behind.legBudgets.lb).toBe(900);
    expect(behind.categoryBudgets.lb).toEqual({ food: 250 });
    expect(old.modelToFields(behind)).toMatchObject(doc);

    const now = await deviceWith('la', 'lb');
    const mine = now.modelToFields(throughDisk(now, behind));
    for (const merged of [now.mergeBudget(mine, doc), now.mergeBudget(doc, mine)]) {
      expect(merged['categoryBudgets.lb.food']).toEqual({ v: 250, hlc: PEER });
      expect(merged['legBudgets.lb']).toEqual({ v: 900, hlc: PEER });
    }
  });

  it('survives when the leg arrives before the budget', async () => {
    const old = await deviceWith('la');
    const stored = throughDisk(old, old.DEFAULT_BUDGET);
    const now = await deviceWith('la', 'lb');
    const synced = takeSnapshot(now, throughDisk(now, stored), doc);
    const mine = now.modelToFields(synced);
    for (const merged of [now.mergeBudget(mine, doc), now.mergeBudget(doc, mine)]) {
      expect(merged['categoryBudgets.lb.food']).toEqual({ v: 250, hlc: PEER });
      expect(merged['legBudgets.lb']).toEqual({ v: 900, hlc: PEER });
    }
  });

  it('survives a reset made here before the leg arrives', async () => {
    const old = await deviceWith('la');
    const behind = takeSnapshot(old, old.DEFAULT_BUDGET, doc);
    const reset = old.stampBudgetChanges(behind, { ...old.DEFAULT_BUDGET, homeCurrency: 'JPY' }, 9000, 'me');
    const now = await deviceWith('la', 'lb');
    const mine = now.modelToFields(throughDisk(now, reset));
    expect(now.mergeBudget(mine, doc)['categoryBudgets.lb.food']).toEqual({ v: 250, hlc: PEER });
    expect(mine.homeCurrency.v).toBe('JPY');
  });

  it('is never sent as a clear, without its stamp, or under an unsafe id', async () => {
    const d = await deviceWith('la');
    const fields = d.modelToFields({
      ...d.DEFAULT_BUDGET,
      legBudgets: JSON.parse('{"la":1,"lb":900,"a/b":3,"__proto__":4}'),
      sync: {
        fieldHlc: {
          'categoryBudgets.lb.food': PEER,
          'legBudgets.a/b': PEER,
          'legBudgets.__proto__': PEER,
          'legBudgets.constructor': PEER,
        },
      },
    });
    expect(Object.keys(fields).sort()).toEqual(['homeCurrency', 'legBudgets.la', 'rates.JPY', 'rates.NPR']);
  });

  it('a different amount restored here does not go out under the stamp of the old one', async () => {
    const d = await deviceWith('la');
    const behind = takeSnapshot(d, d.DEFAULT_BUDGET, doc);
    const restored = d.stampBudgetChanges(behind, { ...behind, legBudgets: { la: 1, lb: 999 } }, 9000, 'me');
    expect(d.mergeBudget(d.modelToFields(restored), doc)['legBudgets.lb']).toEqual({ v: 900, hlc: PEER });
  });

  it('an id that names an inherited property is an ordinary key, and __proto__ is refused', async () => {
    const d = await deviceWith('la');
    const m = d.fieldsToModel(
      JSON.parse(`{"categoryBudgets.constructor.food":{"v":5,"hlc":"${PEER}"},"categoryBudgets.__proto__.food":{"v":6,"hlc":"${PEER}"},"legBudgets.__proto__":{"v":7,"hlc":"${PEER}"}}`),
    );
    expect(Object.keys(m.categoryBudgets)).toEqual(['constructor']);
    expect(Object.keys(m.legBudgets)).toEqual(['la']);
    expect(Object).not.toHaveProperty('food');
    expect({}).not.toHaveProperty('food');
  });
});

describe('spend on a leg this device does not know', () => {
  const row = (id: string, leg: string, amount: number, over = {}) => ({
    id, leg, amount, category: 'food', createdAt: 't', ...over,
  });

  it('is counted as USD in the total, converted to the display currency', async () => {
    const d = await deviceWith('la');
    const spent = d.expensesToSpent([row('a', 'la', 10), row('b', 'lb', 5), row('c', 'lc', 7)]);
    const model = d.normalizeModel({ homeCurrency: 'JPY', rates: { NPR: 100, JPY: 200 } });
    const roll = d.rollUp(model, spent);
    expect(roll.unassignedSpentHome).toBe(2400);
    expect(roll.totalSpentHome).toBe(4400);
    expect(roll.totalRemainingHome).toBe(-4400);
  });

  it('leaves the rollup of known legs exactly as it was, with no extra key', async () => {
    const d = await deviceWith('la');
    const spent = d.expensesToSpent([row('a', 'la', 10)]);
    expect(spent).toStrictEqual({ byLeg: { la: 10 }, byCategory: { la: { food: 10 } } });
    const line = (budget: number, used: number) => ({
      budgetLocal: budget, budgetHome: budget, spentLocal: used, spentHome: used,
      remainingLocal: budget - used, remainingHome: budget - used,
    });
    expect(d.rollUp(d.normalizeModel({ legBudgets: { la: 50, lb: 900 } }), spent)).toStrictEqual({
      home: 'USD',
      legs: [{ leg: 'la', currency: 'USD', categories: [{ category: 'food', ...line(0, 10) }], ...line(50, 10) }],
      totalBudgetHome: 50,
      totalSpentHome: 10,
      totalRemainingHome: 40,
    });
  });

  it('settles each unknown leg on its own, as USD', async () => {
    const d = await deviceWith('la');
    const split = { paidBy: 'Ana', split: ['Ana', 'Bo'] };
    const out = d.settle([row('b', 'lb', 10, split), row('c', 'lc', 30, split), row('a', 'la', 4, split)]);
    expect(out.map((s) => [s.leg, s.currency, s.transfers])).toEqual([
      ['la', 'USD', [{ from: 'Bo', to: 'Ana', amount: 2 }]],
      ['lb', 'USD', [{ from: 'Bo', to: 'Ana', amount: 5 }]],
      ['lc', 'USD', [{ from: 'Bo', to: 'Ana', amount: 15 }]],
    ]);
  });
});
