// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Booking, DayPlan, ItineraryItem } from '@/lib/trip-data';
import { bookingSchema, itineraryItemSchema } from '@/core/vault/item-schema';
import { mergeItems } from '@/core/sync/merge-items';
import { serialize } from '@/core/sync/hlc';
import { stampFieldHlc, stampSyncCreated, stampSyncUpdated } from '@/core/sync/stamp';
import { bookingLines } from '@/lib/booking';
import { HARBOUR_LOOP, tripStorage } from './__fixtures__/harbour-loop';

const NEW_YORK = 'America/New_York';
const CHATHAM = 'Pacific/Chatham';
const HOUR = 3_600_000;

const FLIGHT: Booking = {
  kind: 'flight',
  status: 'booked',
  provider: 'Kestrel Air',
  number: 'KS 204',
  ref: 'QX7PLM',
  from: { name: 'Port Alder', code: 'PAX', terminal: '4', tz: NEW_YORK },
  to: { name: 'Merrow Bay', code: 'MRB', tz: CHATHAM },
  arriveDay: 2,
  arriveMinutes: 765,
  seats: ['14A', '14B'],
  cabin: 'Economy',
  group: 'outbound',
};

const mk = (over: Partial<ItineraryItem> = {}): ItineraryItem => ({ id: 'x', title: 'Item', category: 'transportation', ...over });
/** The item as any read boundary returns it. */
const read = (booking: unknown): ItineraryItem => {
  const parsed = itineraryItemSchema.safeParse({ id: 'x', title: 'Item', category: 'transportation', booking });
  if (!parsed.success) throw new Error('the item was dropped');
  return parsed.data as ItineraryItem;
};

describe('reading a booking', () => {
  it('keeps one that has only a kind, and a full one exactly', () => {
    expect(read({ kind: 'flight' }).booking).toEqual({ kind: 'flight' });
    expect(read(FLIGHT).booking).toStrictEqual(FLIGHT);
  });

  it('adds nothing to an item without one', () => {
    const plain = mk();
    expect(Object.keys(itineraryItemSchema.parse(plain))).toEqual(Object.keys(plain));
  });

  it.each([['a string', 'flight'], ['a list', [FLIGHT]], ['null', null], ['no kind', { ref: 'A1' }], ['an empty kind', { kind: '' }], ['a long kind', { kind: 'k'.repeat(21) }]])(
    'drops the booking and keeps the item: %s',
    (_name, junk) => {
      expect(JSON.parse(JSON.stringify(read(junk)))).toEqual({ id: 'x', title: 'Item', category: 'transportation' });
    },
  );

  it.each<[string, Record<string, unknown>]>([
    ['status', { status: 1 }],
    ['ref', { ref: { a: 1 } }],
    ['provider', { provider: ' \n ' }],
    ['from', { from: 'Port Alder' }],
    ['to', { to: [1] }],
    ['arriveDay', { arriveDay: 32 }],
    ['arriveDay', { arriveDay: -2 }],
    ['arriveDay', { arriveDay: 0.5 }],
    ['arriveMinutes', { arriveMinutes: 1440 }],
    ['arriveMinutes', { arriveMinutes: '765' }],
    ['seats', { seats: '14A' }],
    ['seats', { seats: [1, null, ''] }],
  ])('a bad %s costs only itself: %j', (field, bad) => {
    const { [field as keyof Booking]: _dropped, ...rest } = FLIGHT;
    expect(read({ ...FLIGHT, ...bad }).booking).toStrictEqual(rest);
  });

  it('a bad field in a point leaves the rest of the point', () => {
    expect(read({ ...FLIGHT, from: { ...FLIGHT.from, code: 7 } }).booking!.from).toStrictEqual({
      name: 'Port Alder',
      terminal: '4',
      tz: NEW_YORK,
    });
  });

  it('keeps unknown keys at both levels, an unknown kind and an unknown zone', () => {
    const later = { kind: 'airship', deck: { level: 3 }, from: { name: 'Mast', tz: 'Mars/Olympus', gate: 'B2' } };
    expect(read(later).booking).toStrictEqual(later);
  });

  it('cleans text, cuts it by whole characters, and a second read changes nothing', () => {
    const wild = {
      kind: 'flight',
      ref: `${'\u{1F6EB}'.repeat(39)} \u{1F6EB}`,
      cabin: '\u{1F6EB}'.repeat(41),
      provider: '  Kestrel\nAir\u202E\u0007 ',
      number: 'KS\u2028204',
      seats: ['14A\t', 3, '123456789012', ...Array.from({ length: 30 }, (_, i) => `S${i}`)],
    };
    const once = read(wild).booking!;
    expect(once).toMatchObject({ ref: '\u{1F6EB}'.repeat(39), cabin: '\u{1F6EB}'.repeat(40), provider: 'Kestrel Air', number: 'KS 204' });
    expect(once.seats).toHaveLength(20);
    expect(once.seats!.slice(0, 3)).toEqual(['14A', '1234567890', 'S0']);
    expect(read(once).booking).toStrictEqual(once);
  });
});

