// @vitest-environment jsdom
// A finished trip that is only in the trip list: what is stored, and how two devices agree on it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getKnownTrip,
  importRemoteTrips,
  joinTrip,
  listKnownTrips,
  logTrip,
  mergeTripLists,
  removeKnownTrip,
  renameKnownTrip,
  sanitizeTripConfig,
  setTripNote,
  type TripConfigBlock,
  type TripMeta,
} from '@/core/trips/registry';
import { customTripConfig, tripPhase } from '@/core/trips/custom';
import { whenLabel } from '@/core/dates';
import { DEFAULT_TRIP_ID, STORAGE_KEYS, getActiveTripId, wasTripCreatedHere } from '@/core/storage/gateway';

const ID = '11111111-2222-4333-8444-555566667777';
const YEAR_ONLY: TripConfigBlock = {
  destinations: ['Lima', 'Cusco'],
  vibe: 'none',
  updatedAt: 0,
  stops: [{ city: 'Lima', countryCode: 'PE' }, { city: 'Cusco', countryCode: 'PE' }],
  when: '2014',
  days: 12,
};
const row = (over: Partial<TripMeta> = {}): TripMeta => ({ id: ID, name: 'Peru', joinedAt: 1, config: YEAR_ONLY, listOnly: true, ...over });
const store = (...rows: unknown[]) => localStorage.setItem(STORAGE_KEYS.knownTrips, JSON.stringify(rows));
const refuseWrites = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('QuotaExceededError');
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2027, 0, 1) });
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a config with only a year', () => {
  const kept = (over: object) => {
    const { when, days } = sanitizeTripConfig({ ...YEAR_ONLY, when: undefined, days: undefined, ...over })!;
    return [when, days];
  };

  it.each([
    [{ when: '2014' }, ['2014', undefined]],
    [{ when: '2014-07', days: 1 }, ['2014-07', 1]],
    [{ when: '2014', days: 730 }, ['2014', 730]],
    [{ when: '2014-13' }, [undefined, undefined]],
    [{ when: '14' }, [undefined, undefined]],
    [{ when: 2014, days: 5 }, [undefined, undefined]],
    [{ days: 5 }, [undefined, undefined]],
    [{ when: '2014', days: 0 }, ['2014', undefined]],
    [{ when: '2014', days: 731 }, ['2014', undefined]],
    [{ when: '2014', days: 1.5 }, ['2014', undefined]],
    [{ when: '2014', days: '5' }, ['2014', undefined]],
  ])('%j', (over, expected) => {
    expect(kept(over)).toEqual(expected);
  });

  it('loses the year and the length once it has real dates', () => {
    const dated = sanitizeTripConfig({
      ...YEAR_ONLY,
      start: '2014-07-01',
      end: '2014-07-12',
      stops: [{ date: '2014-07-01', city: 'Lima' }],
    })!;
    expect(dated).not.toHaveProperty('when');
    expect(dated).not.toHaveProperty('days');
  });

  it('is the same text when cleaned twice', () => {
    const once = sanitizeTripConfig(YEAR_ONLY)!;
    expect(once).toEqual(YEAR_ONLY);
    expect(JSON.stringify(sanitizeTripConfig(once))).toBe(JSON.stringify(once));
  });

  it('is over on any day, stored or opened, and opens on one day without dates', () => {
    const open = customTripConfig(row())!;
    for (const today of ['2014-01-01', '2027-01-01', '2100-01-01']) {
      expect(tripPhase(YEAR_ONLY, today)).toBe('past');
      expect(tripPhase(open, today)).toBe('past');
    }
    expect(open).toMatchObject({ undated: true, when: '2014' });
    expect(open.start).toBe(open.end);
  });

  it('reads as a year, or a month and a year', () => {
    expect([whenLabel('2014'), whenLabel('2023-11')]).toEqual(['2014', 'November 2023']);
  });
});

