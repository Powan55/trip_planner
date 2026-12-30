// @vitest-environment jsdom
//
// Full-trip backup/restore unit suite (D-227). Exercises `lib/trip-backup.ts` against
// the REAL Vault-backed localStorage (`loadPlans`/`savePlans` + the real gateway domain keys) and an
// in-memory `BlobStorePort` fake for photo bytes (jsdom has no IndexedDB; D-088 forbids a fake-idb dep).
//
// The 7 required cases:
//   1. Round-trip / P2 — seed every in-scope domain + photos → export → WIPE localStorage + use a fresh
//      empty blob store → import → every domain byte-equal, itinerary restored, every photo's BYTES back.
//   2. Custom-trip round-trip — data lands under `trip:custom-x:*` keys.
//   3. Never-destroy, total garbage — a non-JSON file rejects and destroys nothing.
//   4. Never-destroy, partial — one malformed domain (`journal:42`) is dropped, the rest restore.
//   5. Back-compat — an older itinerary-only Vault export imports the itinerary, others untouched.
//   6. Photo quota on import — a blob that fails to store becomes a placeholder; ok:true, photosSkipped>0.
//   7. Compression self-check — a 20-photo round-trip through the REAL compress/decompress pipeline.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The sync gate, OFF by default so every pre-existing case in this file behaves exactly as before
// (dormant ⇒ the outbox never writes its slot). The restore-survives-the-first-snapshot case below
// flips it on. Same controllable-gate idiom as `core-sync-outbox.test.ts`.
const gate = vi.hoisted(() => ({
  remoteOn: false,
  traveler: null as { name: string } | null,
  tripId: 'nepal-japan-2026',
}));
vi.mock('@/lib/firebase-config', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/firebase-config')>();
  return {
    ...orig,
    isRemoteConfigured: () => gate.remoteOn,
    isTripRemoteConfigured: () => gate.remoteOn && gate.tripId !== '',
    getTripId: () => gate.tripId,
  };
});
vi.mock('@/lib/token-auth', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/token-auth')>();
  return { ...orig, getActiveTraveler: () => gate.traveler };
});
// The four per-domain remote writers, reached by a dynamic import inside each `pushChunk`. Rejecting
// keeps the chunk dirty deterministically — the offline case, and the state under test.
const pushJournalEntryMock = vi.fn(() => Promise.resolve());
vi.mock('@/lib/journal-remote', () => ({ pushJournalEntry: pushJournalEntryMock }));
vi.mock('@/lib/expenses-remote', () => ({ pushExpenseChunk: () => Promise.reject(new Error('offline')) }));
vi.mock('@/lib/budget-remote', () => ({ pushBudgetChunk: () => Promise.reject(new Error('offline')) }));
vi.mock('@/lib/docs-remote', () => ({ pushDocsChunk: () => Promise.reject(new Error('offline')) }));
vi.mock('@/lib/places-remote', () => ({ pushPlacesChunk: () => Promise.reject(new Error('offline')) }));

import { exportTripBackup, importTripBackup, BACKUP_VERSION } from '@/lib/trip-backup';
import { outboxDirty } from '@/core/sync/outbox';
import { supportsCompression, decompressBlobOrText, compressToBlob } from '@/core/vault/compression';
import { makeInMemoryBlobStore, type BlobStorePort } from '@/core/photos/blob-store';
import {
  journalStore,
  expensesStore,
  budgetStore,
  docsStore,
  packingStore,
  favoritesStore,
  dayAnchorStore,
  shareInboxStore,
  setActiveTripId,
  markDefaultTripAdopted,
  wipeAllTripData,
  STORAGE_KEYS,
} from '@/core/storage/gateway';
import { myPlacesStore } from '@/core/storage/my-places-store';
import { getKnownTrip, renameKnownTrip, setTripConfig, upsertKnownTrip, type TripConfigBlock } from '@/core/trips/registry';
import { addVisit, confirmVisit, markVisitCheck } from '@/core/places/visited';
import { loadMyPlaces, saveMyPlaces } from '@/core/places/storage';
import { savePlans, loadPlans } from '@/lib/itinerary-storage';
import { exportItinerary } from '@/core/vault/export-import';
import { savePhotos, loadPhotos } from '@/core/photos/storage';
import { sanitizeEntries } from '@/core/journal/model';
import { sanitizeExpenses } from '@/core/budget/expenses';
import { normalizeModel } from '@/core/budget/model';
import { sanitizeItems as sanitizeDocs } from '@/core/docs/model';
import { sanitizeItems as sanitizePacking } from '@/core/packing/model';
import { sanitizeItems as sanitizeShare } from '@/core/share/model';
import { placePins, placeSourceId, sanitizePlaces, type MyPlace } from '@/core/places/model';
import { resolvePlacement } from '@/lib/itinerary-map';
import type { PhotoMeta } from '@/core/photos/model';
import type { DayPlan } from '@/lib/trip-data';

// ── Seed fixtures (each pre-run through its domain sanitizer, so a round-trip is byte-idempotent) ──
const SEED_PLANS: DayPlan[] = [
  {
    date: '2026-12-10',
    city: 'Kathmandu',
    country: 'nepal',
    items: [{ id: 'it1', title: 'Boudhanath at dusk', category: 'photography' }],
  },
];
const SEED_JOURNAL = sanitizeEntries([
  { date: '2026-12-10', text: 'Momo feast in Thamel', createdAt: '', updatedAt: '' },
]);
const SEED_EXPENSES = sanitizeExpenses([
  { id: 'e1', leg: 'nepal', category: 'food', amount: 1200, createdAt: '' },
]);
const SEED_BUDGET = normalizeModel({ homeCurrency: 'USD', legBudgets: { nepal: 1000 } });
const SEED_DOCS = sanitizeDocs([{ id: 'passport', section: 'critical', label: 'Passport', checked: true }], []);
const SEED_PACKING = sanitizePacking([{ id: 'p1', label: 'Down jacket', category: 'japan', checked: false }], []);
const SEED_FAVORITES = ['naBoudha', 'jaFushimi'];
const SEED_ANCHORS = { '2026-12-10': 'marker-boudha' };
const SEED_SHARE = sanitizeShare([
  { id: 's1', receivedAt: '2026-07-01T00:00:00.000Z', title: 'A ryokan to book', url: 'https://example.com' },
]);
const SEED_PLACES: MyPlace[] = sanitizePlaces([
  { id: 'pl1', name: 'Pokhara Lakeside cafe', legId: 'nepal', addedAt: '2026-07-01T00:00:00.000Z' },
]);

function photoMeta(id: string, date = '2026-12-10'): PhotoMeta {
  return {
    id,
    owner: { kind: 'journal', date },
    altText: `Photo ${id}`,
    w: 120,
    h: 90,
    bytes: 16,
    createdAt: '2026-07-01T00:00:00.000Z',
  };
}

/** A deterministic JPEG-typed blob whose bytes are all `fill` — distinct fills prove per-photo fidelity. */
function blobOf(fill: number, len = 16): Blob {
  return new Blob([new Uint8Array(len).fill(fill)], { type: 'image/jpeg' });
}

async function bytesOf(blob: Blob | null): Promise<number[]> {
  if (!blob) return [];
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}