describe('two devices editing one booked item', () => {
  // The stamping use-itinerary's updateItem does, and the JSON round trip of a save.
  const edit = (prev: ItineraryItem, patch: Partial<ItineraryItem>, pt: number, who: string): ItineraryItem => {
    const next = stampSyncUpdated({ ...prev, ...patch }, pt, who);
    return JSON.parse(JSON.stringify({ ...next, fieldHlc: stampFieldHlc(prev, next) }));
  };
  const base = stampSyncCreated(mk({ notes: 'old', time: '09:00', startMinutes: 540, tzOffsetMin: -300, endDate: '2027-03-10' }), 100, 'A');
  const both = (a: ItineraryItem, b: ItineraryItem) => [mergeItems([a], [b])[0], mergeItems([b], [a])[0]];
  const booked = { ...base, booking: FLIGHT };

  it.each<[string, ItineraryItem, Partial<ItineraryItem>, Partial<ItineraryItem>]>([
    ['a new booking and a note', base, { booking: FLIGHT }, { notes: 'new' }],
    ['a changed booking and a time', booked, { booking: { ...FLIGHT, ref: 'ZZ9' } }, { time: '10:00', startMinutes: 600 }],
    ['a check-out and a note', base, { endDate: '2027-03-12' }, { notes: 'new' }],
    ['a departure time with its zone and a note', base, { time: '21:00', startMinutes: 1260, tzOffsetMin: 825 }, { notes: 'new' }],
    ['a removed booking and a note', booked, { booking: undefined }, { notes: 'new' }],
  ])('%s both survive, whichever is later', (_name, from, one, two) => {
    const want = JSON.parse(JSON.stringify({ ...from, ...one, ...two }));
    for (const [first, second] of [[one, two], [two, one]]) {
      for (const m of both(edit(from, first, 200, 'A'), edit(from, second, 300, 'B'))) {
        for (const key of ['notes', 'time', 'startMinutes', 'tzOffsetMin', 'endDate', 'booking'] as const) expect(m[key], key).toEqual(want[key]);
      }
    }
  });

  it('two edits of the same booking: the later one wins whole', () => {
    const later = { kind: 'train', provider: 'Coast Rail' };
    for (const m of both(edit(booked, { booking: { ...FLIGHT, ref: 'ZZ9' } }, 200, 'A'), edit(booked, { booking: later }, 300, 'B'))) {
      expect(m.booking).toEqual(later);
    }
  });

  it('a v7.10.3 row that never saw the booking cannot remove it with a later note', () => {
    const stamp = base.hlc!;
    const later = serialize({ pt: 300, ct: 0, actor: 'B' });
    const older: ItineraryItem = {
      ...base,
      notes: 'new',
      rev: 2,
      hlc: later,
      fieldHlc: { title: stamp, time: stamp, duration: stamp, notes: later, location: stamp },
    };
    for (const m of both(edit(base, { booking: FLIGHT }, 200, 'A'), older)) {
      expect(m.booking).toEqual(FLIGHT);
      expect(m.notes).toBe('new');
    }
  });

  it('a booking rebuilt with its keys in another order claims nothing', () => {
    const reversed = Object.fromEntries(Object.entries(FLIGHT).reverse());
    const next = stampSyncUpdated({ ...booked, booking: bookingSchema.parse(reversed), title: 'Renamed' }, 200, 'B');
    const stamps = stampFieldHlc(booked, next);
    expect(stamps.title).toBe(next.hlc);
    expect(stamps.booking).toBe(base.hlc);
  });

  it('an item that never had a booking gets no booking stamp', () => {
    expect(stampFieldHlc(base, stampSyncUpdated({ ...base, notes: 'new' }, 200, 'B'))).not.toHaveProperty('booking');
  });
});

