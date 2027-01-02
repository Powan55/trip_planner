// @vitest-environment jsdom
//
// #1303: each member's display name at trips/{tripId}/people/{uid}. Firestore is faked at the module
// boundary and every call is logged in order, because the writers swallow their own failures.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const gate = vi.hoisted(() => ({ on: true, tripId: 'trip-abc' }));
vi.mock('@/lib/firebase-config', () => ({
  isRemoteConfigured: () => gate.on,
  isTripRemoteConfigured: () => gate.on && gate.tripId !== '',
  getTripId: () => gate.tripId,
}));

const fake = vi.hoisted(() => ({
  log: [] as string[],
  trip: undefined as Record<string, unknown> | undefined,
  tripDenied: false,
  cacheMiss: false,
  people: {} as Record<string, unknown>,
  /** Runs while the names are being read. */
  duringList: () => {},
  commitError: undefined as string | undefined,
  setError: undefined as string | undefined,
}));
const err = (code: string) => Object.assign(new Error(code), { code });

vi.mock('@/lib/firebase-remote', () => {
  const at = (_db: unknown, ...segs: string[]) => ({ path: segs.join('/') });
  const tripSnap = (kind: string) => async () => {
    fake.log.push(kind);
    if (fake.tripDenied) throw err('permission-denied');
    return { exists: () => !!fake.trip, data: () => fake.trip };
  };
  const fs = {
    doc: at,
    collection: at,
    query: (ref: unknown) => ref,
    limit: () => ({}),
    serverTimestamp: () => 'ts',
    deleteField: () => 'delete-field',
    getDocFromServer: tripSnap('read trip'),
    getDocFromCache: async () => {
      if (fake.cacheMiss) throw err('unavailable');
      return tripSnap('cache trip')();
    },
    getDoc: tripSnap('get trip'),
    getDocs: async (ref: { path: string }) => {
      fake.log.push(`list ${ref.path}`);
      const docs = Object.entries(fake.people).map(([id, name]) => ({ id, data: () => ({ name }) }));
      await Promise.resolve();
      fake.duringList();
      return { docs };
    },
    setDoc: async (ref: { path: string }, data: unknown) => {
      fake.log.push(`set ${ref.path} ${JSON.stringify(data)}`);
      if (fake.setError) throw err(fake.setError);
    },
    updateDoc: async (ref: { path: string }, data: unknown) => {
      fake.log.push(`update ${ref.path} ${JSON.stringify(data)}`);
    },
    deleteDoc: async (ref: { path: string }) => {
      fake.log.push(`delete ${ref.path}`);
    },
    writeBatch: () => {
      const ops: string[] = [];
      return {
        update: (ref: { path: string }, data: unknown) => ops.push(`update ${ref.path} ${JSON.stringify(data)}`),
        delete: (ref: { path: string }) => ops.push(`delete ${ref.path}`),
        commit: async () => {
          fake.log.push(`batch [${ops.join(' + ')}]`);
          if (fake.commitError) throw err(fake.commitError);
        },
      };
    },
  };
  return {
    getRemote: async () => ({ db: {}, fs, uid: 'me' }),
    isPermissionDenied: (e: { code?: string } | null) => e?.code === 'permission-denied',
  };
});

import { syncTripPeople } from '@/lib/people-remote';
import { getTripPeople, personName, setTripPeople } from '@/lib/trip-people';
import { leaveTrip, removeTripMember, setTripMemberRole } from '@/lib/trips-remote';
import { redeemInvite } from '@/lib/invites-remote';
import { DEFAULT_TRAVELER_NAME, signIn } from '@/lib/token-auth';

const TRIP = 'trip-abc';
const TOKEN = '0f8b6c2e-1d3a-4b5c-8d7e-9f0a1b2c3d4e';
const writes = () => fake.log.filter((l) => l.startsWith('set'));
const lists = () => fake.log.filter((l) => l.startsWith('list'));
const names = () => Object.fromEntries(getTripPeople().names);

