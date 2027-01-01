// @vitest-environment jsdom
//
// #10 — the opt-in member lock, against a FAKE Firestore + a fake anonymous session. Covers the
// four seams that share the `permission-denied` contract:
//
//   1. `createTripDoc` mints `members: { <uid>: 'owner' }` on the trip doc (the ONLY moment the
//      rules accept a members map being created).
//   2. `ensureMembership`'s four branches — absent doc, already enrolled, grandfathered
//      members-less trip (#477: NO write at all), and a refusal (⇒ `trip:access-pending`, never a
//      throw) — plus the FIELD-PATH shape of its write, which is what the rules' add-only diff
//      requires (a whole-document overwrite is refused for a non-owner).
//   3. `fetchTripMembers` keeps "no roster" and "could not find out" as DIFFERENT answers (#477),
//      because the settings surface hides a control on the first and must not on the second.
//   4. The presence heartbeat STOPS on a refusal instead of retrying every 60s forever.
//
// ⚠ Assertions count writes and reads, not only outcomes: every function here swallows failure to
// a console.warn, so "nothing bad happened" is indistinguishable from "the mock was bypassed"
// without a count (the account-identity suite's rigour).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const gate = vi.hoisted(() => ({ on: true, tripId: 'trip-abc' }));
vi.mock('@/lib/firebase-config', () => ({
  FIREBASE_CONFIG: { apiKey: 'k', projectId: 'p', appId: 'a' },
  isRemoteConfigured: () => gate.on,
  isTripRemoteConfigured: () => gate.on && gate.tripId !== '',
  getTripId: () => gate.tripId,
}));

const UID = 'device-uid-fake';

vi.mock('firebase/app', () => ({
  initializeApp: () => ({ name: 'fake' }),
  getApps: () => [],
  getApp: () => ({ name: 'fake' }),
}));
vi.mock('firebase/auth', () => ({
  getAuth: () => ({ currentUser: { email: 'fake@accounts.trip-planner.invalid', uid: 'device-uid-fake', getIdToken: async () => 'tok' } }),
  onAuthStateChanged: (_auth: unknown, next: (u: unknown) => void) => {
    queueMicrotask(() => next({ uid: 'device-uid-fake' }));
    return () => {};
  },
  signInAnonymously: async () => ({ user: { uid: 'device-uid-fake' } }),
}));

type DocData = Record<string, unknown>;
interface WriteEntry {
  op: 'set' | 'update' | 'delete';
  path: string;
  data: DocData;
}
const fake = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  /** Paths whose read AND write are refused by the (fake) rules. */
  denied: new Set<string>(),
  writes: [] as { op: 'set' | 'update' | 'delete'; path: string; data: Record<string, unknown> }[],
  serverReads: 0,
  serverReadPaths: [] as string[],
  /** `getDocFromServer` REJECTS offline rather than serving the cache — the state #477's third
   *  roster answer exists for. Not a `permission-denied`: no rule refused anything. */
  offline: false,
}));

/** The exact rejection Firestore raises when the rules refuse an operation. */
function permissionDenied(): Error {
  return Object.assign(new Error('Missing or insufficient permissions.'), {
    code: 'permission-denied',
  });
}

vi.mock('firebase/firestore', () => ({
  getFirestore: () => ({ __type: 'db' }),
  initializeFirestore: () => ({ __type: 'db' }),
  persistentLocalCache: () => ({}),
  doc: (_db: unknown, ...segs: string[]) => ({ __type: 'doc', path: segs.join('/') }),
  serverTimestamp: () => '<server-timestamp>',
  deleteField: () => '<delete-field>',
  setDoc: async (ref: { path: string }, data: DocData) => {
    if (fake.denied.has(ref.path)) throw permissionDenied();
    fake.writes.push({ op: 'set', path: ref.path, data });
    fake.docs.set(ref.path, data);
  },
  updateDoc: async (ref: { path: string }, data: DocData) => {
    if (fake.denied.has(ref.path)) throw permissionDenied();
    fake.writes.push({ op: 'update', path: ref.path, data });
  },
  deleteDoc: async (ref: { path: string }) => {
    if (fake.denied.has(ref.path)) throw permissionDenied();
    fake.writes.push({ op: 'delete', path: ref.path, data: {} });
  },
  getDoc: async (ref: { path: string }) => {
    fake.serverReads += 1;
    fake.serverReadPaths.push(ref.path);
    const data = fake.docs.get(ref.path);
    return { exists: () => data !== undefined, data: () => data };
  },
  getDocFromCache: async (ref: { path: string }) => {
    const data = fake.docs.get(ref.path);
    if (!data) throw Object.assign(new Error('not cached'), { code: 'unavailable' });
    return { exists: () => true, data: () => data };
  },
  getDocFromServer: async (ref: { path: string }) => {
    fake.serverReads += 1;
    fake.serverReadPaths.push(ref.path);
    if (fake.offline) throw Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' });
    if (fake.denied.has(ref.path)) throw permissionDenied();
    const data = fake.docs.get(ref.path);
    return { exists: () => data !== undefined, data: () => data };
  },
}));