describe('adding a finished trip', () => {
  it('writes one row and leaves the open trip open', () => {
    const added = logTrip('  Peru ', { ...YEAR_ONLY, updatedAt: 9 }, 'Rain every day')!;
    expect(getKnownTrip(added.id)).toEqual(added);
    expect(added).toEqual({
      id: added.id,
      name: 'Peru',
      joinedAt: Date.now(),
      config: YEAR_ONLY,
      listOnly: true,
      note: { text: 'Rain every day', updatedAt: Date.now() },
    });
    expect(getActiveTripId()).toBe(DEFAULT_TRIP_ID);
    expect(Object.keys(localStorage)).toEqual([STORAGE_KEYS.knownTrips]);
  });

  it('stores no note when none was written', () => {
    expect(logTrip('Peru', YEAR_ONLY, ' ')).not.toHaveProperty('note');
  });

  it('is refused without a name or a place, or when the write is refused', () => {
    expect(logTrip(' ', YEAR_ONLY)).toBeUndefined();
    expect(logTrip('Peru', { ...YEAR_ONLY, destinations: [] })).toBeUndefined();
    refuseWrites();
    expect(logTrip('Peru', YEAR_ONLY)).toBeUndefined();
  });
});

describe('the note', () => {
  it('has a later stamp every time, and the same text is not a change', () => {
    store(row({ note: { text: 'Old', updatedAt: Date.now() + 60_000 } }));
    expect(setTripNote(ID, 'New')).toBe(true);
    expect(getKnownTrip(ID)!.note).toEqual({ text: 'New', updatedAt: Date.now() + 60_001 });
    expect(getKnownTrip(ID)).not.toHaveProperty('updatedAt');

    const before = localStorage.getItem(STORAGE_KEYS.knownTrips);
    expect(setTripNote(ID, 'New')).toBe(true);
    expect(localStorage.getItem(STORAGE_KEYS.knownTrips)).toBe(before);
  });

  it('is cut at 1000 characters', () => {
    store(row());
    setTripNote(ID, 'x'.repeat(1200));
    expect(getKnownTrip(ID)!.note!.text).toHaveLength(1000);
  });

  it('is refused for an unknown trip or a refused write', () => {
    store(row());
    expect(setTripNote('nowhere', 'New')).toBe(false);
    refuseWrites();
    expect(setTripNote(ID, 'New')).toBe(false);
  });
});

describe('a stored row', () => {
  it('keeps its note and mark through a rename and a list from another device', () => {
    const note = { text: 'Rain', updatedAt: 5 };
    store(row({ note }));
    renameKnownTrip(ID, 'Peru 2014');
    expect(getKnownTrip(ID)).toMatchObject({ name: 'Peru 2014', listOnly: true, note });
    importRemoteTrips([row({ note })]);
    expect(getKnownTrip(ID)).toMatchObject({ name: 'Peru 2014', listOnly: true, note });
    localStorage.clear();
    importRemoteTrips([row({ note })]);
    expect(getKnownTrip(ID)).toEqual(row({ note }));
  });

  it.each([
    ['a text for a note', { note: 'Rain' }],
    ['a note without a stamp', { note: { text: 'Rain' } }],
    ['a note without a text', { note: { updatedAt: 5 } }],
    ['an endless stamp', { note: { text: 'Rain', updatedAt: Infinity } }],
    ['a word for the mark', { listOnly: 'yes' }],
    ['a false mark', { listOnly: false }],
  ])('loses %s and stays', (_what, junk) => {
    const raw = { ...row({ listOnly: undefined }), ...junk } as TripMeta;
    const clean = { id: ID, name: 'Peru', joinedAt: 1, config: YEAR_ONLY };
    for (const opts of [{}, { keepUnknownKeys: true }]) {
      expect(mergeTripLists([], [raw], [], [], opts).merged).toEqual([clean]);
    }
  });
});

const OPTIONS = [{}, { keepUnknownKeys: true }];
/** One device's row merged with the other's, both ways round, as reading and as pushing a list. */
function everyMerge(a: TripMeta, b: TripMeta): TripMeta[] {
  return OPTIONS.flatMap((opts) => [
    mergeTripLists([a], [b], [], [], opts).merged[0],
    mergeTripLists([b], [a], [], [], opts).merged[0],
  ]);
}

