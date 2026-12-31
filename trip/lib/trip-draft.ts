import { sanitizeTripConfig, STOPS_MAX, TRIP_DAYS_MAX, type TripConfigBlock } from '@/core/trips/registry';
import { addTyped, countryOf, typedNameProblem, type ChosenPlace } from '@/components/destination-picker';
import { normalizeLegCurrency, type CurrencyCode } from '@/core/budget/model';
import { withPlace } from '@/lib/city-geocode';
import { currencyForCountry } from '@/lib/country-currency';
import { countryName } from '@/lib/iso-countries';

/** What the trip form holds while a trip is being put together. */
export interface TripDraft {
  undated: boolean;
  /** `YYYY-MM-DD`. Empty means today, and 30 days later. */
  start: string;
  end: string;
  places: ChosenPlace[];
  /** What is still in the destinations box. */
  text: string;
  /** Currencies chosen by the person, by section key; '' is the choice made before any country was known. */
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

type Stop = NonNullable<TripConfigBlock['stops']>[number];
const newLegId = () => `l${crypto.randomUUID().slice(0, 8)}`;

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

/** The places that get a stop, with the day each starts on. */
function draftStops(draft: TripDraft) {
  const days = draftDays(draft);
  let day = 0;
  return placesOf(draft).flatMap((place, i) => {
    const from = day;
    day += days?.[i] ?? 1;
    return day > from ? [{ place, from }] : [];
  });
}

/** A place from the stored trip. One that was only a name there and is picked now counts as new. */
const isKept = (p: ChosenPlace): p is ChosenPlace & { stop: Stop } => !!p.stop && !(p.match && p.stop.lat === undefined);
/** The country the person gave: by picking the place, or by typing the country itself. */
const chosenCode = (p: ChosenPlace) => (p.match ? p.match.countryCode : p.countryCode);
const codeOf = (p: ChosenPlace) => chosenCode(p) ?? (isKept(p) ? p.stop.countryCode : undefined);
/** A picked place gets the rest from `withPlace`. */
const newStop = ({ city, match, countryCode }: ChosenPlace): Stop => ({
  city,
  ...(!match && countryCode ? { countryCode } : {}),
});

/** A country's money section: a stored leg, or one that is new to the trip. */
interface Section {
  key: string;
  /** The stored leg. Absent on a new one. */
  id?: string;
  code?: string;
  name: string;
  currency: string;
}

/**
 * The money sections of the trip and the one each stop belongs to. A place that was there before keeps
 * its stored section, whatever country it is found in later. `money`: the legs that hold any.
 * `several`: the trip stores legs. Without them all stops are in the one section there is.
 */
function draftSections(draft: TripDraft, money: ReadonlySet<string>) {
  const { stored, currencies } = draft;
  const stops = draftStops(draft);
  const all: Section[] = (stored?.legs ?? []).map(({ id, name, currency }) => ({ key: `leg-${id}`, id, name, currency }));
  let main: Section | undefined;
  if (stored && !stored.legs) {
    const before = [...stops.flatMap(({ place }) => (isKept(place) ? [place.stop] : [])), ...(stored.stops ?? [])];
    const code = before.find((s) => s.countryCode)?.countryCode;
    const name = code ? (countryName(code) ?? (code === 'XK' ? 'Kosovo' : code)) : stored.destinations.join(' × ');
    main = { key: 'leg-main', id: 'main', code, name, currency: stored.currency ?? 'USD' };
    all.push(main);
  }
  const sectionOf = (place: ChosenPlace): Section | undefined => {
    if (isKept(place)) return all.find((s) => s.id && s.id === place.stop.legId) ?? all[0];
    const code = chosenCode(place);
    if (!code) return undefined;
    const name = countryOf(place.match ?? { countryCode: code }) ?? code;
    const known = all.find((s) => (s.code ? s.code === code : s.name === name));
    if (!known) all.push({ key: code, code, name, currency: currencyForCountry(code) });
    return known ?? all[all.length - 1];
  };
  const at = stops.map((s) => sectionOf(s.place));
  const holds = (s: Section) => s.id !== undefined && money.has(s.id);
  const first = all.find((s) => at.includes(s) || holds(s)) ?? all[0] ?? { key: '', name: '', currency: 'USD' };
  for (let i = 0; i < at.length; i++) at[i] ??= at[i - 1] ?? first;

  const used = all.filter((s) => at.includes(s) || holds(s));
  const known = used.filter((s) => s.code && (holds(s) || stops.some(({ place }, i) => at[i] === s && codeOf(place))));
  const several = !!stored?.legs || known.length > 1;
  // One section: the stored one with its currency, unless the only country the trip had is replaced and holds no money.
  const stayed = !main?.code && stops.some(({ place }) => stored?.destinations.includes(place.city));
  const one = main && (holds(main) || stayed) ? main : (known[0] ?? main ?? first);
  const kept = several && used.length > 0 ? used : [one];
  return {
    several,
    stops: stops.map((s, i) => ({ ...s, section: several ? kept.indexOf(at[i]!) : 0 })),
    sections: kept.map((s, i) => {
      const stays = several && holds(s) && !at.includes(s);
      const early = i === 0 && (currencies[''] || (!several && currencies['leg-main']));
      const currency = (!stays && (currencies[s.key] || early)) || s.currency;
      const unknown = stops.filter(({ place }, k) => at[k] === s && !codeOf(place)).map(({ place }) => place.city);
      return { ...s, stays, currency, unknown: [...new Set(unknown)] };
    }),
  };
}

export interface DraftCountry {
  /** What `currencies` calls it. */
  key: string;
  /** The stored leg. Absent on a new one. */
  id?: string;
  name: string;
  currency: string;
  /** The currency it has now, when the draft changes it. */
  was?: CurrencyCode;
  /** The places in it that have no country of their own. */
  unknown: string[];
  /** No place is left in it. It is there for its money. */
  stays: boolean;
}

const NO_MONEY: ReadonlySet<string> = new Set();

/**
 * The money sections of the trip, one per country: the stored ones, then new ones in order of first
 * appearance. One nameless entry when no country is known. `money`: the stored legs that hold any.
 */
export function draftCountries(draft: TripDraft, money = NO_MONEY): DraftCountry[] {
  const { stored } = draft;
  return draftSections(draft, money).sections.map(({ code: _code, ...s }) => {
    const leg = stored?.legs ? stored.legs.find((l) => l.id === s.id) : stored;
    const was = normalizeLegCurrency(leg?.currency);
    return { ...s, ...(s.id !== undefined && was !== normalizeLegCurrency(s.currency) ? { was } : {}) };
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
  const { sections, several, stops } = draftSections(draft, NO_MONEY);
  const legs = sections.map(({ name, currency }, i) => ({ id: i === 0 ? 'main' : newLegId(), name, currency }));
  const config: TripConfigBlock = {
    ...(draft.undated ? {} : { start, end }),
    destinations: places.map((p) => p.city),
    vibe,
    currency: legs[0].currency,
    ...(several ? { legs } : {}),
    stops: stops.map(({ place, from, section }) => ({
      ...(draft.undated ? {} : { date: addDaysIso(start, from) }),
      ...newStop(place),
      ...(several ? { legId: legs[section].id } : {}),
    })),
    updatedAt: 0, // not edited yet, so the first edit on any device is later
  };
  return places.reduce((c, p) => (p.match ? withPlace(c, p.city, p.match, true) : c), config);
}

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

type EditDraft = TripDraft & { stored: TripConfigBlock };

/** The draft on the config read again: a lookup may have filled in places since the form opened. */
export function onLatest(draft: EditDraft, latest: TripConfigBlock): EditDraft {
  const places = draft.places.map((p) =>
    isKept(p) ? { ...p, stop: latest.stops?.[draft.stored.stops!.indexOf(p.stop!)] ?? p.stop } : p,
  );
  return { ...draft, places, stored: latest };
}

/**
 * The stored config with the dates, places and currencies of the draft that edits it, or `stored`
 * itself when nothing changed. `latest`: see `onLatest`. `money`: the legs that hold any, which are never dropped.
 */
export function editedConfig(draft: EditDraft, latest = draft.stored, money = NO_MONEY): TripConfigBlock | undefined {
  const { stored, undated, start, end } = draft;
  if (same(draft, configToDraft(stored))) return stored;
  const now = onLatest(draft, latest);
  const { sections, several, stops: route } = draftSections(now, money);
  const legs = sections.map(({ id = newLegId(), name, currency }) => ({
    ...latest.legs?.find((l) => l.id === id),
    id,
    name,
    currency,
  }));
  const stops = route.map(({ place, from, section }) => {
    const { date: _date, legId, ...stop }: Stop = place.stop ?? newStop(place);
    if (place.stop && !isKept(place)) for (const key of ['tz', 'countryCode'] as const) delete stop[key];
    const leg = isKept(place) && latest.legs ? legId : legs[section].id;
    return { ...(undated ? {} : { date: addDaysIso(start, from) }), ...stop, ...(several && leg ? { legId: leg } : {}) };
  });

  const places = placesOf(now);
  const destinations = places.map((p) => p.city);
  const picked = places.filter((p) => p.match && !isKept(p));
  const gone = [
    ...latest.destinations.filter((city) => !destinations.includes(city)),
    // What was found under this name before may be another place.
    ...picked.map((p) => p.city).filter((city) => !places.some((p) => isKept(p) && p.city === city)),
  ];
  const cityCoords = Object.fromEntries(Object.entries(latest.cityCoords ?? {}).filter(([city]) => !gone.includes(city)));

  const { start: _start, end: _end, ...rest } = latest;
  const { currency } = legs[0];
  const config: TripConfigBlock = {
    ...rest,
    ...(undated ? {} : { start, end }),
    destinations,
    ...(latest.currency || currency !== 'USD' ? { currency } : {}),
    cityCoords,
    ...(several ? { legs } : {}),
    stops,
  };
  const next = sanitizeTripConfig(picked.reduce((c, p) => withPlace(c, p.city, p.match!, true), config));
  return same(next, latest) ? stored : next;
}
