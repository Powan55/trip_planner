/**
 * `core/trips/custom.ts` — synthesize a TripConfig for a CUSTOM (non-default-pack) trip from the
 * per-trip config block stored on its TripMeta. Framework-free: plain TS,
 * no React/Next/`window`. Import arrow stays one-way — this imports only `./model` (the
 * pack shape + `legForDate`) and the `DayPlan` / `TripMeta` TYPES (erased at runtime, no cycle).
 *
 * A custom trip has the legs stored in its config, dated from its stops (`legsFromStops`). Without
 * stored legs it is a SINGLE-leg pack: `id: 'main'`, `countryLabel` = destinations joined with
 * ' × ', currency from the config (default 'USD'), `utcOffsetMin: 0`, `fallbackCity` =
 * destinations[0], `contentRef: 'empty'` (so it inherits NO Nepal×Japan guide content — the
 * 'empty' content pack, `core/content/registry.ts`). Its itinerary is EMPTY: `buildDayShells`
 * produces one blank `DayPlan` per date in range (the vault fallback for a custom trip — no writes).
 */
import type { DayPlan } from '@/lib/trip-data';
import type { TripConfigBlock, TripMeta } from './registry';
import { cityForDate, legForDate, type TripConfig, type TripLeg } from './model';

/**
 * Vibe presets — CSS-only visual identity for a custom trip (gradient + accent, no images).
 * Consumed by the vibe hero; declared here so the config model and the UI share one source.
 * Each `gradient` is 2–3 HSL stops; `accent` is a single HSL; `tagline` is a short hero line.
 */
export interface Vibe {
  label: string;
  gradient: string[];
  accent: string;
  tagline: string;
}

export const VIBES: Record<string, Vibe> = {
  beach: {
    label: 'Beach & Coast',
    gradient: ['hsl(190 85% 55%)', 'hsl(170 70% 60%)', 'hsl(45 95% 70%)'],
    accent: 'hsl(190 90% 45%)',
    tagline: 'Salt air, slow days, endless horizon.',
  },
  city: {
    label: 'City & Culture',
    gradient: ['hsl(255 70% 60%)', 'hsl(300 65% 55%)', 'hsl(220 75% 50%)'],
    accent: 'hsl(280 80% 58%)',
    tagline: 'Neon nights and side-street discoveries.',
  },
  mountain: {
    label: 'Mountain & Trek',
    gradient: ['hsl(210 45% 55%)', 'hsl(200 30% 40%)', 'hsl(150 35% 55%)'],
    accent: 'hsl(155 55% 42%)',
    tagline: 'Thin air, big views, hard-earned peaks.',
  },
  culture: {
    label: 'Heritage & Wonder',
    gradient: ['hsl(30 85% 60%)', 'hsl(15 80% 55%)', 'hsl(45 90% 65%)'],
    accent: 'hsl(25 85% 52%)',
    tagline: 'Ancient stones and living traditions.',
  },
  roadtrip: {
    label: 'Road Trip',
    gradient: ['hsl(345 80% 60%)', 'hsl(20 85% 60%)', 'hsl(50 90% 65%)'],
    accent: 'hsl(355 82% 55%)',
    tagline: 'Open road, no fixed plans, just go.',
  },
};

/** The fallback vibe when a config carries an unknown key (TOTAL — never returns undefined). */
export const DEFAULT_VIBE = 'city';

/** Stored when no vibe was picked (D-810): config.vibe must stay a non-empty string. Paints the
 * fallback gradient with no tagline. */
export const NO_VIBE = 'none';

/**
 * Resolve a vibe preset by key, falling back to the default. TOTAL.
 *
 * D-307: `key` is stored/imported data (`TripConfigBlock.vibe`, which `sanitizeTripConfig` accepts
 * as any non-empty string), so the bare index is read through an own-key check. `VIBES['constructor']`
 * is the `Object` function — non-nullish, so `??` never fires — and the hero then dereferences
 * `.gradient` on it and takes the whole Home route to the error boundary.
 */
export function vibeFor(key: string | undefined): Vibe {
  const k = key ?? '';
  return (Object.prototype.hasOwnProperty.call(VIBES, k) ? VIBES[k] : undefined) ?? VIBES[DEFAULT_VIBE];
}

const dayBefore = (iso: string) => new Date(Date.parse(iso) - 86_400_000).toISOString().slice(0, 10);

type DatedStops = NonNullable<TripConfig['stops']>;

