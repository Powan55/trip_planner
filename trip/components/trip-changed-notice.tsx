'use client';

import { useEffect } from 'react';
import { DEFAULT_TRIP_ID, getActiveTripId, STORAGE_KEYS } from '@/core/storage/gateway';
import { TRIPS_CHANGED_EVENT } from '@/core/storage/events';
import { applyRemoteTripMeta, getKnownTrip } from '@/core/trips/registry';
import { showTripChanged } from '@/components/itinerary-provider';
import { isRemoteConfigured } from '@/lib/firebase-config';

const READ_AGAIN_MS = 5 * 60_000;

/** Offers a reload when the open trip's dates or places were changed on another device or tab. Renders nothing. */
export default function TripChangedNotice() {
  useEffect(() => {
    const id = getActiveTripId();
    if (id === DEFAULT_TRIP_ID) return;
    const stamp = () => getKnownTrip(id)?.config?.updatedAt;
    let seen = stamp();
    let readAt = Date.now(); // the provider reads the shared copy on load
    let stopped = false;

    const check = () => {
      const now = stamp();
      if (now === undefined || now === seen) return;
      seen = now;
      showTripChanged();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEYS.knownTrips) check();
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      check();
      if (Date.now() - readAt < READ_AGAIN_MS || !isRemoteConfigured()) return;
      readAt = Date.now();
      import('@/lib/trips-remote')
        .then(({ fetchTripMeta }) => fetchTripMeta(id))
        .then((remote) => {
          if (stopped || !remote || getActiveTripId() !== id) return;
          applyRemoteTripMeta(id, remote);
          check();
        })
        .catch((err) => console.warn('[trip-changed] read failed:', err));
    };

    window.addEventListener(TRIPS_CHANGED_EVENT, check);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.removeEventListener(TRIPS_CHANGED_EVENT, check);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return null;
}
