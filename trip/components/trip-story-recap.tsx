'use client';

import { useEffect, useRef, useState } from 'react';
import { m } from 'framer-motion';
import { BookOpen, Camera, ImageOff, Sparkles, Wallet } from 'lucide-react';
import { formatDateLong } from '@/lib/trip-data';
import { getCityForDate, getCountryForDate, TRIP_DATES, TRIP_DATES_PENDING } from '@/core/dates';
import { getActiveTrip } from '@/core/trips';
import { getTripDayDate } from '@/lib/trip-now';
import { useTravelTick } from '@/lib/travel-tick';
import { useItineraryContext } from '@/components/itinerary-provider';
import { useJournal } from '@/hooks/use-journal';
import { type Mood, type JournalEntry } from '@/core/journal/model';
import { codesToConvert } from '@/core/budget/expenses';
import { summarizePlan, elapsedTripDates, sumExpensesForDate, isPostTrip, type PlanSummary } from '@/core/recap/model';
import { useBudget } from '@/hooks/use-budget';
import { useRates } from '@/hooks/use-rates';
import { useExpenses } from '@/hooks/use-expenses';
import { legCurrency, formatMoney, LEGS, isLeg, type Leg } from '@/core/budget/model';
import { legLabel } from '@/lib/leg-label';
import { usePhotos } from '@/hooks/use-photos';
import { usePhotoObjectUrl } from '@/hooks/use-photo-object-url';
import { useInView } from '@/hooks/use-in-view';
import PhotoLightbox from '@/components/photo-lightbox';
import type { PhotoMeta } from '@/core/photos/model';
import SectionSkeleton from '@/components/section-skeleton';
import type { ItineraryItem } from '@/lib/trip-data';

/**
 * The POST-TRIP STORY: a read-only, scroll-storytelling TEXT recap on its own `/recap`
 * route (separate from the compact home `TripRecap` card island, `components/trip-recap.tsx`,
 * which stays untouched — a prose narrative is a different presentation over the SAME pure data
 * layer, read-only). Reuses `core/recap/model.ts`'s pure functions and mirrors the read
 * hooks `trip-recap.tsx` already established; adds nothing new to the persisted domains.
 *
 * Two states, gated on `isPostTrip(nowDateStr)` (the pure fn takes the already-
 * resolved clock string; the clock read itself stays here, the I/O boundary):
 * - POST-TRIP: the full chronological (Dec 9 -> Jan 9, oldest-first — a narrative reads
 * forward, the OPPOSITE order of the home card's most-recent-first) day-by-day story, opening
 * with a trip-level summary and closing with a sign-off.
 * - PRE/IN-TRIP: a tasteful "your story unlocks after the trip" state — never a half-built
 * story for a direct-URL visitor mid-trip.
 *
 * Reduced motion: the global `<MotionConfig reducedMotion="user">` (`theme-provider.tsx`)
 * auto-neutralizes every `m.*` transition here — no manual `useReducedMotion` guard needed,
 * matching `presence-bar.tsx` / `offline-banner.tsx`'s established pattern.
 *
 * Each day also gets a READ-ONLY thumbnail strip of that day's journal photos
 * (`usePhotos().photosFor({kind:'journal',date})` — a pure filter, no mutator reachable from here).
 * Present only when the day has >=1 photo; an evicted blob (`BlobStorePort.get`->null) renders the
 * placeholder tile, never a broken `<img>`.
 */

const MOOD_META: Record<Mood, { glyph: string; label: string }> = {
  great: { glyph: '🤩', label: 'Great' },
  good: { glyph: '🙂', label: 'Good' },
  okay: { glyph: '😐', label: 'Okay' },
  rough: { glyph: '😮‍💨', label: 'Rough' },
};

const LAST_TRIP_DATE = TRIP_DATES[TRIP_DATES.length - 1];
const LAST_TRIP_COUNTRY = legLabel(getCountryForDate(LAST_TRIP_DATE));

