/**
 * City names to places, through Open-Meteo's geocoder (free, no key). Not Nominatim: its terms
 * forbid automatic lookups. Outside /trips it is loaded with a dynamic import to stay off the first-load bundle.
 */
import { foldPlaceName, tidyPlaceName } from '@/core/places/visited';
import { countryCodeOf, countryNames } from '@/lib/iso-countries';
import {
  COUNTRY_CODE,
  getKnownTrip,
  setTripConfig,
  toCityCoord,
  type TripConfigBlock,
} from '@/core/trips/registry';

const PLACE_SEARCH_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const PLACE_SEARCH_TIMEOUT_MS = 8_000;
const TIME_ZONE = /^[\w+\-/]{1,64}$/;
/** Feature codes of a whole country or territory. */
export const COUNTRY_FEATURE = /^(PCL|TERR)/;

export interface FoundPlace {
  name: string;
  region?: string;
  country?: string;
  countryCode?: string;
  timezone?: string;
  lat: number;
  lng: number;
  /** Absent when unknown. */
  population?: number;
  featureCode?: string;
}

/** `full`: the reply reached the row limit, so more places of that name may exist. */
export type PlaceSearchOutcome =
  | { status: 'ok'; places: FoundPlace[]; full: boolean }
  | { status: 'offline' | 'failed' };

export interface PlaceSearchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Rows asked for; the service allows 100 at most. */
  count?: number;
  signal?: AbortSignal;
}

/** Reply to clean rows. A bad name or coordinate drops the row, a bad optional field only itself. */
export function parsePlaces(body: unknown): FoundPlace[] {
  const results = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  return results.flatMap((raw): FoundPlace[] => {
    if (raw === null || typeof raw !== 'object') return [];
    const row = raw as Record<string, unknown>;
    const name = tidyPlaceName(row.name);
    const at = toCityCoord(row.latitude, row.longitude);
    if (!name.ok || !at) return [];
    const region = tidyPlaceName(row.admin1);
    const country = tidyPlaceName(row.country);
    const { country_code: code, timezone, population, feature_code: feature } = row;
    // A country can have many zones, so the one in the reply says nothing.
    const hasZone = !(typeof feature === 'string' && COUNTRY_FEATURE.test(feature));
    return [
      {
        name: name.value,
        ...(region.ok ? { region: region.value } : {}),
        ...(country.ok ? { country: country.value } : {}),
        ...(typeof code === 'string' && COUNTRY_CODE.test(code) ? { countryCode: code } : {}),
        ...(hasZone && typeof timezone === 'string' && TIME_ZONE.test(timezone) ? { timezone } : {}),
        lat: at.latitude,
        lng: at.longitude,
        ...(typeof population === 'number' && population > 0 ? { population } : {}),
        ...(typeof feature === 'string' ? { featureCode: feature } : {}),
      },
    ];
  });
}

