'use client';

import { useCallback, useMemo } from 'react';
import { keyFor } from '@/core/storage/gateway';
import { loadMyPlaces, saveMyPlaces, myPlacesStoragePort } from '@/core/places/storage';
import { placesSyncPort } from '@/lib/places-ports';
import { createReactiveStore } from '@/hooks/create-reactive-store';
import { isTripRemoteConfigured } from '@/lib/firebase-config';
import { getActiveTraveler } from '@/lib/token-auth';
import { getUserName } from '@/lib/identity';
import { realClock } from '@/lib/trip-now';
import { firstSyncStamp, nextSyncStamp } from '@/core/sync/stamp';
import { addPlace, placePins, removePlace, type MyPlace } from '@/core/places/model';

/**
 * Reactive my-places store. A THIN React adapter over the framework-free places core
 * (`core/places/model.ts`) + the load/save adapter (`core/places/storage.ts`, gateway key 31),
 * wiring `createReactiveStore` WITH the places `SyncPort` — the shared factory owns
 * hydrate/listen/commit; this file owns only the place-specific mutators, the id/timestamp
 * injection, and the sync stamping gate (all I/O concerns that stay out of the pure core).
 *
 * ── SYNC (issue #17, D-229 addendum) ──────────────────────────────────────────────────────────
 * Passing `sync` here is the whole wiring gap that made saved places per-device. The stamping is
 * gated on `isTripRemoteConfigured()` — the TRIP-scoped gate, because a place belongs to a leg of
 * the ACTIVE trip and the doc path is `trips/{tripId}/places/list`:
 * - LOCAL-ONLY (dormant build, or the default sample pack whose remote id is retired): no `rev`/
 *   `hlc` is written and a delete still PHYSICALLY removes the row — the slot stays byte-identical
 *   to a pre-#17 checklist and nothing errors on the empty trip id.
 * - SYNCED (custom trip + Firebase config): an add stamps `rev`/`hlc` and a delete writes a
 *   TOMBSTONE (`deleted:true` + an advanced `hlc`) instead of dropping the row, so the removal
 *   propagates instead of being resurrected by the peer's next snapshot. The exposed `places`
 *   filters tombstones out, so the UI is unchanged.
 *
 * Instantiated per-consumer (no provider): every `useMyPlaces()` stays in lockstep through the
 * CustomEvent. The remote subscribe is opened once at the app root (itinerary-provider).
 */

import { MY_PLACES_CHANGED_EVENT } from '@/core/storage/events';
export { MY_PLACES_CHANGED_EVENT };

export interface NewPlaceInput {
  /** Caller-provided id — used verbatim when present (the import sheet mints it up-front so it can
   * stamp the matching `sourceId: 'myplace-'+id` on an "also add to plan" item), else minted here. */
  id?: string;
  name: string;
  legId: string;
  sourceUrl?: string;
  resolvedUrl?: string;
  lat?: number;
  lng?: number;
  note?: string;
  /** Caller-provided ISO instant — used verbatim when present (undo-of-delete restores the original
   * place identically), else stamped `new Date().toISOString()` here. */
  addedAt?: string;
}

export interface MyPlacesStore {
  /** The LIVE places (tombstones filtered out). Newest-first. */
  places: MyPlace[];
  hydrated: boolean;
  /** Add an imported place (id + addedAt injected here unless the caller supplied them). Newest-first, capped at 200. */
  addPlace(input: NewPlaceInput): boolean;
  /** Remove a place by id (a tombstone under sync, a physical drop when local-only). */
  removePlace(id: string): void;
  /**
   * Restore the WHOLE places store from a validated backup (issue #239 — tombstone-replace,
   * mirroring the itinerary's `restorePlans` / expenses' `restoreExpenses`). DORMANT: a plain
   * local overwrite (no sync to unwind). SYNC ON: tombstone every live row the backup lacks, and
   * upsert every live backup row under its OWN id with a stamp strictly after any prior copy — all
   * in ONE commit, so the restore PROPAGATES, survives the next snapshot, and plan items that link
   * to a place by id still find it (D-671).
   */
  restoreMyPlaces(backup: MyPlace[]): boolean;
}

// The shared hydrate/listen/commit skeleton, instantiated once for the my-places domain WITH its
// SyncPort. The factory's commit tail fires `placesSyncPort.push(prev, next)` fire-and-forget AFTER
// the local save + dispatch; the push self-gates on `isTripRemoteConfigured()` + an active traveler
// behind a dynamic import, so the dormant build pulls no firebase.
const useMyPlacesStore = createReactiveStore<MyPlace[]>({
  eventName: MY_PLACES_CHANGED_EVENT,
  storageKeys: () => [keyFor('myPlaces')],
  storage: myPlacesStoragePort,
  sync: placesSyncPort,
});

// Sync gate + actor (firebase-free, dormant-safe — mirrors use-docs, but on the TRIP-scoped gate).
function syncEnabled(): boolean {
  return isTripRemoteConfigured();
}
function actor(): string {
  return getActiveTraveler()?.name ?? getUserName() ?? '';
}

