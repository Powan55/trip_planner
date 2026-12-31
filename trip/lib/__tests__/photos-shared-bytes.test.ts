// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

vi.mock('@/core/photos/blob-store', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/core/photos/blob-store')>();
  return { ...orig, defaultBlobStore: orig.makeInMemoryBlobStore() };
});

import { defaultBlobStore } from '@/core/photos/blob-store';
import { deletePhotoBlobs } from '@/core/photos/storage';
import { DEFAULT_TRIP_ID, STORAGE_KEYS, setActiveTripId } from '@/core/storage/gateway';
import { importRemoteTrips, joinTrip, listKnownTrips, removeKnownTrip, upsertKnownTrip } from '@/core/trips/registry';
import { usePhotos, type PhotosStore } from '@/hooks/use-photos';
import { BACKUP_FORMAT, BACKUP_VERSION, importTripBackup } from '@/lib/trip-backup';

const meta = (id: string) => ({
  id,
  owner: { kind: 'journal', date: '2026-12-10' },
  altText: id,
  w: 1,
  h: 1,
  bytes: 1,
  createdAt: '2026-12-10T00:00:00.000Z',
});
const keyOf = (trip: string) => (trip === DEFAULT_TRIP_ID ? STORAGE_KEYS.photos : `trip:${trip}:photos`);
const index = (trip: string, ...ids: string[]) =>
  window.localStorage.setItem(keyOf(trip), JSON.stringify(ids.map(meta)));
const indexIds = (trip: string) =>
  (JSON.parse(window.localStorage.getItem(keyOf(trip)) ?? '[]') as { id: string }[]).map((m) => m.id);
const stored = async () => (await defaultBlobStore.list()).sort();
const settle = () => new Promise((r) => setTimeout(r, 20));

async function removeInTrip(trip: string, id: string): Promise<boolean> {
  setActiveTripId(trip);
  const root = createRoot(document.createElement('div'));
  let photos!: PhotosStore;
  function Probe() {
    photos = usePhotos();
    return null;
  }
  act(() => root.render(createElement(Probe)));
  let ok = false;
  await act(async () => {
    ok = await photos.removePhoto(id);
  });
  act(() => root.unmount());
  return ok;
}

function restoreInTrip(trip: string, ids: string[], blobs: Record<string, string> = {}) {
  setActiveTripId(trip);
  const file = { format: BACKUP_FORMAT, version: BACKUP_VERSION, tripId: trip, domains: {}, photos: { meta: ids.map(meta), blobs } };
  return importTripBackup(new Blob([JSON.stringify(file)], { type: 'application/json' }));
}

beforeEach(async () => {
  window.localStorage.clear();
  await defaultBlobStore.clear();
  for (const id of ['ph-shared', 'ph-own']) await defaultBlobStore.putWithId(id, new Blob([id]));
  upsertKnownTrip('one', 'One');
  upsertKnownTrip('two', 'Two');
  joinTrip(DEFAULT_TRIP_ID);
});
afterEach(() => vi.restoreAllMocks());

