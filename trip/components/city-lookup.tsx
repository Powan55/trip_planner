'use client';

import { useEffect } from 'react';
import { DEFAULT_TRIP_ID, getActiveTripId } from '@/core/storage/gateway';
import { getActiveTripCityCoord, getKnownTrip } from '@/core/trips/registry';
import { getActiveTraveler } from '@/lib/token-auth';

function lookUpMissingCities(): void {
  const id = getActiveTripId();
  if (id === DEFAULT_TRIP_ID || getActiveTraveler() === null || navigator.onLine === false) return;
  const destinations = getKnownTrip(id)?.config?.destinations ?? [];
  if (destinations.every((city) => getActiveTripCityCoord(city))) return;
  import('@/lib/city-geocode')
    .then(({ resolveAndCacheCityCoords }) => resolveAndCacheCityCoords(id, destinations))
    .catch((err) => console.warn('[city-lookup] unavailable:', err));
}

/** Finds the active trip's cities that have no location yet, such as on a trip made offline. Renders nothing. */
export default function CityLookup() {
  useEffect(() => {
    lookUpMissingCities();
    window.addEventListener('online', lookUpMissingCities);
    return () => window.removeEventListener('online', lookUpMissingCities);
  }, []);

  return null;
}
