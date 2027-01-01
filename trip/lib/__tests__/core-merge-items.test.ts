import { describe, it, expect } from 'vitest';
import {
  mergeItems,
  resolvePair,
  gcTombstoneRows,
  fieldKey,
  DEFAULT_GC_HORIZON_MS,
  type SyncedRow,
  type MergePolicy,
} from '@/core/sync/merge-items';
import { serialize, type Hlc } from '@/core/sync/hlc';

/**
 * The id-keyed row merge (`core/sync/merge-items.ts`, D-149). This is the
 * generalization `mergeDay` now delegates to; here it is exercised DIRECTLY over a minimal
 * `SyncedRow` (id + rev/hlc/deleted) so the merge algebra is proven independent of the itinerary
 * `DayPlan` wrapper — the same algebra expenses reuse. Covers: concurrent add/edit/delete
 * convergence, HLC tie-break, tombstone-beats-stale-edit, non-vacuity, commutativity + idempotence.
 */

interface Row extends SyncedRow {
  id: string;
  label: string;
}

const H = (pt: number, ct: number, actor: string): Hlc => ({ pt, ct, actor });

function row(id: string, hlc: Hlc, extra: Partial<Row> = {}): Row {
  return { id, label: `row-${id}`, rev: 1, hlc: serialize(hlc), deleted: false, ...extra };
}

function rowMap(rows: Row[]): Map<string, Row> {
  return new Map(rows.map((r) => [r.id, r]));
}

// mulberry32 PRNG for the reproducible property test.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('mergeItems — concurrent add: different ids on each side both survive (the headline fix)', () => {
  it('local adds A, remote adds B → merged set has both', () => {
    const merged = mergeItems([row('A', H(100, 0, 'L'))], [row('B', H(200, 0, 'R'))]);
    expect(merged.map((r) => r.id).sort()).toEqual(['A', 'B']);
  });
});

describe('gcTombstoneRows — the id-keyed GC analog for expenses (D-153): prunes old, keeps live+recent', () => {
  const now = 1_000_000_000_000;

  it('drops a tombstone older than the horizon that no live row references', () => {
    const oldPt = now - DEFAULT_GC_HORIZON_MS - 1;
    const rows = [
      row('LIVE', H(now, 0, 'a')),
      row('OLDGHOST', H(oldPt, 0, 'a'), { deleted: true }),
    ];
    expect(gcTombstoneRows(rows, now).map((r) => r.id)).toEqual(['LIVE']);
  });

  it('KEEPS a recent tombstone (inside the horizon) so it can still propagate', () => {
    const recentPt = now - 1000;
    const rows = [row('RECENTGHOST', H(recentPt, 0, 'a'), { deleted: true })];
    expect(gcTombstoneRows(rows, now).map((r) => r.id)).toEqual(['RECENTGHOST']);
  });

  it('NEVER drops a live row, however old its stamp (structurally unable to lose a live row)', () => {
    const ancient = now - DEFAULT_GC_HORIZON_MS * 10;
    const rows = [row('ANCIENTLIVE', H(ancient, 0, 'a'), { deleted: false })];
    expect(gcTombstoneRows(rows, now).map((r) => r.id)).toEqual(['ANCIENTLIVE']);
  });

  it('KEEPS an old tombstone that IS referenced by a live row of the same id', () => {
    const oldPt = now - DEFAULT_GC_HORIZON_MS - 1;
    const rows = [
      row('A', H(now, 0, 'a'), { deleted: false }),
      row('A', H(oldPt, 0, 'a'), { deleted: true }),
    ];
    expect(gcTombstoneRows(rows, now)).toHaveLength(2);
  });

  it('empty/absent input is a safe no-op', () => {
    expect(gcTombstoneRows([], now)).toEqual([]);
  });

  it('#532: KEEPS an old tombstone referenced only by a LIVE row in a sibling chunk (otherLiveIds)', () => {
    const oldPt = now - DEFAULT_GC_HORIZON_MS - 1;
    const rows = [row('MOVED', H(oldPt, 0, 'a'), { deleted: true })]; // this chunk's own set has no live row for it
    expect(gcTombstoneRows(rows, now, DEFAULT_GC_HORIZON_MS, new Set(['MOVED']))).toHaveLength(1);
  });

  it('#532: still drops an old tombstone whose id is live in NEITHER this chunk NOR otherLiveIds', () => {
    const oldPt = now - DEFAULT_GC_HORIZON_MS - 1;
    const rows = [row('GONE', H(oldPt, 0, 'a'), { deleted: true })];
    expect(gcTombstoneRows(rows, now, DEFAULT_GC_HORIZON_MS, new Set(['OTHER']))).toEqual([]);
  });

  it('#238: a fast device clock (nowPt run far ahead) does NOT prune a tombstone the document\'s own newest stamp still calls recent', () => {
    const fastNowPt = now + DEFAULT_GC_HORIZON_MS * 2; // device clock reads ~60 days ahead of reality
    const recentPt = now - 1000; // 1s before the document's own newest real stamp
    const rows = [
      row('LIVE', H(now, 0, 'a')), // the document's own newest stamp
      row('RECENTGHOST', H(recentPt, 0, 'a'), { deleted: true }),
    ];
    // Naive `nowPt - horizon` would blow the cutoff open to `now + horizon` and drop RECENTGHOST.
    // Capped to the document's own newest stamp (`now`), the tombstone is still within the horizon.
    expect(gcTombstoneRows(rows, fastNowPt).map((r) => r.id).sort()).toEqual(['LIVE', 'RECENTGHOST']);
  });

  it('#238: a fast device clock still GCs a tombstone genuinely older than the horizon relative to the document\'s own newest stamp', () => {
    const fastNowPt = now + DEFAULT_GC_HORIZON_MS * 2;
    const oldPt = now - DEFAULT_GC_HORIZON_MS - 1;
    const rows = [row('LIVE', H(now, 0, 'a')), row('OLDGHOST', H(oldPt, 0, 'a'), { deleted: true })];
    expect(gcTombstoneRows(rows, fastNowPt).map((r) => r.id)).toEqual(['LIVE']);
  });
});

