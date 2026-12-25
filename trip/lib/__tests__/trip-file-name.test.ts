// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { setActiveTripId } from '@/core/storage/gateway';
import { tripFileName } from '@/lib/trip-file-name';

function openTrip(name: string) {
  localStorage.setItem('tripPlannerKnownTrips', JSON.stringify([{ id: 'custom-1', name, joinedAt: 1 }]));
  setActiveTripId('custom-1');
}

describe('tripFileName', () => {
  beforeEach(() => localStorage.clear());

  it('the built-in trip keeps its old file names', () => {
    expect(tripFileName('trip-backup.json.gz')).toBe('nepal-japan-trip-backup.json.gz');
    expect(tripFileName('expenses.csv')).toBe('nepal-japan-expenses.csv');
    expect(tripFileName('itinerary.ics')).toBe('nepal-japan-itinerary.ics');
  });

  it.each([
    ['Harbour Loop', 'harbour-loop-expenses.csv'],
    ['  ../Rome: "2027" / Été?  ', 'rome-2027-été-expenses.csv'],
    ['🏖️🎉', 'trip-expenses.csv'],
    ['رحلة الصيف', 'رحلة-الصيف-expenses.csv'],
    ['हिमाली यात्रा', 'हिमाली-यात्रा-expenses.csv'],
  ])('%s', (name, expected) => {
    openTrip(name);
    expect(tripFileName('expenses.csv')).toBe(expected);
  });

  it('cuts a 200 character name to 40', () => {
    openTrip('a'.repeat(200));
    expect(tripFileName('expenses.csv')).toBe(`${'a'.repeat(40)}-expenses.csv`);
    openTrip(`${'b'.repeat(39)} ${'c'.repeat(160)}`);
    expect(tripFileName('expenses.csv')).toBe(`${'b'.repeat(39)}-expenses.csv`);
  });
});
