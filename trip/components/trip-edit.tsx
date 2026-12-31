'use client';

import { useEffect, useRef, useState } from 'react';
import { formatDate } from '@/core/dates/trip-dates';
import { dayAnchorStore, shareInboxStore } from '@/core/storage/gateway';
import { PLACEHOLDER_DATE } from '@/core/trips/custom';
import {
  applyRemoteTripMeta,
  editTripConfig,
  getKnownTrip,
  TRIP_DAYS_MAX,
  type TripConfigBlock,
} from '@/core/trips/registry';
import { ProblemText } from '@/components/destination-picker';
import { useItineraryContext } from '@/components/itinerary-provider';
import TripFields from '@/components/trip-fields';
import { isRemoteConfigured } from '@/lib/firebase-config';
import { loadPlans } from '@/lib/itinerary-storage';
import { selectTripBookings } from '@/lib/trip-bookings';
import {
  addDaysIso,
  configToDraft,
  draftProblem,
  editedConfig,
  spanDays,
  type DraftProblem,
  type TripDraft,
} from '@/lib/trip-draft';

const READ_BUDGET_MS = 3000;

/** Fold in the shared copy of the trip, if it answers in time. Never rejects. */
async function readSharedCopy(id: string): Promise<void> {
  if (!isRemoteConfigured() || navigator.onLine === false) return;
  let late = false;
  const read = import('@/lib/trips-remote')
    .then(({ fetchTripMeta }) => fetchTripMeta(id))
    .then((remote) => {
      if (remote && !late) applyRemoteTripMeta(id, remote);
    })
    .catch((err) => console.warn('[trip-edit] could not read the shared copy:', err));
  await Promise.race([read, new Promise((resolve) => setTimeout(resolve, READ_BUDGET_MS))]);
  late = true;
}

