// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DayPlan, ItineraryItem } from '@/lib/trip-data';
import type { TripConfigBlock } from '@/core/trips/registry';

const HOUR = 3_600_000;
const HOME_TZ = process.env.TZ;
const phone = (tz: string) => {
  process.env.TZ = tz;
};

type Stop = { date: string; city: string; tz?: string; legId?: string };

/** A fresh module graph with this trip active, as after a page load. */
async function load(start: string, end: string, stops?: Stop[], extra: object = {}) {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
  const registry = await import('@/core/trips/registry');
  registry.setTripConfig('zoned', {
    start,
    end,
    destinations: [...new Set(stops?.map((s) => s.city) ?? ['Porto'])],
    vibe: 'none',
    stops,
    updatedAt: 1,
    ...extra,
  } as TripConfigBlock);
  (await import('@/core/storage/gateway')).setActiveTripId('zoned');
  return {
    stored: () => registry.getKnownTrip('zoned')!.config!,
    sanitize: registry.sanitizeTripConfig,
    ...(await import('@/core/dates')),
    ...(await import('@/lib/trip-now')),
    ...(await import('@/lib/itinerary-ics')),
    ...(await import('@/lib/preflight')),
    ...(await import('@/lib/itinerary-storage')),
  };
}

const at = (iso: string) => vi.setSystemTime(new Date(iso));
const item = (over: Partial<ItineraryItem> = {}): ItineraryItem => ({ id: 'a', title: 'A', category: 'food', ...over });
const day = (date: string, ...items: ItineraryItem[]): DayPlan => ({ date, city: 'X', country: 'main', items });
const starts = (ics: string) => [...ics.matchAll(/^DTSTART.*?:(.*)\r$/gm)].map((m) => m[1]);

beforeEach(() => {
  vi.useFakeTimers();
  phone('America/New_York');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  phone(HOME_TZ ?? 'America/New_York');
});

const TOKYO = 'Asia/Tokyo';
const LA = 'America/Los_Angeles';
const AUCKLAND = 'Pacific/Auckland';
const HONOLULU = 'Pacific/Honolulu';
const KATHMANDU = 'Asia/Kathmandu';
const NEW_YORK = 'America/New_York';

describe('the trip day between two zones', () => {
  // On a phone left in New York the arrival day starts at midnight in the place they leave.
  it.each([
    ['Tokyo to Los Angeles', TOKYO, LA, '2027-02-04T15:00Z'],
    ['Auckland to Honolulu', AUCKLAND, HONOLULU, '2027-02-04T11:00Z'],
    ['Los Angeles to Auckland', LA, AUCKLAND, '2027-02-05T08:00Z'],
    ['Kathmandu to Tokyo', KATHMANDU, TOKYO, '2027-02-04T18:15Z'],
  ])('%s: starts the arrival day on time and never goes back', async (_name, from, to, arrival) => {
    const t = await load('2027-02-01', '2027-02-08', [
      { date: '2027-02-01', city: 'A', tz: from },
      { date: '2027-02-05', city: 'B', tz: to },
    ]);
    for (const device of [NEW_YORK, from, to, 'Europe/London']) {
      phone(device);
      let clock = '';
      let shown = '';
      for (let ms = Date.parse('2027-01-30T00:15Z'); ms < Date.parse('2027-02-11T00:00Z'); ms += HOUR) {
        vi.setSystemTime(ms);
        const now = t.getNowAtTrip().date;
        expect(now >= clock, `${device} ${new Date(ms).toISOString()}: ${clock} then ${now}`).toBe(true);
        clock = now;
        const today = t.getTripDayDate();
        expect(today >= shown, `${device} ${new Date(ms).toISOString()}: ${shown} then ${today}`).toBe(true);
        shown = today;
      }
    }
    phone(NEW_YORK);
    vi.setSystemTime(Date.parse(arrival) - 60_000);
    expect(t.getNowAtTrip().date).toBe('2027-02-04');
    vi.setSystemTime(Date.parse(arrival));
    expect(t.getNowAtTrip().date).toBe('2027-02-05');
  });

  it('a phone already on Auckland time reads the Auckland date on landing', async () => {
    const t = await load('2027-02-01', '2027-02-08', [
      { date: '2027-02-01', city: 'A', tz: LA },
      { date: '2027-02-05', city: 'B', tz: AUCKLAND },
    ]);
    at('2027-02-04T19:30Z'); // 08:30 on the 5th in Auckland, 11:30 on the 4th in Los Angeles
    expect(t.getTodayInTrip()?.date).toBe('2027-02-04');
    phone(AUCKLAND);
    expect(t.getTodayInTrip()).toMatchObject({ date: '2027-02-05', city: 'B' });
  });

  it('Auckland seen from a New York phone: the countdown stays until New York reaches day 1', async () => {
    const t = await load('2027-02-01', '2027-02-08', [{ date: '2027-02-01', city: 'A', tz: AUCKLAND }]);
    at('2027-02-01T04:30Z'); // 17:30 on day 1 in Auckland, 23:30 the evening before in New York
    expect(t.getTodayInTrip()).toBeNull();
    expect(t.getNowAtTrip()).toEqual({ date: '2027-02-01', minutes: 17 * 60 + 30 });
    at('2027-02-01T05:00Z');
    expect(t.getTodayInTrip()?.dayNumber).toBe(1);
    at('2027-02-02T11:00Z'); // 00:00 on day 3 in Auckland, 06:00 on day 2 in New York
    expect(t.getTodayInTrip()?.dayNumber).toBe(3);
  });

  it('a flight still in the air holds the day it left on', async () => {
    const t = await load('2027-02-01', '2027-02-08', [{ date: '2027-02-01', city: 'A', tz: TOKYO }]);
    t.savePlans([day('2027-02-03', item({ startMinutes: 23 * 60, durationMinutes: 180 }))]);
    at('2027-02-03T16:59Z'); // 01:59 in Tokyo
    expect(t.getTodayInTrip()?.date).toBe('2027-02-03');
    at('2027-02-03T17:00Z');
    expect(t.getTodayInTrip()?.date).toBe('2027-02-04');
  });
});

