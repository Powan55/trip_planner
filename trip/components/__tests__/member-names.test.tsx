// @vitest-environment jsdom
//
// #1303: members by name in a trip's member list and in the expense split and payer pickers.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/hooks/use-online', () => ({ useOnline: () => true }));
vi.mock('@/lib/firebase-config', () => ({ getTripId: () => 'trip-key-1', isRemoteConfigured: () => true }));
vi.mock('@/core/trips', async (orig) => ({
  ...(await orig<typeof import('@/core/trips')>()),
  isDefaultTrip: () => false,
}));
let roster: Record<string, string> = {};
vi.mock('@/lib/trips-remote', () => ({
  fetchTripMembers: async () => ({ state: 'roster', members: roster }),
  removeTripMember: async () => 'ok',
}));
const syncTripPeople = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/people-remote', () => ({ syncTripPeople }));
vi.mock('@/lib/invites-remote', () => ({ listInvites: async () => [] }));
vi.mock('@/lib/firebase-remote', () => ({ getRemote: async () => ({ uid: 'me-uid-long' }) }));
vi.mock('@/components/photo-attach', () => ({ default: () => null }));
const addExpense = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-expenses', () => ({
  useExpenses: () => ({ addExpense, updateExpense: vi.fn(), expenses: [] }),
}));

import TripMembers from '@/components/trip-members';
import ExpenseDialog from '@/components/expense-dialog';
import { setTripPeople } from '@/lib/trip-people';
import { signIn } from '@/lib/token-auth';

const all = (id: string) => [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const must = (id: string) => {
  const [el] = all(id);
  if (!el) throw new Error(`missing [data-testid="${id}"]`);
  return el;
};
const click = (el: HTMLElement) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

let root: Root;
let container: HTMLDivElement;

async function mount(el: ReactElement, people: Record<string, string>) {
  roster = Object.fromEntries(Object.keys(people).map((id, i) => [id, i === 0 ? 'owner' : 'member']));
  setTripPeople({ tripId: 'trip-key-1', me: 'me-uid-long', names: new Map(Object.entries(people)) });
  root = createRoot(container);
  act(() => root.render(el));
  await flush();
}
const access = (people: Record<string, string>) => mount(createElement(TripMembers, { tripId: 'trip-key-1' }), people);
const split = async (people: Record<string, string>) => {
  await mount(createElement(ExpenseDialog, { open: true, presetLeg: 'nepal', onClose: () => {} }), people);
  click(must('expense-split-toggle'));
};
const arrive = (people: Record<string, string>) =>
  act(() => setTripPeople({ tripId: 'trip-key-1', me: 'me-uid-long', names: new Map(Object.entries(people)) }));
const save = () => {
  const amount = must('expense-amount-input') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '30');
    amount.dispatchEvent(new Event('input', { bubbles: true }));
  });
  click(must('expense-save'));
};

beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  window.localStorage.clear();
  vi.clearAllMocks();
  signIn('Alex');
  container = document.createElement('div');
  document.body.appendChild(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the member list', () => {
  it('shows names first, marks you, and falls back to the short code', async () => {
    await access({ 'me-uid-long': 'Stale Alex', 'bo-uid-long': 'Bo', 'quiet-uid-long': '' });
    const rows = all('settings-access-row').map((r) => r.textContent ?? '');
    expect(rows[0]).toMatch(/^AlexOwner · You/);
    expect(rows[1]).toMatch(/^BoMember/);
    expect(rows[2]).toMatch(/^quiet-ui…Member/);
    expect(syncTripPeople).toHaveBeenCalledWith('trip-key-1');
  });

  it('names the person on the buttons and in both dialogs', async () => {
    await access({ 'me-uid-long': 'Alex', 'bo-uid-long': 'Bo' });
    expect(must('settings-access-promote').getAttribute('aria-label')).toBe('Make owner: Bo');
    expect(must('settings-access-remove').getAttribute('aria-label')).toBe('Remove Bo');
    click(must('settings-access-promote'));
    await flush();
    expect(must('settings-access-promote-dialog').textContent).toContain('Make Bo (bo-uid-l) an owner?');
    click(must('settings-access-promote-cancel'));
    await flush();
    click(must('settings-access-remove'));
    await flush();
    const dialog = must('settings-access-remove-dialog').textContent;
    expect(dialog).toContain('Remove Bo?');
    expect(dialog).toContain('They can’t open this trip again unless they use an invite link.');
    click(must('settings-access-remove-confirm'));
    await flush();
    expect(must('settings-access-status').textContent).toBe(
      'Removed from the member list. They can’t open this trip unless they use an invite link.',
    );
  });

  it('two people with one name both show their code', async () => {
    await access({ 'me-uid-long': 'Alex', 'bo-uid-long': 'alex', 'cy-uid-long': 'Cy' });
    const rows = all('settings-access-row').map((r) => r.textContent ?? '');
    expect(rows[0]).toContain('Alexme-uid-l…');
    expect(rows[1]).toContain('alexbo-uid-l…');
    expect(rows[2]).not.toContain('…');
    expect(must('settings-access-remove').getAttribute('aria-label')).toBe('Remove alex (bo-uid-l)');
  });
});

describe('the expense pickers', () => {
  it('offer a member with no expenses, and save them in the split', async () => {
    await split({ 'me-uid-long': 'Stale Alex', 'bo-uid-long': 'Bo', 'quiet-uid-long': '' });
    const ids = [...document.body.querySelectorAll('[data-testid^="expense-payer-"]')].map((e) => e.textContent);
    expect(ids).toEqual(['Alex', 'Bo']);
    expect(all('expense-same-name')).toHaveLength(0);

    click(must('expense-payer-Bo'));
    save();
    expect(addExpense).toHaveBeenCalledWith(expect.objectContaining({ paidBy: 'Bo', split: ['Alex', 'Bo'] }));
  });

  it('names that load after the dialog opened join the default split', async () => {
    await split({});
    arrive({ 'me-uid-long': 'Alex', 'bo-uid-long': 'Bo' });
    save();
    expect(addExpense).toHaveBeenCalledWith(expect.objectContaining({ split: ['Alex', 'Bo'] }));
  });

  it('a split picked by hand survives names that load later', async () => {
    await split({ 'me-uid-long': 'Alex', 'bo-uid-long': 'Bo' });
    click(must('expense-split-member-Alex'));
    arrive({ 'me-uid-long': 'Alex', 'bo-uid-long': 'Bo', 'cy-uid-long': 'Cy' });
    expect(must('expense-split-member-Cy').getAttribute('aria-pressed')).toBe('false');
    save();
    expect(addExpense).toHaveBeenCalledWith(expect.objectContaining({ split: ['Bo'] }));
  });

  it('say so when two people share a name', async () => {
    await split({ 'me-uid-long': 'Alex', 'bo-uid-long': 'Alex' });
    expect(all('expense-split-member-Alex')).toHaveLength(1);
    expect(all('expense-same-name').map((e) => e.textContent)).toEqual([
      'Two people here are called Alex. Their costs are counted together.',
    ]);
  });
});
