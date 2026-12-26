import { describe, it, expect } from 'vitest';
import { selectTonightsStay, stayName } from '@/lib/tonights-stay';
import type { ItineraryItem } from '@/lib/trip-data';

const hotel = (id: string, title: string, startMinutes?: number, extra: Partial<ItineraryItem> = {}): ItineraryItem => ({
  id,
  title,
  category: 'hotel',
  ...(startMinutes === undefined ? {} : { startMinutes }),
  ...extra,
});

const DATES = ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];

function pick(plan: Record<string, ItineraryItem[]>, today: string) {
  return selectTonightsStay((d) => plan[d] ?? [], DATES, today)?.id ?? null;
}

describe('selectTonightsStay', () => {
  const plan = {
    '2026-12-09': [hotel('a', 'Check in to the Thamel hotel', 18 * 60)],
    '2026-12-11': [
      hotel('in-b', 'Check in to the Lake hotel', 14 * 60),
      hotel('out-a', 'Check out of the Thamel hotel', 10 * 60),
    ],
    '2026-12-12': [hotel('out-b', 'Check out of the Lake hotel', 10 * 60)],
  };

  it('carries a check-in across the nights after it', () => {
    expect(pick(plan, '2026-12-09')).toBe('a');
    expect(pick(plan, '2026-12-10')).toBe('a');
  });

  it('switches hotel on a change-over day regardless of stored order', () => {
    expect(pick(plan, '2026-12-11')).toBe('in-b');
  });

  it('is empty after a check-out with no later check-in', () => {
    expect(pick(plan, '2026-12-12')).toBeNull();
  });

  it('is empty before the first check-in and ignores non-hotel and deleted items', () => {
    const p = {
      '2026-12-10': [
        { id: 'x', title: 'Dinner', category: 'food' } as ItineraryItem,
        hotel('gone', 'Check in to a ghost hotel', 600, { deleted: true }),
      ],
    };
    expect(pick(p, '2026-12-10')).toBeNull();
  });

  it('lapses after an endDate', () => {
    const p = { '2026-12-09': [hotel('s', 'Hotel Sakura', 900, { endDate: '2026-12-10' })] };
    expect(pick(p, '2026-12-10')).toBe('s');
    expect(pick(p, '2026-12-11')).toBeNull();
  });
});

describe('booked stays', () => {
  const stay = (id: string, title: string, extra: Partial<ItineraryItem> = {}) => hotel(id, title, 900, { booking: { kind: 'stay' }, ...extra });
  const nights = (p: Record<string, ItineraryItem[]>) => DATES.map((d) => pick(p, d));

  it('without an endDate lasts one night, and so does one with an endDate before its day', () => {
    expect(nights({ '2026-12-10': [stay('s', 'Quay House')] })).toEqual([null, 's', null, null]);
    expect(nights({ '2026-12-10': [stay('s', 'Quay House', { endDate: '2026-12-09' })] })).toEqual([null, 's', null, null]);
  });

  it('lasts through its endDate', () => {
    expect(nights({ '2026-12-09': [stay('s', 'Quay House', { endDate: '2026-12-10' })] })).toEqual(['s', 's', null, null]);
  });

  it('gives the longer stay back after a short side trip', () => {
    const p = {
      '2026-12-09': [stay('base', 'Quay House', { endDate: '2026-12-12' })],
      '2026-12-10': [stay('side', 'Hill Hut')],
    };
    expect(nights(p)).toEqual(['base', 'side', 'base', 'base']);
  });

  it('is not ended by its own name or by a plain check-out item', () => {
    const p = {
      '2026-12-09': [stay('s', 'Checkout Inn', { endDate: '2026-12-11' })],
      '2026-12-10': [hotel('out', 'Check out of the old hotel', 600)],
    };
    expect(nights(p)).toEqual(['s', 's', 's', null]);
  });

  it('counts in any category, and other bookings do not', () => {
    expect(pick({ '2026-12-09': [stay('s', 'Cabin', { category: 'nightlife' })] }, '2026-12-09')).toBe('s');
    expect(pick({ '2026-12-09': [stay('f', 'Night ferry', { category: 'transportation', booking: { kind: 'ferry' } })] }, '2026-12-09')).toBeNull();
  });

  it('ends the plain hotel item before it', () => {
    const p = { '2026-12-09': [hotel('plain', 'Old hotel', 900)], '2026-12-10': [stay('s', 'Quay House')] };
    expect(nights(p)).toEqual(['plain', 's', null, null]);
  });
});

describe('stayName', () => {
  it('drops the check-in verb only', () => {
    expect(stayName(hotel('a', 'Check in to the Thamel hotel'))).toBe('the Thamel hotel');
    expect(stayName(hotel('b', 'Hotel Sakura'))).toBe('Hotel Sakura');
  });
});
