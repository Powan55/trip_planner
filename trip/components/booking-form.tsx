'use client';

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useItineraryContext } from '@/components/itinerary-provider';
import {
  dayInText,
  effectiveStartMinutes,
  offsetForDate,
  parseTimeString,
  placeWallClockToUtcMs,
  TRIP_DATES_PENDING,
  wallClockOffsetMin,
} from '@/core/dates';
import { itemPatch } from '@/core/itinerary';
import { getActiveTrip } from '@/core/trips';
import { stopForDate } from '@/core/trips/model';
import { bookingSchema } from '@/core/vault/item-schema';
import { addDays, bookingArrival, checkOutDay, KINDS } from '@/lib/booking';
import { generateItemId } from '@/lib/item-id';
import { describeClash, firstClashWith, timeFootprintChanged } from '@/lib/sort-items-by-time';
import { selectTonightsStay } from '@/lib/tonights-stay';
import { formatDurationText, MAX_DURATION_MINUTES, minutesToHHMM } from '@/lib/time-picker-format';
import type { TripBooking } from '@/lib/trip-bookings';
import { formatDate, TRIP_DATES, type BookingPoint, type ItineraryItem } from '@/lib/trip-data';

type Option = readonly [value: string, label: string];

const CONTROL =
  'w-full min-h-tap min-w-0 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60';

const TRAVEL_KINDS: Option[] = [...[...KINDS].filter(([kind]) => kind !== 'stay'), ['other', 'Other']];
const STATUSES: Option[] = [['booked', 'Booked'], ['to-book', 'To book']];
const ARRIVAL_DAYS: Option[] = [
  ['-1', 'Day before'],
  ['0', 'Same day'],
  ['1', 'Next day'],
  ['2', '2 days later'],
  ['3', '3 days later'],
];

const stopZone = (day: string) => stopForDate(getActiveTrip(), day)?.tz ?? '';
const phoneZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The trip's own zones first, then the phone's, then every zone this browser can list. */
function zoneOptions(stored: (string | undefined)[]): Option[] {
  const zones = new Map([['', 'Not set']]);
  const add = (tz: string | undefined, label = tz) => {
    if (tz && label && !zones.has(tz)) zones.set(tz, label);
  };
  for (const { city, tz } of getActiveTrip().stops ?? []) add(tz, `${city} (${tz})`);
  for (const tz of [phoneZone(), ...(Intl.supportedValuesOf?.('timeZone') ?? []), ...stored]) add(tz);
  return [...zones];
}

function defaultZones(day: string, arriveDay: string) {
  if (!getActiveTrip().stops?.some((s) => s.tz)) return { fromTz: '', toTz: '' };
  return {
    fromTz: day === TRIP_DATES[0] ? phoneZone() : stopZone(addDays(day, -1)),
    toTz: stopZone(addDays(day, Number(arriveDay))),
  };
}

function initialValues(opened: TripBooking | undefined, itemsOn: (day: string) => ItineraryItem[]) {
  const item = opened?.item;
  const b = item?.booking;
  const start = item && effectiveStartMinutes(item);
  return {
    kind: b?.kind ?? (item ? 'other' : 'flight'),
    name: item?.title ?? '',
    day: opened?.date ?? TRIP_DATES[0],
    time: start === undefined ? '' : minutesToHHMM(start),
    status: item ? (b?.status ?? '') : 'booked',
    provider: b?.provider ?? '',
    number: b?.number ?? '',
    ref: b?.ref ?? '',
    from: b?.from?.name ?? '',
    fromTerminal: b?.from?.terminal ?? '',
    to: b?.to?.name ?? '',
    toTerminal: b?.to?.terminal ?? '',
    arriveDay: String(b?.arriveDay ?? 0),
    arriveTime: b?.arriveMinutes === undefined ? '' : minutesToHHMM(b.arriveMinutes),
    seats: b?.seats?.join(', ') ?? '',
    address: item?.location ?? '',
    notes: item?.notes ?? '',
    // Left out until picked on a new booking, so the defaults follow the day.
    ...(opened && {
      fromTz: b?.from?.tz ?? '',
      toTz: b?.to?.tz ?? '',
      // A plain hotel item lasts until the next one or a check-out item, so start from what tonight's stay shows.
      checkOut: checkOutDay(
        opened.date,
        item?.endDate ??
          (b ? undefined : TRIP_DATES.filter((d) => selectTonightsStay(itemsOn, TRIP_DATES, d)?.id === item?.id).at(-1)),
      ),
    }),
  };
}

