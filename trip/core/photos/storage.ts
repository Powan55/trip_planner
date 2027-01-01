/**
 * Photo-metadata persistence adapter — the ONE load/save path for the `PhotoMeta[]`, over
 * the typed storage gateway's key-16 `photosStore`. Framework-free; wires the
 * byte-transport gateway to the domain's `sanitizePhotos`, so a corrupt/partial slot always resolves
 * to a valid list. Mirrors `core/journal/storage.ts` exactly. Blob BYTES are NOT here (IndexedDB).
 */

import { photosStore, hasKey, keyFor, STORAGE_KEYS } from '@/core/storage/gateway';
import type { StoragePort } from '@/core/ports';
import { sanitizePhotos, type PhotoMeta } from '@/core/photos/model';
import { defaultBlobStore, type BlobStorePort } from '@/core/photos/blob-store';

/** Load + sanitize the persisted photo-metadata list (empty list when absent / SSR / corrupt). */
export function loadPhotos(): PhotoMeta[] {
  return sanitizePhotos(photosStore.get<unknown>([], sanitizePhotos));
}

/** Sanitize + persist the whole photo-metadata list as JSON. Never throws; false when the write was refused. */
export function savePhotos(metas: PhotoMeta[]): boolean {
  return photosStore.set<PhotoMeta[]>(sanitizePhotos(metas));
}

/** Every photo index on this device, including trips the list no longer shows. Throws when storage is blocked. */
export function photoIndexKeys(): string[] {
  const keys = new Set<string>([STORAGE_KEYS.photos]);
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (key?.startsWith('trip:') && key.endsWith(':photos')) keys.add(key);
  }
  return [...keys];
}

/** Whether a trip other than the open one names this photo. True when that cannot be told. */
export function photoUsedElsewhere(id: string): boolean {
  try {
    return photoIndexKeys().some(
      (key) => key !== keyFor('photos') && window.localStorage.getItem(key)?.includes(JSON.stringify(id)),
    );
  } catch {
    return true;
  }
}

/**
 * Delete the blobs named by a photo-meta index the caller has already dropped, except those another
 * index on this device still names: trips can share a photo id.
 *
 * Photo META is trip-scoped (key 16); photo BYTES live in ONE app-scoped IndexedDB with no trip
 * dimension, so destroying a trip's index without this orphans its blobs forever: nothing can
 * enumerate them back to a trip, nothing GCs them, and they keep counting against the origin quota
 * until captures start failing with `reason:'quota'`. Takes the meta value (unsanitized) rather
 * than a trip id so the caller can read the index BEFORE it wipes it. Total: a malformed index
 * deletes nothing; `store.delete` never rejects.
 */
export function deletePhotoBlobs(meta: unknown, store: BlobStorePort = defaultBlobStore): Promise<void> {
  let indexes: string[];
  try {
    // Not the gateway's read: it returns null when storage is blocked, which would mean "unused".
    indexes = photoIndexKeys().map((key) => window.localStorage.getItem(key) ?? '');
  } catch {
    return Promise.resolve(); // can't tell what is still in use
  }
  // Raw text, not parsed rows: a damaged index still protects the photos it mentions.
  const unused = sanitizePhotos(meta).filter((m) => !indexes.some((raw) => raw.includes(JSON.stringify(m.id))));
  return Promise.all(unused.map((m) => store.delete(m.id))).then(() => undefined);
}

/** The photo `StoragePort<PhotoMeta[]>` for `createReactiveStore` — local-only, no sync. */
export const photosStoragePort: StoragePort<PhotoMeta[]> = {
  load: loadPhotos,
  save: savePhotos,
  has: () => hasKey('local', keyFor('photos')),
};