describe('mergeItems — concurrent edit: same id, higher HLC wins (deterministic, arg-order-free)', () => {
  it('remote higher HLC → remote content wins; loser fully replaced', () => {
    const local = [row('A', H(100, 0, 'L'), { label: 'old' })];
    const remote = [row('A', H(300, 0, 'R'), { label: 'new' })];
    expect(mergeItems(local, remote)[0].label).toBe('new');
    expect(mergeItems(remote, local)[0].label).toBe('new'); // commutative on the collision
  });

  it('equal pt+ct → higher ACTOR string wins (final deterministic tie-break)', () => {
    const a = [row('A', H(100, 0, 'actorA'), { label: 'fromA' })];
    const b = [row('A', H(100, 0, 'actorB'), { label: 'fromB' })];
    expect(mergeItems(a, b)[0].label).toBe('fromB'); // 'actorB' > 'actorA'
    expect(mergeItems(b, a)[0].label).toBe('fromB');
  });
});

describe('mergeItems — tombstone beats a STALE live edit; a STRICTLY-LATER edit resurrects', () => {
  it('a tombstone with the higher HLC keeps a lower-HLC live edit deleted (delete wins)', () => {
    const deleted = [row('A', H(300, 0, 'L'), { deleted: true })];
    const staleEdit = [row('A', H(100, 0, 'R'), { deleted: false, label: 'stale' })];
    const merged = mergeItems(deleted, staleEdit);
    expect(merged.filter((r) => r.deleted !== true)).toHaveLength(0); // hidden from the live view
    expect(rowMap(merged).get('A')!.deleted).toBe(true);
  });

  it('a strictly-later live edit (higher HLC) resurrects the item (policy hlc default)', () => {
    const deleted = [row('A', H(100, 0, 'L'), { deleted: true })];
    const laterEdit = [row('A', H(500, 0, 'R'), { deleted: false, label: 'restored' })];
    const merged = mergeItems(deleted, laterEdit);
    expect(merged[0].deleted).toBe(false);
    expect(merged[0].label).toBe('restored');
  });

  it("policy 'always' → any tombstone beats any concurrent edit regardless of HLC", () => {
    const policy: MergePolicy = { deleteWins: 'always' };
    const deleted = [row('A', H(100, 0, 'L'), { deleted: true })];
    const laterEdit = [row('A', H(999, 0, 'R'), { deleted: false })];
    expect(mergeItems(deleted, laterEdit, policy)[0].deleted).toBe(true);
    expect(mergeItems(laterEdit, deleted, policy)[0].deleted).toBe(true);
  });
});