describe('item times', () => {
  it.each([
    ['New York in spring', NEW_YORK, '2027-03-14', { 90: -300, 180: -240, 720: -240 }],
    ['New York in autumn', NEW_YORK, '2027-11-07', { 30: -240, 180: -300, 720: -300 }],
    ['Chatham in autumn', 'Pacific/Chatham', '2027-04-04', { 60: 825, 240: 765, 720: 765 }],
    ['Kathmandu', KATHMANDU, '2027-03-14', { 0: 345, 720: 345, 1439: 345 }],
  ])('%s: each time gets the offset in force then', async (_name, tz, date, expected) => {
    const t = await load(date, date, [{ date, city: 'A', tz }]);
    for (const [minutes, offset] of Object.entries(expected)) {
      expect(t.offsetForDate(date, Number(minutes)), minutes).toBe(offset);
    }
    expect(t.offsetForDate(date)).toBe(expected[720]);
  });

  it.each([NEW_YORK, 'Pacific/Chatham', AUCKLAND, LA, 'Europe/London'])(
    '%s: a local time that happens once maps back to its own instant all year',
    async (tz) => {
      const t = await load('2027-01-01', '2027-12-31', [{ date: '2027-01-01', city: 'A', tz }]);
      let repeated = 0;
      for (let ms = Date.parse('2027-01-02T00:00Z'); ms < Date.parse('2027-12-30T00:00Z'); ms += HOUR) {
        const local = new Date(ms + t.zoneOffsetMin(tz, ms)! * 60_000);
        const date = local.toISOString().slice(0, 10);
        const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
        const back = t.placeWallClockToUtcMs(date, minutes, t.offsetForDate(date, minutes));
        if (back === ms) continue;
        repeated += 1;
        expect(Math.abs(back - ms), new Date(ms).toISOString()).toBe(HOUR);
      }
      expect(repeated).toBe(1); // the hour the clocks go back over
    },
  );

  it('the calendar file uses the offset at each item, and an item with its own offset keeps it', async () => {
    const t = await load('2027-03-13', '2027-03-15', [{ date: '2027-03-13', city: 'A', tz: NEW_YORK }]);
    const ics = t.itineraryToIcs([
      day(
        '2027-03-14',
        item({ id: 'before', startMinutes: 60 }),
        item({ id: 'after', startMinutes: 9 * 60 }),
        item({ id: 'own', startMinutes: 9 * 60, tzOffsetMin: 540 }),
        item({ id: 'untimed' }),
      ),
    ]);
    expect(starts(ics)).toEqual(['20270314T060000Z', '20270314T130000Z', '20270314T000000Z', '20270314']);
  });
});

