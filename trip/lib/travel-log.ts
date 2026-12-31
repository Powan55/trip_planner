// Countries and places of finished trips, worked out from the trip list each time and never written
// to the lifetime record, so changing or deleting a trip corrects the totals by itself.
import { foldPlaceName, getVisited, type VisitedPlaces } from '@/core/places/visited';
import { tripPhase } from '@/core/trips/custom';
import type { TripConfigBlock } from '@/core/trips/registry';
import { countryName } from '@/lib/iso-countries';

/** A past trip as a file's `log` holds it. */
export interface LogTrip {
  name: string;
  config?: TripConfigBlock;
  note?: string;
}

export interface LogPlace {
  city: string;
  /** From the stop's own country code, else ''. A leg's name can be anything. */
  country: string;
  countryCode?: string;
  lat?: number;
  lng?: number;
}

// The built-in trip records its New York day as 'USA'.
const countryKey = (c: string) => foldPlaceName(c).replace(/^usa$/, 'united states');

const startOf = (c?: TripConfigBlock) => c?.start ?? c?.when ?? '';

/** The trips that are over on `today`, newest first. */
export function pastTrips<T extends { config?: TripConfigBlock }>(trips: T[], today: string): T[] {
  return trips
    .filter((t) => t.config && tripPhase(t.config, today) === 'past')
    .sort((a, b) => (startOf(a.config) < startOf(b.config) ? 1 : startOf(a.config) > startOf(b.config) ? -1 : 0));
}

/** Every stop once, by name and country. One without a country gives way to the same name with one. */
export function logPlaces(trips: { config?: TripConfigBlock }[]): LogPlace[] {
  const places = new Map<string, LogPlace>();
  for (const { city, countryCode, lat, lng } of trips.flatMap((t) => t.config?.stops ?? [])) {
    const key = `${foldPlaceName(city)}|${countryCode ?? ''}`;
    const seen = places.get(key);
    if (seen && (seen.lat !== undefined || lat === undefined)) continue;
    places.set(key, {
      city,
      country: (countryCode && countryName(countryCode)) || '',
      ...(countryCode ? { countryCode } : {}),
      ...(lat !== undefined && lng !== undefined ? { lat, lng } : {}),
    });
  }
  const all = [...places.values()];
  const located = new Set(all.filter((p) => p.countryCode).map((p) => foldPlaceName(p.city)));
  return all.filter((p) => p.countryCode || !located.has(foldPlaceName(p.city)));
}

/** The lifetime record with what finished trips add, each country and place once. */
export function travelRecord(
  trips: { config?: TripConfigBlock }[],
  today: string,
  record: VisitedPlaces = getVisited(),
): VisitedPlaces {
  const places = logPlaces(pastTrips(trips, today));
  const countries = new Map(record.countries.map((c) => [countryKey(c), c]));
  for (const { country } of places) {
    const key = countryKey(country);
    if (key && !countries.has(key)) countries.set(key, country);
  }
  const names = new Set(places.map((p) => foldPlaceName(p.city)));
  return {
    countries: [...countries.values()],
    // A name in the record has no country, so a trip's place of that name stands for it.
    cities: [...record.cities.filter((c) => !names.has(foldPlaceName(c))), ...places.map((p) => p.city)],
  };
}
