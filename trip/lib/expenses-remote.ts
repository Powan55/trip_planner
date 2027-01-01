// The expenses remote-sync seam — the read/write
// directions for the EXPENSE domain, mirroring `lib/itinerary-remote.ts` but chunked BY LEG.
//
// The chunk set is `LEGS` from `core/budget/model.ts` — the ACTIVE pack's leg ids, resolved
// once at module load (default pack: `['nepal', 'japan']`; a custom trip: `['main']`). This
// module used to hardcode its own local `['nepal', 'japan']` copy instead of importing the real
// one, so a custom trip's chunk was never a chunk this module recognized: the write side dropped
// it silently (`pushExpenseChunk`'s guard) and the read side never iterated it when building the
// applied row-set (`applySnapshot`'s `for (const leg of LEGS)`), so a first (empty) remote
// snapshot on a custom trip wiped every local expense instead of leaving an unrecognized leg
// alone. D-340. Legs outside `LEGS` that have a remote doc or local rows are chunks too, except that
// a snapshot never creates a doc for one.
//
// WRITE (local → remote): `pushExpenseChunk(current, leg)` performs a merge-aware
// transactional read→merge→set of ONE leg doc `trips/{TRIP_ID}/expenses/{leg}` — the
// `pushDayMerged` analog over `mergeItems`. Invoked ONLY from the outbox
// decorator, which is driven from `commit()`. MUST REJECT on failure so the
// outbox keeps the chunk dirty (the decorator is the swallower).
// READ (remote → local): `subscribeRemoteExpenses` opens `onSnapshot` on the
// `expenses` collection; each chunk's first-snapshot marker is DOC PRESENCE (NOT
// the itinerary trip-doc marker — they coexist). Applies via `saveExpenses()` + the
// `expenses:changed` event DIRECTLY (never `commit()`) so the snapshot path can never
// re-push.
//
// DORMANT-SAFE: firebase is reached ONLY through the shared `getRemote()` (lazy
// dynamic import, gated). This module is itself imported only dynamically (from the outbox
// pushChunk + the provider's gated subscribe), so the dormant build pulls no firebase.
//
// GATED: the caller (outbox enqueue + provider subscribe) checks an active
// traveler before any push/subscribe — a guest never syncs expenses.

'use client';

import { saveExpenses, loadExpenses } from '@/core/budget/storage';
import { sanitizeExpenses, type Expense } from '@/core/budget/expenses';
import { LEGS, isLeg, type Leg } from '@/core/budget/model';
import { EXPENSES_CHANGED_EVENT } from '@/core/storage/events';
import { isSafeTripSegment } from '@/core/storage/gateway';
import { isTripRemoteConfigured, getTripId } from './firebase-config';
import { SHARED_TRIP_ID } from './shared-trip';
import { getSharedRemote, type FirestoreMod } from './firebase-remote';
import { mergeItems, gcTombstoneRows, DEFAULT_GC_HORIZON_MS } from '@/core/sync/merge-items';
import { outboxDirty } from '@/core/sync/outbox';
import { isPermissionDenied } from '@/core/sync/denied';
import { setReadDenied } from '@/core/sync/read-denied';
import { realClock } from './trip-now';
import { compareHlc, parse, seedHlcFromLegacy } from '@/core/sync/hlc';

const hlcOf = (e: Expense) => parse(e.hlc ?? seedHlcFromLegacy());

/**
 * One row per id across legs (#532). A leg change used to leave the old leg's remote copy live, so
 * the per-leg rebuild kept both. Highest hlc wins; on an exact tie the live row wins, because the
 * only cross-leg tie is a move tombstone carrying the moved row's own stamp.
 */
export function dedupeAcrossLegs(rows: Expense[]): Expense[] {
  const byId = new Map<string, Expense>();
  for (const e of rows) {
    const cur = byId.get(e.id);
    if (!cur) { byId.set(e.id, e); continue; }
    const cmp = compareHlc(hlcOf(e), hlcOf(cur));
    if (cmp > 0 || (cmp === 0 && cur.deleted === true && e.deleted !== true)) byId.set(e.id, e);
  }
  return rows.filter((e) => byId.get(e.id) === e);
}

/**
 * Map a raw Firestore expense chunk-doc into its `Expense[]` (defensive: tolerate a partial doc).
 *
 * `sanitizeExpenses` rather than a bare cast, because the cast was a LIE about untrusted bytes: one
 * `null` element written by a peer on an older build (or by anything else with write access) makes
 * `mergeItems` dereference `it.id` and throw. In the snapshot path that is caught and the update is
 * dropped; inside `pushChunkMerged` it rejects the transaction, so that leg's chunk stays dirty and
 * retries FOREVER — a poison row that silently wedges this device's outbox. Same read-boundary
 * discipline `docToPlaceRows` already applies, and the same one `core/budget/storage.ts` applies to
 * local bytes.
 */
