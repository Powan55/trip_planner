// @vitest-environment jsdom
//
// #565 — removing a member had no offline gate and no confirm: offline, the write never settles and
// `busy` never clears. #569 — the
// home-currency toggle used role=radiogroup/radio with no arrow-key support, an incomplete
// keyboard pattern; it is now plain buttons with aria-pressed.
//
// Harness mirrors backup-restore-dialog.test.tsx: plain react-dom/client via `act`, no
// @testing-library in this repo.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let online = true;
vi.mock('@/hooks/use-online', () => ({ useOnline: () => online }));

vi.mock('@/lib/firebase-config', () => ({
  getTripId: () => 'trip-key-1',
  isRemoteConfigured: () => true,
}));

const fetchTripMembers = vi.fn(async () => ({ state: 'roster', members: { me: 'owner', them: 'member' } }));
const removeTripMember = vi.fn(async () => 'ok');
vi.mock('@/lib/trips-remote', () => ({
  fetchTripMembers: (...a: unknown[]) => fetchTripMembers(...(a as [])),
  removeTripMember: (...a: unknown[]) => removeTripMember(...(a as [])),
}));
const getRemote = vi.fn(async () => ({ uid: 'me' }));
vi.mock('@/lib/firebase-remote', () => ({ getRemote: () => getRemote() }));
vi.mock('@/lib/invites-remote', () => ({ listInvites: async () => [] }));

const commit = vi.fn();
const setHomeCurrency = vi.fn();
vi.mock('@/hooks/use-budget', () => ({
  useBudget: () => ({
    model: { version: 1, homeCurrency: 'USD', rates: { NPR: 152.7, JPY: 159.2 }, legBudgets: {}, categoryBudgets: {} },
    commit: (fn: (m: any) => any) => commit(fn),
    setHomeCurrency: (c: string) => setHomeCurrency(c),
  }),
}));

import { CurrencyGroup } from '@/components/settings-panel';
import TripMembers from '@/components/trip-members';

function q<T extends HTMLElement = HTMLElement>(testId: string): T | null {
  return document.body.querySelector<T>(`[data-testid="${testId}"]`);
}
function must<T extends HTMLElement = HTMLElement>(testId: string): T {
  const el = q<T>(testId);
  if (!el) throw new Error(`missing [data-testid="${testId}"]`);
  return el;
}
async function flush(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  online = true;
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('TripMembers — #565 offline gate + confirm-before-remove', () => {
  it('disables the controls and shows an alert when the connection goes', async () => {
    root = createRoot(container);
    act(() => root.render(createElement(TripMembers, { tripId: 'trip-key-1' })));
    await flush();
    online = false;
    act(() => root.render(createElement(TripMembers, { tripId: 'trip-key-1' })));

    const banner = must('settings-access-offline');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(must<HTMLButtonElement>('settings-access-remove').disabled).toBe(true);
    expect(must<HTMLButtonElement>('trip-invites-create').disabled).toBe(true);
  });

  it('requires a confirm dialog before removeTripMember is called, and busy always clears', async () => {
    root = createRoot(container);
    act(() => root.render(createElement(TripMembers, { tripId: 'trip-key-1' })));
    await flush();

    const removeBtn = must<HTMLButtonElement>('settings-access-remove');
    act(() => removeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    // Dialog open, no removal fired yet.
    expect(removeTripMember).not.toHaveBeenCalled();
    expect(q('settings-access-remove-dialog')).not.toBeNull();

    const confirmBtn = must<HTMLButtonElement>('settings-access-remove-confirm');
    act(() => confirmBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();

    expect(removeTripMember).toHaveBeenCalledWith('trip-key-1', 'them');
    expect(must<HTMLButtonElement>('settings-access-remove').disabled).toBe(false); // busy cleared
  });
});

describe('CurrencyGroup — #569 aria-pressed, not role=radio', () => {
  it('renders plain buttons with aria-pressed and no radio roles', async () => {
    root = createRoot(container);
    act(() => root.render(createElement(CurrencyGroup)));
    await flush();

    const group = must('budget-currency-toggle');
    expect(group.getAttribute('role')).toBeNull();

    const usd = must<HTMLButtonElement>('budget-currency-usd');
    expect(usd.getAttribute('role')).toBeNull();
    expect(usd.getAttribute('aria-pressed')).toBe('true');

    const npr = must<HTMLButtonElement>('budget-currency-npr');
    expect(npr.getAttribute('aria-pressed')).toBe('false');

    act(() => npr.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    expect(setHomeCurrency).toHaveBeenCalledWith('NPR');
    expect(commit).not.toHaveBeenCalled();
  });
});
