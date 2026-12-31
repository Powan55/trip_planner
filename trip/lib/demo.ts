import { utcDayAtOffset, zoneOffsetMin } from '@/core/dates';
import { keyForTrip, openDemo, STORAGE_KEYS, type TripScopedSlot } from '@/core/storage/gateway';
import type { TripMeta } from '@/core/trips/registry';
import { withBasePath } from '@/lib/base-path';
import { addDays } from '@/lib/booking';
import type { TripBackup } from '@/lib/trip-backup';

const DEMO_ID = 'demo';
const VISITOR = 'Maya';

/**
 * Put a fresh demo trip in this tab, on day 4. False when it could not be read or stored. The file
 * writes day N as 2001-01-0N. Caller loads a page afterwards, nothing changes before that.
 */
export async function startDemo(): Promise<boolean> {
  try {
    const res = await fetch(withBasePath('/demo-trip.json'));
    if (!res.ok) return false;
    const text = await res.text();
    const tz = (JSON.parse(text) as TripBackup).trip!.config!.stops![0].tz;
    const now = new Date();
    const start = addDays(utcDayAtOffset(now, zoneOffsetMin(tz, now.getTime()) ?? -now.getTimezoneOffset()), -3);
    const file: TripBackup = JSON.parse(
      text.replace(/2001-01-0([1-6])/g, (_, day: string) => addDays(start, Number(day) - 1)),
    );
    const trips: TripMeta[] = [
      { ...file.trip!, id: DEMO_ID, joinedAt: 0 },
      ...file.log!.map(({ note, ...trip }, i) => ({
        ...trip,
        id: `demo-past-${i + 1}`,
        joinedAt: 0,
        listOnly: true as const,
        ...(note && { note: { text: note, updatedAt: 0 } }),
      })),
    ];
    const slots = Object.entries(file.domains).map(([slot, value]) => [
      keyForTrip(DEMO_ID, slot as TripScopedSlot),
      JSON.stringify(value),
    ]);
    return openDemo(start, {
      ...Object.fromEntries(slots),
      [STORAGE_KEYS.userName]: VISITOR,
      [STORAGE_KEYS.token]: VISITOR,
      [STORAGE_KEYS.activeTrip]: DEMO_ID,
      [STORAGE_KEYS.knownTrips]: JSON.stringify(trips),
      // Seen already: the tour, the Travel Mode suggestion and the install hint.
      [STORAGE_KEYS.firstRunTour]: '1',
      [STORAGE_KEYS.travelMode]: 'seen',
      [STORAGE_KEYS.installHintDismissed]: '1',
    });
  } catch {
    return false;
  }
}