/** Seed every in-scope domain (default trip) + N photos into the given blob store. */
async function seedAll(store: BlobStorePort, photoCount = 2): Promise<Map<string, number[]>> {
  savePlans(SEED_PLANS);
  journalStore.set(SEED_JOURNAL);
  expensesStore.set(SEED_EXPENSES);
  budgetStore.set(SEED_BUDGET);
  docsStore.set(SEED_DOCS);
  packingStore.set(SEED_PACKING);
  favoritesStore.set(SEED_FAVORITES);
  dayAnchorStore.set(SEED_ANCHORS);
  shareInboxStore.set(SEED_SHARE);
  myPlacesStore.set(SEED_PLACES);

  const metas: PhotoMeta[] = [];
  const blobBytes = new Map<string, number[]>();
  for (let i = 0; i < photoCount; i++) {
    const id = `ph-seed-${i}`;
    const fill = (i * 7 + 1) & 0xff;
    await store.putWithId(id, blobOf(fill));
    metas.push(photoMeta(id));
    blobBytes.set(id, Array.from(new Uint8Array(16).fill(fill)));
  }
  savePhotos(metas);
  return blobBytes;
}

/** The raw on-disk strings for every generic domain + photos (default-trip literal keys). */
function domainSnapshot(): Record<string, string | null> {
  const keys = [
    'journal', 'expenses', 'budget', 'docsChecklist', 'packing',
    'favorites', 'dayAnchors', 'shareInbox', 'photos', 'myPlaces',
  ] as const;
  const out: Record<string, string | null> = {};
  for (const k of keys) out[k] = localStorage.getItem(STORAGE_KEYS[k]);
  return out;
}

beforeEach(() => {
  localStorage.clear();
  setActiveTripId(''); // clear the active-trip pointer → default pack
  localStorage.clear();
  pushJournalEntryMock.mockClear();
});

afterEach(() => {
  gate.remoteOn = false;
  gate.traveler = null;
  gate.tripId = 'nepal-japan-2026';
});

describe('case 1: whole-trip round-trip survives a device wipe (the P2 guarantee)', () => {
  it('export → clear localStorage + fresh blob store → import → every domain, itinerary AND photo bytes are back', async () => {
    const seedStore = makeInMemoryBlobStore();
    const blobBytes = await seedAll(seedStore);

    const before = domainSnapshot();
    const beforePlans = loadPlans();
    expect(beforePlans).toEqual(SEED_PLANS);

    const file = await exportTripBackup(seedStore);

    // ── DEVICE WIPE ── everything gone: localStorage cleared, a brand-new empty blob store.
    localStorage.clear();
    const importStore = makeInMemoryBlobStore();
    expect(domainSnapshot().journal).toBeNull();
    expect(await importStore.get('ph-seed-0')).toBeNull();

    const res = await importTripBackup(file, importStore);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Every generic domain came back byte-for-byte.
    expect(domainSnapshot()).toEqual(before);
    // Itinerary restored (payload identity; the envelope's updatedAt is re-stamped and not compared).
    expect(loadPlans()).toEqual(SEED_PLANS);
    // Each photo's BYTES survived the wipe.
    for (const [id, bytes] of blobBytes) {
      expect(await bytesOf(await importStore.get(id))).toEqual(bytes);
    }
    expect(res.restored).toEqual(expect.arrayContaining(['journal', 'photos', 'itinerary']));
    expect(res.photosSkipped).toBe(0);
  });
});

describe('case 2: custom-trip round-trip lands under trip:{id}:* keys', () => {
  it('restores into whichever trip is active at import time', async () => {
    setActiveTripId('custom-x');
    const seedStore = makeInMemoryBlobStore();
    await seedAll(seedStore);
    const before = localStorage.getItem('trip:custom-x:journal');
    expect(before).not.toBeNull();

    const file = await exportTripBackup(seedStore);

    localStorage.clear();
    setActiveTripId('custom-x'); // the device is still on custom-x after the wipe
    const importStore = makeInMemoryBlobStore();
    const res = await importTripBackup(file, importStore);

    expect(res.ok).toBe(true);
    expect(localStorage.getItem('trip:custom-x:journal')).toBe(before);
    expect(localStorage.getItem(STORAGE_KEYS.journal)).toBeNull(); // NOT the default-pack key
  });
});

describe('a saved place linked from the plan', () => {
  it('comes back with its unknown fields, and the plan item still resolves to it', async () => {
    const row = { ...SEED_PLACES[0], lat: 28.21, lng: 83.96, futureField: { a: 1 } };
    const item = { id: 'it1', title: 'Coffee', category: 'food' as const, sourceId: placeSourceId(row.id) };
    saveMyPlaces([row]);
    savePlans([{ ...SEED_PLANS[0], items: [item] }]);
    const file = await exportTripBackup(makeInMemoryBlobStore());

    localStorage.clear();
    expect((await importTripBackup(file, makeInMemoryBlobStore())).ok).toBe(true);

    expect(loadMyPlaces()).toEqual([row]);
    const [day] = loadPlans();
    expect(resolvePlacement(day.items[0], day, placePins(loadMyPlaces()))).toMatchObject({ via: 'place', lat: 28.21, lng: 83.96 });
  });
});

describe('case 3: never-destroy, total garbage', () => {
  it('a non-JSON file rejects and destroys nothing', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const before = domainSnapshot();

    const garbage = new Blob(['{ this is not valid json at all'], { type: 'application/json' });
    const res = await importTripBackup(garbage, store);

    expect(res.ok).toBe(false);
    expect(domainSnapshot()).toEqual(before); // every seeded domain intact
    expect(loadPlans()).toEqual(SEED_PLANS);
  });
});

describe('case 4: never-destroy, one malformed domain', () => {
  it('drops the malformed domain (journal:42) and restores the rest', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const beforeJournal = localStorage.getItem(STORAGE_KEYS.journal);

    // A well-formed backup envelope whose `journal` is garbage but whose `expenses` is a NEW valid list.
    const newExpenses = sanitizeExpenses([{ id: 'e2', leg: 'japan', category: 'transport', amount: 500, createdAt: '' }]);
    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: { journal: 42, expenses: newExpenses },
      photos: { meta: [], blobs: {} },
    };
    const file = new Blob([JSON.stringify(env)], { type: 'application/json' });
    const res = await importTripBackup(file, store);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toContain('expenses');
    expect(res.restored).not.toContain('journal');
    expect(res.dropped).toEqual(['journal']); // #751: named, not silently skipped
    // Journal was left byte-untouched (dropped, not wiped to []).
    expect(localStorage.getItem(STORAGE_KEYS.journal)).toBe(beforeJournal);
    // Expenses replaced with the imported list.
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.expenses)!)).toEqual(newExpenses);
  });
});