export default function TripStoryRecap() {
  const { getDayPlan, hydrated: itineraryHydrated } = useItineraryContext();
  const { getEntry, hydrated: journalHydrated } = useJournal();
  const { expenses, hydrated: expensesHydrated } = useExpenses();
  const { rates } = useRates(useBudget().model.rates, codesToConvert(expenses));
  const { photosFor, hydrated: photosHydrated } = usePhotos();

  // '' until mount (SSR-safe default). `getTripDayDate()` gates on the device day like the hero,
  // so the story does not unlock on Jan 9 at home while the hero still says Day 32 (#789). Re-read
  // on the shared tick so a tab left open over the last midnight unlocks without a reload.
  const [nowDateStr, setNowDateStr] = useState<string>('');
  const tick = useTravelTick();
  useEffect(() => {
    setNowDateStr(getTripDayDate());
  }, [tick]);

  const hydrated =
    itineraryHydrated && journalHydrated && expensesHydrated && photosHydrated && nowDateStr !== '';

  // Gate on hydration (all three stores + the clock) — a loading shell until then, so a
  // corrupt/pre-hydrate frame never renders instead of the real story or the locked state.
  if (!hydrated) {
    return (
      <div data-testid="trip-story-recap">
        <SectionSkeleton height="60vh" count={4} contentClassName="max-w-3xl" />
      </div>
    );
  }

  if (getActiveTrip().when) {
    return (
      <section data-testid="trip-story-recap" className="px-gutter py-section">
        <p className="mx-auto max-w-2xl text-center text-t-lead leading-relaxed text-ink-mid">
          This trip has no dates. Set them to see its story day by day.
        </p>
      </section>
    );
  }

  if (!isPostTrip(nowDateStr)) {
    return <StoryLocked nowDateStr={nowDateStr} />;
  }

  // Post-trip: every trip day has elapsed, in chronological (oldest-first) order already —
  // exactly the narrative's reading order, no reversal needed (unlike the home card).
  const days = elapsedTripDates(nowDateStr);

  let totalDone = 0;
  let totalPlanned = 0;
  let journaledDays = 0;
  const spendByLeg: Record<Leg, number> = Object.fromEntries(LEGS.map((l) => [l, 0]));

  const dayData = days.map((date) => {
    const items = getDayPlan(date).items;
    const summary = summarizePlan(items);
    const entry = getEntry(date);
    // Both the day line and the leg total read the DAY's leg — and so does the currency each is
    // formatted with. Summing the date alone mixed a cross-leg row into the wrong currency here
    // AND into `spendByLeg`, which then contradicted `wrapped-story`'s own per-leg totals.
    const leg = getCountryForDate(date);
    const spend = sumExpensesForDate(expenses, date, leg, rates);
    totalDone += summary.done;
    totalPlanned += summary.planned;
    if (entry) journaledDays += 1;
    if (spend > 0 && isLeg(leg)) spendByLeg[leg] += spend;
    const photos = photosFor({ kind: 'journal', date });
    return { date, items, summary, entry, spend, photos };
  });

  const spendFragments = LEGS.filter((leg) => spendByLeg[leg] > 0).map(
    (leg) => `spent ${formatMoney(spendByLeg[leg], legCurrency(leg))} in ${legLabel(leg)}`,
  );

  return (
    <section
      id="trip-story"
      aria-labelledby="story-title"
      data-testid="trip-story-recap"
      className="px-gutter py-section"
    >
      <div className="mx-auto max-w-3xl">
        {/* The trip-level summary — opens the story. */}
        <header className="mb-10 text-center">
          <p className="pr mb-3">The story, cover to cover</p>
          <h2 id="story-title" className="text-display-lg text-ink-hi mb-4">
            {days.length} days, one journey
          </h2>
          <p data-testid="story-trip-summary" className="mx-auto max-w-2xl text-t-lead leading-relaxed text-ink-mid">
            {totalPlanned > 0 ? (
              <>
                <span className="num text-ink-hi">{totalDone}</span> of {totalPlanned} planned
                activities done
              </>
            ) : (
              'A trip with room to wander'
            )}
            {spendFragments.length > 0 && (
              <>
                {' — '}
                {spendFragments.join(' and ')}
              </>
            )}
            {journaledDays > 0 && (
              <>
                , with {journaledDays} {journaledDays === 1 ? 'day' : 'days'} journaled along the way
              </>
            )}
            .
          </p>
        </header>

        <div className="space-y-6">
          {dayData.map(({ date, items, summary, entry, spend, photos }, idx) => (
            <DayStory
              key={date}
              date={date}
              dayNumber={idx + 1}
              items={items}
              summary={summary}
              entry={entry}
              spend={spend}
              photos={photos}
            />
          ))}
        </div>

        <footer className="mt-12 text-center">
          <p className="text-t-sm text-ink-mid">
            And that was the trip — {LEGS.map(legLabel).join(', then ')}, {days.length} days in all.
          </p>
        </footer>
      </div>
    </section>
  );
}

/**
 * The "your story unlocks after the trip" state — rendered for any pre/in-trip visit
 * (including a direct-URL visit mid-trip). NOT a half-built story: no per-day content at all.
 */
