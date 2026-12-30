import { DEFAULT_TRIP_ID, getActiveTripId } from '@/core/storage/gateway';

/** Loads the built-in trip's places before a map screen first renders. Other trips skip them. */
export async function withCuratedMarkers<T>(screen: T): Promise<T> {
  if (getActiveTripId() === DEFAULT_TRIP_ID) {
    const load = () => import('@/lib/curated-markers');
    // One retry for a network blip. A missing chunk must cost the pins, not the whole screen.
    await load().catch(load).catch((err) =>
      console.warn('[map] built-in places unavailable:', err),
    );
  }
  return screen;
}
