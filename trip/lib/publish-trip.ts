import { DEFAULT_TRIP_ID, getSyncCode } from '@/core/storage/gateway';
import { getKnownTrip, type TripConfigBlock } from '@/core/trips/registry';

/**
 * How long a page waits for its remote writes before it navigates anyway. Leaving aborts a write in
 * flight, and joiners read the dates and places from it. 5 s is about ten round-trips on a slow
 * network; what does not land in time is queued and sent later.
 */
export const CREATE_PUSH_BUDGET_MS = 5000;

/** Resolve when every push has settled, or when `ms` elapses. Never rejects. */
export function settleWithin(pushes: Promise<unknown>[], ms: number): Promise<unknown> {
  return Promise.race([
    Promise.allSettled(pushes),
    new Promise((resolve) => setTimeout(resolve, ms)),
  ]);
}

/** Push a trip's name and config. Never rejects. The built-in trip has none to push. */
export function pushMetaFor(id: string, name: string, config?: TripConfigBlock): Promise<void> {
  if (id === DEFAULT_TRIP_ID) return Promise.resolve();
  const updatedAt = getKnownTrip(id)?.updatedAt;
  return import('@/lib/trips-remote')
    .then(({ pushTripMeta }) => pushTripMeta(id, { name, config, updatedAt }))
    .catch((err) => console.warn('[publish-trip] trip meta push unavailable:', err));
}

/** Push the trip list to the account, so the person's other devices see it. Never rejects. */
export function pushSyncList(): Promise<void> {
  const code = getSyncCode();
  if (!code) return Promise.resolve();
  return import('@/lib/trips-remote')
    .then(({ pushTripList }) => pushTripList(code))
    .catch((err) => console.warn('[publish-trip] trip list push unavailable:', err));
}

/**
 * Send a new trip that is already listed on this device: its document first, because that write names
 * the owner and the rules check every later one against it, then its name and config, and the list.
 * `alongside` shares the time limit. Never rejects.
 */
export function publishNewTrip(
  id: string,
  trip: { name: string; config?: TripConfigBlock },
  ...alongside: Promise<unknown>[]
): Promise<unknown> {
  const doc = import('@/lib/trips-remote')
    .then(({ createTripDoc }) => createTripDoc(id))
    .catch((err) => console.warn('[publish-trip] trip doc create unavailable:', err));
  return settleWithin(
    [doc.then(() => Promise.allSettled([pushMetaFor(id, trip.name, trip.config), pushSyncList()])), ...alongside],
    CREATE_PUSH_BUDGET_MS,
  );
}
