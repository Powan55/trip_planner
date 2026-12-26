import { getActiveTripId } from '@/core/storage/gateway';
import { listKnownTrips } from '@/core/trips/registry';

/** Download name for the open trip: its name in lower case with dashes, then `suffix`. */
export function tripFileName(suffix: string): string {
  const id = getActiveTripId();
  const name = listKnownTrips().find((t) => t.id === id)?.name ?? '';
  // Marks stay too: Devanagari and Arabic vowel signs are not letters.
  const words = name.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
  const slug = [...words.join('-')].slice(0, 40).join('').replace(/-$/, '');
  return `${slug || 'trip'}-${suffix}`;
}
