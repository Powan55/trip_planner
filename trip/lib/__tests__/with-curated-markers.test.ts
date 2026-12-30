// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const screen = { default: () => null };

async function load(tripId?: string) {
  const { DEFAULT_TRIP_ID, setActiveTripId } = await import('@/core/storage/gateway');
  setActiveTripId(tripId ?? DEFAULT_TRIP_ID);
  const { withCuratedMarkers } = await import('@/lib/with-curated-markers');
  const { MARKER_BY_ID } = await import('@/lib/itinerary-map');
  return { screen: await withCuratedMarkers(screen), size: MARKER_BY_ID.size };
}

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});
afterEach(() => {
  vi.doUnmock('@/lib/curated-markers');
  vi.restoreAllMocks();
});

describe('withCuratedMarkers', () => {
  it('leaves the place list out on a custom trip', async () => {
    expect(await load('trip-lisbon')).toEqual({ screen, size: 0 });
  });

  it('fills the place list on the built-in trip', async () => {
    expect(await load()).toEqual({ screen, size: 172 });
  });

  it('still returns the screen when the place list fails to load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.doMock('@/lib/curated-markers', () => {
      throw new Error('Loading chunk failed');
    });
    expect(await load()).toEqual({ screen, size: 0 });
    expect(warn).toHaveBeenCalledOnce();
  });
});
