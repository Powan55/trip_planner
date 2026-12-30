// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

vi.mock('framer-motion', async (orig) => ({
  ...(await orig<typeof import('framer-motion')>()),
  useInView: () => true,
  useReducedMotion: () => true,
}));
vi.mock('@/hooks/use-photos', () => ({
  usePhotos: () => ({ repointExpense: vi.fn(), photosFor: () => [], removePhoto: vi.fn() }),
}));
vi.mock('@/components/expense-log-host', () => ({ EXPENSE_OPEN_EVENT: 'expense:open' }));

import BudgetPanel from '@/components/budget-panel';
import { saveBudget, saveExpenses } from '@/core/budget/storage';
import { normalizeModel } from '@/core/budget/model';

vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  localStorage.clear();
});

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const usd = (el: Element | null | undefined) => Number((el?.textContent ?? '').replace(/[^0-9.]/g, ''));

function render(legs: string[]) {
  saveBudget(normalizeModel({ rates: { NPR: 100, JPY: 200 } }));
  saveExpenses(
    legs.map((leg, i) => ({
      id: `e${i}`, leg, category: 'food', amount: 1000, createdAt: `t${i}`, paidBy: 'Ana', split: ['Ana', 'Bo'],
    })),
  );
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(createElement(BudgetPanel)));
}

describe('budget panel with spend on a leg this device does not know', () => {
  it('ledger rows add up to the shown total and the leg reads as unassigned', () => {
    render(['nepal', 'japan', 'lb']);
    const rows = [...q('budget-ledger')!.querySelectorAll('tbody tr')];
    const total = rows.pop();
    const sum = rows.reduce((s, r) => s + usd(r.lastElementChild), 0);
    expect(sum).toBe(1015); // 1000/100 + 1000/200 + 1000
    expect(usd(total?.lastElementChild)).toBe(sum);
    expect(usd(q('budget-grand-total-spent'))).toBe(sum);

    const row = q('budget-ledger-unassigned')!;
    expect(row.textContent).toContain('Unassigned, in USD');
    expect(row.children.length).toBe(rows[0].children.length);
    expect(q('expense-item-e2-amount')!.textContent).toContain('Unassigned');
    expect(q('settle-up-leg-lb')!.textContent).toContain('Unassigned · USD');
  });

  it('shows no unassigned row when every leg is known', () => {
    render(['nepal', 'japan']);
    expect(q('budget-ledger-unassigned')).toBeNull();
    expect(q('budget-panel')!.textContent).not.toContain('Unassigned');
  });
});