function StoryLocked({ nowDateStr }: { nowDateStr: string }) {
  const elapsed = elapsedTripDates(nowDateStr);

  return (
    <section
      id="trip-story"
      aria-labelledby="story-locked-title"
      data-testid="trip-story-recap"
      className="px-gutter py-section"
    >
      <div data-testid="trip-story-locked" className="empty-frame mx-auto max-w-2xl p-8 text-center sm:p-12">
        <p className="stamp stamp--dry mb-3">Not yet valid</p>
        <h2 id="story-locked-title" className="text-display-lg text-ink-hi">
          Your story unlocks after the trip
        </h2>
        <p className="mx-auto mt-4 max-w-xl text-t-lead leading-relaxed text-ink-mid">
          {TRIP_DATES_PENDING
            ? 'Once the trip is over'
            : `Once the last day in ${LAST_TRIP_COUNTRY} wraps on ${formatDateLong(LAST_TRIP_DATE)}`}, this page becomes a
          full day-by-day narrative of the trip — weaving what was planned, what actually happened,
          your journal reflections, and what was spent.
        </p>
        {elapsed.length > 0 && (
          <p className="mt-4 text-t-body text-ink-mid">
            So far you&apos;ve lived <span className="num text-ink-hi">{elapsed.length}</span> of{' '}
            {TRIP_DATES.length} trip days — come back once the trip wraps to read the whole story.
          </p>
        )}
      </div>
    </section>
  );
}