type Key = keyof ReturnType<typeof initialValues> | 'fromTz' | 'toTz' | 'checkOut';

/** Fields every item has. Changing only these leaves an item without a booking as it is. */
const ITEM_FIELDS: readonly Key[] = ['name', 'day', 'time', 'address', 'notes'];
const TIMING_FIELDS: readonly Key[] = ['day', 'time', 'fromTz', 'toTz', 'arriveDay', 'arriveTime'];

/** Keeps what the form has no field for, and is undefined when nothing is left. */
function point(prev: BookingPoint | undefined, next: BookingPoint): BookingPoint | undefined {
  const merged = { ...prev, ...next };
  return Object.values(merged).some((v) => v !== undefined) ? merged : undefined;
}

/** Adds or edits one flight, other travel or stay. `onClose` gets the id the item now has, or none. */
export default function BookingForm({
  stay,
  editing,
  onClose,
}: {
  stay: boolean;
  editing?: TripBooking;
  onClose(saved?: TripBooking): void;
}) {
  const { addItem, updateItem, moveItem, getDayPlan } = useItineraryContext();
  // The item as it was opened: a save sends only what differs from it.
  const [opened, setOpened] = useState(editing);
  const [initial] = useState(() => initialValues(editing, (day) => getDayPlan(day).items) as Record<Key, string>);
  const [form, setForm] = useState(initial);
  const [zones] = useState(() => zoneOptions([form.fromTz, form.toTz]));
  const [error, setError] = useState<{ field?: Key; text: string } | null>(null);
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);

  const v: Record<Key, string> = { ...defaultZones(form.day, form.arriveDay), ...form };
  if (!(v.checkOut > v.day)) v.checkOut = checkOutDay(v.day);

  const same = (key: Key) => form[key] === initial[key];

  useEffect(() => formRef.current?.querySelector<HTMLElement>('select, input')?.focus(), []);
  useEffect(() => {
    if (error?.field) document.getElementById(`${id}-${error.field}`)?.focus();
  }, [error, id]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const prev = opened?.item;
    const was = prev?.booking;
    if (opened && !getDayPlan(opened.date).items.some((i) => i.id === opened.item.id)) {
      setError({ text: 'This was removed on another device.' });
      return;
    }
    const title = v.name.trim();
    if (!title) {
      setError({ field: 'name', text: 'Add a name to save.' });
      return;
    }

    const next: ItineraryItem = {
      id: generateItemId(),
      title,
      category: stay ? 'hotel' : 'transportation',
      ...prev,
    };
    if (!same('name')) next.title = title;
    if (!same('notes')) next.notes = v.notes || undefined;
    if (!same('address')) next.location = v.address || undefined;
    if (!same('time')) {
      next.time = v.time || undefined;
      next.startMinutes = parseTimeString(v.time);
    }
    const shared = { ...was, status: v.status || undefined, provider: v.provider, ref: v.ref };
    const booking = bookingSchema.parse(
      stay
        ? { ...shared, kind: 'stay' }
        : {
            ...shared,
            kind: v.kind,
            number: v.number,
            from: point(was?.from, { name: v.from || undefined, terminal: v.fromTerminal || undefined, tz: v.fromTz || undefined }),
            to: point(was?.to, { name: v.to || undefined, terminal: v.toTerminal || undefined, tz: v.toTz || undefined }),
            arriveDay: same('arriveDay') ? was?.arriveDay : Number(v.arriveDay),
            arriveMinutes: parseTimeString(v.arriveTime),
            seats: same('seats') ? was?.seats : v.seats.split(','),
          },
    );
    if (!prev || was || (prev.endDate && v.checkOut !== initial.checkOut) || (Object.keys(form) as Key[]).some((key) => !ITEM_FIELDS.includes(key) && !same(key))) {
      // The same object when nothing changed, so the save leaves another person's newer booking alone.
      next.booking = JSON.stringify(booking) === JSON.stringify(was) ? was : booking;
      if (stay && !TRIP_DATES_PENDING) {
        const lastNight = addDays(v.checkOut, -1);
        next.endDate = lastNight > v.day ? lastNight : undefined;
      }
    }

    if (!stay && !(editing && TIMING_FIELDS.every(same))) {
      const fromTz = booking.from?.tz;
      const start = effectiveStartMinutes(next);
      if (fromTz) next.tzOffsetMin = wallClockOffsetMin(fromTz, v.day, start ?? 720) ?? undefined;
      else if (was?.from?.tz) next.tzOffsetMin = undefined;

      const arrival = bookingArrival(v.day, booking);
      let minutes: number | undefined;
      if (arrival && start !== undefined) {
        if (!fromTz && !booking.to?.tz) {
          minutes = (booking.arriveDay ?? 0) * 1440 + arrival.minutes - start;
        } else if (arrival.ms !== null && next.tzOffsetMin !== undefined) {
          minutes = (arrival.ms - placeWallClockToUtcMs(v.day, start, next.tzOffsetMin)) / 60_000;
        }
      }
      if (minutes !== undefined && minutes <= 0) {
        setError({ field: 'arriveTime', text: 'Arrives before it leaves. Check the arrival day and the time zones.' });
        return;
      }
      if (arrival || was?.arriveMinutes !== undefined) {
        const fits = minutes !== undefined && minutes <= MAX_DURATION_MINUTES;
        next.durationMinutes = fits ? minutes : undefined;
        next.duration = fits && minutes ? formatDurationText(minutes) : undefined;
      }
    }

    if (
      !opened ||
      timeFootprintChanged(opened.item, opened.date, next, v.day) ||
      next.tzOffsetMin !== opened.item.tzOffsetMin
    ) {
      const clash = firstClashWith(next, getDayPlan(v.day).items, v.day, offsetForDate(v.day));
      if (clash) {
        setError({ field: 'time', text: `Overlaps ${describeClash(clash)}. Pick another time, or clear the arrival time.` });
        return;
      }
    }

    if (!opened) {
      if (!addItem(v.day, next)) return;
      toast.success(`Added “${title}” to ${dayInText(v.day)}`);
      onClose();
      return;
    }
    const patch = itemPatch(opened.item, next);
    let itemId = opened.item.id;
    if (v.day !== opened.date) {
      const landed = moveItem(itemId, opened.date, v.day);
      if (!landed) return;
      itemId = landed;
      setOpened({ date: v.day, item: { ...opened.item, id: landed } });
    }
    if (!updateItem(v.day, itemId, patch)) return;
    toast.success(`Updated “${title}”`);
    onClose({ date: v.day, item: { ...next, id: itemId } });
  };

  const common = (key: Key) => ({
    id: `${id}-${key}`,
    value: v[key],
    className: CONTROL,
    'aria-invalid': error?.field === key || undefined,
    'aria-describedby': error?.field === key ? `${id}-error` : undefined,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      setForm({ ...form, [key]: e.target.value });
      setError(null);
    },
  });
  const alert = error && (
    <p id={`${id}-error`} role="alert" className="err text-t-sm">
      {error.text}
    </p>
  );
  const field = (key: Key, label: string, control: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={`${id}-${key}`} className="pr pr--lo">
        {label}
      </label>
      {control}
      {error?.field === key && alert}
    </div>
  );
  const input = (key: Key, label: string, props: { type?: string; maxLength?: number; 'aria-required'?: boolean } = {}) =>
    field(key, label, <input autoComplete="off" {...common(key)} {...props} />);
  /** A stored value outside the list stays selectable, under the label `other`. */
  const select = (key: Key, label: string, options: readonly Option[], other = v[key]) =>
    field(
      key,
      label,
      <select {...common(key)}>
        {(options.some(([value]) => value === v[key]) ? options : [[v[key], other] as const, ...options]).map(([value, text]) => (
          <option key={value} value={value} className="bg-surface text-ink-hi">
            {text}
          </option>
        ))}
      </select>,
    );
  const notes = field('notes', 'Note', <textarea rows={2} {...common('notes')} />);
  const name = input('name', 'Name *', { 'aria-required': true });
  const days: Option[] = TRIP_DATES.map((d) => [d, formatDate(d)]);
  const status = select('status', 'Status', STATUSES, v.status || 'Not set');
  const reference = input('ref', 'Booking reference', { maxLength: 40 });
  const company = input('provider', 'Company', { maxLength: 80 });

  return (
    <form ref={formRef} onSubmit={save} aria-labelledby={`${id}-title`} data-testid="booking-form" className="mt-3 flex flex-col gap-3">
      <h2 id={`${id}-title`} className="pr pr--l text-ink-hi [overflow-wrap:anywhere]">
        {editing ? `Edit ${editing.item.title}` : stay ? 'Add stay' : 'Add travel'}
      </h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {stay ? (
          <>
            {name}
            {!TRIP_DATES_PENDING && select('day', 'Check-in day', days)}
            {input('time', 'Check-in time', { type: 'time' })}
            {!TRIP_DATES_PENDING &&
              select(
                'checkOut',
                'Check-out day',
                TRIP_DATES.filter((d) => d >= v.day).map((d) => [addDays(d, 1), formatDate(addDays(d, 1))]),
                formatDate(v.checkOut),
              )}
            {input('address', 'Address')}
            {reference}
            {status}
          </>
        ) : (
          <>
            {select('kind', 'Type', TRAVEL_KINDS, 'Travel')}
            {name}
            {!TRIP_DATES_PENDING && select('day', 'Day', days)}
            {input('from', 'From', { maxLength: 120 })}
            {input('to', 'To', { maxLength: 120 })}
            {input('time', 'Departs', { type: 'time' })}
            {select('fromTz', 'Departure time zone', zones)}
            {input('arriveTime', 'Arrives', { type: 'time' })}
            {select('arriveDay', 'Arrival day', ARRIVAL_DAYS, `${v.arriveDay} days later`)}
            {select('toTz', 'Arrival time zone', zones)}
            {company}
            {input('number', 'Number', { maxLength: 40 })}
            {reference}
            {status}
          </>
        )}
      </div>
      <details className="group rounded-r1 border-hair border-[color:hsl(var(--border))]">
        <summary className="pr flex min-h-tap cursor-pointer list-none items-center justify-between rounded-r1 px-3 outline-none hover:text-ink-hi focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          More
          <span aria-hidden="true" className="group-open:rotate-90">
            ›
          </span>
        </summary>
        <div className="grid grid-cols-1 gap-3 px-3 pb-3 sm:grid-cols-2">
          {stay ? (
            company
          ) : (
            <>
              {input('fromTerminal', 'Departure terminal', { maxLength: 40 })}
              {input('toTerminal', 'Arrival terminal', { maxLength: 40 })}
              {input('seats', 'Seats (comma separated)')}
            </>
          )}
          {notes}
        </div>
      </details>
      {error && !error.field && alert}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn px-4">
          Save
        </button>
        <button type="button" onClick={() => onClose(opened)} className="btn btn--2 px-4">
          Cancel
        </button>
      </div>
    </form>
  );
}
