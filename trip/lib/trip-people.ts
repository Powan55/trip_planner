'use client';

import { useSyncExternalStore } from 'react';
import { firstChars, UNSAFE_CHARS } from '@/core/text';
import { getTripId } from './firebase-config';

/** The open trip's roster: uid to display name, '' for someone with no stored name. Filled by lib/people-remote. */
export type TripPeople = { tripId: string; me: string; names: ReadonlyMap<string, string> };

const NOBODY: TripPeople = { tripId: '', me: '', names: new Map() };
const listeners = new Set<() => void>();
let current = NOBODY;

/** A name as it is shown and stored, or '' when nothing visible is left. Names come from other people. */
export function personName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const name = firstChars(raw.replace(UNSAFE_CHARS, ' ').trim(), 24).trim();
  return /[^\s\p{Default_Ignorable_Code_Point}]/u.test(name) ? name : '';
}

export function setTripPeople(next: TripPeople): void {
  current = next;
  listeners.forEach((notify) => notify());
}

export function getTripPeople(): TripPeople {
  return current.tripId === getTripId() ? current : NOBODY;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function useTripPeople(): TripPeople {
  return useSyncExternalStore(subscribe, getTripPeople, () => NOBODY);
}