/** The stored legs with their first and last day in the trip; a leg no stop reaches spans all of it. */
function legsFromStops(
  c: TripConfigBlock,
  legs: NonNullable<TripConfigBlock['legs']>,
  trip: { start: string; end: string },
  stops: DatedStops,
): TripLeg[] {
  const first = legs[0].id;
  const spans = new Map<string, { start: string; end: string }>();
  // Until the first stop the trip is on its first leg.
  [{ date: trip.start, legId: first }, ...stops].forEach(({ date, legId = first }, i) => {
    const last = i < stops.length ? dayBefore(stops[i].date) : trip.end;
    const start = date < trip.start ? trip.start : date;
    const end = last > trip.end ? trip.end : last;
    if (start > end) return;
    spans.set(legId, { start: spans.get(legId)?.start ?? start, end });
  });
  return legs.map((leg) => {
    const { start, end } = spans.get(leg.id) ?? trip;
    return {
      id: leg.id,
      countryLabel: leg.name,
      currency: leg.currency,
      start,
      end,
      contentKey: leg.id,
      utcOffsetMin: 0,
      fallbackCity: c.stops?.find((s) => (s.legId ?? first) === leg.id)?.city ?? c.destinations[0],
    };
  });
}

/**
 * Synthesize a `TripConfig` from a TripMeta's config block, or a PLACEHOLDER
 * single-leg config when the meta is registered but carries no config yet, or `null` when the
 * meta itself is absent (`getTripConfig` passes a stand-in for an unlisted id). PURE + TOTAL.
 *
 * A-2 (SB-6): join-by-Trip-Token / the `?trip=` handshake register a `TripMeta` with NO
 * `config` block — that is the NORMAL state for a joiner, not an edge case (`TripMeta.config`'s
 * own doc comment: "Absent for … join-by-key"). The old code returned `null` here for that case,
 * so `getTripConfig` fell through to `NEPAL_JAPAN_2026` — the joiner's own trip silently became a
 * 32-day Nepal×Japan itinerary, and `reconcileFirstSnapshot`'s seed branch (`lib/itinerary-remote.ts`)
 * then wrote those 32 Nepal/Japan day shells into the joiner's OWN (empty) Firestore trip.
 */
export function customTripConfig(meta: TripMeta | undefined | null): TripConfig | null {
  if (!meta) return null;
  const c = meta.config;
  if (!c) return placeholderTripConfig(meta);
  const countryLabel = c.destinations.join(' × ');
  const currency = c.currency ?? 'USD';
  const undated = c.start === undefined;
  const start = c.start ?? PLACEHOLDER_DATE;
  const end = c.end ?? PLACEHOLDER_DATE;
  const stops = c.stops?.filter((s): s is DatedStops[number] => s.date !== undefined) ?? [];
  return {
    id: meta.id,
    label: meta.name,
    start,
    end,
    contentRef: 'empty',
    legs: c.legs
      ? legsFromStops(c, c.legs, { start, end }, stops)
      : [
          {
            id: 'main',
            countryLabel,
            currency,
            start,
            end,
            contentKey: 'main',
            utcOffsetMin: 0,
            fallbackCity: c.destinations[0],
          },
        ],
    // Conditional spread: a config without dated stops yields a TripConfig with no `stops` key at all.
    ...(stops.length > 0 ? { stops } : {}),
    ...(undated ? { undated } : {}),
    ...(undated && c.when ? { when: c.when } : {}),
  };
}

/** `fallbackCity` for a placeholder trip — no destination is known yet, so this is a generic,
 * honest stand-in rather than guessing a real place (never Kathmandu/Tokyo — that was A-28, a
 * downstream symptom of A-2: `getCityForDate`'s custom-trip branch reads `legForDate(…).fallbackCity`,
 * so a config-less trip that fell through to the Nepal×Japan pack stamped the lifetime visited-city
 * record with whichever of those cities the CURRENT calendar date happened to land on). */
export const PLACEHOLDER_CITY = 'Somewhere';