describe('bookingLines', () => {
  it('writes a full booking, with and without its reference', () => {
    const lines = [
      'Flight, Kestrel Air KS 204',
      'From Port Alder (PAX), Terminal 4',
      'To Merrow Bay (MRB)',
      'Arrives 12:45 PM local time, 2 days later',
      'Seats 14A, 14B, Economy',
    ];
    expect(bookingLines(FLIGHT)).toEqual([...lines, 'Reference QX7PLM']);
    expect(bookingLines(FLIGHT, { reference: false })).toEqual(lines);
  });

  it('leaves out what is missing and calls an unknown kind Travel', () => {
    expect(bookingLines({ kind: 'stay' })).toEqual(['Stay']);
    expect(bookingLines({ kind: 'stay', status: 'to-book' })).toEqual(['To book', 'Stay']);
    expect(bookingLines({ kind: 'constructor', to: { code: 'MRB', terminal: 'Terminal B' }, seats: ['3'], arriveDay: 1 })).toEqual([
      'Travel',
      'To MRB, Terminal B',
      'Arrives next day',
      'Seat 3',
    ]);
    expect(bookingLines({ kind: 'bus', arriveMinutes: 0, arriveDay: -1 })).toEqual(['Bus', 'Arrives 12:00 AM local time, the day before']);
  });
});