describe('itinerary commit uses the injected dual path (restorePlans under sync)', () => {
  it('routes the itinerary commit through the supplied function (not savePlans) for a full backup', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const file = await exportTripBackup(store);

    localStorage.clear();
    const restoreSpy = vi.fn(); // stands in for the store's restorePlans (the sync path)
    const res = await importTripBackup(file, makeInMemoryBlobStore(), restoreSpy);

    expect(res.ok).toBe(true);
    expect(restoreSpy).toHaveBeenCalledTimes(1);
    expect(restoreSpy).toHaveBeenCalledWith(SEED_PLANS);
    // The commit was delegated — savePlans was NOT called, so the Vault key stays empty.
    expect(localStorage.getItem(STORAGE_KEYS.itinerary)).toBeNull();
  });

  it('also routes a legacy itinerary-only import through the injected commit (sync-safe back-compat)', async () => {
    savePlans(SEED_PLANS);
    const legacyText = exportItinerary();
    localStorage.clear();
    const restoreSpy = vi.fn();
    const file = new Blob([legacyText], { type: 'application/json' });

    const res = await importTripBackup(file, makeInMemoryBlobStore(), restoreSpy);
    expect(res.ok).toBe(true);
    expect(restoreSpy).toHaveBeenCalledWith(SEED_PLANS);
  });
});

describe('case 5: back-compat with an older itinerary-only export', () => {
  it('imports the itinerary via the legacy path and leaves other domains untouched', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const beforeJournal = localStorage.getItem(STORAGE_KEYS.journal);

    // Build a genuine legacy itinerary-only Vault envelope (NOT a full-trip backup).
    const legacyPlans: DayPlan[] = [
      { date: '2026-12-19', city: 'Tokyo', country: 'japan', items: [{ id: 'jp1', title: 'Ramen crawl', category: 'food' }] },
    ];
    savePlans(legacyPlans);
    const legacyText = exportItinerary();
    savePlans(SEED_PLANS); // change the live itinerary so a no-op could not masquerade as success

    const file = new Blob([legacyText], { type: 'application/json' });
    const res = await importTripBackup(file, store);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toEqual(['itinerary']);
    expect(loadPlans()).toEqual(legacyPlans);
    expect(localStorage.getItem(STORAGE_KEYS.journal)).toBe(beforeJournal); // untouched
  });
});

describe('case 6: photo quota on import → placeholders, ok:true', () => {
  it('a blob that fails to store leaves its meta as a placeholder and increments photosSkipped', async () => {
    const seedStore = makeInMemoryBlobStore();
    await seedAll(seedStore, 2); // ph-seed-0, ph-seed-1
    const file = await exportTripBackup(seedStore);

    localStorage.clear();
    // An import store whose putWithId fails for exactly one id.
    const importStore = makeInMemoryBlobStore();
    const realPut = importStore.putWithId.bind(importStore);
    importStore.putWithId = async (id, blob) =>
      id === 'ph-seed-1' ? { ok: false, reason: 'quota' } : realPut(id, blob);

    const res = await importTripBackup(file, importStore);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.photosSkipped).toBe(1);
    // Both metas persisted (ph-seed-1 is a placeholder — meta kept, blob absent).
    const metas = JSON.parse(localStorage.getItem(STORAGE_KEYS.photos)!) as PhotoMeta[];
    expect(metas.map((m) => m.id).sort()).toEqual(['ph-seed-0', 'ph-seed-1']);
    expect(await importStore.get('ph-seed-0')).not.toBeNull();
    expect(await importStore.get('ph-seed-1')).toBeNull(); // never stored → placeholder
  });
});

describe('#344 — restoring a photo-meta subset deletes the dropped blobs (no orphan leak)', () => {
  it('deletes blobs for live meta ids absent from the restored set, keeps the rest', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store, 2); // ph-seed-0, ph-seed-1 both live on this device

    // A full backup whose photo meta is a STRICT SUBSET of the live index (only ph-seed-0) — the
    // meta rollback (savePhotos) is correct/intended (tombstone-replace), but the dropped id's
    // blob must not be left behind in the shared IndexedDB store.
    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: {},
      photos: { meta: [photoMeta('ph-seed-0')], blobs: {} },
    };
    const file = new Blob([JSON.stringify(env)], { type: 'application/json' });

    // Same store on both sides — mirrors production, where meta (localStorage) and blobs
    // (IndexedDB) share one device; restore must clean up the app-scoped blob store, not a fresh one.
    const res = await importTripBackup(file, store);

    expect(res.ok).toBe(true);
    expect(await store.get('ph-seed-1')).toBeNull(); // dropped id's blob is gone, not orphaned
    expect(await store.get('ph-seed-0')).not.toBeNull(); // kept id's blob survives (not a wholesale clear)
    const metas = JSON.parse(localStorage.getItem(STORAGE_KEYS.photos)!) as PhotoMeta[];
    expect(metas.map((m) => m.id)).toEqual(['ph-seed-0']);
  });
});

describe('never-destroy applies to photos too: a malformed photos.meta is dropped, not committed', () => {
  it('leaves the live photo index AND its blobs intact when meta is not an array, and refuses (nothing else in the backup)', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store, 2); // ph-seed-0, ph-seed-1 live on this device

    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: {},
      photos: { meta: 'x', blobs: {} }, // key present, value garbage
    };
    const file = new Blob([JSON.stringify(env)], { type: 'application/json' });

    const res = await importTripBackup(file, store);

    // Nothing else in this envelope validated either, so the pre-write refusal fires — see the
    // "all-empty backup is refused pre-write" describe block below.
    expect(res.ok).toBe(false);
    // Index untouched — NOT rewritten to [].
    const metas = JSON.parse(localStorage.getItem(STORAGE_KEYS.photos)!) as PhotoMeta[];
    expect(metas.map((m) => m.id).sort()).toEqual(['ph-seed-0', 'ph-seed-1']);
    // Blobs untouched — IndexedDB is the one store with no remote copy to recover from.
    expect(await store.get('ph-seed-0')).not.toBeNull();
    expect(await store.get('ph-seed-1')).not.toBeNull();
  });

  it.each([
    ['not an array', 'x'],
    ['all rows invalid', [{ id: '' }, { id: 'ph-x', owner: { kind: 'nope' } }]],
  ])('#751: a photos.meta that is %s is reported in `dropped`, and live photos are kept', async (_, meta) => {
    const store = makeInMemoryBlobStore();
    await seedAll(store, 1); // ph-seed-0
    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: { favorites: ['a'] },
      photos: { meta, blobs: {} },
    };
    const res = await importTripBackup(new Blob([JSON.stringify(env)]), store);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dropped).toEqual(['photos']);
    expect(loadPhotos().map((m) => m.id)).toEqual(['ph-seed-0']);
    expect(await store.get('ph-seed-0')).not.toBeNull();
  });

  // Corrected (see D-517's addendum): this used to assert that an explicit `meta: []` with
  // nothing else in the backup still tombstone-replaces to `ok:true`. That is the exact shape of
  // the data-loss bug it claims to guard against — `savePhotos([])` ran and wiped the live index
  // and every blob, while the caller reported `restored: []`, i.e. "nothing happened". Since #751
  // an empty photo array is treated as absent even alongside other data; alone, it is refused.
  it('an empty ARRAY with nothing else in the backup is refused, not committed', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store, 1); // ph-seed-0

    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: {},
      photos: { meta: [], blobs: {} },
    };
    const file = new Blob([JSON.stringify(env)], { type: 'application/json' });

    const res = await importTripBackup(file, store);

    expect(res.ok).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.photos)!).map((m: PhotoMeta) => m.id)).toEqual([
      'ph-seed-0',
    ]);
    expect(await store.get('ph-seed-0')).not.toBeNull();
  });

  it('a meta whose data URL will not decode is counted as a skipped photo', async () => {
    const store = makeInMemoryBlobStore();

    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: {},
      photos: { meta: [photoMeta('ph-bad')], blobs: { 'ph-bad': 'not-a-data-url' } },
    };
    const file = new Blob([JSON.stringify(env)], { type: 'application/json' });

    const res = await importTripBackup(file, store);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.photosSkipped).toBe(1); // was 0 — the throw was invisible to both counters
    expect(await store.get('ph-bad')).toBeNull();
  });
});

