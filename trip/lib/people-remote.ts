// Display names of a trip's members, `trips/{tripId}/people/{uid}` = `{ name }`. Each person writes
// only their own. Reached only through a dynamic import, like every other *-remote module.

'use client';

import { isSafeTripSegment } from '@/core/storage/gateway';
import { getTripId, isRemoteConfigured } from './firebase-config';
import { getRemote, type RemoteHandle } from './firebase-remote';
import { DEFAULT_TRAVELER_NAME, getActiveTraveler } from './token-auth';
import { getTripPeople, personName, setTripPeople } from './trip-people';
import { readMembers } from './trips-remote';

// The rules cap a roster at 200 people.
const PEOPLE_MAX = 200;

/** The name others should see, or '' while this device only has the login placeholder. */
function ownName(): string {
  const name = personName(getActiveTraveler()?.name);
  return name === DEFAULT_TRAVELER_NAME ? '' : name;
}

/** Store this person's name on a trip they are already a member of. Never rejects. */
export async function shareOwnName({ db, fs, uid }: RemoteHandle, tripId: string): Promise<void> {
  const name = ownName();
  if (!name) return;
  try {
    await fs.setDoc(fs.doc(db, 'trips', tripId, 'people', uid), { name });
  } catch (err) {
    console.warn('[people-remote] name write failed, retried on the next open:', err);
  }
}

let last: Promise<void> = Promise.resolve();

/**
 * Load the members' names for a trip and store this person's own if it is missing or changed.
 * Runs one at a time, and lists the names again only while someone on the roster has none.
 * Never rejects.
 */
export function syncTripPeople(tripId: string): Promise<void> {
  const wasOpen = getTripId() === tripId;
  return (last = last.then(() => sync(tripId, wasOpen)));
}

async function sync(tripId: string, wasOpen: boolean): Promise<void> {
  // Signed out or switched trips: show and write nothing more. Checked after every await (#1302).
  const gone = () => (wasOpen && getTripId() !== tripId) || !getActiveTraveler();
  try {
    if (!isRemoteConfigured() || !isSafeTripSegment(tripId) || gone()) return;
    const remote = await getRemote();
    if (gone()) return;
    const { db, fs, uid } = remote;
    // Both callers have just asked the server for the trip doc, so the cached copy is normally there
    // and current. A tab without the persistent cache keeps none and has to read it again.
    const ref = fs.doc(db, 'trips', tripId);
    const trip = await fs.getDocFromCache(ref).catch(() => fs.getDoc(ref));
    if (gone()) return;
    const ids = Object.keys(readMembers(trip.data()) ?? {});
    if (!ids.includes(uid)) return;

    let stored: ReadonlyMap<string, unknown> = getTripPeople(tripId).names;
    if (ids.some((id) => !stored.get(id))) {
      const snap = await fs.getDocs(fs.query(fs.collection(db, 'trips', tripId, 'people'), fs.limit(PEOPLE_MAX)));
      if (gone()) return;
      stored = new Map(snap.docs.map((d) => [d.id, d.data().name]));
    }
    const mine = ownName();
    // Keyed by the roster: a name doc can outlive its person's membership.
    setTripPeople({
      tripId,
      me: uid,
      names: new Map(ids.map((id) => [id, (id === uid && mine) || personName(stored.get(id))])),
    });
    // Not awaited: offline, this settles only once the connection is back.
    if (mine && stored.get(uid) !== mine) void shareOwnName(remote, tripId);
  } catch (err) {
    console.warn('[people-remote] member names unavailable:', err);
  }
}