describe('on the Harbour Loop trip', () => {
  async function load() {
    for (const [key, value] of Object.entries(tripStorage(HARBOUR_LOOP))) localStorage.setItem(key, value);
    vi.resetModules();
    return {
      ...(await import('@/core/dates')),
      ...(await import('@/lib/booking')),
      ...(await import('@/lib/itinerary-ics')),
      ...(await import('@/lib/item-time-display')),
    };
  }
  afterEach(() => localStorage.clear());

  it('places an arrival in its own zone: overnight, over the date line and over a clock change', async () => {
    const t = await load();
    const hours = (day: string, minutes: number, from: string, booking: Booking) =>
      (t.bookingArrival(day, booking)!.ms! - t.placeWallClockToUtcMs(day, minutes, t.wallClockOffsetMin(from, day, minutes)!)) / HOUR;

    expect(t.bookingArrival('2027-03-15', FLIGHT)).toMatchObject({ date: '2027-03-17', minutes: 765 });
    expect(hours('2027-03-15', 21 * 60, NEW_YORK, FLIGHT)).toBe(22);

    const back: Booking = { kind: 'flight', to: { tz: NEW_YORK }, arriveDay: -1, arriveMinutes: 23 * 60 + 15 };
    expect(t.bookingArrival('2027-03-18', back)!.date).toBe('2027-03-17');
    expect(hours('2027-03-18', 8 * 60, CHATHAM, back)).toBe(9);

    const night: Booking = { kind: 'bus', to: { tz: NEW_YORK }, arriveDay: 1, arriveMinutes: 6 * 60 };
    expect(hours('2027-03-13', 23 * 60, NEW_YORK, night)).toBe(6);
    expect([90, 360].map((m) => t.wallClockOffsetMin(NEW_YORK, '2027-03-14', m))).toEqual([-300, -240]);
  });

  it('has no instant without a known arrival zone, and no arrival without a time', async () => {
    const t = await load();
    expect(t.bookingArrival('2027-03-31', { kind: 'bus', arriveDay: 1, arriveMinutes: 60 })).toEqual({ date: '2027-04-01', minutes: 60, ms: null });
    expect(t.bookingArrival('2027-03-10', { kind: 'bus', arriveMinutes: 60, to: { tz: 'Mars/Olympus' } })!.ms).toBeNull();
    expect(t.bookingArrival('2027-03-10', { kind: 'bus', arriveDay: 1 })).toBeNull();
  });

  it('reads the rest of a departure day in the departure zone', async () => {
    const t = await load();
    const zone = (over: Partial<ItineraryItem>) =>
      t.dayZoneOffsetMin([mk({ startMinutes: 120, durationMinutes: 600, booking: FLIGHT, ...over })], '2027-03-16', t.offsetForDate('2027-03-16'));
    expect(zone({ tzOffsetMin: -240 })).toBe(-240);
    expect(zone({})).toBe(825);
  });

  const event = (ics: string) => ics.split('\r\n').filter((l) => !l.startsWith('DTSTAMP')).slice(4, -2);
  const day = (item: ItineraryItem): DayPlan[] => [{ date: '2027-03-15', city: 'Port Alder', country: 'main', items: [item] }];

  it('writes a flight to the calendar without its reference', async () => {
    const t = await load();
    const ics = t.itineraryToIcs(
      day(mk({ title: 'Fly out', startMinutes: 1260, durationMinutes: 22 * 60, tzOffsetMin: -240, notes: 'Window; seat', booking: FLIGHT })),
    );
    expect(event(ics)).toEqual([
      'BEGIN:VEVENT',
      'UID:x@trip-planner.local',
      'DTSTART:20270316T010000Z',
      'DTEND:20270316T230000Z',
      'SUMMARY:Fly out',
      'DESCRIPTION:Flight\\, Kestrel Air KS 204\\nFrom Port Alder (PAX)\\, Terminal 4\\nTo Merrow Bay (MRB)\\nArrives 12:45 PM local time\\, 2 days later\\nSeats 14A\\, 14B\\, Economy\\nWindow\\; seat',
      'LOCATION:Port Alder',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT30M',
      'DESCRIPTION:Fly out',
      'END:VALARM',
      'END:VEVENT',
    ]);
    expect(ics).not.toContain(FLIGHT.ref);
  });

  it('writes a stay as whole days up to its check-out, at its own address', async () => {
    const t = await load();
    const stay = mk({ title: 'Quay House', category: 'hotel', startMinutes: 900, endDate: '2027-03-17', location: '1 Quay St', booking: { kind: 'stay', ref: 'HH-1', from: { name: 'Elsewhere' } } });
    const ics = t.itineraryToIcs(day(stay));
    expect(event(ics)).toEqual(expect.arrayContaining(['DTSTART;VALUE=DATE:20270315', 'DTEND;VALUE=DATE:20270318', 'LOCATION:1 Quay St']));
    expect(ics).not.toContain('HH-1');
  });

  it('an item without a booking gives the same event as before', async () => {
    const t = await load();
    expect(event(t.itineraryToIcs(day(mk({ title: 'Walk', startMinutes: 600, notes: 'Bring water\n', location: 'Pier 2, north' }))))).toEqual([
      'BEGIN:VEVENT',
      'UID:x@trip-planner.local',
      'DTSTART:20270315T140000Z',
      'DTEND:20270315T150000Z',
      'SUMMARY:Walk',
      'DESCRIPTION:Bring water\\n',
      'LOCATION:Pier 2\\, north',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT30M',
      'DESCRIPTION:Walk',
      'END:VALARM',
      'END:VEVENT',
    ]);
  });

  it('shows no zone name on an item with its own offset', async () => {
    const t = await load();
    for (const tzOffsetMin of [-300, 480, 540]) {
      expect(t.describeItemTime(mk({ startMinutes: 600, tzOffsetMin }), '2027-03-15')).toEqual({ label: '10:00 AM', badge: null });
    }
  });
});