describe('a zone this device does not know', () => {
  const BAD = 'Mars/Olympus_Mons';

  it('stays in storage, trimmed, and only an unusable value is dropped', async () => {
    const t = await load('2027-02-01', '2027-02-08', [
      { date: '2027-02-01', city: 'A', tz: ` ${BAD} ` },
      { date: '2027-02-02', city: 'A', tz: 'x'.repeat(64) },
      { date: '2027-02-03', city: 'A', tz: 'x'.repeat(65) },
      { date: '2027-02-04', city: 'A', tz: ' ' },
      { date: '2027-02-05', city: 'A', tz: 540 as unknown as string },
    ]);
    const zones = [BAD, 'x'.repeat(64), undefined, undefined, undefined];
    expect(t.stored().stops!.map((s) => s.tz)).toEqual(zones);
    expect(t.sanitize(t.sanitize(t.stored()))).toEqual(t.stored());
  });

  it('shows what a trip without zones shows', async () => {
    const plans = [day('2027-02-03', item({ startMinutes: 540 }), item({ id: 'b', startMinutes: 540, tzOffsetMin: 0 }))];
    const shown = async (tz?: string) => {
      const t = await load('2027-02-01', '2027-02-08', [{ date: '2027-02-01', city: 'A', tz }]);
      at('2027-02-04T03:00Z');
      const { detail, headline } = t.readClockChecks()[0];
      return [t.offsetForDate('2027-02-03'), t.tripOffsetMinFor(new Date()), t.getTodayInTrip(), starts(t.itineraryToIcs(plans)), headline, detail];
    };
    const without = await shown();
    expect(without.slice(0, 2)).toEqual([-300, null]);
    expect(without[3]).toEqual(['20270203T090000', '20270203T090000Z']);
    expect(await shown(BAD)).toEqual(without);
  });
});

describe('a trip where only some stops have a zone', () => {
  const STOPS = [
    { date: '2027-02-01', city: 'A' },
    { date: '2027-02-04', city: 'B', tz: TOKYO },
    { date: '2027-02-06', city: 'C' },
  ];

  it('uses the zone on its own days and the phone on the others', async () => {
    const t = await load('2027-02-01', '2027-02-08', STOPS);
    expect(['2027-02-03', '2027-02-04', '2027-02-05', '2027-02-06'].map((d) => t.offsetForDate(d))).toEqual([-300, 540, 540, -300]);
    const nine = item({ startMinutes: 540 });
    expect(starts(t.itineraryToIcs([day('2027-02-03', nine), day('2027-02-05', nine), day('2027-02-06', nine)]))).toEqual([
      '20270203T090000',
      '20270205T000000Z',
      '20270206T090000',
    ]);
  });

  it('never goes back, also with an item running over midnight', async () => {
    const t = await load('2027-02-01', '2027-02-08', STOPS);
    t.savePlans(t.TRIP_DATES.map((d) => day(d, item({ id: d, startMinutes: 23 * 60, durationMinutes: 600 }))));
    for (const device of [NEW_YORK, TOKYO, HONOLULU, AUCKLAND]) {
      phone(device);
      let shown = '';
      for (let ms = Date.parse('2027-02-01T12:00Z'); ms < Date.parse('2027-02-08T10:00Z'); ms += HOUR / 2) {
        vi.setSystemTime(ms);
        const today = t.getTripDayDate();
        expect(today >= shown, `${device} ${new Date(ms).toISOString()}: ${shown} then ${today}`).toBe(true);
        shown = today;
      }
    }
  });
});

describe('the phone check', () => {
  it('names the city the trip is still in, and no zone name', async () => {
    const t = await load('2027-02-01', '2027-02-08', [
      { date: '2027-02-01', city: 'Seoul', tz: 'Asia/Seoul' },
      { date: '2027-02-05', city: 'Los Angeles', tz: LA },
    ]);
    phone('Asia/Seoul');
    at('2027-02-05T03:00Z'); // the 5th in Seoul, still the 4th in Los Angeles
    expect(t.readClockChecks()[0]).toMatchObject({
      headline: 'Phone is on trip time',
      detail: expect.stringContaining('Your phone is on UTC+9:00, the same zone as Seoul.'),
    });
    at('2027-02-05T09:00Z');
    expect(t.readClockChecks()[0]).toMatchObject({
      headline: "Phone isn't on trip time",
      detail: expect.stringContaining('Los Angeles — runs UTC−8:00.'),
    });
  });
});

// 37 of the 60 days have a usable zone, with 3 item times each and two reads per time.
it.each([
  ['one formatter per zone', () => vi.spyOn(Intl, 'DateTimeFormat'), 3],
  ['one pair of reads per item time', () => vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts'), 37 * 3 * 2],
])('a 60-day plan shown five times costs %s', async (_name, count, expected) => {
  vi.useRealTimers(); // fake timers swap out Intl.DateTimeFormat
  const t = await load('2027-02-01', '2027-04-01', [
    { date: '2027-02-01', city: 'A', tz: TOKYO },
    { date: '2027-02-20', city: 'B', tz: LA },
    { date: '2027-03-10', city: 'C', tz: 'Mars/Olympus_Mons' },
  ]);
  expect(t.TRIP_DATES).toHaveLength(60);
  const plans = t.TRIP_DATES.map((d) => day(d, ...[540, 720, 1080].map((m) => item({ id: `${d}-${m}`, startMinutes: m }))));
  const calls = count();
  for (let i = 0; i < 5; i++) {
    t.itineraryToIcs(plans);
    t.TRIP_DATES.forEach((d) => t.offsetForDate(d));
  }
  expect(calls).toHaveBeenCalledTimes(expected);
});