describe('mergeItems — NON-VACUOUS: a wrong-HLC expectation actually fails', () => {
  it('the LOWER-HLC edit does NOT win (guards against a merge that ignores hlc)', () => {
    const lower = [row('A', H(100, 0, 'L'), { label: 'lower' })];
    const higher = [row('A', H(200, 0, 'R'), { label: 'higher' })];
    const merged = mergeItems(lower, higher);
    // If the merge were vacuous (e.g. always kept `local`), this assertion would fail.
    expect(merged[0].label).toBe('higher');
    expect(merged[0].label).not.toBe('lower');
  });
});

describe('mergeItems — ordering: live rows hlc-asc, tombstones appended (id tie-break)', () => {
  it('merged live rows are sorted by winning hlc ascending; tombstones trail', () => {
    const local = [row('C', H(300, 0, 'x')), row('GHOST', H(50, 0, 'x'), { deleted: true })];
    const remote = [row('A', H(100, 0, 'x')), row('B', H(200, 0, 'x'))];
    const merged = mergeItems(local, remote);
    expect(merged.filter((r) => !r.deleted).map((r) => r.id)).toEqual(['A', 'B', 'C']);
    expect(merged.map((r) => r.id)).toEqual(['A', 'B', 'C', 'GHOST']);
  });
});

describe('mergeItems — COMMUTATIVITY + IDEMPOTENCE (the convergence proof)', () => {
  it('over 500 randomized row-set pairs: merge(a,b) ≡ merge(b,a) AND merge is idempotent', () => {
    const r = rng(9182);
    const ids = ['A', 'B', 'C', 'D', 'E'];
    const actors = ['u1', 'u2', 'u3'];
    const randRow = (id: string): Row =>
      row(id, H(Math.floor(r() * 6), Math.floor(r() * 3), actors[Math.floor(r() * actors.length)]), {
        deleted: r() < 0.25,
        label: `l-${id}-${Math.floor(r() * 1000)}`,
      });
    const randSet = (): Row[] => ids.filter(() => r() < 0.6).map(randRow);

    let commutativeFailures = 0;
    let idempotenceFailures = 0;
    for (let trial = 0; trial < 500; trial++) {
      const a = randSet();
      const b = randSet();
      const ab = mergeItems(a, b);
      const ba = mergeItems(b, a);
      const key = (m: Row[]) => JSON.stringify([...rowMap(m).entries()].sort());
      if (key(ab) !== key(ba)) commutativeFailures++;
      if (key(mergeItems(a, ab)) !== key(ab)) idempotenceFailures++;
    }
    expect(commutativeFailures).toBe(0);
    expect(idempotenceFailures).toBe(0);
  });
});

describe('resolvePair — the extracted per-id resolver is exported + generic', () => {
  it('picks the higher-HLC row for a same-id collision (the whole conflict decision)', () => {
    const a = row('A', H(100, 0, 'L'), { label: 'a' });
    const b = row('A', H(200, 0, 'R'), { label: 'b' });
    expect(resolvePair(a, b, { deleteWins: 'hlc' }).label).toBe('b');
    expect(resolvePair(b, a, { deleteWins: 'hlc' }).label).toBe('b');
  });
});