export function chunkDocToRows(data: Record<string, unknown>): Expense[] {
  // `keepUnknownKeys` is set HERE and only here on this domain (#138). The merged result of this
  // read is written straight back up by `pushChunkMerged`, so the strict allowlist rebuild dropped
  // a newer client's forward fields before they could reach the write.
  // Retention alone does NOT finish the job: `saveExpenses` sanitizes STRICT on the way to disk, so
  // the row this device later re-reads and pushes is the STRIPPED one at the SAME hlc. What keeps
  // the forward keys is the equal-HLC superset tie-break in `resolvePair` (D-376) — without it the
  // strip wins that collision and erases them again on the next push.
  // The LOCAL entry points (`loadExpenses`/`saveExpenses`, backup, import) stay strict, which is
  // what keeps D-159's zero-egress guarantee structural — a photo ref can only originate locally.
  return Array.isArray(data.items) ? sanitizeExpenses(data.items, { keepUnknownKeys: true }) : [];
}

/**
 * Strip `undefined`-valued fields before writing to Firestore (which rejects `undefined`). Our
 * `Expense` has many optional fields (date/note/rev/hlc/deleted/createdBy/updatedBy) commonly
 * undefined; a JSON round-trip drops them cleanly and is also a defensive deep-clone.
 */
function sanitizeRowsForWrite(rows: Expense[]): Record<string, unknown>[] {
  return JSON.parse(JSON.stringify(rows)) as Record<string, unknown>[];
}

/**
 * Merge-aware transactional write of ONE leg chunk.
 * Reads the current remote leg-doc inside a transaction, `mergeItems` the local leg rows on top,
 * and writes the merged result — so a concurrent same-leg peer write forces a retry that re-merges
 * rather than clobbering. Exported for the wired-behavior unit test (fake Firestore).
 */
export async function pushChunkMerged(
  db: import('firebase/firestore').Firestore,
  fs: Pick<FirestoreMod, 'doc' | 'runTransaction'>,
  leg: Leg,
  localRows: Expense[],
  otherLegRows: Expense[] = [],
  tripId = getTripId(),
): Promise<void> {
  const { doc, runTransaction } = fs;
  const ref = doc(db, 'trips', tripId, 'expenses', leg);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    // The last row was moved off a leg this device does not know, and nothing was ever synced there.
    if (!snap.exists() && localRows.length === 0 && !isLeg(leg)) return;
    const remoteRows: Expense[] = snap.exists() ? chunkDocToRows(snap.data() as Record<string, unknown>) : [];
    // #532: a remote live row this device holds in ANOTHER leg at a newer hlc was moved out of this
    // leg — tombstone it here at the move's stamp, or the old leg keeps it live forever.
    const rows = [...localRows];
    const elsewhere = new Map(otherLegRows.map((e) => [e.id, e]));
    for (const r of remoteRows) {
      const moved = elsewhere.get(r.id);
      if (moved && r.deleted !== true && compareHlc(hlcOf(moved), hlcOf(r)) > 0) {
        rows.push({ ...r, deleted: true, rev: moved.rev, hlc: moved.hlc });
      }
    }
    // GC BOUNDARY ①: prune past-horizon, unreferenced tombstone rows
    // from the MERGED leg before writing — the `pushDayMerged` gc analog over `gcTombstoneRows`.
    // otherLegRows: a live row in ANOTHER leg (a pre-fix stale copy, or #532's own move) must keep
    // this leg's tombstone for the same id from aging out, or GC lets the stale copy resurface.
    const otherLiveIds = new Set(otherLegRows.filter((e) => e.deleted !== true).map((e) => e.id));
    const merged = gcTombstoneRows(mergeItems(remoteRows, rows), realClock.now().getTime(), undefined, otherLiveIds);
    tx.set(ref, { leg, items: sanitizeRowsForWrite(merged) });
  });
}

/**
 * Push ONE expense leg chunk from the CURRENT local state — the `ChunkSync.pushChunk` impl the
 * offline outbox drives. MUST REJECT on failure (getRemote rejects when
 * unreachable; pushChunkMerged rejects on a transport error) so the decorator keeps the chunk
 * dirty. Unlike a day, an EMPTIED leg still writes `items:[]` (a deliberately
 * emptied leg is a real state, not a skip). Gated + lazy firebase stays behind `getRemote()`.
 */