describe('case 7: compression self-check (20-photo round-trip through the real pipeline)', () => {
  it('every photo byte survives export→import through the real compress/decompress path', async () => {
    const seedStore = makeInMemoryBlobStore();
    const metas: PhotoMeta[] = [];
    const expected = new Map<string, number[]>();
    for (let i = 0; i < 20; i++) {
      const id = `ph-c-${i}`;
      const fill = (i * 11 + 3) & 0xff;
      await seedStore.putWithId(id, blobOf(fill, 64));
      metas.push(photoMeta(id));
      expected.set(id, Array.from(new Uint8Array(64).fill(fill)));
    }
    savePlans(SEED_PLANS);
    savePhotos(metas);

    const file = await exportTripBackup(seedStore); // REAL compressToBlob

    // Confirm which transport actually ran, so this proof is honest about the env.
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    if (supportsCompression()) {
      expect([head[0], head[1]]).toEqual([0x1f, 0x8b]); // gzip magic — the compressed path
    }

    localStorage.clear();
    const importStore = makeInMemoryBlobStore();
    const res = await importTripBackup(file, importStore); // REAL decompressBlobOrText
    expect(res.ok).toBe(true);

    for (const [id, bytes] of expected) {
      expect(await bytesOf(await importStore.get(id))).toEqual(bytes);
    }
  });

  it('the plain-JSON fallback path also round-trips (uncompressed Blob → import)', async () => {
    // Prove the no-CompressionStream branch independently of the env: an uncompressed JSON backup
    // (exactly what compressToBlob emits when CompressionStream is absent) must import identically.
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const before = domainSnapshot();

    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: {
        itinerary: JSON.parse(exportItinerary()),
        journal: SEED_JOURNAL,
      },
      photos: { meta: [], blobs: {} },
    };
    const plainFile = new Blob([JSON.stringify(env)], { type: 'application/json' }); // NO gzip magic
    localStorage.clear();
    const res = await importTripBackup(plainFile, makeInMemoryBlobStore());

    expect(res.ok).toBe(true);
    expect(localStorage.getItem(STORAGE_KEYS.journal)).toBe(before.journal);
    expect(loadPlans()).toEqual(SEED_PLANS);
  });
});

describe('A-5 — cross-trip restore is refused, not silently applied', () => {
  it('refuses a backup whose tripId differs from the active trip, and leaves the active trip untouched', async () => {
    // Export trip A ("nepal-japan-2026", the default pack).
    const storeA = makeInMemoryBlobStore();
    await seedAll(storeA);
    const fileFromTripA = await exportTripBackup(storeA);

    // Switch to trip B and seed it with DIFFERENT data. `journalStore`/`myPlacesStore` resolve their
    // key through `keyFor(activeTripId)`, so — unlike `domainSnapshot()`, which reads the DEFAULT
    // pack's literal keys — these correctly read/write trip B's own `trip:trip-b:*` namespace.
    setActiveTripId('trip-b');
    const storeB = makeInMemoryBlobStore();
    const tripBJournal = sanitizeEntries([{ date: '2026-12-11', text: "Trip B's own entry", createdAt: '', updatedAt: '' }]);
    const tripBPlaces = sanitizePlaces([{ id: 'plB', name: "Trip B's place", legId: 'main', addedAt: '2026-07-02T00:00:00.000Z' }]);
    journalStore.set(tripBJournal);
    myPlacesStore.set(tripBPlaces);

    // Restore trip A's backup while trip B is active.
    const res = await importTripBackup(fileFromTripA, storeB);

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatch(/different trip/i);
    // Trip B's data is byte-for-byte untouched — no domain was written.
    expect(journalStore.get<unknown>(null)).toEqual(tripBJournal);
    expect(myPlacesStore.get<unknown>(null)).toEqual(tripBPlaces);
  });

  it('still allows a same-trip restore through (the guard is not overbroad)', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const file = await exportTripBackup(store);

    localStorage.clear(); // same trip pointer default (DEFAULT_TRIP_ID) after clear
    const res = await importTripBackup(file, makeInMemoryBlobStore());

    expect(res.ok).toBe(true);
  });
});

describe('A-9 — myPlaces round-trips through backup → sign-out wipe → restore', () => {
  it('the imported places survive exportTripBackup → wipeAllTripData → importTripBackup', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const beforePlaces = loadMyPlaces();
    expect(beforePlaces).toEqual(SEED_PLACES);

    const file = await exportTripBackup(store);

    // The exact teardown the sign-out dialog's "Back up this trip first" button runs.
    wipeAllTripData();
    expect(loadMyPlaces()).toEqual([]);

    const res = await importTripBackup(file, makeInMemoryBlobStore());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toContain('myPlaces');
    expect(loadMyPlaces()).toEqual(beforePlaces);
  });

  it('a malformed myPlaces domain is dropped (never-destroy); with nothing else valid in the backup, the whole restore is refused pre-write', async () => {
    const store = makeInMemoryBlobStore();
    const photoBytes = await seedAll(store); // also seeds 2 live photos
    saveMyPlaces(SEED_PLACES); // ensure the on-disk value matches SEED_PLACES exactly

    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: { myPlaces: 'not-an-array' },
      photos: { meta: [], blobs: {} },
    };
    const file = new Blob([JSON.stringify(env)], { type: 'application/json' });
    const res = await importTripBackup(file, store);

    expect(res.ok).toBe(false);
    expect(loadMyPlaces()).toEqual(SEED_PLACES); // untouched, not cleared
    // The malformed myPlaces domain being the only content is also the shape that used to let
    // this envelope's `photos: { meta: [] }` silently wipe the live photos seeded above.
    for (const id of photoBytes.keys()) {
      expect(await store.get(id)).not.toBeNull();
    }
  });
});