/**
 * The placeholder trip's span — start AND end, so the span is exactly ONE day (D-342).
 *
 * DELIBERATELY UNREACHABLE. A trip whose dates the user has never set must never report itself as
 * IN PROGRESS, and "in progress" is not a cosmetic claim: `lib/visit-autocount.ts` treats a
 * non-null `getTodayInTrip()` as licence to ask the browser for a device position
 * (`runVisitAutocount`, :168-177), and `tripPlacesThrough(today)` writes every arrived day's city
 * into `tripPlannerLifetimeVisits` — a LIFETIME-SCOPED record that sits outside the trip namespace
 * and outside `wipeAllTripData()` on purpose (D-314), so a junk row there survives sign-out and
 * nothing can reconstruct what it displaced. With the span on "today" (the pre-D-342 code) an
 * unconfigured trip claimed to be running EVERY day: it prompted for a location it could never use
 * (`cityCoord` has no entry for `PLACEHOLDER_CITY`, so `matchPlace` skips it and `confirmVisit`
 * can never fire) and it stamped `'Somewhere'` into that permanent record.
 *
 * A FIXED CONSTANT, not `today + N`, and that is three separate properties:
 *  - DETERMINISTIC — the same `meta` always yields the same config, which retires the "NOT
 *    time-pure" wart the old comment here had to carry.
 *  - CANNOT FLIP ACROSS MIDNIGHT — `core/dates`' `TRIP_DATES` is computed ONCE at module load
 *    while `placeholderTripConfig` is re-evaluated per call, so a relative date lets the frozen
 *    day list and a fresh config disagree about the same trip.
 *  - UNIT-TESTABLE without mocking the clock.
 *
 * The VALUE is far enough out that it is never "today" for any plausible life of this app, and
 * ordinary enough that the date math around it stays sane: it is a real Gregorian date inside the
 * range `Intl`/`date-fns`/`new Date(str + 'T12:00:00')` format normally, nowhere near any epoch
 * boundary, and the last day of its century so it reads unmistakably as a sentinel rather than as
 * a real trip someone authored.
 *
 * NOT an EMPTY span. `TRIP_DATES` must stay length >= 1 — ~15 consumers index `TRIP_DATES[0]` /
 * `TRIP_DATES[last]` unguarded (`components/calendar-day-picker.tsx:40` does
 * `new Date(TRIP_DATES[0] + 'T12:00:00')`, which on `[]` is `new Date('undefinedT12:00:00')` →
 * Invalid Date), so a zero-day span would be a fresh crash of exactly the class SB-6 fixed.
 */
export const PLACEHOLDER_DATE = '2099-12-31';

export function isPlaceholderSpan(trip: { start?: string; end?: string }): boolean {
  return trip.start === PLACEHOLDER_DATE && trip.end === PLACEHOLDER_DATE;
}

export type TripPhase = 'idea' | 'upcoming' | 'active' | 'past';

/** Where a trip stands on the day `today` ('YYYY-MM-DD'). For the open trip pass `getTripDayDate()`. */
export function tripPhase(trip: { start?: string; end?: string; when?: string }, today: string): TripPhase {
  if (!trip.start || !trip.end || isPlaceholderSpan(trip)) return trip.when ? 'past' : 'idea';
  if (today < trip.start) return 'upcoming';
  return today > trip.end ? 'past' : 'active';
}

/**
 * A minimal single-day, single-leg `TripConfig` for a KNOWN trip (a registered `TripMeta`) that
 * has no user-authored config yet. Its itinerary Vault fallback (`buildDayShells`, below) then
 * manufactures exactly ONE empty day shell instead of the default pack's 32 — the day
 * `reconcileFirstSnapshot`'s seed branch pushes to Firestore for a config-less joiner. The span is
 * `PLACEHOLDER_DATE` (above) both start and end: one day, fixed, and unreachable on purpose.
 * PURE and TOTAL — no storage read, no clock read, no `Date` at all.
 */
function placeholderTripConfig(meta: TripMeta): TripConfig {
  return {
    id: meta.id,
    label: meta.name,
    start: PLACEHOLDER_DATE,
    end: PLACEHOLDER_DATE,
    contentRef: 'empty',
    legs: [
      {
        id: 'main',
        countryLabel: meta.name,
        currency: 'USD',
        start: PLACEHOLDER_DATE,
        end: PLACEHOLDER_DATE,
        contentKey: 'main',
        utcOffsetMin: 0,
        fallbackCity: PLACEHOLDER_CITY,
      },
    ],
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The inclusive `YYYY-MM-DD` day sequence of a config's span, iterated in UTC so the produced
 * strings are TZ-independent (mirrors `core/dates/trip-dates.ts`'s TRIP_DATES iterator — kept
 * local here so `core/trips` imports nothing from `core/dates`, preserving the one-way arrow).
 */
function dateRange(startIso: string, endIso: string): string[] {
  const dates: string[] = [];
  const [ys, ms, ds] = startIso.split('-').map(Number);
  const [ye, me, de] = endIso.split('-').map(Number);
  const d = new Date(Date.UTC(ys, ms - 1, ds));
  const end = new Date(Date.UTC(ye, me - 1, de));
  while (d <= end) {
    dates.push(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

/**
 * The empty-itinerary vault fallback for a custom trip (Plan D4): one blank `DayPlan` per date in
 * the config's span — `items: []`, `city` = the day's leg fallbackCity, `country` = the leg id.
 * PURE (no storage writes) — `lib/itinerary-storage.ts` uses it only as the load-time fallback.
 */
export function buildDayShells(config: TripConfig): DayPlan[] {
  return dateRange(config.start, config.end).map((date) => {
    const leg = legForDate(config, date);
    return { date, city: cityForDate(config, date), country: leg.id, items: [] };
  });
}