export async function pushExpenseChunk(current: Expense[], leg: string, tripId: string): Promise<void> {
  if (!isLeg(leg) && !isSafeTripSegment(leg)) return; // not usable as a doc id → ack (never a bad write)
  const legRows = current.filter((e) => e.leg === leg);
  const { db, fs } = await getSharedRemote(); // rejects when unreachable → decorator keeps it dirty
  await pushChunkMerged(db, fs, leg, legRows, current.filter((e) => e.leg !== leg), tripId); // rejects on transport error → stays dirty
}

/**
 * Subscribe to remote expense changes (remote → local). Opens ONE `onSnapshot` on
 * `trips/{TRIP_ID}/expenses`. Per-chunk first-snapshot marker = DOC PRESENCE:
 * - chunk PRESENT, first snapshot, leg clean → merge, then drop local rows absent from remote and
 *   older than the GC horizon (#561: a signed-out add is stamped but never queued, so taking remote
 *   verbatim wiped it). Rows this device holds newer than remote are pushed up.
 * - chunk PRESENT, leg dirty → plain merge; the outbox pushes it.
 * - chunk ABSENT → never synced → seed that leg from local rows (push up; local untouched). A leg
 *   this device does not know is kept locally and not seeded.
 * - steady state → `mergeItems(localLeg, remoteLeg)`, applied via `saveExpenses()`+dispatch.
 *
 * Applied DIRECTLY (never `commit()`) so it can never re-push. Gated +
 * lazy + self-degrading: no-op unsubscribe when dormant; any failure → local-only via console.warn,
 * never throws. Returns an unsubscribe fn.
 */
