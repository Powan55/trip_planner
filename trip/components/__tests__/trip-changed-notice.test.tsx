// @vitest-environment jsdom
// The dates of the open trip changed elsewhere: one toast, never a reload by itself.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { TripConfigBlock } from '@/core/trips/registry';

const ID = '11111111-2222-4333-8444-555566667777';
const CONFIG: TripConfigBlock = {
  start: '2027-05-01',
  end: '2027-05-09',
  destinations: ['Lima'],
  vibe: 'none',
  stops: [{ date: '2027-05-01', city: 'Lima' }],
  updatedAt: 0,
};
const LATER = { ...CONFIG, end: '2027-05-12', updatedAt: 500 };

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  fetchTripMeta: vi.fn(),
  merged: undefined as undefined | ((activeTripChanged: boolean) => void),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/lib/firebase-config', async (original) => ({
  ...(await original<typeof import('@/lib/firebase-config')>()),
  isRemoteConfigured: () => true,
}));
vi.mock('@/lib/trips-remote', () => ({
  fetchTripMeta: mocks.fetchTripMeta,
  pushTripMeta: async () => {},
  subscribeTripList: (_code: string, onMerge: (changed: boolean) => void) => {
    mocks.merged = onMerge;
    return () => {};
  },
}));

import TripChangedNotice from '@/components/trip-changed-notice';
import { createSyncCodeTripListSync, runTripMetaSelfHeal } from '@/components/itinerary-provider';
import { DEFAULT_TRIP_ID, setActiveTripId, setSyncCode, STORAGE_KEYS, tripMetaSelfHealGuard } from '@/core/storage/gateway';
import { applyRemoteTripMeta, joinTrip, setTripConfig } from '@/core/trips/registry';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const real = window.location;
const reload = vi.fn();
const receive = (config: TripConfigBlock, name = 'Andes') => applyRemoteTripMeta(ID, { name, config, updatedAt: Date.now() + 9e6 });
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const storageEvent = (key: string) => act(async () => void window.dispatchEvent(new StorageEvent('storage', { key })));
async function comeBack(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * 60_000);
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2027, 1, 1) });
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('tripPlannerToken', 'Sam');
  localStorage.setItem('tripPlannerUserName', 'Sam');
  mocks.toast.mockClear();
  mocks.fetchTripMeta.mockReset().mockResolvedValue(undefined);
  reload.mockClear();
  Object.defineProperty(window, 'location', { value: { reload }, configurable: true, writable: true });
  joinTrip(ID, 'Andes');
  setTripConfig(ID, CONFIG);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<TripChangedNotice />));
});
afterEach(() => {
  act(() => root.unmount());
  Object.defineProperty(window, 'location', { value: real, configurable: true, writable: true });
  vi.useRealTimers();
});

function expectOneToast() {
  expect(mocks.toast).toHaveBeenCalledTimes(1);
  const [text, options] = mocks.toast.mock.calls[0];
  expect(text).toBe("This trip's dates or places changed.");
  expect(options).toMatchObject({ duration: Infinity, action: { label: 'Reload' } });
  expect(reload).not.toHaveBeenCalled();
  options.action.onClick();
  expect(reload).toHaveBeenCalledTimes(1);
}

describe('the notice', () => {
  it('shows after the synced trip list brought new dates', async () => {
    setSyncCode('99999999-2222-4333-8444-555566667777');
    const sync = createSyncCodeTripListSync();
    sync.activate();
    await settle();
    mocks.merged!(false);
    expect(mocks.toast).not.toHaveBeenCalled();
    receive(LATER);
    mocks.merged!(false);
    mocks.merged!(false);
    sync.teardown();
    expectOneToast();
  });

  it('shows when another tab stored new dates', async () => {
    receive(LATER);
    await storageEvent('something-else');
    expect(mocks.toast).not.toHaveBeenCalled();
    await storageEvent(STORAGE_KEYS.knownTrips);
    await storageEvent(STORAGE_KEYS.knownTrips);
    expectOneToast();
  });

  it('shows on return to the tab, which reads the shared copy again after five minutes', async () => {
    mocks.fetchTripMeta.mockResolvedValue({ name: 'Andes', config: LATER });
    await comeBack(4);
    expect(mocks.fetchTripMeta).not.toHaveBeenCalled();
    await comeBack(2);
    await comeBack(1);
    expect(mocks.fetchTripMeta).toHaveBeenCalledTimes(1);
    expectOneToast();
  });

  it('shows on load when the one reload was already used, and not for a new name', async () => {
    tripMetaSelfHealGuard.markRun(ID);
    mocks.fetchTripMeta.mockResolvedValue({ name: 'Andes 2027', config: CONFIG, updatedAt: Date.now() + 9e6 });
    runTripMetaSelfHeal();
    await settle();
    expect(mocks.toast).not.toHaveBeenCalled();
    mocks.fetchTripMeta.mockResolvedValue({ name: 'Andes 2027', config: LATER });
    runTripMetaSelfHeal();
    await settle();
    expectOneToast();
  });

  it('stays quiet for a rename, a found location, and the built-in trip', async () => {
    receive(CONFIG, 'Andes 2027');
    setTripConfig(ID, { ...CONFIG, cityCoords: { Lima: { latitude: -12, longitude: -77 } } }, false);
    await storageEvent(STORAGE_KEYS.knownTrips);
    act(() => root.unmount());
    setActiveTripId(DEFAULT_TRIP_ID);
    root = createRoot(document.createElement('div'));
    await act(async () => root.render(<TripChangedNotice />));
    receive(LATER);
    await storageEvent(STORAGE_KEYS.knownTrips);
    await comeBack(10);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.fetchTripMeta).not.toHaveBeenCalled();
  });
});
