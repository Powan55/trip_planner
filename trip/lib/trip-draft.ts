import { sanitizeTripConfig, STOPS_MAX, TRIP_DAYS_MAX, type TripConfigBlock } from '@/core/trips/registry';
import { addTyped, countryOf, typedNameProblem, type ChosenPlace } from '@/components/destination-picker';
import { withPlace } from '@/lib/city-geocode';
import { currencyForCountry } from '@/lib/country-currency';

/** What the trip form holds while a trip is being put together. */
export interface TripDraft {
  undated: boolean;
  /** `YYYY-MM-DD`. Empty means today, and 30 days later. */
  start: string;
  end: string;
  places: ChosenPlace[];
  /** What is still in the destinations box. */
  text: string;
  /** Currencies chosen by the person, by country code; '' is the choice made before any country was known. */
  currencies: Record<string, string>;
  /** The config being edited. Absent on a new trip. */
  stored?: TripConfigBlock;
}

export interface DraftProblem {
  field: 'start' | 'end' | 'places' | 'days';
  text: string;
  /** The place it is about. Without it, the one where the typed days run out. */
  row?: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** A Date as `YYYY-MM-DD`, local time (matches the native date input's own value format). */
export const isoLocal = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Today as `YYYY-MM-DD`, local time. */
export const todayIso = (): string => isoLocal(new Date());
/** `isoDate + days`, local time. */
export const addDaysIso = (iso: string, days: number): string => {
  const [y, m, d] = iso.split('-').map(Number);
  return isoLocal(new Date(y, m - 1, d + days));
};
/** Inclusive day count of `start..end`, local time. Both must be `YYYY-MM-DD`. */
export const spanDays = (start: string, end: string): number => {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  return Math.round((Date.UTC(ye, me - 1, de) - Date.UTC(ys, ms - 1, ds)) / 86_400_000) + 1;
};

export function draftDates(draft: TripDraft): { start: string; end: string } {
  if (draft.stored) return { start: draft.start, end: draft.end };
  const start = draft.start || todayIso();
  return { start, end: draft.end || addDaysIso(start, 30) };
}

const placesOf = (draft: TripDraft) => addTyped(draft.places, draft.text);

/** The typed numbers that count: the last place takes what is left, so it has none. */
const typedDays = (places: ChosenPlace[]) => places.map((p, i) => (i < places.length - 1 ? p.days : undefined));

const sum = (days: (number | undefined)[]) => days.reduce<number>((total, n) => total + (n ?? 0), 0);

/** Days per place, 0 when none are left for it. Null while the dates or the typed numbers do not fit. */
export function draftDays(draft: TripDraft): number[] | null {
  const { start, end } = draftDates(draft);
  const total = spanDays(start, end);
  const typed = typedDays(placesOf(draft));
  const left = total - sum(typed);
  if (draft.undated || !(total >= 1) || total > TRIP_DAYS_MAX || left < 0) return null;
  const sharing = Math.min(typed.filter((n) => n === undefined).length, left);
  let k = 0;
  return typed.map((n) => {
    if (n !== undefined) return n;
    const at = k++;
    return at < sharing ? Math.floor(((at + 1) * left) / sharing) - Math.floor((at * left) / sharing) : 0;
  });
}

/** The places that get a stop, with the day each starts on and the country whose money covers it. */
function draftStops(draft: TripDraft) {
  const places = placesOf(draft);
  const days = draftDays(draft);
  const placed = places.map((place, i) => ({ place, days: days?.[i] ?? 1 })).filter((p) => p.days > 0);
  let code = placed.find((p) => p.place.match?.countryCode)?.place.match?.countryCode ?? '';
  let day = 0;
  return placed.map(({ place, days: length }) => {
    code = place.match?.countryCode ?? code;
    const from = day;
    day += length;
    return { place, from, code };
  });
}

/**
 * The countries that get a stop, in order of first appearance, each with its currency and the places
 * in it that have no country of their own. One nameless entry when no country is known.
 */
export function draftCountries(
  draft: TripDraft,
): { code: string; name: string; currency: string; unknown: string[] }[] {
  const stops = draftStops(draft);
  const codes = [...new Set(stops.map((s) => s.code))];
  return (codes.length > 0 ? codes : ['']).map((code, i) => {
    const match = stops.find((s) => code && s.place.match?.countryCode === code)?.place.match;
    const unknown = stops.filter((s) => s.code === code && !s.place.match?.countryCode).map((s) => s.place.city);
    return {
      code,
      name: (match && countryOf(match)) ?? '',
      currency: draft.currencies[code] || (i === 0 && draft.currencies['']) || currencyForCountry(code),
      unknown: [...new Set(unknown)],
    };
  });
}

export function draftProblem(draft: TripDraft): DraftProblem | null {
  const { start, end } = draftDates(draft);
  const total = spanDays(start, end);
  if (!draft.undated && (!start || !end)) {
    return { field: start ? 'end' : 'start', text: 'Choose both dates, or tick No dates yet.' };
  }
  if (!draft.undated && end < start) return { field: 'end', text: 'End date must be on or after the start date.' };
  if (!draft.undated && total > TRIP_DAYS_MAX) {
    return { field: 'end', text: `A trip can cover at most ${TRIP_DAYS_MAX} days (about two years).` };
  }
  const refused = typedNameProblem(draft.text);
  if (refused) return { field: 'places', text: refused };
  const places = placesOf(draft);
  // No default: a stand-in would be recorded for good as a place the person has been to.
  if (places.length === 0) return { field: 'places', text: 'Add at least one destination.' };
  if (places.length > STOPS_MAX) return { field: 'places', text: `A trip can have at most ${STOPS_MAX} places.` };
  const needed = sum(typedDays(places));
  if (!draft.undated && needed > total) {
    return { field: 'days', text: `These places need ${needed} days, but the trip has ${total}.` };
  }
  // Without a day it would lose its stop, and with it the time zone, country and money section.
  const days = draftDays(draft);
  const empty = places.findIndex((p, i) => p.stop && days?.[i] === 0);
  if (empty < 0) return null;
  const last = empty === places.length - 1;
  return {
    field: 'days',
    row: last ? empty - 1 : empty,
    text: `${places[empty].city} has no days left. Give the ${last ? 'places before it' : 'other places'} fewer days.`,
  };
}

/** The config to store. Call it once, on submit: every call makes new leg ids. */
export function draftConfig(draft: TripDraft, vibe: string): TripConfigBlock {
  const places = placesOf(draft);
  const { start, end } = draftDates(draft);
  const countries = draftCountries(draft);
  const legs = countries.map(({ name, currency }, i) => ({
    id: i === 0 ? 'main' : `l${crypto.randomUUID().slice(0, 8)}`,
    name,
    currency,
  }));
  const several = legs.length > 1;
  const config: TripConfigBlock = {
    ...(draft.undated ? {} : { start, end }),
    destinations: places.map((p) => p.city),
    vibe,
    currency: countries[0].currency,
    ...(several ? { legs } : {}),
    stops: draftStops(draft).map(({ place, from, code }) => ({
      ...(draft.undated ? {} : { date: addDaysIso(start, from) }),
      city: place.city,
      ...(several ? { legId: legs[countries.findIndex((c) => c.code === code)].id } : {}),
    })),
    updatedAt: 0, // not edited yet, so the first edit on any device is later
  };
  return places.reduce((c, p) => (p.match ? withPlace(c, p.city, p.match, true) : c), config);
}

type Stop = NonNullable<TripConfigBlock['stops']>[number];

/** The draft that edits a stored trip: its stops in order with their days, then the places without one. */
export function configToDraft(stored: TripConfigBlock): TripDraft & { stored: TripConfigBlock } {
  const { start = '', end = '', stops = [] } = stored;
  const left = [...stored.destinations];
  /** Where the days of place `i` begin. The first also has the days before its stop. */
  const from = (i: number) =>
    i === stops.length ? addDaysIso(end, 1) : i === 0 || stops[i].date! < start ? start : stops[i].date!;
  const placed = stops.map((stop, i): ChosenPlace => {
    const { city, countryCode, tz, lat, lng } = stop;
    if (left.includes(city)) left.splice(left.indexOf(city), 1);
    return {
      city,
      stop,
      ...(lat !== undefined && lng !== undefined ? { match: { name: city, countryCode, timezone: tz, lat, lng } } : {}),
      ...(start ? { days: spanDays(from(i), from(i + 1)) - 1 } : {}),
    };
  });
  const others = left.map((city, i): ChosenPlace => ({
    city,
    ...(start && i === 0 && stops.length === 0 ? { days: spanDays(start, end) } : {}),
  }));
  return { undated: !start, start, end, places: [...placed, ...others], text: '', currencies: {}, stored };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The stored config with the dates and places of the draft that edits it, or `stored` itself when
 * nothing changed. `latest` is the same edit of the config read again: a lookup may have filled in places since.
 */
export function editedConfig(
  draft: TripDraft & { stored: TripConfigBlock },
  latest = draft.stored,
): TripConfigBlock | undefined {
  const { stored, undated, start, end } = draft;
  if (same(draft, configToDraft(stored))) return stored;
  let legId: string | undefined;
  const stops = draftStops(draft).map(({ place, from }) => {
    const known = place.stop && latest.stops?.[stored.stops!.indexOf(place.stop)];
    const { date: _date, ...stop }: Stop = known ?? { city: place.city, ...(legId ? { legId } : {}) };
    legId = stop.legId;
    return { ...(undated ? {} : { date: addDaysIso(start, from) }), ...stop };
  });
  const { start: _start, end: _end, ...rest } = latest;
  const destinations = placesOf(draft).map((p) => p.city);
  const next = sanitizeTripConfig({ ...rest, ...(undated ? {} : { start, end }), destinations, stops });
  return same(next, latest) ? stored : next;
}