describe('resolvePair — equal-HLC tie: the row with the strictly richer key set wins (#138, D-376)', () => {
  const POLICY: MergePolicy = { deleteWins: 'hlc' };
  const HLC = H(100, 0, 'shared');
  // A peer's row carrying a key this build cannot name, and the copy this device re-read from its
  // own strict-sanitized storage — same id, same hlc, one key apart. That is the real collision:
  // `saveExpenses`/`saveDocs` strip the key on the way to disk, `commit()` re-reads the stripped
  // row, and the push merges it against the peer's richer copy at an unchanged hlc.
  const rich = { ...row('A', HLC), currency: 'NPR' } as Row & { currency?: string };
  const stripped = row('A', HLC) as Row & { currency?: string };

  it('the richer row wins in BOTH argument orders (push order and apply order)', () => {
    expect(resolvePair(rich, stripped, POLICY).currency).toBe('NPR');
    expect(resolvePair(stripped, rich, POLICY).currency).toBe('NPR');
    expect(mergeItems([stripped], [rich])[0].currency).toBe('NPR');
    expect(mergeItems([rich], [stripped])[0].currency).toBe('NPR');
  });

  it('holds wherever the new key SORTS — the fingerprint order diverges differently either side', () => {
    // A key sorting BEFORE the shared ones diverges at its own name; one sorting after diverges at
    // ',' (0x2C) vs the closing ']' (0x5D). Both used to rank the richer row LOWER.
    for (const key of ['aaFirst', 'zzLast']) {
      const more = { ...row('A', HLC), [key]: 1 } as Row;
      const less = row('A', HLC);
      expect(resolvePair(more, less, POLICY)).toHaveProperty(key);
      expect(resolvePair(less, more, POLICY)).toHaveProperty(key);
    }
  });

  it('NON-VACUOUS: the plain fingerprint order would pick the STRIPPED row', () => {
    // Pin the property the fix exists for. If this ever flips, the superset branch is dead code and
    // the tie-break above proves nothing.
    const fp = (r: object) => JSON.stringify(Object.entries(r).sort(([x], [y]) => (x < y ? -1 : 1)));
    expect(fp(rich) < fp(stripped)).toBe(true);
  });

  it('neither a superset (each holds a key the other lacks) → the fingerprint order, still commutative', () => {
    const a = { ...row('A', HLC), fromA: 1 } as Row;
    const b = { ...row('A', HLC), fromB: 1 } as Row;
    expect(resolvePair(a, b, POLICY)).toEqual(resolvePair(b, a, POLICY));
  });

  it('the tombstone bias still returns FIRST — a richer live row does not resurrect a delete', () => {
    const ghost = row('A', HLC, { deleted: true });
    const richLive = { ...row('A', HLC, { deleted: false }), currency: 'NPR' } as Row;
    expect(resolvePair(richLive, ghost, POLICY).deleted).toBe(true);
    expect(resolvePair(ghost, richLive, POLICY).deleted).toBe(true);
  });

  it('COMMUTATIVE over 500 randomized key-set collisions at colliding HLCs', () => {
    const r = rng(4471);
    const extras = ['aaFirst', 'currency', 'tags', 'zzLast'];
    const randRow = (id: string): Row => {
      const base = row(id, H(Math.floor(r() * 2), 0, 'shared'), { deleted: r() < 0.25, label: 'same' });
      for (const k of extras) if (r() < 0.5) (base as unknown as Record<string, unknown>)[k] = 1;
      return base;
    };
    let failures = 0;
    for (let trial = 0; trial < 500; trial++) {
      const a = randRow('A');
      const b = randRow('A');
      const ab = resolvePair(a, b, POLICY);
      const ba = resolvePair(b, a, POLICY);
      if (JSON.stringify(Object.entries(ab).sort()) !== JSON.stringify(Object.entries(ba).sort())) failures++;
    }
    expect(failures).toBe(0);
  });
});

