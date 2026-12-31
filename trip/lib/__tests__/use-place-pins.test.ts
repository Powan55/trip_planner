// @vitest-environment jsdom
// Pins read from the raw rows, and place fields this build does not know, on a synced trip.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { MyPlace } from '@/core/places/model';

const push = vi.hoisted(() => vi.fn((_prev: unknown, _next: unknown) => true));
vi.mock('@/lib/firebase-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/firebase-config')>()),
  isTripRemoteConfigured: () => true,
}));
vi.mock('@/lib/places-ports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/places-ports')>()),
  placesSyncPort: { push, subscribe: () => () => {}, isConfigured: () => true },
}));

import { useMyPlaces, usePlacePins, MY_PLACES_CHANGED_EVENT, type MyPlacesStore } from '@/hooks/use-my-places';
import { loadMyPlaces, saveMyPlaces } from '@/core/places/storage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = {
  id: 'a',
  name: 'Corner cafe',
  legId: 'main',
  addedAt: '2026-07-01T00:00:00.000Z',
  lat: 10,
  lng: 20,
  rev: 1,
  hlc: '000000000001000:000000:Alex',
  futureField: { nested: 'kept' },
};

let root: Root;
const hooks = {} as { store: MyPlacesStore; pins: ReturnType<typeof usePlacePins> };
function Probe() {
  Object.assign(hooks, { store: useMyPlaces(), pins: usePlacePins() });
  return null;
}
/** The row in the last push, which must also be what is on disk. */
function pushed(): MyPlace & { futureField?: unknown } {
  const next = push.mock.lastCall![1] as MyPlace[];
  expect(loadMyPlaces()).toEqual(next);
  return next.find((p) => p.id === ROW.id)!;
}

beforeEach(() => {
  localStorage.clear();
  push.mockClear();
  saveMyPlaces([ROW]);
  root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Probe)));
});
afterEach(() => act(() => root.unmount()));

describe('usePlacePins', () => {
  it('keeps the pin of a deleted place that `places` no longer lists', () => {
    act(() => hooks.store.removePlace('a'));
    expect(hooks.store.places).toEqual([]);
    expect(hooks.pins.get('myplace-a')).toEqual({ lat: 10, lng: 20 });
  });

  it('stays the same map when no coordinate changed, so an open map keeps its camera', () => {
    const before = hooks.pins;
    act(() => {
      saveMyPlaces([{ ...ROW, name: 'Corner bar' }]);
      window.dispatchEvent(new CustomEvent(MY_PLACES_CHANGED_EVENT));
    });
    expect(hooks.store.places[0].name).toBe('Corner bar');
    expect(hooks.pins).toBe(before);
  });

  it('updates when the stored rows change', () => {
    act(() => {
      saveMyPlaces([{ ...ROW, lat: 11 }]);
      window.dispatchEvent(new CustomEvent(MY_PLACES_CHANGED_EVENT));
    });
    expect(hooks.pins.get('myplace-a')).toEqual({ lat: 11, lng: 20 });
  });
});

describe('a place field from a newer build', () => {
  it('survives save and reload', () => {
    expect(loadMyPlaces()).toEqual([ROW]);
  });

  it('survives a delete and its undo', () => {
    const [shown] = hooks.store.places;
    act(() => hooks.store.removePlace('a'));
    expect(pushed()).toMatchObject({ deleted: true, futureField: ROW.futureField });
    const tombstone = pushed();

    act(() => void hooks.store.addPlace(shown));
    expect(pushed()).toMatchObject({ lat: 10, lng: 20, futureField: ROW.futureField });
    expect(pushed()).not.toHaveProperty('deleted');
    expect(pushed().rev).toBeGreaterThan(tombstone.rev!);
    expect(pushed().hlc! > tombstone.hlc!).toBe(true);
  });

  it('survives a restore', () => {
    const backup = loadMyPlaces();
    act(() => hooks.store.removePlace('a'));
    act(() => void hooks.store.restoreMyPlaces(backup));
    expect(pushed()).toMatchObject({ futureField: ROW.futureField });
    expect(pushed()).not.toHaveProperty('deleted');
  });

  it('a new place carries no empty keys', () => {
    act(() => void hooks.store.addPlace({ id: 'b', name: 'Plain', legId: 'main', lat: undefined, sourceUrl: undefined }));
    const next = push.mock.lastCall![1] as MyPlace[];
    expect(Object.keys(next[0]).sort()).toEqual(['addedAt', 'hlc', 'id', 'legId', 'name', 'rev']);
  });
});
