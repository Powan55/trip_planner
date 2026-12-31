/**
 * `core/trips` — the Trip Pack model.
 * Framework-free: plain TS only, NO React / Next / `window`. This is the pack-shape the
 * date backbone (`core/dates`) derives its constants from as of. Import arrow is
 * ONE-WAY: `core/dates` → `core/trips`; `core/trips` imports NOTHING from `core/dates`
 * or `core/content`.
 */

/** One country/currency leg of a trip. Without `stops`, legs are ordered, contiguous and
 * non-overlapping; with `stops`, a leg can be returned to, so spans may overlap. */
export interface TripLeg {
  /** Stable slug. For the DEFAULT pack these MUST be 'nepal' | 'japan' — they ARE the
   * legacy Leg / DayPlan.country union values; persisted bytes depend on them. */
  id: string;
  /** Human country label ('Nepal', 'Japan'). */
  countryLabel: string;
  /** ISO 4217 LOCAL currency for this leg. */
  currency: string;
  /** First and last day on the leg ('YYYY-MM-DD'). To place a date on a leg use `legForDate`. */
  start: string;
  end: string;
  /** Key into the pack's content bundle. */
  contentKey: string;
  /** Fixed wall-clock UTC offset in minutes (NPT 345 / JST 540) — feeds item-time.ts. */
  utcOffsetMin: number;
  /** Defensive off-map city fallback for getCityForDate ('Kathmandu' / 'Tokyo').
   * Exists ONLY to keep the pre-pack fallback byte-identical (trip-cities.ts). */
  fallbackCity: string;
}

export interface TripConfig {
  /** Pack id === Firestore TRIP_ID convention for CUSTOM packs. Default pack id =
   * 'nepal-japan-2026' — local-only since #10 (it has no Firestore path; getTripId() → ''). */
  id: string;
  /** Human label ('Nepal × Japan 2026'). */
  label: string;
  /** Inclusive ISO trip span. start === legs[0].start; end === legs.at(-1).end
   * (enforced by a unit assertion, not runtime code). */
  start: string;
  end: string;
  /** The trip has no dates yet; `start` and `end` are the placeholder day. */
  undated?: true;
  /** A finished trip without dates: '2014' or '2014-07'. Absent on a trip with dates. */
  when?: string;
  /** ≥ 1 ordered legs. The DEFAULT pack has exactly the two legacy legs. */
  legs: TripLeg[];
  /** Content-bundle key resolved by core/content/registry.ts. Default: 'nepal-japan-2026'. */
  contentRef: string;
  /** #1052 — custom multi-destination trips only: from `date` onward the day's city is `city` and
   * its leg is `legId`, else the first leg. Sorted ascending by date; absent ⇒ every day uses its
   * leg's `fallbackCity`. */
  stops?: { date: string; city: string; legId?: string; tz?: string; countryCode?: string }[];
}

/** The last stop with `date <= dateStr`. Lexicographic, same TZ-safety rule as `legForDate`. */
export function stopForDate(config: TripConfig, dateStr: string) {
  let stop: NonNullable<TripConfig['stops']>[number] | undefined;
  for (const s of config.stops ?? []) {
    if (s.date <= dateStr) stop = s;
    else break;
  }
  return stop;
}

/**
 * The leg for `dateStr` (PURE, TOTAL): its stop's leg when the trip has stops, else by span.
 * TZ-safe **lexicographic** ISO compare —
 * mirrors `getCountryForDate`'s B-01 rule: the input is never `new Date`-parsed, so
 * a date-only string can't slip across a boundary at a negative UTC offset. Clamps: a date
 * before the first leg → the first leg; on or past the last leg's end → the last leg. So the
 * default pack's classification is byte-identical to the old `dateStr <= NEPAL_END_DAY`.
 */
export function legForDate(config: TripConfig, dateStr: string): TripLeg {
  const legs = config.legs;
  if (config.stops) {
    const legId = stopForDate(config, dateStr)?.legId;
    return legs.find((l) => l.id === legId) ?? legs[0];
  }
  if (dateStr < legs[0].start) return legs[0];
  for (const leg of legs) {
    if (dateStr <= leg.end) return leg;
  }
  return legs[legs.length - 1];
}

/**
 * The city for `dateStr` (PURE, TOTAL): the last stop with `date <= dateStr`, else the leg's
 * `fallbackCity`.
 */
export function cityForDate(config: TripConfig, dateStr: string): string {
  return stopForDate(config, dateStr)?.city ?? legForDate(config, dateStr).fallbackCity;
}