/** Map anchors and shared links belong to this device only, so they follow the dates here. */
function moveDeviceDays(newDay: (day: string) => string): void {
  const anchors = dayAnchorStore.get<Record<string, string>>({});
  dayAnchorStore.set(Object.fromEntries(Object.entries(anchors).map(([day, marker]) => [newDay(day), marker])));
  // Straight to storage: the inbox's own save drops every day outside the dates this page loaded.
  const links = shareInboxStore.get<unknown>([]);
  if (!Array.isArray(links)) return;
  shareInboxStore.set(links.map((link) => (typeof link?.day === 'string' ? { ...link, day: newDay(link.day) } : link)));
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Changes the dates of the trip that is open. `onSaved` gets the stored config once the plans have moved. */
export default function TripEdit({
  tripId,
  config,
  onClose,
  onSaved,
}: {
  tripId: string;
  config: TripConfigBlock;
  onClose: () => void;
  onSaved: (config: TripConfigBlock) => Promise<void>;
}) {
  const { plans, moveItemsTo } = useItineraryContext();
  const [draft, setDraft] = useState(() => configToDraft(config));
  /** The person's own choice; without one the plans move when the trip keeps its length. */
  const [move, setMove] = useState<boolean>();
  const [problem, setProblem] = useState<DraftProblem | { field: 'form'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const changedElsewhere = useRef(false);
  const endByHand = useRef(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => titleRef.current?.focus(), []);

  const { stored, undated, start, end } = draft;
  const length = spanDays(start, end);
  const dated = !undated && length >= 1 && length <= TRIP_DAYS_MAX;
  const shift = dated && stored.start ? spanDays(stored.start, start) - 1 : 0;
  const sameLength = shift !== 0 && length === spanDays(stored.start!, stored.end!);
  const moving = shift !== 0 && (move ?? sameLength);
  const newDay = (day: string): string => {
    if (day === PLACEHOLDER_DATE) return dated && !stored.start ? start : day;
    return moving ? addDaysIso(day, shift) : day;
  };

  const planned = plans.flatMap(({ date, items }) => items.map(() => date));
  const withDay = plans.filter((d) => d.date !== PLACEHOLDER_DATE && d.items.length > 0);
  const bookings = selectTripBookings((date) => withDay.find((d) => d.date === date)!.items, withDay.map((d) => d.date)).length;
  const outside = planned
    .map(newDay)
    .filter((day) => (undated ? day !== PLACEHOLDER_DATE : dated && (day < start || day > end))).length;

  const edit = (change: Partial<TripDraft>) => {
    const next = { ...change };
    if (change.end !== undefined) endByHand.current = true;
    // The trip keeps its length until the end is set by hand. A half-typed date is empty or in year 2.
    if (stored.start && !endByHand.current && change.start && change.start >= '1000') {
      next.end = addDaysIso(change.start, spanDays(stored.start, stored.end!) - 1);
    }
    setDraft((d) => ({ ...d, ...next }));
    setProblem(null);
  };

  const close = () => {
    // The stored dates are no longer the ones this page loaded.
    if (changedElsewhere.current) window.location.reload();
    else onClose();
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const found = draftProblem(draft);
    if (found) return setProblem(found);
    if (editedConfig(draft) === stored) return close();
    setProblem(null);
    setSaving(true);
    await readSharedCopy(tripId);
    const now = getKnownTrip(tripId)?.config;
    if (now && now.updatedAt !== stored.updatedAt) {
      changedElsewhere.current = true;
      endByHand.current = false;
      setDraft(configToDraft(now));
      setMove(undefined);
      setSaving(false);
      return setProblem({
        field: 'form',
        text: 'Someone changed this trip while you were editing. Their dates are shown now. Check them and save again.',
      });
    }
    const next = editedConfig(draft, now);
    const kept = next && editTripConfig(tripId, next);
    if (!kept) {
      setSaving(false);
      return setProblem({ field: 'form', text: 'Could not save. Please try again.' });
    }
    const moves = loadPlans().flatMap(({ date, items }) =>
      items
        .filter((item) => item.deleted !== true)
        .map((item) => ({ itemId: item.id, fromDate: date, toDate: newDay(date) })),
    );
    // Refused, for lack of space: the plans keep their days and are listed as outside the dates.
    if ((moving || (dated && !stored.start)) && moveItemsTo(moves)) moveDeviceDays(newDay);
    await onSaved(kept);
  };

  return (
    <form onSubmit={save} data-testid="trip-edit" className="border-y-2 border-border bg-surface-low px-gut py-4">
      <h3 ref={titleRef} tabIndex={-1} className="pr pr--l text-ink-hi outline-none">
        Edit dates
      </h3>
      <div className="mt-3 flex flex-col gap-3">
        <TripFields
          draft={draft}
          onDraft={edit}
          problem={problem}
          fixed
        >
          <div className="flex flex-col gap-1">
            {shift !== 0 && withDay.length > 0 && (
              <>
                <label className="flex min-h-tap cursor-pointer items-center gap-2.5 self-start text-t-body text-ink-hi">
                  <input
                    type="checkbox"
                    checked={moving}
                    onChange={(e) => setMove(e.target.checked)}
                    aria-describedby={bookings > 0 ? 'trip-edit-bookings' : undefined}
                    data-testid="trip-edit-move"
                    className="h-5 w-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                  />
                  Move the plans too, {Math.abs(shift)} {plural(Math.abs(shift), 'day', 'days')}{' '}
                  {shift > 0 ? 'later' : 'earlier'}
                </label>
                {bookings > 0 && (
                  <p id="trip-edit-bookings" className="text-t-sm text-ink-mid">
                    {bookings} of them {plural(bookings, 'is a booking', 'are bookings')}. This does not change the
                    booking itself.
                  </p>
                )}
              </>
            )}
            <p role="status" data-testid="trip-edit-outside" className="text-t-sm text-ink-mid">
              {sameLength && `The trip now ends on ${formatDate(end)}. `}
              {outside === 0
                ? ''
                : undated
                  ? `${outside} ${plural(outside, 'plan keeps its date and is', 'plans keep their dates and are')} listed on Plan.`
                  : `${outside} ${plural(outside, 'plan will be outside the dates. It is', 'plans will be outside the dates. They are')} kept and listed on Plan.`}
            </p>
          </div>
        </TripFields>

        {problem?.field === 'form' && <ProblemText text={problem.text} />}
        <div className="flex flex-wrap gap-2">
          <button type="submit" aria-busy={saving} data-testid="trip-edit-save" className="btn px-4">
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            onClick={close}
            disabled={saving}
            data-testid="trip-edit-cancel"
            className="btn btn--2 px-4"
          >
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}
