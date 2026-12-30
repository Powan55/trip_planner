// @vitest-environment jsdom
// Adding and editing flights, other travel and stays on /flights/, through the real store.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Root } from 'react-dom/client';
import type { Booking, ItineraryItem } from '@/lib/trip-data';
import { firebaseConfigMock } from '@/lib/__tests__/firebase-config-mock';
import { HARBOUR_LOOP, tripStorage, type SeededTrip } from '@/lib/__tests__/__fixtures__/harbour-loop';

const gate = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/firebase-config', (io) => firebaseConfigMock(io, () => gate.on, 'sample-harbour-loop-trip'));
vi.mock('@/lib/itinerary-ports', async (orig) => ({
  ...(await orig<typeof import('@/lib/itinerary-ports')>()),
  itinerarySyncPort: { push: async () => {}, subscribe: () => () => {}, isConfigured: () => gate.on },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/flights/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = '2027-03-15';
const FLIGHT = {
  kind: 'hovercraft',
  provider: 'Kestrel Air',
  ref: 'QX7PLM',
  from: { name: 'Port Alder', code: 'PAL', tz: 'America/New_York', gate: 'B2' },
  to: { name: 'Merrow Bay', tz: 'Pacific/Chatham' },
  arriveDay: 2,
  arriveMinutes: 765,
  cabin: 'Economy',
  group: 'outbound',
  meal: 'none',
} as Booking;
const flight = (extra: Partial<ItineraryItem> = {}): ItineraryItem => ({
  id: 'bk',
  title: 'Fly out',
  category: 'transportation',
  time: '21:00',
  startMinutes: 1260,
  booking: FLIGHT,
  ...extra,
});

function seed(trip: SeededTrip, items: Record<string, ItineraryItem[]> = {}) {
  localStorage.clear();
  localStorage.setItem('tripPlannerToken', 'Alex');
  localStorage.setItem('tripPlannerUserName', 'Alex');
  localStorage.setItem('nepal_japan_first_run_tour_seen', '1');
  const plans = trip.plans.map((d) => ({ ...d, items: items[d.date] ?? d.items }));
  for (const [key, value] of Object.entries(tripStorage({ ...trip, plans }))) localStorage.setItem(key, value);
}

// Loaded after the trip is stored, because the trip is read when these modules load.
async function modules() {
  vi.resetModules();
  return {
    react: await import('react'),
    dom: await import('react-dom/client'),
    act: (await import('react-dom/test-utils')).act,
    ItineraryProvider: (await import('@/components/itinerary-provider')).ItineraryProvider,
    TripBookings: (await import('@/components/trip-bookings')).default,
    PrintItinerary: (await import('@/components/print-itinerary')).default,
    ...(await import('@/lib/itinerary-storage')),
    ...(await import('@/lib/tonights-stay')),
    ...(await import('@/hooks/use-itinerary')),
  };
}
let m: Awaited<ReturnType<typeof modules>>;
let root: Root | undefined;

async function show(screen: 'TripBookings' | 'PrintItinerary' = 'TripBookings') {
  root = m.dom.createRoot(document.body.appendChild(document.createElement('div')));
  await m.act(async () => root!.render(m.react.createElement(m.ItineraryProvider, null, m.react.createElement(m[screen]))));
}
const click = (name: string) => {
  const button = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  expect(button, name).toBeTruthy();
  return m.act(async () => button!.click());
};
const control = (label: string) =>
  [...document.querySelectorAll('label')].find((l) => l.textContent === label)?.control as HTMLInputElement | HTMLSelectElement | undefined;
const fill = (label: string, value: string) =>
  m.act(async () => {
    const el = control(label)!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
const formOpen = () => document.querySelector('[data-testid="booking-form"]') !== null;
const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? '';
const focusName = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent;
const stored = (date: string) => m.loadPlans().find((d) => d.date === date)!.items.filter((i) => i.deleted !== true);
/** Where the tonight's-stay card says you sleep, per night. */
const nights = (...days: string[]) =>
  days.map((d) => m.selectTonightsStay((date) => stored(date), HARBOUR_LOOP.plans.map((p) => p.date), d)?.title ?? null);
/** Changes storage the way a synced edit from another phone does. */
const fromElsewhere = (date: string, items: ItineraryItem[]) =>
  m.act(async () => {
    m.savePlans(m.loadPlans().map((d) => (d.date === date ? { ...d, items } : d)));
    window.dispatchEvent(new CustomEvent(m.ITINERARY_CHANGED_EVENT));
  });

afterEach(async () => {
  await m.act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('on a trip with dates', () => {
  beforeAll(async () => {
    seed(HARBOUR_LOOP);
    m = await modules();
  }, 30_000);
  beforeEach(() => {
    gate.on = false;
    seed(HARBOUR_LOOP, { [DAY]: [flight()] });
  });

  it('adds a flight with the offset of its departure zone and the real travel time', async () => {
    await show();
    await click('Add travel');
    expect(document.activeElement).toBe(control('Type'));
    // On the first day you leave from home; later, from where you slept.
    expect([control('Departure time zone')!.value, control('Arrival time zone')!.value]).toEqual(['America/New_York', 'America/New_York']);
    await fill('Day', '2027-03-16');
    await fill('Name *', '  Fly to Merrow Bay ');
    await fill('Departs', '21:00');
    await fill('Arrives', '12:45');
    await fill('Arrival day', '2');
    expect([control('Departure time zone')!.value, control('Arrival time zone')!.value]).toEqual(['America/New_York', 'America/New_York']);
    await fill('Arrival time zone', 'Pacific/Chatham');
    await fill('Company', 'Kestrel Air');
    await fill('Number', 'KA 12');
    await fill('Seats (comma separated)', '12A, 12B,');
    await click('Save');

    expect(formOpen()).toBe(false);
    expect(focusName()).toBe('Add travel');
    const item = stored('2027-03-16').at(-1);
    expect(item).toEqual(
      expect.objectContaining({
        title: 'Fly to Merrow Bay',
        category: 'transportation',
        time: '21:00',
        startMinutes: 1260,
        tzOffsetMin: -240,
        durationMinutes: 1320,
        duration: '22h',
        booking: {
          kind: 'flight',
          status: 'booked',
          provider: 'Kestrel Air',
          number: 'KA 12',
          from: { tz: 'America/New_York' },
          to: { tz: 'Pacific/Chatham' },
          arriveDay: 2,
          arriveMinutes: 765,
          seats: ['12A', '12B'],
        },
      }),
    );
    expect(item).not.toHaveProperty('endDate');
  });

  it('names what is missing or impossible, puts focus there and saves nothing', async () => {
    await show();
    await click('Add travel');
    await click('Save');
    expect(alertText()).toBe('Add a name to save.');
    expect(document.activeElement).toBe(control('Name *'));
    expect(control('Name *')!.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(control('Name *')!.getAttribute('aria-describedby')!)!.textContent).toBe(alertText());

    await fill('Name *', 'Fly back');
    expect(alertText()).toBe('');
    await fill('Departs', '10:00');
    await fill('Arrives', '09:00');
    await click('Save');
    expect(alertText()).toBe('Arrives before it leaves. Check the arrival day and the time zones.');
    expect(document.activeElement).toBe(control('Arrives'));
    expect(stored('2027-03-08')).toEqual([]);

    // The same clock times are fine across the date line.
    await fill('Departure time zone', 'Pacific/Chatham');
    await click('Save');
    expect(stored('2027-03-08')[0].durationMinutes).toBe(1065);
  });

  it('refuses an overlap', async () => {
    seed(HARBOUR_LOOP);
    await show();
    await click('Add travel');
    await fill('Name *', 'Ferry');
    await fill('Day', '2027-03-18');
    await fill('Departure time zone', '');
    await fill('Arrival time zone', '');
    await fill('Departs', '08:30');
    await fill('Arrives', '09:30');
    await click('Save');
    expect(alertText()).toBe('Overlaps “Lighthouse breakfast”, 8:00 AM–9:00 AM. Pick another time, or clear the arrival time.');
    await fill('Arrives', '');
    await click('Save');
    expect(stored('2027-03-18')).toHaveLength(2);
  });

  it('keeps every part of a booking it has no field for', async () => {
    await show();
    await click('Edit Fly out');
    expect((control('Type') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Travel');
    await fill('Booking reference', 'NEW123');
    await click('Save');
    expect(focusName()).toBe('Edit Fly out');
    expect(stored(DAY)[0].booking).toEqual({ ...FLIGHT, ref: 'NEW123' });
  });

  it('sends only what changed, so a newer booking from another phone stays', async () => {
    await show();
    await click('Edit Fly out');
    await fromElsewhere(DAY, [flight({ booking: { ...FLIGHT, ref: 'THEIRS' } })]);
    await fill('Note', 'Window seat');
    await click('Save');
    expect(stored(DAY)[0]).toMatchObject({ notes: 'Window seat', booking: { ref: 'THEIRS' } });
  });

  it('clears the travel time and the offset with the arrival and the departure zone', async () => {
    seed(HARBOUR_LOOP, { [DAY]: [flight({ tzOffsetMin: -240, duration: '22h', durationMinutes: 1320 })] });
    await show();
    await click('Edit Fly out');
    await fill('Arrives', '');
    await fill('Departure time zone', '');
    await click('Save');
    const [item] = stored(DAY);
    for (const key of ['tzOffsetMin', 'duration', 'durationMinutes']) expect(item).not.toHaveProperty(key);
    expect(item.booking!.from).toEqual({ name: 'Port Alder', code: 'PAL', gate: 'B2' });
  });

  it('keeps what was typed when storage refuses the save', async () => {
    await show();
    await click('Add stay');
    await fill('Name *', 'Gull House');
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await click('Save');
    setItem.mockRestore();
    expect(formOpen()).toBe(true);
    expect(control('Name *')!.value).toBe('Gull House');
    expect(stored('2027-03-08')).toEqual([]);
  });

  it('says so when the item is gone, and saves nothing', async () => {
    await show();
    await click('Edit Fly out');
    await fromElsewhere(DAY, []);
    await fill('Note', 'Window seat');
    await click('Save');
    expect(alertText()).toBe('This was removed on another device.');
    expect(stored(DAY)).toEqual([]);
    await click('Cancel');
    expect(focusName()).toBe('Add travel');
  });

  it('moves to another day under sync and returns focus to the moved row', async () => {
    gate.on = true;
    await show();
    await click('Edit Fly out');
    await fill('Day', '2027-03-14');
    await fill('Company', 'Tern Air');
    await click('Save');
    expect(stored(DAY)).toEqual([]);
    const [moved] = stored('2027-03-14');
    expect(moved.id).not.toBe('bk');
    expect(moved.booking).toEqual({ ...FLIGHT, provider: 'Tern Air' });
    expect(focusName()).toBe('Edit Fly out');
  });

  it('stores the last night of a stay, and none for a single night', async () => {
    await show();
    await click('Add stay');
    expect(document.activeElement).toBe(control('Name *'));
    await fill('Name *', 'Gull House');
    await fill('Check-in day', '2027-03-10');
    expect(control('Check-out day')!.value).toBe('2027-03-11');
    await fill('Address', '4 Quay Street');
    await click('Save');
    expect(focusName()).toBe('Add stay');
    expect(stored('2027-03-10')[0]).toMatchObject({ category: 'hotel', location: '4 Quay Street', booking: { kind: 'stay' } });
    expect(stored('2027-03-10')[0]).not.toHaveProperty('endDate');

    await click('Edit Gull House');
    await fill('Check-out day', '2027-03-12');
    await click('Save');
    expect(stored('2027-03-10')[0].endDate).toBe('2027-03-11');
    expect(stored('2027-03-10')[0]).not.toHaveProperty('durationMinutes');
    expect(document.body.textContent).toContain('Check-out Fri, Mar 12');
  });

  it('opens a plain hotel item as a stay and writes nothing until it is saved', async () => {
    seed(HARBOUR_LOOP, { [DAY]: [{ id: 'h', title: 'Tern Hotel', category: 'hotel' }] });
    const before = JSON.stringify(m.loadPlans());
    await show();
    await click('Edit Tern Hotel');
    expect(control('Check-in day')!.value).toBe(DAY);
    await click('Cancel');
    expect(JSON.stringify(m.loadPlans())).toBe(before);
    expect(focusName()).toBe('Edit Tern Hotel');
  });

  describe('a plain hotel item with a later check-out item', () => {
    const NIGHTS = ['2027-03-09', '2027-03-10', '2027-03-11', '2027-03-12'];
    const SLEEPS = ['Tern Hotel', 'Tern Hotel', 'Tern Hotel', null];
    beforeEach(() => {
      seed(HARBOUR_LOOP, {
        '2027-03-09': [{ id: 'h', title: 'Tern Hotel', category: 'hotel' }],
        '2027-03-12': [{ id: 'out', title: 'Check out of Tern Hotel', category: 'hotel' }],
      });
      expect(nights(...NIGHTS)).toEqual(SLEEPS);
    });

    it('stays a plain item through a note, address or time edit', async () => {
      await show();
      await click('Edit Tern Hotel');
      expect(control('Status')!.value).toBe('');
      expect(control('Check-out day')!.value).toBe('2027-03-12');
      await fill('Note', 'Late arrival');
      await fill('Address', '4 Quay Street');
      await fill('Check-in time', '15:00');
      await click('Save');
      expect(stored('2027-03-09')).toEqual([
        expect.objectContaining({ notes: 'Late arrival', location: '4 Quay Street', startMinutes: 900 }),
      ]);
      for (const key of ['booking', 'endDate']) expect(stored('2027-03-09')[0]).not.toHaveProperty(key);
      expect(nights(...NIGHTS)).toEqual(SLEEPS);
    });

    it('covers the same nights once it gets a reference', async () => {
      await show();
      await click('Edit Tern Hotel');
      await fill('Booking reference', 'TH-9');
      await click('Save');
      expect(stored('2027-03-09')[0]).toMatchObject({ endDate: '2027-03-11', booking: { kind: 'stay', ref: 'TH-9' } });
      expect(stored('2027-03-09')[0].booking).not.toHaveProperty('status');
      expect(nights(...NIGHTS)).toEqual(SLEEPS);
    });

    it('keeps no last night from before the day it is moved to', async () => {
      seed(HARBOUR_LOOP, {
        '2027-03-09': [{ id: 'h', title: 'Tern Hotel', category: 'hotel', endDate: '2027-03-11' }],
      });
      await show();
      await click('Edit Tern Hotel');
      await fill('Check-in day', '2027-03-12');
      await click('Save');
      expect(nights(...NIGHTS)).toEqual([null, null, null, 'Tern Hotel']);
    });

    it('is still checked out after the check-out item is edited', async () => {
      await show();
      await click('Edit Check out of Tern Hotel');
      await fill('Note', 'By 11');
      await click('Save');
      expect(stored('2027-03-12')[0]).toMatchObject({ notes: 'By 11' });
      expect(stored('2027-03-12')[0]).not.toHaveProperty('booking');
      expect(nights(...NIGHTS)).toEqual(SLEEPS);
    });
  });

  it.each([
    ['a stored same-day arrival', { ...FLIGHT, to: { tz: 'America/New_York' }, arriveDay: 0, arriveMinutes: 1400 }],
    ['a seat with a comma', { ...FLIGHT, seats: ['12A, aisle'] }],
  ])('a note edit does not send back a booking with %s', async (_what, booking) => {
    seed(HARBOUR_LOOP, { [DAY]: [flight({ booking })] });
    await show();
    await click('Edit Fly out');
    await fromElsewhere(DAY, [flight({ booking: { ...booking, ref: 'THEIRS' } })]);
    await fill('Note', 'Window seat');
    await click('Save');
    expect(stored(DAY)[0]).toMatchObject({ notes: 'Window seat', booking: { ref: 'THEIRS' } });
  });

  it('a reference edit keeps a seat with a comma whole', async () => {
    seed(HARBOUR_LOOP, { [DAY]: [flight({ booking: { ...FLIGHT, seats: ['12A, aisle'] } })] });
    await show();
    await click('Edit Fly out');
    await fill('Booking reference', 'NEW123');
    await click('Save');
    expect(stored(DAY)[0].booking).toEqual({ ...FLIGHT, ref: 'NEW123', seats: ['12A, aisle'] });
  });

  it('leaves an empty note and address alone, so a newer one from another phone stays', async () => {
    const stay: ItineraryItem = { id: 'h', title: 'Tern Hotel', category: 'hotel', notes: '', location: '', booking: { kind: 'stay' } };
    seed(HARBOUR_LOOP, { [DAY]: [stay] });
    await show();
    await click('Edit Tern Hotel');
    await fromElsewhere(DAY, [{ ...stay, notes: 'Theirs', location: '4 Quay Street' }]);
    await fill('Booking reference', 'TH-9');
    await click('Save');
    expect(stored(DAY)[0]).toMatchObject({ notes: 'Theirs', location: '4 Quay Street', booking: { ref: 'TH-9' } });
  });

  it('refuses an overlap that only a new departure zone causes', async () => {
    // 09:00 to 12:00 in Chatham is the evening before in Port Alder, so the walk is clear until the zone changes.
    const ferry = flight({
      title: 'Ferry',
      time: '09:00',
      startMinutes: 540,
      tzOffsetMin: 825,
      duration: '3h',
      durationMinutes: 180,
      booking: { kind: 'ferry', from: { tz: 'Pacific/Chatham' } },
    });
    const walk: ItineraryItem = { id: 'w', title: 'Harbour walk', category: 'sightseeing', time: '10:00', startMinutes: 600, duration: '1h', durationMinutes: 60 };
    seed(HARBOUR_LOOP, { [DAY]: [ferry, walk] });
    await show();
    await click('Edit Ferry');
    await fill('Departure time zone', 'America/New_York');
    await click('Save');
    expect(alertText()).toContain('Overlaps “Harbour walk”');
    expect(stored(DAY)[0].tzOffsetMin).toBe(825);
  });

  it('saves a note although the planner moved the departure past the arrival', async () => {
    seed(HARBOUR_LOOP, { [DAY]: [flight({ duration: '2h', durationMinutes: 120, booking: { kind: 'train', arriveMinutes: 600 } })] });
    await show();
    await click('Edit Fly out');
    await fill('Note', 'Window seat');
    await click('Save');
    expect(alertText()).toBe('');
    expect(stored(DAY)[0]).toMatchObject({ notes: 'Window seat', startMinutes: 1260, durationMinutes: 120 });
  });

  it.each([
    ['the move', 1],
    ['the change after the move', 2],
  ])('stays open when storage refuses %s, and a second save finishes it once', async (_what, refused) => {
    gate.on = true;
    await show();
    await click('Edit Fly out');
    await fill('Day', '2027-03-14');
    await fill('Company', 'Tern Air');
    const real = Storage.prototype.setItem;
    let writes = 0;
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.endsWith(':itinerary') && ++writes === refused) throw new DOMException('full', 'QuotaExceededError');
      real.call(this, key, value);
    });
    await click('Save');
    setItem.mockRestore();
    expect(writes).toBe(refused);
    expect(formOpen()).toBe(true);
    expect(control('Company')!.value).toBe('Tern Air');
    expect([stored(DAY).length, stored('2027-03-14').length]).toEqual(refused === 1 ? [1, 0] : [0, 1]);

    await click('Save');
    expect(formOpen()).toBe(false);
    expect(stored(DAY)).toEqual([]);
    expect(stored('2027-03-14').map((i) => i.booking)).toEqual([{ ...FLIGHT, provider: 'Tern Air' }]);
  });

  it('shows "To book" and the type once per row', async () => {
    seed(HARBOUR_LOOP, { [DAY]: [flight({ booking: { kind: 'train', status: 'to-book', provider: 'Coast Rail' } })] });
    await show();
    const row = document.querySelector('li')!.textContent!;
    expect(row.match(/To book/g)).toHaveLength(1);
    expect(row.match(/Train|Travel/g)).toEqual(['Train']);
  });

  it('prints bookings with the reference, and no block without one', async () => {
    await show('PrintItinerary');
    const block = document.querySelector('.print-block')!.textContent;
    for (const text of ['Mon, Mar 15', '9:00 PM', 'Fly out', 'Kestrel Air', 'Reference QX7PLM']) expect(block).toContain(text);
    await fromElsewhere(DAY, [flight({ booking: undefined })]);
    expect(document.querySelector('.print-block')).toBeNull();
  });
});

describe('on a trip without dates', () => {
  beforeAll(async () => {
    const { start: _s, end: _e, stops: _st, ...config } = HARBOUR_LOOP.meta.config!;
    seed({ ...HARBOUR_LOOP, meta: { ...HARBOUR_LOOP.meta, config }, plans: [] });
    gate.on = false;
    m = await modules();
  }, 30_000);

  it('asks for no day, and still adds travel and a stay', async () => {
    await show();
    await click('Add stay');
    expect(control('Check-in day')).toBeUndefined();
    expect(control('Check-out day')).toBeUndefined();
    await fill('Name *', 'Gull House');
    await click('Save');
    await click('Add travel');
    expect(control('Day')).toBeUndefined();
    expect(control('Arrival day')).toBeTruthy();
    expect([control('Departure time zone')!.value, control('Arrival time zone')!.value]).toEqual(['', '']);
    await fill('Name *', 'Night bus');
    await fill('Departs', '22:00');
    await fill('Arrives', '06:00');
    await fill('Arrival day', '1');
    await click('Save');
    const items = m.loadPlans().flatMap((d) => d.items);
    expect(items.map((i) => [i.title, i.durationMinutes, i.endDate])).toEqual([['Gull House', undefined, undefined], ['Night bus', 480, undefined]]);
    expect(document.body.textContent).not.toMatch(/2099|Check-out/);
  });
});