describe('mergeItems — done state merges apart from the body winner (#541, D-569)', () => {
  type DoneRow = Row & { done?: boolean; doneBy?: string; doneAt?: string; notes?: string; checked?: boolean; note?: string };
  const T1 = serialize(H(100, 0, 'A'));
  const T2 = serialize(H(200, 0, 'B'));
  const T3 = serialize(H(300, 0, 'A'));
  const base: DoneRow = { id: 'x', label: 'x', rev: 1, hlc: serialize(H(50, 0, 'A')) };
  const both = (a: DoneRow, b: DoneRow) => [mergeItems([a], [b])[0], mergeItems([b], [a])[0]];

  it('A ticks at t1, B edits notes at t2 → merged row keeps both', () => {
    const a: DoneRow = { ...base, hlc: T1, doneHlc: T1, done: true, doneBy: 'A', doneAt: 'iso' };
    // a current build's notes edit freezes doneHlc at the pre-edit key
    const b: DoneRow = { ...base, hlc: T2, doneHlc: base.hlc, notes: 'gate 4' };
    for (const m of both(a, b)) {
      expect(m).toMatchObject({ notes: 'gate 4', done: true, doneBy: 'A', doneAt: 'iso', hlc: T2 });
    }
  });

  it('an unstamped row (older build) with a newer hlc wins the done state over an older stamp', () => {
    const tick: DoneRow = { ...base, hlc: T1, doneHlc: T1, checked: true };
    const oldBuildUntick: DoneRow = { ...base, hlc: T2, checked: false };
    for (const m of both(tick, oldBuildUntick)) expect(m.checked).toBe(false);
  });

  it('an untick newer than the tick wins and clears the attribution', () => {
    const tick: DoneRow = { ...base, hlc: T2, doneHlc: T1, done: true, doneBy: 'A', doneAt: 'iso', notes: 'n' };
    const untick: DoneRow = { ...base, hlc: T3, doneHlc: T3, done: false };
    for (const m of both(tick, untick)) {
      expect(m.done).toBe(false);
      expect('doneBy' in m || 'doneAt' in m).toBe(false);
    }
    // untick older than the tick loses even when its row body is newer
    const staleUntick: DoneRow = { ...base, hlc: T3, doneHlc: serialize(H(90, 0, 'B')), done: false };
    for (const m of both(tick, staleUntick)) expect(m).toMatchObject({ done: true, doneBy: 'A' });
  });

  it('a newer tombstone stays deleted and carries the tick', () => {
    const a: DoneRow = { ...base, hlc: T1, doneHlc: T1, done: true };
    const b: DoneRow = { ...base, hlc: T2, notes: 'n' };
    const tomb: DoneRow = { ...base, hlc: T3, deleted: true };
    expect(mergeItems(mergeItems([a], [b]), [tomb])[0]).toMatchObject({ deleted: true, hlc: T3 });
    expect(mergeItems([tomb], [a], { deleteWins: 'always' })[0]).toEqual({ ...tomb, done: true, doneHlc: T1 });
  });

  it('a resurrecting edit takes the newer done state from the tombstone', () => {
    const tomb: DoneRow = { ...base, hlc: T2, doneHlc: T2, deleted: true, done: true, doneBy: 'A' };
    const edit: DoneRow = { ...base, hlc: T3, doneHlc: T1, done: false, notes: 'back' };
    for (const m of both(tomb, edit)) {
      expect(m).toEqual({ ...edit, done: true, doneBy: 'A', doneHlc: T2 });
    }
  });

  it('a tick taken from an unstamped row keeps its own key', () => {
    const a: DoneRow = { ...base, hlc: T1, done: true };
    const b: DoneRow = { ...base, hlc: T3, doneHlc: base.hlc, notes: 'n' };
    for (const m of both(a, b)) expect(m).toMatchObject({ done: true, doneHlc: T1 });
    for (const m of both(a, { ...b, deleted: true })) expect(m).toMatchObject({ deleted: true, doneHlc: T1 });
  });

  it('docs rows: the checked flag joins the same way', () => {
    const a: DoneRow = { ...base, hlc: T1, doneHlc: T1, checked: true };
    const b: DoneRow = { ...base, hlc: T2, doneHlc: base.hlc, checked: false, note: 'P123' };
    for (const m of both(a, b)) expect(m).toMatchObject({ checked: true, note: 'P123' });
  });
});

