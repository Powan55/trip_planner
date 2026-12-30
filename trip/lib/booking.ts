import type { Booking, BookingPoint } from '@/lib/trip-data';
import { formatTimeAmPm, placeWallClockToUtcMs, wallClockOffsetMin } from '@/core/dates/item-time';

export const KINDS = new Map([
  ['flight', 'Flight'],
  ['train', 'Train'],
  ['bus', 'Bus'],
  ['ferry', 'Ferry'],
  ['car', 'Car'],
  ['stay', 'Stay'],
]);

export const addDays = (day: string, days: number): string =>
  new Date(placeWallClockToUtcMs(day, days * 1440, 0)).toISOString().slice(0, 10);

/** The morning after the last night; one night without a later `endDate`. */
export const checkOutDay = (day: string, endDate?: string): string =>
  addDays(endDate && /^\d{4}-\d\d-\d\d$/.test(endDate) && endDate > day ? endDate : day, 1);

export interface BookingArrival {
  date: string;
  minutes: number;
  /** Null when the arrival zone is missing or unknown to this device. */
  ms: number | null;
}

/** When and on which day a booking on `day` arrives, or null without an arrival time. */
export function bookingArrival(day: string, booking: Booking): BookingArrival | null {
  const minutes = booking.arriveMinutes;
  if (minutes === undefined) return null;
  const date = addDays(day, booking.arriveDay ?? 0);
  const offset = wallClockOffsetMin(booking.to?.tz, date, minutes);
  return { date, minutes, ms: offset === null ? null : placeWallClockToUtcMs(date, minutes, offset) };
}

function pointText({ name, code, terminal }: BookingPoint = {}): string {
  const place = name && code ? `${name} (${code})` : (name ?? code);
  const gate = terminal && !/terminal/i.test(terminal) ? `Terminal ${terminal}` : terminal;
  return [place, gate].filter(Boolean).join(', ');
}

function arrivalText({ arriveDay = 0, arriveMinutes }: Booking): string {
  // Relative, so it also reads right on a trip with no dates yet.
  const day =
    arriveDay === 0 ? '' : arriveDay === 1 ? 'next day' : arriveDay < 0 ? 'the day before' : `${arriveDay} days later`;
  const time = arriveMinutes === undefined ? '' : `${formatTimeAmPm(arriveMinutes)} local time`;
  return [time, day].filter(Boolean).join(', ');
}

/** A booking as short plain-text lines, for the bookings page, print and the calendar file. */
export function bookingLines(booking: Booking, { reference = true }: { reference?: boolean } = {}): string[] {
  const { kind, status, provider, number, from, to, seats, cabin, ref } = booking;
  const label = (prefix: string, value: string | undefined) => (value ? `${prefix} ${value}` : '');
  return [
    status === 'to-book' ? 'To book' : '',
    [KINDS.get(kind) ?? 'Travel', [provider, number].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    label('From', pointText(from)),
    label('To', pointText(to)),
    label('Arrives', arrivalText(booking)),
    [label(seats?.length === 1 ? 'Seat' : 'Seats', seats?.join(', ')), cabin].filter(Boolean).join(', '),
    reference ? label('Reference', ref) : '',
  ].filter(Boolean);
}