// ── A-5 on the COMMIT: the legacy branch has no tripId to check, so it checks the DATES ──────────
describe('a legacy itinerary-only file cannot be restored into a different trip', () => {
  /** A custom trip with its own span — the config block shape `sanitizeTripConfig` accepts. */
  const PERU = {
    id: 'custom-peru',
    name: 'Peru',
    joinedAt: 1,
    updatedAt: 1,
    config: {
      start: '2027-05-01',
      end: '2027-05-10',
      destinations: ['Lima'],
      vibe: 'chill',
      updatedAt: 1,
    },
  };
  const activatePeru = () => {
    localStorage.setItem(STORAGE_KEYS.knownTrips, JSON.stringify([PERU]));
    setActiveTripId(PERU.id);
  };

  it('refuses a file whose days all fall outside the active trip\'s span, and commits nothing', async () => {
    savePlans(SEED_PLANS); // default pack, Dec 2026
    const legacyText = exportItinerary();

    // The legacy envelope is `{schemaVersion, updatedAt, payload}` — it carries NO trip identity at
    // all, so it used to fall into the legacy branch three lines BEFORE the tripId guard and replace
    // this trip's whole itinerary. Under sync the injected commit is `restorePlans`, which expresses
    // that as a tombstone-replace and propagates it to every other member of the trip.
    activatePeru();
    const commit = vi.fn();
    const res = await importTripBackup(
      new Blob([legacyText], { type: 'application/json' }),
      makeInMemoryBlobStore(),
      commit,
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/different trip/);
    expect(commit).not.toHaveBeenCalled();
  });

  it('still accepts that trip\'s OWN itinerary-only export (the guard is not overbroad)', async () => {
    activatePeru();
    const ownPlans: DayPlan[] = [
      { date: '2027-05-02', city: 'Lima', country: 'main', items: [{ id: 'p1', title: 'Ceviche', category: 'food' }] },
    ];
    savePlans(ownPlans);
    const legacyText = exportItinerary();
    savePlans([]); // change the live itinerary so a no-op could not masquerade as success

    const commit = vi.fn();
    const res = await importTripBackup(
      new Blob([legacyText], { type: 'application/json' }),
      makeInMemoryBlobStore(),
      commit,
    );

    expect(res.ok).toBe(true);
    expect(commit).toHaveBeenCalledWith(ownPlans);
  });
});

describe('#239 — myPlaces commit uses the injected restore-shaped path when supplied', () => {
  it('routes the myPlaces commit through the supplied function instead of the generic bare write', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const file = await exportTripBackup(store);

    localStorage.clear();
    const restoreSpy = vi.fn();
    const res = await importTripBackup(file, makeInMemoryBlobStore(), savePlans, restoreSpy);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toContain('myPlaces');
    expect(restoreSpy).toHaveBeenCalledTimes(1);
    expect(restoreSpy).toHaveBeenCalledWith(SEED_PLACES);
    // The commit was delegated — the bare gateway write was skipped, so the slot stays untouched.
    expect(myPlacesStore.get<unknown>(null)).toBeNull();
  });

  it('falls back to the generic bare write + merge enqueue when no commitMyPlaces is supplied (unchanged default)', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const file = await exportTripBackup(store);

    localStorage.clear();
    const res = await importTripBackup(file, makeInMemoryBlobStore());

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toContain('myPlaces');
    expect(loadMyPlaces()).toEqual(SEED_PLACES);
  });
});

describe('#295 — docsChecklist commit uses the injected restore-shaped path when supplied', () => {
  it('routes the docsChecklist commit through the supplied function instead of the generic bare write', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const file = await exportTripBackup(store);

    localStorage.clear();
    const restoreSpy = vi.fn();
    const res = await importTripBackup(file, makeInMemoryBlobStore(), savePlans, undefined, restoreSpy);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toContain('docsChecklist');
    expect(restoreSpy).toHaveBeenCalledTimes(1);
    expect(restoreSpy).toHaveBeenCalledWith(SEED_DOCS);
    // The commit was delegated — the bare gateway write was skipped, so the slot stays untouched.
    expect(docsStore.get<unknown>(null)).toBeNull();
  });

  it('falls back to the generic bare write + merge enqueue when no commitDocsChecklist is supplied (unchanged default)', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const file = await exportTripBackup(store);

    localStorage.clear();
    const res = await importTripBackup(file, makeInMemoryBlobStore());

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toContain('docsChecklist');
    expect(docsStore.get<unknown>(null)).toEqual(SEED_DOCS);
  });
});