export function subscribeRemoteExpenses(onDead?: () => void): () => void {
  // #10: trip-scoped gate — the default pack is a local-only sample and never opens this.
  if (!isTripRemoteConfigured()) return () => {};

  const tripId = getTripId();
  let cancelled = false;
  // Every save below writes to the active trip, which can move while this listener is open (#1302).
  const gone = () => cancelled || getTripId() !== tripId;
  let firestoreUnsub: (() => void) | null = null;
  let established = false;
  let settingUp = false;
  let firstSnapshotHandled = false;

  let onlineHandler: (() => void) | null = null;
  const removeOnlineHandler = () => {
    if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
    onlineHandler = null;
  };
  const armOnlineRetry = () => {
    if (onlineHandler || cancelled || established || typeof window === 'undefined') return;
    onlineHandler = () => {
      removeOnlineHandler();
      if (cancelled || established) return;
      void attemptSetup();
    };
    window.addEventListener('online', onlineHandler);
  };
  // The caller's reopen timer (#845) replaces the `online` wait; both would double-listen.
  const retry = () => (onDead ? onDead() : armOnlineRetry());

  // Persist + dispatch the resolved rows to the local store (the shared write tail). Writes
  // through the EXISTING persistence and dispatches the EXISTING event DIRECTLY — NOT via
  // commit() — so the snapshot path never re-pushes.
  const persistAndDispatch = (rows: Expense[]) => {
    saveExpenses(rows);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EXPENSES_CHANGED_EVENT));
  };

  // Resolve one snapshot into the new local row-set (per-leg), seeding any absent chunk up.
  const applySnapshot = (
    remoteByLeg: Map<Leg, Expense[]>,
    presentLegs: Set<Leg>,
    first: boolean,
    seedUp: (leg: Leg, rows: Expense[], otherLegRows: Expense[]) => void,
  ) => {
    const local = loadExpenses();
    const nowPt = realClock.now().getTime();
    const dirty = new Set(outboxDirty('expenses'));
    const legs = [...new Set<Leg>([...LEGS, ...presentLegs, ...local.map((e) => e.leg)])];
    const result: Expense[] = [];
    for (const leg of legs) {
      const localLeg = local.filter((e) => e.leg === leg);
      if (!isLeg(leg) && !presentLegs.has(leg)) {
        result.push(...localLeg);
        continue;
      }
      const remoteLeg = remoteByLeg.get(leg) ?? [];
      const others = local.filter((e) => e.leg !== leg);
      // otherLiveIds (#532): a live row this device holds for the SAME id in a sibling leg — from
      // local or from that leg's own remote snapshot — must keep this leg's tombstone from aging
      // out, or GC here lets a pre-fix stale copy elsewhere resurface.
      const otherLiveIds = new Set(
        legs.filter((l) => l !== leg).flatMap((l) => [
          ...local.filter((e) => e.leg === l && e.deleted !== true).map((e) => e.id),
          ...(remoteByLeg.get(l) ?? []).filter((e) => e.deleted !== true).map((e) => e.id),
        ]),
      );
      if (first && !dirty.has(leg)) {
        if (presentLegs.has(leg)) {
          // A row missing from remote and older than the GC horizon may be one whose tombstone was
          // already dropped there. Newer ones are signed-out adds that never reached the outbox
          // (#561), so they stay. Unstamped rows carry no age and stay too.
          const remoteById = new Map(remoteLeg.map((e) => [e.id, e]));
          const cutoff = nowPt - DEFAULT_GC_HORIZON_MS;
          // A malformed hlc parses to pt 0 — no real age, so it stays like an unstamped row.
          const kept = gcTombstoneRows(mergeItems(localLeg, remoteLeg), nowPt, undefined, otherLiveIds).filter((e) => {
            const pt = e.hlc ? parse(e.hlc).pt : 0;
            return remoteById.has(e.id) || !e.hlc || pt === 0 || pt >= cutoff;
          });
          result.push(...kept);
          const newerHere = kept.some((e) => {
            const r = remoteById.get(e.id);
            return !r || compareHlc(hlcOf(e), hlcOf(r)) > 0;
          });
          if (newerHere) seedUp(leg, kept, others);
        } else {
          // Never synced for this leg → seed from local (push up), keep local as-is.
          result.push(...localLeg);
          if (tripId !== SHARED_TRIP_ID) seedUp(leg, localLeg, others);
        }
      } else {
        // Steady-state (or a dirty leg on first snapshot): item-level merge so an unpushed local
        // edit and a peer's edits both survive. GC BOUNDARY ②: prune
        // past-horizon, unreferenced tombstone rows from the MERGED leg before persist.
        result.push(...gcTombstoneRows(mergeItems(localLeg, remoteLeg), nowPt, undefined, otherLiveIds));
      }
    }
    persistAndDispatch(dedupeAcrossLegs(result));
  };

  const attemptSetup = async () => {
    if (gone() || established || settingUp) return;
    settingUp = true;
    try {
      const { db, fs } = await getSharedRemote();
      if (gone() || established) return;
      const { collection, onSnapshot } = fs;
      const expensesCol = collection(db, 'trips', tripId, 'expenses');

      firestoreUnsub = onSnapshot(
        expensesCol,
        (snapshot) => {
          if (gone()) return;
          // #345: any snapshot event reaching here proves this device's read is no longer
          // denied — clear whatever the error path below set (membership granted mid-session,
          // no reload needed). Mirrors itinerary-remote.ts's #271 handling.
          setReadDenied('expenses', false);

          // Skip the echo of our OWN optimistic write (the authoritative server snapshot follows).
          if (snapshot.metadata.hasPendingWrites) return;
          // Defer reconciliation until the first SERVER snapshot (a cache-sourced empty first
          // event would wrongly look like "never synced" — mirrors itinerary hardening).
          if (!firstSnapshotHandled && snapshot.metadata.fromCache) return;

          try {
            const remoteByLeg = new Map<Leg, Expense[]>();
            const presentLegs = new Set<Leg>();
            for (const d of snapshot.docs) {
              presentLegs.add(d.id);
              remoteByLeg.set(d.id, chunkDocToRows(d.data() as Record<string, unknown>));
            }
            const first = !firstSnapshotHandled;
            firstSnapshotHandled = true;
            applySnapshot(remoteByLeg, presentLegs, first, (leg, rows, others) => {
              // Seed an absent chunk, or rows only this device has, up. Best-effort; a failure
              // stays local-only (the local rows are kept, so nothing is lost).
              void pushChunkMerged(db, fs, leg, rows, others, tripId).catch((err) =>
                console.warn('[expenses-remote] chunk seed failed, staying local-only:', err),
              );
            });
          } catch (err) {
            console.warn('[expenses-remote] failed to apply remote snapshot:', err);
          }
        },
        (err) => {
          console.warn('[expenses-remote] snapshot stream error:', err);
          established = false;
          firestoreUnsub = null;
          if (gone()) return;
          // #345: a permission-denied read answers IDENTICALLY on every retry — arming the
          // `online` retry here is the forever-loop, not resilience. Record it and stop; the
          // snapshot handler above clears the flag itself on a later working reconnect.
          if (isPermissionDenied(err)) {
            setReadDenied('expenses', true);
            return;
          }
          retry();
        },
      );

      established = true;
      removeOnlineHandler();
      if (cancelled && firestoreUnsub) {
        firestoreUnsub();
        firestoreUnsub = null;
        established = false;
      }
    } catch (err) {
      console.warn('[expenses-remote] remote sync unavailable, staying local-only:', err);
      if (!gone()) retry();
    } finally {
      settingUp = false;
    }
  };

  void attemptSetup();

  return () => {
    cancelled = true;
    removeOnlineHandler();
    if (firestoreUnsub) {
      firestoreUnsub();
      firestoreUnsub = null;
    }
    established = false;
  };
}
