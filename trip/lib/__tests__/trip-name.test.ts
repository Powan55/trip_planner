// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const pushed = vi.hoisted(() => ({ meta: [] as string[], list: [] as string[][] }));
vi.mock('@/lib/trips-remote', async () => {
  const { listKnownTrips } = await import('@/core/trips/registry');
  return {
    pushTripMeta: async (_id: string, meta: { name: string }) => void pushed.meta.push(meta.name),
    pushTripList: async () => void pushed.list.push(listKnownTrips().map((t) => t.name)),
    subscribeTripList: () => () => {},
    createTripDoc: async () => {},
  };
});
vi.mock('@/lib/city-geocode', () => ({
  resolveAndCacheCityCoords: async () => {},
  searchPlaces: async () => ({ status: 'offline' }),
}));

import TripsHub from '@/components/trips-hub';
import { firstChars } from '@/core/text';
import { getKnownTrip, joinTrip, listKnownTrips, renameKnownTrip, SHARED_NAME, tidyTripName } from '@/core/trips/registry';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = '11111111-2222-4333-8444-555566667777';
const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
const RAW = '\u202E Trip\u0000\u2066 to\n\u200F Lima ';

describe('a trip name', () => {
  it.each([
    ['control and direction characters become spaces', RAW, 'Trip to Lima'],
    ['an emoji in the last place stays whole', 'x'.repeat(39) + FAMILY + 'y', 'x'.repeat(39) + FAMILY],
    ['joiners stay', `${FAMILY} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645`, `${FAMILY} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645`],
    ['a cut that lands on a space leaves none', `${'x'.repeat(39)} y`, 'x'.repeat(39)],
    ['many long emoji are cut to three code units a character', FAMILY.repeat(40), FAMILY.repeat(10)],
    ['one endless character is dropped', `Lima e${'\u0301'.repeat(5000)}`, 'Lima'],
    ['nothing is left of blanks', ' \u200E\t', ''],
  ])('%s', (_label, raw, tidy) => {
    expect(tidyTripName(raw)).toBe(tidy);
    expect(tidyTripName(tidy)).toBe(tidy);
  });

  it('is cut by code points where the browser cannot count characters', () => {
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    expect(firstChars('\u{1F600}'.repeat(5), 3)).toBe('\u{1F600}'.repeat(3));
    vi.unstubAllGlobals();
  });

  it('falls back when nothing is left of it, and a rename to nothing is ignored', () => {
    localStorage.clear();
    joinTrip(ID, '\u202E');
    expect(getKnownTrip(ID)?.name).toBe(SHARED_NAME);
    renameKnownTrip(ID, 'Andes');
    renameKnownTrip(ID, '\u202E ');
    expect(getKnownTrip(ID)?.name).toBe('Andes');
  });
});

describe('on the trips page', () => {
  let container: HTMLDivElement;
  let root: Root;
  const at = <T extends HTMLElement = HTMLInputElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
  const fill = (id: string, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(at(id), value);
      at(id).dispatchEvent(new Event('input', { bubbles: true }));
    });
  const click = (id: string) => act(async () => at(id).click());
  const settled = (list: unknown[]) => act(async () => vi.waitFor(() => expect(list.length).toBeGreaterThan(0)));

  beforeEach(async () => {
    localStorage.clear();
    localStorage.setItem('tripPlannerToken', 'Sam');
    localStorage.setItem('tripPlannerUserName', 'Sam');
    localStorage.setItem('tripPlannerSyncCode', 'already-has-one');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    pushed.meta.length = pushed.list.length = 0;
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });
  async function mount() {
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    await act(async () => root.render(createElement(TripsHub)));
  }

  it('is tidied on create, and shared as stored', async () => {
    await mount();
    await fill('trips-hub-create-name', RAW);
    await fill('trips-hub-create-destinations', 'Lima');
    await click('trips-hub-create');
    await settled(pushed.meta);
    expect(pushed.meta).toEqual(['Trip to Lima']);
    expect(listKnownTrips()[1].name).toBe('Trip to Lima');
  });

  it('is tidied on rename, and shared as stored', async () => {
    joinTrip(ID, 'Andes');
    await mount();
    await click('trips-hub-rename-1');
    await fill('trips-hub-rename-input-1', RAW);
    await click('trips-hub-rename-save-1');
    await settled(pushed.meta);
    expect(pushed.meta).toEqual(['Trip to Lima']);
    expect(getKnownTrip(ID)?.name).toBe('Trip to Lima');
  });

  it('is tidied on join, and shared as stored', async () => {
    await mount();
    await fill('trips-hub-join-key', ID);
    await fill('trips-hub-join-name', RAW);
    await click('trips-hub-join');
    await settled(pushed.list);
    expect(pushed.list[0]).toContain('Trip to Lima');
  });

  it('is cut in the box, never inside an emoji', async () => {
    await mount();
    for (const id of ['trips-hub-create-name', 'trips-hub-join-name']) {
      await fill(id, 'x'.repeat(39) + FAMILY + 'yz');
      expect(at(id).value).toBe('x'.repeat(39) + FAMILY);
    }
  });
});