// ── The restore must survive the first server snapshot, not just land on disk ────────────────────
describe('restoring a SYNCED domain marks it dirty, so the next snapshot merges instead of overwriting', () => {
  it('expenses/budget/docs/my-places are all enqueued; the local-only domains are not', async () => {
    gate.remoteOn = true;
    gate.traveler = { name: 'Alex' };

    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const file = await exportTripBackup(store);

    // The device you are restoring ONTO has different (here: emptied) data — otherwise there is
    // nothing to restore and no chunk changes.
    expensesStore.set([]);
    budgetStore.set(normalizeModel({}));
    docsStore.set([]);
    myPlacesStore.set([]);
    expect(outboxDirty('expenses')).toEqual([]); // the raw sets above bypass commit()

    const res = await importTripBackup(file, makeInMemoryBlobStore());
    expect(res.ok).toBe(true);

    // Without this the four writes below Phase B were bare gateway writes: nothing reached the
    // outbox, so `subscribeRemoteExpenses`'s first snapshot took its "remote is authoritative"
    // branch for every leg and overwrote the just-restored rows — while the UI said "Trip restored".
    expect(outboxDirty('expenses')).toEqual(['nepal']);
    expect(outboxDirty('budget')).toEqual(['model']);
    expect(outboxDirty('docs')).toEqual(['checklist']);
    expect(outboxDirty('places')).toEqual(['list']);
  });

  // #698: a local write the browser refuses (quota) must not still queue the restore for sync —
  // that would push the rejected data to every other member while this device kept its old copy.
  it('a domain whose local write is refused (quota) is not enqueued; the others still are', async () => {
    gate.remoteOn = true;
    gate.traveler = { name: 'Alex' };

    const seedStore = makeInMemoryBlobStore();
    await seedAll(seedStore);
    const file = await exportTripBackup(seedStore);

    expensesStore.set([]);
    budgetStore.set(normalizeModel({}));
    docsStore.set([]);
    myPlacesStore.set([]);

    const realSetItem = Storage.prototype.setItem.bind(localStorage);
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
      if (key === STORAGE_KEYS.expenses) {
        throw new DOMException('quota', 'QuotaExceededError');
      }
      return realSetItem(key, value);
    });

    const res = await importTripBackup(file, makeInMemoryBlobStore());
    setItemSpy.mockRestore();
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(outboxDirty('expenses')).toEqual([]); // refused write → not enqueued
    expect(outboxDirty('budget')).toEqual(['model']);
    expect(outboxDirty('docs')).toEqual(['checklist']);
    expect(outboxDirty('places')).toEqual(['list']);
    // the UI's "Trip restored — X, Y are back" message is built from `restored`, so a refused
    // domain must not be in it (the refusal must not be reported as a success).
    expect(res.restored).not.toContain('expenses');
    expect(res.restored).toContain('budget');
  });

  // #1045: the data write lands but the outbox record does not; a reload's first snapshot would
  // erase the restore, so it must be rolled back and reported refused.
  it('a refused outbox write rolls the domain back and reports it refused', async () => {
    gate.remoteOn = true;
    gate.traveler = { name: 'Alex' };

    const seedStore = makeInMemoryBlobStore();
    await seedAll(seedStore);
    const file = await exportTripBackup(seedStore);

    expensesStore.set([]);
    budgetStore.set(normalizeModel({}));
    docsStore.set([]);
    myPlacesStore.set([]);

    const realSetItem = Storage.prototype.setItem.bind(localStorage);
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
      if (key === STORAGE_KEYS.syncOutbox) throw new DOMException('quota', 'QuotaExceededError');
      return realSetItem(key, value);
    });

    const res = await importTripBackup(file, makeInMemoryBlobStore());
    setItemSpy.mockRestore();
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.refused).toEqual(expect.arrayContaining(['expenses', 'budget', 'docsChecklist', 'myPlaces']));
    expect(res.restored).not.toContain('expenses');
    expect(expensesStore.get<unknown>(null)).toEqual([]); // old copy back, not the restored rows
  });

  it('a refused journal write does not re-stamp/push the OLD local journal', async () => {
    gate.remoteOn = true;
    gate.traveler = { name: 'Alex' };

    const seedStore = makeInMemoryBlobStore();
    await seedAll(seedStore);
    const file = await exportTripBackup(seedStore);

    const realSetItem = Storage.prototype.setItem.bind(localStorage);
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
      if (key === STORAGE_KEYS.journal) throw new DOMException('quota', 'QuotaExceededError');
      return realSetItem(key, value);
    });

    const res = await importTripBackup(file, makeInMemoryBlobStore());
    setItemSpy.mockRestore();

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(pushJournalEntryMock).not.toHaveBeenCalled();
    expect(res.restored).not.toContain('journal');
  });

  it('#857: a restore also pushes the local-only journal dates, so they get tombstoned remotely', async () => {
    gate.remoteOn = true;
    gate.traveler = { name: 'Alex' };

    const seedStore = makeInMemoryBlobStore();
    await seedAll(seedStore);
    const file = await exportTripBackup(seedStore);

    journalStore.set(
      sanitizeEntries([...SEED_JOURNAL, { date: '2026-12-11', text: 'Local only', createdAt: '', updatedAt: '' }]),
    );

    const res = await importTripBackup(file, makeInMemoryBlobStore());
    expect(res.ok).toBe(true);
    await vi.waitFor(() => expect(pushJournalEntryMock).toHaveBeenCalledWith('2026-12-11'));
    expect(pushJournalEntryMock).toHaveBeenCalledWith('2026-12-10');
  });

  it('reports ok:false, not a fake success, when every write is refused (storage full)', async () => {
    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: { expenses: SEED_EXPENSES },
      photos: { meta: [], blobs: {} },
    };
    const file = new Blob([JSON.stringify(env)], { type: 'application/json' });

    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });

    const res = await importTripBackup(file, makeInMemoryBlobStore());
    setItemSpy.mockRestore();

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatch(/storage/i);
  });

  // #711: a real export always carries an itinerary, which used to make `restored` non-empty
  // no matter what landed, so the all-refused guard above never fired for a real file.
  it('#711: a real export with every write refused is ok:false and claims nothing', async () => {
    const seedStore = makeInMemoryBlobStore();
    await seedAll(seedStore);
    const file = await exportTripBackup(seedStore);

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const res = await importTripBackup(file, seedStore);
    setItemSpy.mockRestore();

    expect(res.ok).toBe(false);
    // live photos are device-only: a refused restore must not have deleted their bytes
    expect(await seedStore.get('ph-seed-0')).not.toBeNull();
    expect(await seedStore.get('ph-seed-1')).not.toBeNull();
  });

  it('#711: an injected commit that returns false is reported as refused, not restored', async () => {
    const seedStore = makeInMemoryBlobStore();
    await seedAll(seedStore);
    const file = await exportTripBackup(seedStore);

    const res = await importTripBackup(
      file,
      makeInMemoryBlobStore(),
      () => false,
      () => false,
      () => false,
      () => false,
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.refused.sort()).toEqual(['docsChecklist', 'expenses', 'itinerary', 'myPlaces']);
    for (const slot of res.refused) expect(res.restored).not.toContain(slot);
    expect(res.restored).toContain('journal');
  });

  it('#711: a legacy itinerary-only file whose commit is refused is ok:false', async () => {
    savePlans(SEED_PLANS);
    const file = new Blob([exportItinerary()], { type: 'application/json' });
    const res = await importTripBackup(file, makeInMemoryBlobStore(), () => false);
    expect(res.ok).toBe(false);
  });

  // #704: photos have no remote copy, so a refused index write must leave every live blob alone
  // and only clear the strays this very import just put.
  it('#704: a refused photo-index write keeps live blobs, drops only the strays it put', async () => {
    const backupStore = makeInMemoryBlobStore();
    await seedAll(backupStore, 3); // backup names ph-seed-0..2
    const file = await exportTripBackup(backupStore);

    const live = makeInMemoryBlobStore();
    await live.putWithId('ph-live', blobOf(99));
    await live.putWithId('ph-seed-0', blobOf(98)); // also named by the backup, and live
    savePhotos([photoMeta('ph-live'), photoMeta('ph-seed-0')]);
    const liveIndex = localStorage.getItem(STORAGE_KEYS.photos);

    const realSetItem = Storage.prototype.setItem.bind(localStorage);
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
      if (key === STORAGE_KEYS.photos) throw new DOMException('quota', 'QuotaExceededError');
      return realSetItem(key, value);
    });
    const res = await importTripBackup(file, live);
    setItemSpy.mockRestore();

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).not.toContain('photos');
    expect(res.refused).toEqual(['photos']);
    expect(localStorage.getItem(STORAGE_KEYS.photos)).toBe(liveIndex);
    expect(await live.get('ph-live')).not.toBeNull();
    expect(await live.get('ph-seed-0')).not.toBeNull();
    expect(await live.get('ph-seed-1')).toBeNull();
    expect(await live.get('ph-seed-2')).toBeNull();
    // #913: the overwritten original is put back, not just kept present
    expect(await bytesOf(await live.get('ph-seed-0'))).toEqual(Array(16).fill(98));
  });

  it('#912: one invalid meta row rejects the photo set; live index and bytes survive', async () => {
    const live = makeInMemoryBlobStore();
    await live.putWithId('ph-a', blobOf(11));
    await live.putWithId('ph-b', blobOf(22));
    savePhotos([photoMeta('ph-a'), photoMeta('ph-b')]);
    const liveIndex = localStorage.getItem(STORAGE_KEYS.photos);
    const dataUrl = 'data:image/jpeg;base64,AAAA';
    const env = {
      format: 'nepal-japan-trip-backup',
      version: 1,
      exportedAt: '2026-07-10T00:00:00.000Z',
      tripId: 'nepal-japan-2026',
      domains: { favorites: ['a'] },
      photos: {
        meta: [photoMeta('ph-a'), { ...photoMeta('ph-b'), owner: null }],
        blobs: { 'ph-a': dataUrl, 'ph-b': dataUrl },
      },
    };
    const res = await importTripBackup(new Blob([JSON.stringify(env)]), live);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dropped).toEqual(['photos']);
    expect(localStorage.getItem(STORAGE_KEYS.photos)).toBe(liveIndex);
    expect(await bytesOf(await live.get('ph-a'))).toEqual(Array(16).fill(11));
    expect(await bytesOf(await live.get('ph-b'))).toEqual(Array(16).fill(22));
  });
});

