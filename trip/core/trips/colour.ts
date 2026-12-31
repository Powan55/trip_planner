/** The order and the calculation below are permanent: a trip with no colour of its own gets one from its id. */
export const TRIP_COLOURS = ['vermilion', 'blue', 'green', 'ochre', 'magenta', 'teal', 'violet'] as const;

export type TripColour = (typeof TRIP_COLOURS)[number];

/** Not TRIP_COLOURS.length: a longer list must not change the colour of existing trips. */
const FALLBACK_COUNT = 7;

/** The trip's stored colour if this version knows it, else one worked out from its id. Never written back. */
export function tripColour(trip: { id: string; config?: { colour?: string } }): TripColour {
  const known = TRIP_COLOURS.find((name) => name === trip.config?.colour);
  if (known) return known;
  let h = 0;
  for (let i = 0; i < trip.id.length; i++) h = (h * 31 + trip.id.charCodeAt(i)) >>> 0;
  return TRIP_COLOURS[h % FALLBACK_COUNT];
}

/** The colour for a new trip: the one unused longest by the trips there are, never used first. */
export function nextTripColour(trips: { id: string; joinedAt: number; config?: { colour?: string } }[]): TripColour {
  const used = [...trips].sort((a, b) => a.joinedAt - b.joinedAt).map(tripColour);
  return TRIP_COLOURS.reduce((best, name) => (used.lastIndexOf(name) < used.lastIndexOf(best) ? name : best));
}
