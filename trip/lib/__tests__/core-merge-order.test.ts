import { describe, it, expect } from 'vitest';
import { DEFAULT_POLICY, doneKey, resolvePair } from '@/core/sync/merge-items';
import {
  reorderSyncStamps,
  stampFieldHlc,
  stampSyncCreated,
  stampSyncDeleted,
  stampSyncUpdated,
} from '@/core/sync/stamp';
import type { ItineraryItem } from '@/lib/trip-data';

// The rows here go through the real stampers, the way hooks/use-itinerary.ts calls them.

const merge = (a: ItineraryItem, b: ItineraryItem) => resolvePair(a, b, DEFAULT_POLICY);

function edit(item: ItineraryItem, patch: Partial<ItineraryItem>, pt: number, actor: string): ItineraryItem {
  const next = stampSyncUpdated({ ...item, ...patch }, pt, actor);
  return { ...next, doneHlc: 'done' in patch ? next.hlc : doneKey(item), fieldHlc: stampFieldHlc(item, next) };
}

function orders<T>(xs: T[]): T[][] {
  if (xs.length < 2) return [xs];
  return xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}

const base = stampSyncCreated(
  { id: 'x', title: 'Dinner', category: 'food', time: '19:00', startMinutes: 1140, notes: 'old' } as ItineraryItem,
  1000,
  'Owner',
);

describe('a delete between two edits does not lose the older edit', () => {
  const revive = edit(base, { title: 'Late dinner' }, 4000, 'C');

  it('keeps a note added before the delete, in every merge order', () => {
    const copies = [edit(base, { notes: 'gate 4' }, 2000, 'A'), stampSyncDeleted(base, 3000, 'B'), revive];
    for (const [a, b, c] of orders(copies)) {
      expect(merge(merge(a, b), c)).toMatchObject({ title: 'Late dinner', notes: 'gate 4' });
      expect(merge(merge(a, b), c).deleted).not.toBe(true);
    }
  });

  it('keeps a tick made before the delete, in every merge order', () => {
    const copies = [edit(base, { done: true, doneBy: 'A' }, 2000, 'A'), stampSyncDeleted(base, 3000, 'B'), revive];
    for (const [a, b, c] of orders(copies)) {
      expect(merge(merge(a, b), c)).toMatchObject({ title: 'Late dinner', done: true, doneBy: 'A' });
    }
  });

  it('keeps the note the deleting person had just changed', () => {
    const deleted = stampSyncDeleted(edit(base, { notes: 'gate 4' }, 2000, 'B'), 3000, 'B');
    for (const [a, b] of orders([deleted, revive])) {
      expect(merge(a, b)).toMatchObject({ title: 'Late dinner', notes: 'gate 4' });
    }
  });

  it('still deletes when no edit is newer', () => {
    const copies = [edit(base, { notes: 'gate 4' }, 2000, 'A'), stampSyncDeleted(base, 3000, 'B'), base];
    for (const [a, b, c] of orders(copies)) expect(merge(merge(a, b), c).deleted).toBe(true);
  });
});

describe('merge order never changes the result', () => {
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('over 1000 random histories of edits, ticks, moves and deletes on four devices', () => {
    const rand = rng(1);
    const pick = (n: number) => Math.floor(rand() * n);
    let revived = 0;
    let n = 0;
    const act = (item: ItineraryItem, actor: string): ItineraryItem => {
      const pt = 1001 + pick(5000);
      if (item.deleted) return item;
      n += 1;
      switch (pick(10)) {
        case 0:
          return edit(item, { notes: `note ${n}` }, pt, actor);
        case 1:
          return edit(item, { title: `title ${n}`, category: 'sightseeing' as ItineraryItem['category'] }, pt, actor);
        case 2:
          return edit(item, { time: `${n}`, startMinutes: n }, pt, actor);
        case 3:
          return edit(item, { notes: undefined }, pt, actor);
        case 4:
          return edit(item, { done: !item.done }, pt, actor);
        case 5:
          return edit(item, { duration: `${n} min`, durationMinutes: n }, pt, actor);
        case 6:
          return edit(item, { booking: { kind: 'flight', number: `${n}` } }, pt, actor);
        case 7:
          return edit(item, { booking: undefined }, pt, actor);
        case 8:
          return reorderSyncStamps([item], pt, actor)[0];
        default:
          return stampSyncDeleted(item, pt, actor);
      }
    };

    for (let trial = 0; trial < 1000; trial++) {
      const devices = ['A', 'B', 'C', 'D'].map((actor) => ({ actor, item: base }));
      for (let step = 0; step < 8; step++) {
        const d = devices[pick(4)];
        d.item = rand() < 0.25 ? merge(d.item, devices[pick(4)].item) : act(d.item, d.actor);
      }
      const copies = devices.map((d) => d.item);
      const [first, ...rest] = orders(copies).map((o) => o.reduce(merge));
      if (copies.some((c) => c.deleted) && !first.deleted) revived += 1;
      for (const other of rest) expect(other).toEqual(first);
      for (const c of copies) expect(merge(first, c)).toEqual(first);
    }
    expect(revived).toBeGreaterThan(100);
  });
});