beforeEach(() => {
  window.localStorage.clear();
  Object.assign(gate, { on: true, tripId: TRIP });
  Object.assign(fake, {
    trip: { members: { me: 'owner', pal: 'member' } },
    tripDenied: false,
    cacheMiss: false,
    people: {},
    duringList: () => {},
    commitError: undefined,
    setError: undefined,
  });
  fake.log.length = 0;
  setTripPeople({ tripId: TRIP, me: '', names: new Map() });
  signIn('Alex');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('syncTripPeople: this person’s own name', () => {
  it('is written when missing, with exactly { name }', async () => {
    await syncTripPeople(TRIP);
    expect(writes()).toEqual([`set trips/${TRIP}/people/me {"name":"Alex"}`]);
  });

  it('is written when different, and not when the same', async () => {
    fake.people = { me: 'Old name' };
    await syncTripPeople(TRIP);
    expect(writes()).toHaveLength(1);

    fake.log.length = 0;
    setTripPeople({ tripId: TRIP, me: '', names: new Map() });
    fake.people = { me: 'Alex' };
    await syncTripPeople(TRIP);
    expect(lists()).toHaveLength(1);
    expect(writes()).toHaveLength(0);
  });

  it.each([[DEFAULT_TRAVELER_NAME], ['\u200b'], ['\u202e']])('never publishes %j', async (name) => {
    signIn(name);
    await syncTripPeople(TRIP);
    expect(lists()).toHaveLength(1);
    expect(writes()).toHaveLength(0);
  });

  it('a refused write still leaves the names loaded and does not reject', async () => {
    fake.setError = 'permission-denied';
    fake.people = { pal: 'Bo' };
    await expect(syncTripPeople(TRIP)).resolves.toBeUndefined();
    expect(names()).toEqual({ me: 'Alex', pal: 'Bo' });
  });
});

describe('syncTripPeople: the other members', () => {
  it('keeps only people on the roster, with an empty name for someone who has none', async () => {
    fake.trip = { members: { me: 'owner', pal: 'member', quiet: 'member' } };
    fake.people = { me: 'Alex', pal: 'Bo', gone: 'Left Long Ago' };
    await syncTripPeople(TRIP);
    expect(names()).toEqual({ me: 'Alex', pal: 'Bo', quiet: '' });
  });

  it('two callers on one page load cost one list; someone new costs one more, a removal none', async () => {
    fake.people = { me: 'Alex', pal: 'Bo' };
    await Promise.all([syncTripPeople(TRIP), syncTripPeople(TRIP)]);
    expect(lists()).toHaveLength(1);

    fake.trip = { members: { me: 'owner', pal: 'member', cy: 'member' } };
    fake.people = { ...fake.people, cy: 'Cy' };
    await syncTripPeople(TRIP);
    expect(lists()).toHaveLength(2);
    expect(names()).toEqual({ me: 'Alex', pal: 'Bo', cy: 'Cy' });

    fake.trip = { members: { me: 'owner', cy: 'member' } };
    await syncTripPeople(TRIP);
    expect(lists()).toHaveLength(2);
    expect(names()).toEqual({ me: 'Alex', cy: 'Cy' });
  });

  it('reads the trip itself when this tab has no cached copy', async () => {
    fake.cacheMiss = true;
    fake.people = { me: 'Alex', pal: 'Bo' };
    await syncTripPeople(TRIP);
    expect(fake.log).toEqual(['get trip', `list trips/${TRIP}/people`]);
    expect(names()).toEqual({ me: 'Alex', pal: 'Bo' });
  });

  it('asks again for someone whose name was not there the first time', async () => {
    await syncTripPeople(TRIP);
    expect(names()).toEqual({ me: 'Alex', pal: '' });
    fake.people = { me: 'Alex', pal: 'Bo' };
    await syncTripPeople(TRIP);
    expect(names()).toEqual({ me: 'Alex', pal: 'Bo' });
  });

  it('a trip switched during the read shows and writes nothing', async () => {
    fake.people = { pal: 'Bo' };
    fake.duringList = () => {
      gate.tripId = 'trip-other';
    };
    await syncTripPeople(TRIP);
    expect(lists()).toHaveLength(1);
    expect(writes()).toHaveLength(0);
    expect(names()).toEqual({});
    gate.tripId = TRIP;
    expect(names()).toEqual({});
  });

  it.each([
    ['a dormant build or the demo', () => void (gate.on = false)],
    ['the local-only sample', () => void (gate.tripId = '')],
  ])('%s touches nothing', async (_l, arrange) => {
    arrange();
    await syncTripPeople(gate.tripId);
    expect(fake.log).toEqual([]);
  });

  it.each([
    ['an open trip', { schemaVersion: 1 }],
    ['a roster this person is not on', { members: { pal: 'owner' } }],
  ])('%s reads and writes no names', async (_l, trip) => {
    fake.trip = trip;
    await syncTripPeople(TRIP);
    expect(fake.log).toEqual(['cache trip']);
  });
});

describe.each([['the sample', ''], ['another trip', 'trip-other']])('syncTripPeople while %s is open', (_l, open) => {
  it('loads the names of the trip that was asked for, and the open trip keeps its own', async () => {
    gate.tripId = open;
    setTripPeople({ tripId: 'trip-other', me: 'me', names: new Map([['me', 'Alex'], ['cy', 'Cy']]) });
    fake.people = { me: 'Alex', pal: 'Bo' };
    await syncTripPeople(TRIP);
    expect(Object.fromEntries(getTripPeople(TRIP).names)).toEqual({ me: 'Alex', pal: 'Bo' });
    expect(names()).toEqual(open ? { me: 'Alex', cy: 'Cy' } : {});
  });
});

describe('personName: names typed by other people', () => {
  it.each([
    ['control and direction characters', 'Al\u202eex\u0000', 'Al ex'],
    ['surrounding space', '  Bo \n', 'Bo'],
    ['a name over the bound', 'x'.repeat(500), 'x'.repeat(24)],
    ['only a space', ' ', ''],
    ['only invisible characters', '\u200b\u3164\u2066', ''],
    ['a number', 7, ''],
    ['nothing', undefined, ''],
  ])('%s', (_l, raw, out) => {
    expect(personName(raw)).toBe(out);
  });
});

describe('joining, leaving and removing', () => {
  it('a join commits first; the name follows as its own write', async () => {
    fake.trip = undefined;
    expect(await redeemInvite(TRIP, TOKEN)).toBe('joined');
    expect(fake.log[1]).toMatch(/^batch \[update .*invites.* \+ update trips\/trip-abc .*\]$/);
    expect(fake.log[1]).not.toContain('people');
    expect(fake.log[2]).toBe(`set trips/${TRIP}/people/me {"name":"Alex"}`);
  });

  it('a refused join writes no name', async () => {
    fake.trip = undefined;
    fake.commitError = 'permission-denied';
    expect(await redeemInvite(TRIP, TOKEN)).toBe('invalid');
    expect(writes()).toHaveLength(0);
  });

  it.each([
    ['removeTripMember', removeTripMember, 'pal'],
    ['leaveTrip', leaveTrip, 'me'],
  ])('%s drops the name in the same batch', async (_l, run, uid) => {
    expect(await run(TRIP, uid)).toBe('ok');
    expect(fake.log).toEqual([
      `batch [update trips/${TRIP} {"members.${uid}":"delete-field"} + delete trips/${TRIP}/people/${uid}]`,
    ]);
  });

  it('a role change leaves the name alone', async () => {
    expect(await setTripMemberRole(TRIP, 'pal', 'owner')).toBe('ok');
    expect(fake.log).toEqual([`update trips/${TRIP} {"members.pal":"owner"}`]);
  });

  it('a repeated leave that is refused because it already landed deletes the name alone', async () => {
    fake.commitError = 'permission-denied';
    fake.tripDenied = true;
    expect(await leaveTrip(TRIP, 'me')).toBe('ok');
    expect(fake.log.at(-1)).toBe(`delete trips/${TRIP}/people/me`);
  });

  it('the only owner is still refused, and keeps their name', async () => {
    fake.commitError = 'permission-denied';
    expect(await leaveTrip(TRIP, 'me')).toBe('denied');
    expect(fake.log.some((l) => l.startsWith('delete'))).toBe(false);
  });
});
