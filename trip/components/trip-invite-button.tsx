'use client';

import { useEffect, useState } from 'react';
import { UserPlus, Users } from 'lucide-react';
import { DEFAULT_TRIP_ID, wasTripCreatedHere } from '@/core/storage/gateway';
import type { TripMeta } from '@/core/trips/registry';
import { isRemoteConfigured } from '@/lib/firebase-config';
import type { TripRole } from '@/lib/trips-remote';
import TripMembers from '@/components/trip-members';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';

/**
 * Opens a trip's invite links and members: "Invite" for an owner, "Members" for anyone else. Nothing
 * for the built-in trip, or for an old trip that was never opened and so has no members yet.
 */
export default function TripInviteButton({
  trip,
  testId = 'trip-invite',
}: {
  trip: Pick<TripMeta, 'id' | 'name' | 'listOnly'>;
  testId?: string;
}) {
  const { id, name } = trip;
  const shown = isRemoteConfigured() && id !== DEFAULT_TRIP_ID && !trip.listOnly;
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<TripRole | undefined>(() => (wasTripCreatedHere(id) ? 'owner' : undefined));

  // From what this device has read before, so a list of trips costs no server reads. Again after
  // closing, because the view may just have read the list. An owner on a device that never opened the
  // trip sees "Members" until then.
  useEffect(() => {
    if (!shown || open) return;
    let gone = false;
    void import('@/lib/trips-remote')
      .then(({ cachedTripRole }) => cachedTripRole(id))
      .then((known) => {
        if (known && !gone) setRole(known);
      })
      .catch(() => {
        /* keeps the label it has */
      });
    return () => {
      gone = true;
    };
  }, [shown, open, id]);

  if (!shown) return null;
  const owner = role === 'owner';

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          aria-label={owner ? `Invite someone to ${name}` : `Members of ${name}`}
          className="btn btn--2 px-3"
        >
          {owner ? (
            <UserPlus className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Users className="h-4 w-4" aria-hidden="true" />
          )}
          {owner ? 'Invite' : 'Members'}
        </button>
      </SheetTrigger>
      <SheetContent
        data-testid="trip-members-sheet"
        aria-modal="true"
        className="sheet-surface flex h-[100dvh] w-full flex-col gap-0 p-0 sm:max-w-xl"
      >
        <SheetHeader className="shrink-0 space-y-1 border-b-hair border-border px-gut pb-3 pr-16 pt-5 text-left">
          <SheetTitle className="break-words">{name}</SheetTitle>
          <SheetDescription className="text-t-sm">Who is on this trip, and how others join.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-gut py-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {/* Keyed: a list read for one trip must never be acted on for another. */}
          <TripMembers key={id} tripId={id} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
