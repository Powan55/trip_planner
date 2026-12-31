'use client';

// One JSON file with everything this account can read: its account docs, every trip it knows, and
// this browser's app storage. Photos stay out (device-local blobs; the trip backup carries them).
// A read that fails is listed under `errors` and the export carries on, so one refused trip never
// costs the rest of the file.

import {
  DEFAULT_TRIP_ID,
  STORAGE_KEYS,
  getDefaultTripShareId,
  getSyncCode,
  isSafeTripSegment,
} from '@/core/storage/gateway';
import { listKnownTrips } from '@/core/trips/registry';
import { isRemoteConfigured } from './firebase-config';
import type { RemoteHandle } from './firebase-remote';
import { downloadBlob } from './download-blob';
import { SHARED_TRIP_ID } from './shared-trip';

type Data = Record<string, unknown>;
type Handle = Pick<RemoteHandle, 'db' | 'fs'> & { auth: { currentUser: { uid: string; email: string | null } | null } };

export type AccountExport = {
  format: 'trip-planner-account-export';
  version: 1;
  exportedAt: string;
  account: { uid: string | null; email: string | null; accountId: string | null; link: Data | null };
  profile: Record<string, Data | null>;
  trips: Record<string, Record<string, unknown>>;
  local: Record<string, string>;
  errors: { path: string; code: string }[];
};

// Trip content the app writes (firestore.rules header). presence is a heartbeat, invites are owner-only.
const TRIP_DOCS = ['meta/info', 'budget/model', 'docs/checklist', 'places/list'];
const TRIP_COLLECTIONS = ['days', 'expenses'];

/** A rescue slot without its copy of the emergency card, or null when nothing else is in it. */
function rescueWithoutIce(raw: string): string | null {
  try {
    const kept = JSON.parse(raw);
    delete kept.ice;
    return Object.keys(kept).length > 0 ? JSON.stringify(kept) : null;
  } catch {
    return null;
  }
}

// Any key ending in `ice`, escaped or not, so a quarantined backup or older account export matches.
const HOLDS_ICE = /["_:]ice\\*"\s*:/;

function localAppStorage(): Record<string, string> {
  const out: Record<string, string> = {};
  const known = new Set<string>(Object.values(STORAGE_KEYS));
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      // The origin is shared with other sites on the same host, so only this app's keys.
      if (k === null || !(known.has(k) || k.startsWith('trip:'))) continue;
      // D-917: the emergency card only goes in a trip backup, and only when ticked there.
      if (k === STORAGE_KEYS.ice || k.endsWith(':ice')) continue;
      const raw = localStorage.getItem(k) ?? '';
      if (/corrupt$/i.test(k) && HOLDS_ICE.test(raw)) continue;
      const rescue = k === STORAGE_KEYS.localRescue || k.endsWith(':localRescue');
      const value = rescue ? rescueWithoutIce(raw) : raw;
      if (value !== null) out[k] = value;
    }
  } catch {
    /* storage disabled */
  }
  return out;
}

/** Trips with documents of their own. A list-only one is in the export already, through `tripList`. */
function tripIdsFrom(list: Data | null): string[] {
  const ids = new Set<string>();
  for (const t of listKnownTrips()) {
    if (!t.listOnly) ids.add(t.id === DEFAULT_TRIP_ID ? getDefaultTripShareId() : t.id);
  }
  const remote = list?.trips;
  if (Array.isArray(remote)) {
    for (const t of remote as (Data | null)[]) if (typeof t?.id === 'string' && t.listOnly !== true) ids.add(t.id);
  }
  return [...ids].filter((id) => id !== DEFAULT_TRIP_ID && isSafeTripSegment(id));
}

export async function buildAccountExport(h: Handle, now = new Date()): Promise<AccountExport> {
  const { db, fs } = h;
  const errors: AccountExport['errors'] = [];
  const read = async (...segs: string[]): Promise<Data | null> => {
    try {
      const snap = await fs.getDoc(fs.doc(db, segs[0], ...segs.slice(1)));
      return snap.exists() ? (snap.data() as Data) : null;
    } catch (err) {
      errors.push({ path: segs.join('/'), code: String((err as { code?: unknown }).code ?? 'unknown') });
      return null;
    }
  };
  const readAll = async (...segs: string[]): Promise<Record<string, Data> | null> => {
    try {
      const snap = await fs.getDocs(fs.collection(db, segs[0], ...segs.slice(1)));
      const out: Record<string, Data> = {};
      snap.forEach((d) => {
        out[d.id] = d.data() as Data;
      });
      return out;
    } catch (err) {
      errors.push({ path: segs.join('/'), code: String((err as { code?: unknown }).code ?? 'unknown') });
      return null;
    }
  };

  const user = h.auth.currentUser;
  const link = user && user.email ? await read('users', user.uid) : null;
  const linked = typeof link?.accountId === 'string' ? link.accountId : null;
  const code = linked ?? getSyncCode();
  const accountId = code && isSafeTripSegment(code) ? code : null;

  const profile: AccountExport['profile'] = {};
  if (accountId) {
    for (const id of ['identity', 'tripList', 'prefs']) profile[id] = await read('trips', accountId, 'profile', id);
  }
  // The shared trip only answers a password session, so an anonymous one would just log a refusal.
  const tripIds = tripIdsFrom(profile.tripList ?? null).filter((id) => user?.email || id !== SHARED_TRIP_ID);
  if (accountId) {
    await Promise.all(
      tripIds.map(async (id) => {
        const journal = await read('trips', accountId, 'profile', `journal_${id}`);
        if (journal) profile[`journal_${id}`] = journal;
      }),
    );
  }

  const trips: AccountExport['trips'] = {};
  await Promise.all(
    tripIds.map(async (id) => {
      const [trip, docs, cols] = await Promise.all([
        read('trips', id),
        Promise.all(TRIP_DOCS.map((path) => read('trips', id, ...path.split('/')))),
        Promise.all(TRIP_COLLECTIONS.map((col) => readAll('trips', id, col))),
      ]);
      const out: Record<string, unknown> = { trip };
      TRIP_DOCS.forEach((path, i) => (out[path] = docs[i]));
      TRIP_COLLECTIONS.forEach((col, i) => (out[col] = cols[i]));
      trips[id] = out;
    }),
  );

  return {
    format: 'trip-planner-account-export',
    version: 1,
    exportedAt: now.toISOString(),
    account: { uid: user?.uid ?? null, email: user?.email ?? null, accountId, link },
    profile,
    trips,
    local: localAppStorage(),
    errors,
  };
}

/** Build and download the export. Offline or unsynced, the file still carries this browser's data. */
export async function downloadAccountExport(): Promise<AccountExport> {
  let handle: Handle | null = null;
  if (isRemoteConfigured()) {
    const { getAuthHandle } = await import('./firebase-remote');
    handle = await getAuthHandle().catch(() => null);
  }
  const data: AccountExport = handle ? await buildAccountExport(handle) : {
    format: 'trip-planner-account-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    account: { uid: null, email: null, accountId: getSyncCode(), link: null },
    profile: {},
    trips: {},
    local: localAppStorage(),
    errors: isRemoteConfigured() ? [{ path: '(server)', code: 'unavailable' }] : [],
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `trip-planner-account-${data.exportedAt.slice(0, 10)}.json`);
  return data;
}
