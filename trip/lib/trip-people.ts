'use client';

import { useSyncExternalStore } from 'react';
import { firstChars, UNSAFE_CHARS } from '@/core/text';
import { getTripId } from './firebase-config';

/** A trip's roster: uid to display name, '' for someone with no stored name. Filled by lib/people-remote. */
export type TripPeople = { tripId: string; me: string; names: ReadonlyMap<string, string> };

const NOBODY: TripPeople = { tripId: '', me: '', names: new Map() };
const listeners = new Set<() => void>();
const byTrip = new Map<string, TripPeople>();

/** A name as it is shown and stored, or '' when nothing visible is left. Names come from other people. */
export function personName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const name = firstChars(raw.replace(UNSAFE_CHARS, ' ').trim(), 24).trim();
  return /[^\s\p{Default_Ignorable_Code_Point}]/u.test(name) ? name : '';
}

export function setTripPeople(next: TripPeople): void {
  byTrip.set(next.tripId, next);
  listeners.forEach((notify) => notify());
}

/** The open trip's people unless another trip is asked for. */
export function getTripPeople(tripId = getTripId()): TripPeople {
  return (tripId && byTrip.get(tripId)) || NOBODY;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function useTripPeople(tripId?: string): TripPeople {
  return useSyncExternalStore(subscribe, () => getTripPeople(tripId), () => NOBODY);
}