describe('two devices', () => {
  const old = { text: 'Old', updatedAt: 5 };
  const next = { text: 'New', updatedAt: 6 };

  it.each([
    ['the note was added after the rename arrived', 'Peru 2014', 20],
    ['the rename had not arrived', 'Peru', 10],
    ['the trip had never been renamed', 'Peru', undefined],
  ])('a rename on one and a note on the other both survive: %s', (_kind, name, updatedAt) => {
    const renamed = row({ name: 'Peru 2014', updatedAt: 20, note: old });
    const noted = row({ name, updatedAt, note: next });
    for (const merged of everyMerge(renamed, noted)) {
      expect(merged).toMatchObject({ name: 'Peru 2014', note: next });
    }
  });

  it('a first note reaches a row that has none, and a removed one stays removed', () => {
    for (const merged of everyMerge(row({ updatedAt: 9 }), row({ note: next }))) expect(merged.note).toEqual(next);
    const removed = { text: '', updatedAt: 7 };
    for (const merged of everyMerge(row({ updatedAt: 9, note: next }), row({ note: removed }))) {
      expect(merged.note).toEqual(removed);
    }
  });

  it('a note does not bring back a deleted trip', () => {
    const noted = row({ note: { text: 'New', updatedAt: 100 } });
    expect(mergeTripLists([noted], [], [], [{ id: ID, removedAt: 50 }]).merged).toEqual([]);
    store(noted);
    removeKnownTrip(ID);
    importRemoteTrips([row({ note: { text: 'Later', updatedAt: Date.now() + 1 } })]);
    expect(getKnownTrip(ID)).toBeUndefined();
  });

  it('opened on one device is opened on both, whichever row is newer', () => {
    const { listOnly: _listOnly, ...opened } = row();
    for (const [a, b] of [[opened, row({ updatedAt: 9 })], [{ ...opened, updatedAt: 9 }, row()]]) {
      for (const merged of everyMerge(a, b)) expect(merged).not.toHaveProperty('listOnly');
    }
    for (const merged of everyMerge(row(), row({ updatedAt: 9 }))) expect(merged.listOnly).toBe(true);
  });

  it('the device that opened it sends its list back, and only until the account knows', () => {
    const { listOnly: _listOnly, ...opened } = row();
    store(opened);
    expect(importRemoteTrips([row()]).localHadExtras).toBe(true);
    expect(getKnownTrip(ID)).not.toHaveProperty('listOnly');
    expect(importRemoteTrips([opened]).localHadExtras).toBe(false);
    store(row());
    expect(importRemoteTrips([row()]).localHadExtras).toBe(false);
    expect(importRemoteTrips([opened]).localHadExtras).toBe(false);
    expect(getKnownTrip(ID)).not.toHaveProperty('listOnly');
  });
});

describe('opening it', () => {
  it('makes it an ordinary trip that this device created', () => {
    const other = row({ id: '22222222-2222-4333-8444-555566667777' });
    store(row({ note: { text: 'Rain', updatedAt: 5 } }), other);
    expect(joinTrip(ID)).toBe(true);
    expect(getActiveTripId()).toBe(ID);
    expect(wasTripCreatedHere(ID)).toBe(true);
    const { listOnly: _listOnly, ...opened } = row({ note: { text: 'Rain', updatedAt: 5 } });
    expect(listKnownTrips().slice(1)).toEqual([opened, other]);
  });

  it('leaves it as it was when the switch is refused', () => {
    store(row());
    refuseWrites();
    expect(joinTrip(ID)).toBe(false);
    expect(getKnownTrip(ID)!.listOnly).toBe(true);
    expect(wasTripCreatedHere(ID)).toBe(false);
  });

  it('does not claim a trip that was already open somewhere', () => {
    const { listOnly: _listOnly, ...opened } = row();
    store(opened);
    joinTrip(ID);
    expect(wasTripCreatedHere(ID)).toBe(false);
  });
});