/** Never throws. A name the app would not store as a place gets no results and no request. */
export async function searchPlaces(
  query: string,
  { fetchImpl = fetch, timeoutMs = PLACE_SEARCH_TIMEOUT_MS, count = 10, signal }: PlaceSearchOptions = {},
): Promise<PlaceSearchOutcome> {
  const name = tidyPlaceName(query);
  if (!name.ok) return { status: 'ok', places: [], full: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { status: 'offline' };

  const params = new URLSearchParams({ name: name.value, count: String(count), language: 'en', format: 'json' });
  const controller = new AbortController();
  // No reason passed: hooks/use-online.ts takes anything but a plain abort for an outage.
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const res = await fetchImpl(`${PLACE_SEARCH_URL}?${params}`, { signal: controller.signal });
    if (!res.ok) return { status: 'failed' };
    const body = (await res.json()) as { error?: unknown; results?: unknown } | null;
    if (body?.error) return { status: 'failed' };
    // Counted before parsing: dropped rows must not make a cut-off reply look complete.
    const full = Array.isArray(body?.results) && body.results.length >= count;
    return { status: 'ok', places: parsePlaces(body), full };
  } catch {
    return { status: 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

const sameName = (s: string) => foldPlaceName(s.normalize('NFD').replace(/\p{M}/gu, ''));

/**
 * The place a typed name means when nobody picked one: spelled the same, and at least ten times
 * the population of any other place of that name. `certain` only when every place of that name is
 * in one country; otherwise it is a guess, good enough for weather but not for a zone or country.
 */
export function matchPlaceName(
  typed: string,
  places: FoundPlace[],
): { place: FoundPlace; certain: boolean } | undefined {
  const exact = places.filter((p) => sameName(p.name) === sameName(typed));
  const isTown = (p: FoundPlace) => p.featureCode?.startsWith('PPL') === true;
  const people = (p: FoundPlace) => p.population ?? 0;
  const place = exact
    .filter((p) => people(p) > 0 && p.featureCode !== 'PPLX' && (isTown(p) || p.featureCode?.startsWith('ISL')))
    .sort((a, b) => people(b) - people(a))[0];
  if (!place) return undefined;
  const sameCountry = (p: FoundPlace) => p.countryCode !== undefined && p.countryCode === place.countryCode;
  // A state or island sharing the town's name and country is the same answer, not a rival.
  const rivals = exact.filter((p) => p !== place && (isTown(p) || !sameCountry(p)));
  if (rivals.some((p) => people(p) * 10 > people(place))) return undefined;
  return { place, certain: exact.every(sameCountry) };
}

const hasCoord = (config: TripConfigBlock, city: string) =>
  Object.prototype.hasOwnProperty.call(config.cityCoords ?? {}, city);

/**
 * Put a place on a trip: always the working coordinate, and on the city's stops only when
 * `certain`. Fills empty fields only; a coordinate the trip already has is kept and used for both.
 */
export function withPlace(
  config: TripConfigBlock,
  city: string,
  place: FoundPlace,
  certain: boolean,
): TripConfigBlock {
  const at = hasCoord(config, city) ? config.cityCoords![city] : { latitude: place.lat, longitude: place.lng };
  return {
    ...config,
    cityCoords: { ...config.cityCoords, [city]: at },
    stops: config.stops?.map((s) =>
      !certain || s.city !== city
        ? s
        : {
            ...s,
            tz: s.tz ?? place.timezone,
            countryCode: s.countryCode ?? place.countryCode,
            ...(s.lat === undefined ? { lat: at.latitude, lng: at.longitude } : {}),
          },
    ),
  };
}

/** A synced config can name any number of cities. */
const LOOKUPS_PER_RUN = 50;
/** Trip and city pairs already answered, "no match" included, so each costs one request per page load. */
const answered = new Set<string>();
let queue: Promise<void> = Promise.resolve();

/** The trip's stored config while it still has this city without a coordinate. */
function configMissing(tripId: string, city: string): TripConfigBlock | undefined {
  const config = getKnownTrip(tripId)?.config;
  return config?.destinations.includes(city) && !hasCoord(config, city) ? config : undefined;
}

/** The code of a country the person typed as a place. It is never a town of that name. */
function typedCountry(config: TripConfigBlock, city: string): string | undefined {
  const code = config.stops?.find((s) => s.city === city && s.lat === undefined)?.countryCode;
  return code && countryCodeOf(city) === code ? code : undefined;
}

async function lookUpCities(tripId: string, destinations: string[], options: PlaceSearchOptions): Promise<void> {
  const key = (city: string) => JSON.stringify([tripId, city]);
  const cities = [...new Set(destinations)].filter((c) => !answered.has(key(c)) && configMissing(tripId, c));
  for (const city of cities.slice(0, LOOKUPS_PER_RUN)) {
    const before = configMissing(tripId, city);
    if (!before) continue;
    const code = typedCountry(before, city);
    let match: ReturnType<typeof matchPlaceName>;
    for (const name of code ? countryNames(code) : [city]) {
      const found = await searchPlaces(name, { ...options, count: 100 });
      if (found.status !== 'ok') return;
      if (!code) {
        match = matchPlaceName(city, found.places);
        if (found.full && match) match.certain = false;
        continue;
      }
      const place = found.places.find((p) => p.countryCode === code && COUNTRY_FEATURE.test(p.featureCode ?? ''));
      if (!place) continue;
      match = { place, certain: true };
      break;
    }
    answered.add(key(city));
    // Read again after the wait: writing to a trip forgotten meanwhile would bring it back.
    const config = configMissing(tripId, city);
    // No stamp and no push: a lookup is not an edit, and every device does its own.
    if (match && config) {
      setTripConfig(tripId, withPlace(config, city, match.place, match.certain), false);
    }
  }
}

/**
 * Look up the trip's cities that have no coordinate yet. Never rejects. Runs one call at a time;
 * stops at the first failure, which the next call tries again.
 */
export function resolveAndCacheCityCoords(
  tripId: string,
  destinations: string[],
  options: PlaceSearchOptions = {},
): Promise<void> {
  queue = queue.then(() => lookUpCities(tripId, destinations, options)).catch(() => {});
  return queue;
}
