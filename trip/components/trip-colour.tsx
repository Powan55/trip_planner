'use client';

import { useLayoutEffect } from 'react';
import { getActiveTripId } from '@/core/storage/gateway';
import { tripColour } from '@/core/trips/colour';
import { getKnownTrip } from '@/core/trips/registry';

/** Puts the open trip's colour name on <html>, where globals.css turns it into --trip. */
export function TripColourAttribute() {
  useLayoutEffect(() => {
    const id = getActiveTripId();
    document.documentElement.dataset.tripColour = tripColour(getKnownTrip(id) ?? { id });
  }, []);
  return null;
}