describe('two trips on one device naming the same photo', () => {
  it.each(['two', DEFAULT_TRIP_ID])('forgetting one trip keeps what %s names', async (other) => {
    index('one', 'ph-shared', 'ph-own');
    index(other, 'ph-shared');
    removeKnownTrip('one');
    await vi.waitFor(async () => expect(await stored()).toEqual(['ph-shared']));
  });

  it('forgetting the last trip that names it deletes it', async () => {
    index('one', 'ph-shared', 'ph-own');
    index('two', 'ph-shared');
    removeKnownTrip('one');
    await settle();
    expect(await stored()).toEqual(['ph-shared']);
    removeKnownTrip('two');
    await vi.waitFor(async () => expect(await stored()).toEqual([]));
  });

  it('removing the photo deletes it only in the last trip', async () => {
    index('one', 'ph-shared');
    index('two', 'ph-shared', 'ph-own');
    expect(await removeInTrip('one', 'ph-shared')).toBe(true);
    expect(indexIds('one')).toEqual([]);
    expect(await stored()).toEqual(['ph-own', 'ph-shared']);
    expect(await removeInTrip('two', 'ph-shared')).toBe(true);
    expect(await stored()).toEqual(['ph-own']);
  });

  it('a restore that drops photos deletes only the ones no other trip names', async () => {
    index('one', 'ph-shared', 'ph-own');
    index('two', 'ph-shared');
    await defaultBlobStore.putWithId('ph-file', new Blob(['ph-file']));
    expect((await restoreInTrip('one', ['ph-file'])).ok).toBe(true);
    expect(indexIds('one')).toEqual(['ph-file']);
    expect(await stored()).toEqual(['ph-file', 'ph-shared']);
    expect((await restoreInTrip('two', ['ph-file'])).ok).toBe(true);
    expect(await stored()).toEqual(['ph-file']);
  });

  it('a restore does not replace a picture another trip names, and an empty one replaces nothing', async () => {
    index('one', 'ph-shared', 'ph-own');
    index('two', 'ph-shared');
    const size = async (id: string) => (await defaultBlobStore.get(id))!.size;
    const blobs = { 'ph-shared': 'data:image/jpeg;base64,AAEC', 'ph-own': 'data:image/jpeg;base64,AAEC' };
    expect(await restoreInTrip('one', ['ph-shared', 'ph-own'], blobs)).toMatchObject({ ok: true, photosSkipped: 0 });
    expect([await size('ph-shared'), await size('ph-own')]).toEqual([9, 3]);
    const empty = { 'ph-own': 'data:image/jpeg;base64,' };
    expect(await restoreInTrip('one', ['ph-shared', 'ph-own'], empty)).toMatchObject({ ok: true });
    expect(await size('ph-own')).toBe(3);
  });

  it('a trip dropped by a synced forget still protects its photos', async () => {
    index('one', 'ph-shared');
    index('two', 'ph-shared', 'ph-own');
    importRemoteTrips([], [{ id: 'one', removedAt: Date.now() + 60_000 }]);
    expect(listKnownTrips().some((t) => t.id === 'one')).toBe(false);
    expect(indexIds('one')).toEqual(['ph-shared']);
    removeKnownTrip('two');
    await vi.waitFor(async () => expect(await stored()).toEqual(['ph-shared']));
  });

  it('an index that no longer parses still protects the photos it mentions', async () => {
    index('one', 'ph-shared', 'ph-own');
    window.localStorage.setItem('trip:two:photos', JSON.stringify([meta('ph-shared')]).slice(0, -5));
    removeKnownTrip('one');
    await vi.waitFor(async () => expect(await stored()).toEqual(['ph-shared']));
  });

  it.each(['key', 'getItem'] as const)('deletes nothing when the other indexes cannot be read (%s)', async (method) => {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    await deletePhotoBlobs([meta('ph-own')]);
    expect(await stored()).toEqual(['ph-own', 'ph-shared']);
  });
});

describe('the type of a photo read from a backup file', () => {
  it.each([
    ['data:;base64,AAEC', 'image/jpeg'],
    ['data:application/octet-stream;base64,AAEC', 'image/jpeg'],
    ['data:text/html;base64,AAEC', 'image/jpeg'],
    ['data:image/svg+xml;base64,AAEC', 'image/jpeg'],
    ['data:image/webp;base64,AAEC', 'image/webp'],
    ['data:image/heic;base64,AAEC', 'image/heic'],
    ['data:IMAGE/PNG;base64,AAEC', 'image/png'],
  ])('%s is stored as %s', async (dataUrl, type) => {
    const res = await restoreInTrip('one', ['ph-file'], { 'ph-file': dataUrl });
    expect(res).toMatchObject({ ok: true, photosSkipped: 0 });
    const blob = await defaultBlobStore.get('ph-file');
    expect(blob?.type).toBe(type);
    expect(blob?.size).toBe(3);
  });
});