/** One day's scroll-revealed story section — prose plan-vs-actual + journal reflection + spend. */
function DayStory({
  date,
  dayNumber,
  items,
  summary,
  entry,
  spend,
  photos,
}: {
  date: string;
  dayNumber: number;
  items: ItineraryItem[];
  summary: PlanSummary;
  entry: JournalEntry | null;
  spend: number;
  photos: PhotoMeta[];
}) {
  const city = getCityForDate(date);
  const country = getCountryForDate(date);
  const mood = entry?.mood ? MOOD_META[entry.mood] : null;
  const headingId = `story-day-${date}-heading`;

  return (
    <m.article
      initial={{ opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.15 }}
      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
      aria-labelledby={headingId}
      data-testid={`story-day-${date}`}
      className="border-hair border-border bg-surface-low p-6 sm:p-8"
    >
      <header className="mb-4">
        <h3 id={headingId} className="text-display-md text-ink-hi">
          Day <span className="tabular-nums">{dayNumber}</span>
          <span className="mx-2 text-ink-lo" aria-hidden="true">
            —
          </span>
          {city}
        </h3>
        <p className="pr pr--lo mt-0.5">{formatDateLong(date)}</p>
      </header>

      {/* Plan-vs-actual, in prose: the run-rate line + the read-only item list. */}
      {summary.planned === 0 ? (
        <p data-testid={`story-no-plan-${date}`} className="empty mb-3">
          A free day — nothing was planned.
        </p>
      ) : (
        <>
          <p data-testid={`story-plan-summary-${date}`} className="mb-2 text-t-sm text-ink-mid">
            <span className="num text-ink-hi">{summary.done}</span> of {summary.planned} planned{' '}
            {summary.planned === 1 ? 'activity' : 'activities'} done.
          </p>
          <ul data-testid={`story-plan-${date}`} className="list -mx-6 mb-3 sm:-mx-8" aria-label={`Plan for Day ${dayNumber}, ${city}`}>
            {items.map((item) => {
              const done = item.done === true;
              return (
                <li
                  key={item.id}
                  data-testid="story-plan-item"
                  data-done={done ? 'true' : 'false'}
                  data-mark={done ? 'struck' : 'hollow'}
                  className="r"
                >
                  <span aria-hidden="true" className={`mk mt-1 ${done ? 'mk--struck' : 'mk--hollow'}`} />
                  <span className="min-w-0">
                    <h3>{item.title}</h3>
                  </span>
                  {/* The done state IN WORDS, so the mark is redundant rather than the cue. */}
                  <span className={`pr mt-1 ${done ? '' : 'pr--lo'}`}>{done ? 'Done' : 'Not yet'}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {/* The day's journal reflection, read-only. */}
      {entry && (
        <div data-testid={`story-journal-${date}`} className="mt-3 border-t-2 border-border pt-3">
          <p className="pr mb-2 flex items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            Reflection
          </p>
          {(mood || entry.highlight) && (
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
              {mood && (
                <span
                  data-testid={`story-journal-mood-${date}`}
                  className="chip"
                >
                  <span aria-hidden="true">{mood.glyph}</span>
                  {mood.label}
                </span>
              )}
              {entry.highlight && (
                <span
                  data-testid={`story-journal-highlight-${date}`}
                  className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-t-body font-semibold text-ink-hi"
                >
                  <Sparkles className="h-3.5 w-3.5 flex-shrink-0 text-ink-lo" aria-hidden="true" />
                  <span className="min-w-0 break-words">{entry.highlight}</span>
                </span>
              )}
            </div>
          )}
          {entry.text && (
            <p
              data-testid={`story-journal-body-${date}`}
              className="whitespace-pre-wrap break-words text-t-body leading-relaxed text-ink-hi"
            >
              {entry.text}
            </p>
          )}
        </div>
      )}

      {/* that day's journal photos, read-only. */}
      <StoryPhotos date={date} dayNumber={dayNumber} city={city} photos={photos} />

      {/* The day's logged spend, in the day's leg-local currency — only when >0. */}
      {spend > 0 && (
        <p data-testid={`story-spend-${date}`} className="mt-3 flex items-center gap-1.5 text-t-sm text-ink-mid">
          <Wallet className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
          Spent <span className="num text-ink-hi">{formatMoney(spend, legCurrency(country))}</span>
        </p>
      )}
    </m.article>
  );
}

/**
 * The day's journal photos, read-only. `photos` is the already-filtered
 * `photosFor({kind:'journal',date})` result (a pure filter over the local key-16 index, computed
 * once in `TripStoryRecap`) — this component only renders it. Present ONLY when `photos.length >
 * 0`, mirroring `story-journal-<date>` / `story-spend-<date>`'s presence gating; renders nothing
 * (no empty box) on a photo-less day.
 */
export function StoryPhotos({
  date,
  dayNumber,
  city,
  photos,
}: {
  date: string;
  dayNumber: number;
  city: string;
  photos: PhotoMeta[];
}) {
  // Lightbox (#225): still read-only for add/edit/delete — the one interactive control this strip
  // gains is "view full-size", via the shared PhotoLightbox/Sheet.
  const [lightboxPhoto, setLightboxPhoto] = useState<PhotoMeta | null>(null);
  const lightboxTriggerRef = useRef<HTMLElement | null>(null);

  if (photos.length === 0) return null;

  return (
    <div data-testid={`story-photos-${date}`} className="mt-3 border-t-2 border-border pt-3">
      <p className="pr mb-2 flex items-center gap-1.5">
        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
        Photos
      </p>
      {/* tabIndex=0 keeps the horizontal strip scrollable without a mouse. No role="region"
          here — it would clobber the list role, and the aria-label already names it. */}
      <ul
        tabIndex={0}
        className="flex gap-2 overflow-x-auto pb-1 outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Photos from Day ${dayNumber}, ${city}`}
      >
        {photos.map((meta) => (
          <StoryPhotoThumb
            key={meta.id}
            meta={meta}
            onOpen={() => {
              lightboxTriggerRef.current = (document.activeElement as HTMLElement) ?? null;
              setLightboxPhoto(meta);
            }}
          />
        ))}
      </ul>

      <PhotoLightbox
        open={lightboxPhoto !== null}
        photo={lightboxPhoto}
        onClose={() => setLightboxPhoto(null)}
        onExitComplete={() => lightboxTriggerRef.current?.focus?.()}
      />
    </div>
  );
}

/**
 * One thumbnail: resolves the blob -> object URL (`usePhotoObjectUrl`, the idiom, revoked on
 * unmount/id-change — no leaks), or degrades to the placeholder tile (alt/caption survive) when
 * the blob was evicted/absent. Still no add/delete/edit control (read-only surface) — `onOpen`
 * only opens the full-size lightbox (#225).
 */
function StoryPhotoThumb({ meta, onOpen }: { meta: PhotoMeta; onOpen: () => void }) {
  const { ref, inView } = useInView({ rootMargin: '200px', skip: false });
  const { url, missing } = usePhotoObjectUrl(meta.id, { skip: !inView });

  return (
    <li
      ref={ref}
      data-testid={`story-photo-${meta.id}`}
      data-missing={missing ? 'true' : 'false'}
      className="relative aspect-square w-20 flex-shrink-0 overflow-hidden border-hair border-border bg-surface-low sm:w-24"
    >
      {missing ? (
        <div
          className="flex h-full w-full flex-col items-center justify-center gap-1 p-1 text-center"
          title={meta.caption ?? meta.altText}
        >
          <ImageOff className="h-4 w-4 text-ink-lo" aria-hidden="true" />
          <span className="sr-only">Photo no longer on this device</span>
        </div>
      ) : url ? (
        <button
          type="button"
          onClick={onOpen}
          data-testid={`story-photo-open-${meta.id}`}
          aria-label={`View photo: ${meta.altText}`}
          className="block h-full w-full outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- local object URL of a device-only blob; next/image can't optimize a runtime Blob and disables optimization anyway. */}
          <img src={url} alt={meta.altText} className="h-full w-full object-cover" />
        </button>
      ) : (
        <div className="load h-full w-full"><span className="pr pr--lo">Loading</span></div>
      )}

      {meta.caption && !missing && (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1 pb-0.5 pt-2 text-t-micro text-ink-hi">
          {meta.caption}
        </span>
      )}
    </li>
  );
}