// ── The container version is READ, not just stamped ─────────────────────────────────────────────
describe('a backup from a newer container version is refused, not read as if it were this one', () => {
  /** The exact envelope `exportTripBackup` writes, with `version` swapped. Domains carry real,
   *  sanitized data, so a silent accept would visibly overwrite the live trip. */
  function containerAtVersion(version: number, tripId = 'nepal-japan-2026') {
    return new Blob(
      [
        JSON.stringify({
          format: 'nepal-japan-trip-backup',
          version,
          exportedAt: '2026-07-10T00:00:00.000Z',
          tripId,
          domains: { journal: sanitizeEntries([{ date: '2026-12-11', text: 'From the future', createdAt: '', updatedAt: '' }]) },
          photos: { meta: [], blobs: {} },
        }),
      ],
      { type: 'application/json' },
    );
  }

  it('refuses version > BACKUP_VERSION and writes nothing', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const beforeJournal = localStorage.getItem(STORAGE_KEYS.journal);

    const res = await importTripBackup(containerAtVersion(BACKUP_VERSION + 1), store);

    expect(res.ok).toBe(false);
    if (res.ok) return;
    // NEWER, not corrupt: the two send the user hunting different things and only one exists.
    expect(res.error).toMatch(/newer version/i);
    expect(res.error).not.toMatch(/corrupt|malformed|not a recognized/i);
    // Zero writes have happened at this point, so the copy can promise this and does.
    expect(res.error).toMatch(/no changes were made/i);
    expect(localStorage.getItem(STORAGE_KEYS.journal)).toBe(beforeJournal);
    expect(loadPlans()).toEqual(SEED_PLANS);
  });

  it('the SAME container at the current version still imports (the gate is `>`, not a blanket refusal)', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);

    const res = await importTripBackup(containerAtVersion(BACKUP_VERSION), store);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toContain('journal');
  });

  it('reports the VERSION, not the trip, when a newer container is also from another trip', async () => {
    // Ordering is deliberate: a format this build cannot claim to understand is not one whose
    // `tripId` it should be reading, and "wrong trip" would be a wrong diagnosis.
    const store = makeInMemoryBlobStore();
    await seedAll(store);

    const res = await importTripBackup(containerAtVersion(BACKUP_VERSION + 1, 'some-other-trip'), store);

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatch(/newer version/i);
    expect(res.error).not.toMatch(/different trip/i);
  });
});

// ── A restore that would find nothing is refused BEFORE Phase B writes anything ─────────────────
describe('an all-empty backup is refused pre-write, not committed and reported as restored: []', () => {
  /** A container carrying only `photos: { meta: [], blobs: {} }` and no other domain. */
  function emptyPhotosOnlyContainer(tripId = 'nepal-japan-2026') {
    return new Blob(
      [
        JSON.stringify({
          format: 'nepal-japan-trip-backup',
          version: BACKUP_VERSION,
          exportedAt: '2026-07-10T00:00:00.000Z',
          tripId,
          domains: {},
          photos: { meta: [], blobs: {} },
        }),
      ],
      { type: 'application/json' },
    );
  }

  it('refuses and never calls savePhotos — a photos.meta:[] envelope used to wipe the live index', async () => {
    const store = makeInMemoryBlobStore();
    await seedAll(store);
    const before = domainSnapshot();

    const savePhotosSpy = vi.spyOn(await import('@/core/photos/storage'), 'savePhotos');

    const res = await importTripBackup(emptyPhotosOnlyContainer(), store);

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatch(/nothing in that file could be restored/i);
    expect(res.error).toMatch(/no changes were made/i);
    expect(savePhotosSpy).not.toHaveBeenCalled();
    expect(domainSnapshot()).toEqual(before);
    savePhotosSpy.mockRestore();
  });
});

// ── #570: two shared copies of the default pack share a pack id, so match on the remote id ─────────
describe('#570 — a synced restore must come from the same shared trip', () => {
  const syncOn = (tripId: string) => {
    gate.remoteOn = true;
    gate.traveler = { name: 'Alex' };
    gate.tripId = tripId;
  };
  async function backupFromSharedTrip(tripId: string): Promise<Blob> {
    gate.tripId = tripId;
    await seedAll(makeInMemoryBlobStore());
    return exportTripBackup(makeInMemoryBlobStore());
  }
  const X_JOURNAL = sanitizeEntries([{ date: '2026-12-12', text: 'Trip X', createdAt: '', updatedAt: '' }]);

  it('refuses a backup from shared trip Y restored into shared trip X, and writes nothing', async () => {
    const file = await backupFromSharedTrip('share-Y');
    localStorage.clear();
    journalStore.set(X_JOURNAL);
    const before = domainSnapshot();
    syncOn('share-X');
    const commit = vi.fn();
    const commitExpenses = vi.fn();

    const res = await importTripBackup(file, makeInMemoryBlobStore(), commit, vi.fn(), vi.fn(), commitExpenses);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/different shared trip/);
    expect(commit).not.toHaveBeenCalled();
    expect(commitExpenses).not.toHaveBeenCalled();
    expect(domainSnapshot()).toEqual(before);
  });

  it('allows a backup from the same shared trip', async () => {
    const file = await backupFromSharedTrip('share-X');
    localStorage.clear();
    syncOn('share-X');
    const commit = vi.fn();

    const res = await importTripBackup(file, makeInMemoryBlobStore(), commit);

    expect(res.ok).toBe(true);
    expect(commit).toHaveBeenCalledWith(SEED_PLANS);
  });

  it('refuses a full backup with no remoteId (older file) on a synced device', async () => {
    const file = await backupFromSharedTrip('share-X');
    const env = JSON.parse(await decompressBlobOrText(file));
    delete env.remoteId;
    localStorage.clear();
    syncOn('share-X');
    const commit = vi.fn();

    const res = await importTripBackup(new Blob([JSON.stringify(env)]), makeInMemoryBlobStore(), commit);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/unshared copy/);
    expect(commit).not.toHaveBeenCalled();
  });

  it('restores an older custom-trip backup (no remoteId) on the same synced custom trip', async () => {
    setActiveTripId('custom-x');
    await seedAll(makeInMemoryBlobStore());
    const env = JSON.parse(await decompressBlobOrText(await exportTripBackup(makeInMemoryBlobStore())));
    delete env.remoteId;
    localStorage.clear();
    setActiveTripId('custom-x');
    syncOn('custom-x'); // a custom pack's shared id is its pack id
    const commit = vi.fn();

    const res = await importTripBackup(new Blob([JSON.stringify(env)]), makeInMemoryBlobStore(), commit);

    expect(res.ok).toBe(true);
    expect(commit).toHaveBeenCalledWith(SEED_PLANS);
  });

  describe('#657 — an unshared default-pack backup after this device adopted the trip', () => {
    async function unsharedBackup(): Promise<Blob> {
      gate.tripId = '';
      await seedAll(makeInMemoryBlobStore());
      return exportTripBackup(makeInMemoryBlobStore());
    }
    const adopted = (shareId: string, at: string) =>
      localStorage.setItem(STORAGE_KEYS.defaultTripAdopted, JSON.stringify({ shareId, at }));

    it('restores a backup made before the adopt', async () => {
      const file = await unsharedBackup();
      localStorage.clear();
      markDefaultTripAdopted('share-X');
      syncOn('share-X');
      const commit = vi.fn();

      const res = await importTripBackup(file, makeInMemoryBlobStore(), commit);

      expect(res.ok).toBe(true);
      expect(commit).toHaveBeenCalledWith(SEED_PLANS);
    });

    it('refuses a backup made after the adopt', async () => {
      const file = await unsharedBackup();
      localStorage.clear();
      adopted('share-X', '2020-01-01T00:00:00.000Z');
      syncOn('share-X');
      const commit = vi.fn();

      const res = await importTripBackup(file, makeInMemoryBlobStore(), commit);

      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/unshared copy/);
      expect(commit).not.toHaveBeenCalled();
    });

    it('refuses when the adopt was of a different shared trip', async () => {
      const file = await unsharedBackup();
      localStorage.clear();
      markDefaultTripAdopted('share-Z');
      syncOn('share-X');
      const commit = vi.fn();

      const res = await importTripBackup(file, makeInMemoryBlobStore(), commit);

      expect(res.ok).toBe(false);
      expect(commit).not.toHaveBeenCalled();
    });

    it('refuses when exportedAt is not a parseable date', async () => {
      const file = await unsharedBackup();
      const text = (await decompressBlobOrText(file)).replace(/"exportedAt":"[^"]*"/, '"exportedAt":"not-a-date"');
      const badFile = await compressToBlob(text);
      localStorage.clear();
      markDefaultTripAdopted('share-X');
      syncOn('share-X');
      const commit = vi.fn();

      const res = await importTripBackup(badFile, makeInMemoryBlobStore(), commit);

      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/unshared copy/);
      expect(commit).not.toHaveBeenCalled();
    });

    it('refuses on a joined trip, which leaves no adopt marker', async () => {
      const file = await unsharedBackup();
      localStorage.clear();
      syncOn('share-X');
      const commit = vi.fn();

      const res = await importTripBackup(file, makeInMemoryBlobStore(), commit);

      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/unshared copy/);
      expect(commit).not.toHaveBeenCalled();
    });
  });

  it('refuses a legacy itinerary-only file on a synced device', async () => {
    savePlans(SEED_PLANS);
    const legacyText = exportItinerary();
    syncOn('share-X');
    const commit = vi.fn();

    const res = await importTripBackup(new Blob([legacyText]), makeInMemoryBlobStore(), commit);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/unshared copy/);
    expect(commit).not.toHaveBeenCalled();
  });

  it('still restores into an unsynced trip, whatever shared trip the file came from', async () => {
    const file = await backupFromSharedTrip('share-Y');
    localStorage.clear();
    gate.tripId = '';

    const res = await importTripBackup(file, makeInMemoryBlobStore());

    expect(res.ok).toBe(true);
    expect(journalStore.get<unknown>(null)).toEqual(SEED_JOURNAL);
  });
});