/** Generate a collision-resistant id without a new dependency (crypto.randomUUID when available). */
function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useMyPlaces(): MyPlacesStore {
  const { value: rows, hydrated, commit } = useMyPlacesStore();

  // Tombstones are a transport concern; the UI only ever sees live places. Identity-stable when
  // nothing changed, so the card grid does not re-render on an unrelated commit.
  const places = useMemo(() => rows.filter((p) => p.deleted !== true), [rows]);

  const add = useCallback(
    (input: NewPlaceInput) => {
      // Undo hands back the whole removed row; `rest` carries the fields this build doesn't know.
      const { rev: _rev, hlc: _hlc, deleted: _del, sourceUrl, resolvedUrl, lat, lng, note, ...rest } =
        input as NewPlaceInput & Partial<MyPlace>;
      void _rev; void _hlc; void _del;
      const place: MyPlace = {
        ...rest,
        id: input.id ?? newId(),
        name: input.name,
        legId: input.legId,
        addedAt: input.addedAt ?? new Date().toISOString(),
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(resolvedUrl ? { resolvedUrl } : {}),
        ...(typeof lat === 'number' ? { lat } : {}),
        ...(typeof lng === 'number' ? { lng } : {}),
        ...(note ? { note } : {}),
      };
      if (!syncEnabled()) {
        return commit((current) => addPlace(current, place));
      }
      const now = realClock.now().getTime();
      const name = actor();
      return commit((current) => {
        // Advance from ANY prior row with this id — including a TOMBSTONE. That is what makes
        // undo-of-delete work: `hlcSendOrLocal` guarantees the new stamp is STRICTLY greater than
        // the tombstone's, so the restored row wins the merge. A fresh id has no prior and starts
        // at rev 1. (Seeding a re-add with `firstSyncStamp` would tie the tombstone on a same-ms
        // undo, and a tie keeps the tombstone — the restore would silently bounce.)
        const prior = current.find((p) => p.id === place.id);
        const stamped: MyPlace = {
          ...place,
          ...(prior ? nextSyncStamp(prior, now, name) : firstSyncStamp(now, name)),
        };
        return addPlace(current, stamped);
      });
    },
    [commit],
  );

  const remove = useCallback(
    (id: string) => {
      if (!syncEnabled()) {
        commit((current) => removePlace(current, id));
        return;
      }
      const now = realClock.now().getTime();
      const name = actor();
      // TOMBSTONE, not a physical filter: a removed row must stay removed after the next remote
      // snapshot. `deleted:true` + an advanced hlc is the itinerary's `stampSyncDeleted` discipline
      // applied to a `MyPlace` (that helper is `ItineraryItem`-typed; the rev/hlc math it uses is
      // the shared `nextSyncStamp` primitive called here).
      commit((current) =>
        current.map((p) => (p.id === id ? { ...p, deleted: true, ...nextSyncStamp(p, now, name) } : p)),
      );
    },
    [commit],
  );

  const restoreMyPlaces = useCallback(
    (backup: MyPlace[]) => {
      // DORMANT: a plain local overwrite — there is no sync to unwind, byte-identical to a
      // savePlans-style replace. SYNC ON: tombstone-replace in ONE commit (mirrors restorePlans /
      // restoreExpenses).
      if (!syncEnabled()) {
        return commit(() => backup);
      }
      const name = actor();
      return commit((current) => {
        // Ids are KEPT (D-671): a plan item links to its place by `sourceId: 'myplace-'+id`, so a
        // reminted id orphans every "added to plan" link. Same-id upsert stamped strictly after any
        // prior row (live or tombstone) is the undo-of-delete path in `add` above.
        const live = backup.filter((p) => p.deleted !== true);
        const keep = new Set(live.map((p) => p.id));
        // (a) Tombstone every current live row the backup doesn't have (issue #239).
        let next = current.map((p) => {
          if (p.deleted === true || keep.has(p.id)) return p;
          return { ...p, deleted: true, ...nextSyncStamp(p, realClock.now().getTime(), name) };
        });
        // (b) Upsert each live backup row under its own id.
        for (const p of live) {
          const { rev: _rev, hlc: _hlc, deleted: _del, ...content } = p;
          void _rev; void _hlc; void _del;
          const prior = next.find((c) => c.id === p.id) ?? p;
          next = addPlace(next, { ...content, ...nextSyncStamp(prior, realClock.now().getTime(), name) });
        }
        return next;
      });
    },
    [commit],
  );

  return { places, hydrated, addPlace: add, removePlace: remove, restoreMyPlaces };
}

/** Coordinates for plan items added from a saved place, keyed by the item's `sourceId`. */
export function usePlacePins() {
  const { value } = useMyPlacesStore();
  // Keyed by content: a new map on every places event would make an open map fit its route again.
  const key = JSON.stringify([...placePins(value)]);
  return useMemo(() => new Map(JSON.parse(key)) as ReturnType<typeof placePins>, [key]);
}

// Re-exported so tests/callers can compare byte-transport values directly.
export { loadMyPlaces, saveMyPlaces };