import {
  createTripDoc,
  ensureMembership,
  ensureKnownTripMemberships,
  fetchTripMembers,
  fetchTripMeta,
  setTripMemberRole,
  cachedTripRole,
  TRIP_ACCESS_PENDING_EVENT,
} from '@/lib/trips-remote';
import { startPresence, stopPresence, HEARTBEAT_MS } from '@/lib/presence';
import { signIn } from '@/lib/token-auth';
import { deviceStore, markTripCreatedHere } from '@/core/storage/gateway';
import { upsertKnownTrip } from '@/core/trips/registry';
import { SHARED_TRIP_ID, SHARED_TRIP_USERNAMES } from '@/lib/shared-trip';

const TRIP = 'trip-abc';
const TRIP_PATH = `trips/${TRIP}`;

function writesTo(path: string): WriteEntry[] {
  return fake.writes.filter((w) => w.path === path);
}

beforeEach(() => {
  fake.docs.clear();
  fake.denied.clear();
  fake.writes.length = 0;
  fake.serverReads = 0;
  fake.serverReadPaths.length = 0;
  fake.offline = false;
  gate.on = true;
  gate.tripId = TRIP;
  window.localStorage.clear();
});

describe('createTripDoc — the members map is minted on the create (#10)', () => {
  it('writes the trip doc naming THIS device owner', async () => {
    await createTripDoc(TRIP);
    const writes = writesTo(TRIP_PATH);
    expect(writes).toHaveLength(1);
    expect(writes[0].op).toBe('set');
    expect(writes[0].data.members).toEqual({ [UID]: 'owner' });
    expect(writes[0].data.schemaVersion).toBe(1);
    expect(writes[0].data.seededFrom).toBe('create');
  });

  it('no-ops with NO firebase call when remote is unconfigured', async () => {
    gate.on = false;
    await createTripDoc(TRIP);
    expect(fake.writes).toHaveLength(0);
  });

  it('never rejects when the write is refused (the create degrades to local-only)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fake.denied.add(TRIP_PATH);
    await expect(createTripDoc(TRIP)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('ensureMembership — four branches, one read (#10)', () => {
  it('ABSENT trip doc ⇒ returns after the read, writes nothing', async () => {
    await ensureMembership(TRIP);
    expect(fake.serverReads).toBe(1); // the read ran — this is a measurement, not a bypassed mock
    expect(fake.writes).toHaveLength(0);
  });

  it('ALREADY ENROLLED ⇒ no write at all (the common case on every load after the first)', async () => {
    fake.docs.set(TRIP_PATH, { schemaVersion: 1, members: { [UID]: 'member', other: 'owner' } });
    await ensureMembership(TRIP);
    expect(fake.serverReads).toBe(1);
    expect(fake.writes).toHaveLength(0);
  });

  it('MEMBERS-LESS legacy trip ⇒ NO write: the reader does not become its owner (#477)', async () => {
    fake.docs.set(TRIP_PATH, { schemaVersion: 1, createdAt: 1, seededFrom: 'sample' });
    await ensureMembership(TRIP);
    expect(fake.serverReads).toBe(1); // the read ran — a measurement, not a bypassed mock
    expect(writesTo(TRIP_PATH)).toHaveLength(0);
  });

  it('MEMBERS-LESS trip created on THIS device ⇒ reclaims owner by field path (#501)', async () => {
    fake.docs.set(TRIP_PATH, { schemaVersion: 1, createdAt: 1, seededFrom: 'sample' });
    markTripCreatedHere(TRIP);
    await ensureMembership(TRIP);
    const writes = writesTo(TRIP_PATH);
    expect(writes).toHaveLength(1);
    expect(writes[0].op).toBe('update');
    expect(writes[0].data).toEqual({ [`members.${UID}`]: 'owner' });
  });

  it('members map present without this uid ⇒ enrols as member (belt to the rules braces)', async () => {
    // On a real server this branch is unreachable — the rules refuse the READ first (see the
    // refusal test below). It is pinned because the client must never assume itself an owner.
    fake.docs.set(TRIP_PATH, { schemaVersion: 1, members: { someone: 'owner' } });
    await ensureMembership(TRIP);
    const writes = writesTo(TRIP_PATH);
    expect(writes).toHaveLength(1);
    // FIELD PATH, not a whole-document overwrite: the rules refuse any non-owner edit that touches
    // a key other than `members`, so the write must name `members.<uid>` and nothing else.
    expect(writes[0].op).toBe('update');
    expect(writes[0].data).toEqual({ [`members.${UID}`]: 'member' });
  });

  it('REFUSED ⇒ dispatches trip:access-pending, writes nothing, never throws', async () => {
    fake.denied.add(TRIP_PATH);
    const seen: Event[] = [];
    const onPending = (e: Event) => seen.push(e);
    window.addEventListener(TRIP_ACCESS_PENDING_EVENT, onPending);

    await expect(ensureMembership(TRIP)).resolves.toBeUndefined();

    window.removeEventListener(TRIP_ACCESS_PENDING_EVENT, onPending);
    expect(seen).toHaveLength(1);
    expect(fake.writes).toHaveLength(0);
  });

  // #453 + #477: the rules read a roster naming no owner as OPEN, and `rosterIsWellFormed()`
  // refuses any update that leaves it owner-less — so 'member' would be denied here, and 'owner'
  // would hand the trip to whoever opened the forwarded link first. Neither: write nothing. The
  // trip stays open to every token holder, which is what these shapes already mean.
  it.each([
    ['NO members field', undefined],
    ['a non-map members field', 'not-a-map'],
    ['an EMPTY map', {}],
    ['an all-member map', { a: 'member', b: 'member' }],
    ['a map already listing this uid, but no owner', { [UID]: 'member', other: 'Owner' }],
  ])('%s reads as open ⇒ no write, no access-pending (#477)', async (_label, members) => {
    const seen: Event[] = [];
    const onPending = (e: Event) => seen.push(e);
    window.addEventListener(TRIP_ACCESS_PENDING_EVENT, onPending);

    fake.docs.set(TRIP_PATH, { schemaVersion: 1, ...(members === undefined ? {} : { members }) });
    await ensureMembership(TRIP);

    window.removeEventListener(TRIP_ACCESS_PENDING_EVENT, onPending);
    expect(fake.serverReads).toBe(1);
    expect(writesTo(TRIP_PATH)).toHaveLength(0);
    expect(seen).toHaveLength(0); // an open trip is readable and writable — nothing to ask for
  });

  it('a multi-segment pointer (A/B/C) is refused before any read or write (#476)', async () => {
    fake.docs.set('trips/A/B/C', { schemaVersion: 1, members: { someone: 'owner' } });
    fake.docs.set('trips/A/B/C/meta/info', { name: 'x' });
    await ensureMembership('A/B/C');
    expect(await fetchTripMeta('A/B/C')).toBeUndefined();
    expect(fake.serverReads).toBe(0);
    expect(fake.writes).toHaveLength(0);
  });

  it('no-ops with NO read when the trip is not remote (the local-only sample)', async () => {
    gate.tripId = '';
    await ensureMembership('');
    expect(fake.serverReads).toBe(0);
  });

  it('never enrols in the shared trip: no read, no write, no access-pending', async () => {
    const seen: Event[] = [];
    const onPending = (e: Event) => seen.push(e);
    window.addEventListener(TRIP_ACCESS_PENDING_EVENT, onPending);
    fake.denied.add(`trips/${SHARED_TRIP_ID}`);
    await ensureMembership(SHARED_TRIP_ID);
    window.removeEventListener(TRIP_ACCESS_PENDING_EVENT, onPending);
    expect(fake.serverReads).toBe(0);
    expect(fake.writes).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });
});

// #477 — the settings surface hides "Add device" on `'open'`, so "this trip has no roster" and "I
// could not find out" must not be the same answer. They were one `undefined` before, and an owner
// of a properly gated trip opening Settings offline was told their trip predates per-device access
// and lost the control. `getDocFromServer` REJECTS offline rather than serving the cache, so that
// is an ordinary path, not an exotic one.
describe('fetchTripMembers separates "no roster" from "could not find out" (#477)', () => {
  it('a FAILED read answers unknown — never open — and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fake.docs.set(TRIP_PATH, { schemaVersion: 1, members: { [UID]: 'owner' } });
    fake.offline = true;

    expect(await fetchTripMembers(TRIP)).toEqual({ state: 'unknown' });

    expect(fake.serverReads).toBe(1); // the read was attempted — not a bypassed mock
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a REFUSED read answers denied (a gated trip this person is not in)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fake.denied.add(TRIP_PATH);
    expect(await fetchTripMembers(TRIP)).toEqual({ state: 'denied' });
    warn.mockRestore();
  });

  it('a DORMANT build answers unknown with no read at all', async () => {
    gate.on = false;
    expect(await fetchTripMembers(TRIP)).toEqual({ state: 'unknown' });
    expect(fake.serverReads).toBe(0);
  });

  it('a successful read of a well-formed roster answers it verbatim', async () => {
    fake.docs.set(TRIP_PATH, { schemaVersion: 1, members: { [UID]: 'owner', pal: 'member' } });
    expect(await fetchTripMembers(TRIP)).toEqual({
      state: 'roster',
      members: { [UID]: 'owner', pal: 'member' },
    });
  });

  it('a successful read of NO trip doc answers absent (#501)', async () => {
    expect(await fetchTripMembers(TRIP)).toEqual({ state: 'absent' });
    expect(fake.serverReads).toBe(1);
  });

  it.each([
    ['no members key', { schemaVersion: 1 }],
    ['a non-map members field', { schemaVersion: 1, members: 'not-a-map' }],
    ['a roster naming no owner', { schemaVersion: 1, members: { a: 'member' } }],
  ])('a successful read of %s answers open', async (_label, doc) => {
    fake.docs.set(TRIP_PATH, doc);
    expect(await fetchTripMembers(TRIP)).toEqual({ state: 'open' });
    expect(fake.serverReads).toBe(1);
  });
});

// #1304: the view opens from any row on /trips/, also while the sample or another trip is open.
describe.each([['the sample', ''], ['another trip', 'trip-other']])('members while %s is open', (_label, open) => {
  beforeEach(() => {
    gate.tripId = open;
  });

  it('are read from the trip that was asked for', async () => {
    fake.docs.set(TRIP_PATH, { members: { [UID]: 'owner', pal: 'member' } });
    expect(await fetchTripMembers(TRIP)).toEqual({ state: 'roster', members: { [UID]: 'owner', pal: 'member' } });
    expect(fake.serverReadPaths).toEqual([TRIP_PATH]);
  });

  it('are written to the trip that was asked for', async () => {
    expect(await setTripMemberRole(TRIP, 'pal', 'owner')).toBe('ok');
    expect(fake.writes).toEqual([{ op: 'update', path: TRIP_PATH, data: { 'members.pal': 'owner' } }]);
  });

  it('give this person’s role from the device alone', async () => {
    expect(await cachedTripRole(TRIP)).toBeUndefined();
    fake.docs.set(TRIP_PATH, { members: { [UID]: 'member', pal: 'owner' } });
    expect(await cachedTripRole(TRIP)).toBe('member');
    expect(fake.serverReads).toBe(0);
  });
});

describe('Google identity adoption repairs every known remote trip (#450)', () => {
  it('enrols all known custom trips even while the local-only sample is active', async () => {
    gate.tripId = ''; // the active pack is the local-only sample
    upsertKnownTrip('trip-one', 'One');
    upsertKnownTrip('trip-two', 'Two');

    await ensureKnownTripMemberships();

    expect(fake.serverReadPaths.sort()).toEqual(['trips/trip-one', 'trips/trip-two']);
  });

  it('skips a kept legacy-name row: that path is an account, not a trip (#775)', async () => {
    gate.tripId = '';
    upsertKnownTrip(SHARED_TRIP_USERNAMES[2], 'Old');
    upsertKnownTrip('trip-one', 'One');

    await ensureKnownTripMemberships();

    expect(fake.serverReadPaths).toEqual(['trips/trip-one']);
  });

  it('does no reads when Firebase is dormant', async () => {
    upsertKnownTrip('trip-one', 'One');
    gate.on = false;
    await ensureKnownTripMemberships();
    expect(fake.serverReads).toBe(0);
  });
});

describe('the access-pending event name is pinned to the provider literal (#10)', () => {
  it("is exactly 'trip:access-pending'", () => {
    // components/itinerary-provider.tsx listens by literal (importing this module would pull
    // firebase onto the provider's static chunk). This assertion is the anti-drift mechanism.
    expect(TRIP_ACCESS_PENDING_EVENT).toBe('trip:access-pending');
  });
});

describe('presence heartbeat STOPS on a refusal instead of retrying forever (#10)', () => {
  afterEach(() => {
    stopPresence();
    vi.useRealTimers();
  });

  it('one denied beat tears the loop down and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    signIn(SHARED_TRIP_USERNAMES[0]);
    const presencePath = `trips/${TRIP}/presence/${deviceStore.getId()}`;
    fake.denied.add(presencePath);
    vi.useFakeTimers();

    startPresence();
    await vi.advanceTimersByTimeAsync(0); // the immediate first beat resolves (and is refused)

    // Three full cadences later: the interval is gone, so nothing was attempted again.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(fake.writes.filter((w) => w.path === presencePath)).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('not a member');
    warn.mockRestore();
  });

  it('an allowed beat keeps the loop running (the stop is specific to a refusal)', async () => {
    signIn(SHARED_TRIP_USERNAMES[0]);
    const presencePath = `trips/${TRIP}/presence/${deviceStore.getId()}`;
    vi.useFakeTimers();

    startPresence();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.writes.filter((w) => w.path === presencePath)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(fake.writes.filter((w) => w.path === presencePath).length).toBeGreaterThan(1);
  });
});