describe('mergeItems — different fields of one row merge per field group (#847, D-705)', () => {
  type FRow = Row & { notes?: string; time?: string; startMinutes?: number; title?: string };
  const T0 = serialize(H(50, 0, 'A'));
  const T1 = serialize(H(100, 0, 'A'));
  const T2 = serialize(H(200, 0, 'B'));
  const T3 = serialize(H(300, 0, 'A'));
  const all = (v: string) => ({ title: v, time: v, duration: v, notes: v, location: v });
  const base: FRow = { id: 'x', label: 'x', rev: 1, hlc: T0, notes: 'old', time: '9:00', startMinutes: 540 };
  const both = (a: FRow, b: FRow) => [mergeItems([a], [b])[0], mergeItems([b], [a])[0]] as FRow[];

  it('A edits notes, B edits time → merged row keeps both, either argument order', () => {
    const a: FRow = { ...base, hlc: T1, notes: 'gate 4', fieldHlc: { ...all(T0), notes: T1 } };
    const b: FRow = { ...base, hlc: T2, time: '10:30', startMinutes: 630, fieldHlc: { ...all(T0), time: T2 } };
    for (const m of both(a, b)) {
      expect(m.notes).toBe('gate 4');
      expect(m.time).toBe('10:30');
      expect(m.startMinutes).toBe(630);
      expect(m.hlc).toBe(T2);
      expect(m.fieldHlc).toEqual({ ...all(T0), notes: T1, time: T2 });
    }
  });

  it('same group edited on both sides: the later stamp wins, as before', () => {
    const a: FRow = { ...base, hlc: T1, notes: 'a', fieldHlc: { ...all(T0), notes: T1 } };
    const b: FRow = { ...base, hlc: T2, notes: 'b', fieldHlc: { ...all(T0), notes: T2 } };
    for (const m of both(a, b)) expect(m.notes).toBe('b');
  });

  it('time and startMinutes always come from the same row', () => {
    const a: FRow = { ...base, hlc: T3, time: '8:00', startMinutes: 480, fieldHlc: { ...all(T0), time: T3 } };
    const b: FRow = { ...base, hlc: T2, notes: 'n', fieldHlc: { ...all(T0), notes: T2 } };
    for (const m of both(a, b)) expect([m.time, m.startMinutes]).toEqual(['8:00', 480]);
  });

  it('a field cleared on the newer side stays cleared', () => {
    const { notes: _n, ...cleared } = base;
    const a: FRow = { ...cleared, hlc: T2, fieldHlc: { ...all(T0), notes: T2 } };
    const b: FRow = { ...base, hlc: T1, time: '11:00', fieldHlc: { ...all(T0), time: T1 } };
    for (const m of both(a, b)) {
      expect('notes' in m).toBe(false);
      expect(m.time).toBe('11:00');
    }
  });

  it('a row with no fieldHlc compares by its hlc, so an older build whole-row edit beats an older per-field edit', () => {
    const old: FRow = { ...base, hlc: T3, notes: 'from old build', time: '7:00', startMinutes: 420 };
    const cur: FRow = { ...base, hlc: T2, notes: 'newer field edit', fieldHlc: { ...all(T0), notes: T2 } };
    for (const m of both(old, cur)) {
      expect(m.notes).toBe('from old build');
      expect(m.time).toBe('7:00');
    }
    expect(fieldKey(old, 'notes')).toBe(T3);
  });

  it('a tombstone keeps the newest value of each field, and stays deleted', () => {
    const tomb: FRow = { ...base, hlc: T2, deleted: true, fieldHlc: all(T2) };
    const edit: FRow = { ...base, hlc: T1, notes: 'late', fieldHlc: { ...all(T0), notes: T1 } };
    for (const m of both(tomb, edit)) {
      expect(m.deleted).toBe(true);
      expect(m.notes).toBe('old');
    }
    const unedited: FRow = { ...base, hlc: T2, deleted: true };
    for (const m of both(unedited, edit)) {
      expect(m).toMatchObject({ deleted: true, hlc: T2, notes: 'late', fieldHlc: { notes: T1 } });
    }
  });

  it('a deleted row from a domain without field or done stamps gains none', () => {
    const live: FRow = { ...base, hlc: T1, notes: 'a' };
    const tomb: FRow = { ...base, hlc: T2, deleted: true };
    for (const m of both(live, tomb)) expect(m).toEqual(tomb);
  });

  it('rows without fieldHlc on either side merge byte-identically to before', () => {
    const a: FRow = { ...base, hlc: T1, notes: 'a' };
    const b: FRow = { ...base, hlc: T2, time: '10:30' };
    for (const m of both(a, b)) expect(m).toEqual(b);
  });

  it('commutative, associative-in-practice and idempotent over randomized edits', () => {
    const rand = rng(847);
    const groupsKeys = ['title', 'time', 'duration', 'notes', 'location'] as const;
    let n = 0;
    const mk = (): FRow => {
      const pt = 100 + Math.floor(rand() * 5);
      const stamp = serialize(H(pt, 0, rand() < 0.5 ? 'A' : 'B'));
      const fh: Record<string, string> = {};
      const r: FRow = { id: 'x', label: 'x', rev: 1, hlc: stamp, notes: `n${n++}`, time: `t${n}`, startMinutes: n };
      for (const g of groupsKeys) fh[g] = serialize(H(90 + Math.floor(rand() * 15), 0, rand() < 0.5 ? 'A' : 'B'));
      return rand() < 0.2 ? r : { ...r, fieldHlc: fh };
    };
    for (let i = 0; i < 300; i++) {
      const [x, y, z] = [mk(), mk(), mk()];
      const xy = mergeItems([x], [y]);
      expect(mergeItems([y], [x])).toEqual(xy);
      expect(mergeItems([x], xy)).toEqual(xy);
      expect(mergeItems(xy, xy)).toEqual(xy);
      void z;
    }
  });
});