describe('#573 — expenses commit uses the injected restore-shaped path when supplied', () => {
  it('routes the expenses commit through the supplied function instead of the generic bare write', async () => {
    await seedAll(makeInMemoryBlobStore());
    const file = await exportTripBackup(makeInMemoryBlobStore());

    localStorage.clear();
    const restoreSpy = vi.fn();
    const res = await importTripBackup(file, makeInMemoryBlobStore(), savePlans, undefined, undefined, restoreSpy);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.restored).toContain('expenses');
    expect(restoreSpy).toHaveBeenCalledWith(SEED_EXPENSES);
    expect(expensesStore.get<unknown>(null)).toBeNull();
  });
});

describe('the file carries the trip itself', () => {
  const ID = 'sample-lantern-coast-loop';
  const CONFIG = {
    start: '2031-05-03',
    end: '2031-05-06',
    destinations: ['Port Alder', 'Merrow Bay'],
    vibe: 'Slow travel',
    currency: 'EUR',
    cityCoords: { 'Port Alder': { latitude: 10.5, longitude: 20.5 } },
    stops: [{ date: '2031-05-05', city: 'Merrow Bay' }],
    homeTz: 'Europe/Lisbon',
    legs: [
      { id: 'main', name: 'Exampleland', currency: 'EUR' },
      { id: 'leg-2', name: 'Samplia', currency: 'EUR' },
    ],
    updatedAt: 1,
  };
  const frozen = () => readFileSync(join(__dirname, '__fixtures__', 'trip-backup-v7.10.3.json'), 'utf8');
  const exportText = async () => decompressBlobOrText(await exportTripBackup(makeInMemoryBlobStore()));

  function openCustomTrip() {
    setActiveTripId(ID);
    gate.tripId = ID;
    setTripConfig(ID, CONFIG as TripConfigBlock);
    renameKnownTrip(ID, 'Lantern Coast Loop');
  }

  it('a custom trip comes back equal, with its legs, home zone and stops, at version 1', async () => {
    openCustomTrip();
    const env = JSON.parse(await exportText());
    expect(env.version).toBe(1);
    expect(env.trip).toEqual({ name: 'Lantern Coast Loop', config: CONFIG });
    expect(env.trip.config).toEqual(getKnownTrip(ID)!.config);
  });

  it('the built-in trip, not renamed and with no history, has exactly the v7.10.3 key set', async () => {
    upsertKnownTrip('nepal-japan-2026');
    expect(Object.keys(JSON.parse(await exportText()))).toEqual(Object.keys(JSON.parse(frozen())));
  });

  it('the built-in trip carries its name once renamed', async () => {
    renameKnownTrip('nepal-japan-2026', 'Winter break');
    expect(JSON.parse(await exportText()).trip).toEqual({ name: 'Winter break' });
  });

  it('carries travel history without the day of the last location check', async () => {
    const at = '2031-05-03T09:00:00.000Z';
    addVisit({ city: 'Old Quay', country: 'Samplia' });
    confirmVisit({ city: 'Port Alder', country: 'Exampleland' }, at);
    markVisitCheck('2031-05-03');
    expect(JSON.parse(await exportText()).history).toEqual({
      cities: ['Old Quay', 'Port Alder'],
      countries: ['Samplia', 'Exampleland'],
      confirmed: [{ city: 'Port Alder', country: 'Exampleland', at }],
    });
  });

  it('names no other trip on this device', async () => {
    upsertKnownTrip('sample-other-trip', 'Other trip');
    localStorage.setItem('trip:sample-other-trip:journal', '[]');
    openCustomTrip();
    const text = await exportText();
    expect(text).toContain(ID);
    expect(text).not.toContain('sample-other-trip');
    expect(text).not.toContain('Other trip');
  });

  it('a file made by v7.10.3 still restores in full', async () => {
    const { domains, photos } = JSON.parse(frozen());
    setActiveTripId(ID);
    const store = makeInMemoryBlobStore();

    const res = await importTripBackup(new Blob([frozen()]), store);

    expect(res).toMatchObject({ ok: true, photosSkipped: 0, refused: [], dropped: [] });
    if (res.ok) expect([...res.restored].sort()).toEqual([...Object.keys(domains), 'photos'].sort());
    expect(loadPlans()).toEqual(domains.itinerary.payload);
    for (const slot of Object.keys(domains).filter((k) => k !== 'itinerary' && k !== 'budget')) {
      expect(JSON.parse(localStorage.getItem(`trip:${ID}:${slot}`)!), slot).toEqual(domains[slot]);
    }
    // This file runs with the built-in trip's legs loaded, so a restored budget also gets their zeros.
    expect(budgetStore.get<unknown>(null)).toMatchObject(domains.budget);
    expect(loadPhotos()).toEqual(photos.meta);
    expect(await bytesOf(await store.get('ph-1'))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
