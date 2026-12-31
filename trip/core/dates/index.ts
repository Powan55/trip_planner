/**
 * `core/dates` barrel — the framework-free date backbone.
 * Re-exports the trip-date constants, `TRIP_DATES`, `TRIP_DATE_LABEL`, the TZ-safe
 * `getCountryForDate`, and `formatDate`/`formatDateLong`. `lib/trip-data.ts` re-exports
 * these so every existing `@/lib/trip-data` caller is untouched; new core-boundary code
 * imports from `@/core/dates` directly. One implementation, two import surfaces.
 */
export {
  TRIP_START,
  TRIP_END,
  NEPAL_START,
  NEPAL_END,
  JAPAN_START,
  JAPAN_END,
  TRIP_DATES,
  TRIP_DATE_LABEL,
  TRIP_DATES_PENDING,
  whenLabel,
  getCountryForDate,
  formatDate,
  formatDateLong,
  dayInText,
  formatWeekdayShort,
  formatRelativeDayLabel,
} from './trip-dates';
export { TRIP_CITIES, getCityForDate, deriveTripCities } from './trip-cities';
export { dayInTripFor, utcDayAtOffset, type TripToday } from './day-in-trip';
export { hasItemInProgress } from './carry-over';
export {
  NPT_OFFSET_MIN,
  JST_OFFSET_MIN,
  offsetForCountry,
  offsetForDate,
  hasZoneForDate,
  zoneOffsetMin,
  wallClockOffsetMin,
  declaredOffsetForCountry,
  zoneAbbrevForOffset,
  type ZoneAbbrev,
  HOME_TIME_ZONE,
  formatHomeClock,
  formatZoneClock,
  effectiveOffsetMin,
  dayZoneOffsetMin,
  parseTimeString,
  parseDurationText,
  effectiveStartMinutes,
  effectiveDurationMinutes,
  formatTimeAmPm,
  placeWallClockToUtcMs,
} from './item-time';
