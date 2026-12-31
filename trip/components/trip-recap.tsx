'use client';

import { useEffect, useState } from 'react';
import { m, useReducedMotion, type Variants } from 'framer-motion';
import { BookOpen, Clock, History, Sparkles, Wallet } from 'lucide-react';
import { formatDateLong, CATEGORY_COLORS, type ItineraryItem } from '@/lib/trip-data';
import { getCityForDate, getCountryForDate } from '@/core/dates';
import { getTripDayDate } from '@/lib/trip-now';
import { describeItemTime } from '@/lib/item-time-display';
import { useItineraryContext } from '@/components/itinerary-provider';
import { useJournal } from '@/hooks/use-journal';
import { type Mood, type JournalEntry } from '@/core/journal/model';
import { codesToConvert } from '@/core/budget/expenses';
import { summarizePlan, elapsedTripDates, sumExpensesForDate } from '@/core/recap/model';
import { useBudget } from '@/hooks/use-budget';
import { useRates } from '@/hooks/use-rates';
import { useExpenses } from '@/hooks/use-expenses';
import { legCurrency, formatMoney } from '@/core/budget/model';
import { FADE_FLOOR } from '@/lib/motion';

/**
 * The read-only plan-vs-actual DAY RECAP island.
 *
 * A Home island that, for each trip day that has already HAPPENED (as of the app clock, incl. the
 * `?today=` override), pairs three things — READ-ONLY:
 * - the PLAN: that day's itinerary items (`useItineraryContext().getDayPlan(date).items`),
 * - the ACTUAL: which items are marked done + a "{done} of {planned} done" line,
 * - the REFLECTION: that day's journal entry (`useJournal().getEntry(date)`) rendered read-only.
 *
 * It appears DURING and AFTER the trip (so you can look back over the days you've lived) and renders
 * `null` PRE-trip (Home is byte-unchanged before Dec 9) or before all stores hydrate. It MUTATES
 * NOTHING — editing the plan stays in the calendar, editing the journal stays in the Today panel,
 * expenses are logged from the budget panel; this is a pure surface over the persisted domains
 *.
 *
 * It also adds a fourth, purely additive read: a per-day SPEND line (`core/recap/model.ts`'s
 * `sumExpensesForDate`, summing the expense store's entries for that date), shown only on days
 * that have logged spend — READ-ONLY, same as the plan/journal reads above.
 *
 * Clock cadence: unlike the Today panel, the recap does NOT need a per-second render (that would be 32
 * cards re-rendering every tick). `nowDateStr` is resolved once on mount from `getTripDayDate()`
 * (the hero's day: destination-local inside the trip window, device-local outside it, #789) and
 * re-resolved on a LIGHT 60s interval so a midnight day-rollover self-corrects without a reload —
 * the elapsed-day set only changes at a day boundary, so minute cadence is plenty (a reload also suffices).
 *
 * A11y AA: a section `h2`, per-day `h3`s, list semantics for items, `aria-hidden` decorative
 * glyphs, visible focus rings on the one navigation link. Static markup + CSS-only transitions →
 * reduced-motion-safe by construction (the reveal is framer, already reduced-motion gated).
 */

// The mood glyph + label — re-expressed here to render the journal read-view WITHOUT importing
// journal-card.tsx's private internals (consume the journal via `getEntry`, don't reach into
// its component). Kept in MOODS order, matching journal-card's MOOD_META.
const MOOD_META: Record<Mood, { glyph: string; label: string }> = {
  great: { glyph: '🤩', label: 'Great' },
  good: { glyph: '🙂', label: 'Good' },
  okay: { glyph: '😐', label: 'Okay' },
  rough: { glyph: '😮‍💨', label: 'Rough' },
};

export default function TripRecap() {
  const { getDayPlan, hydrated: itineraryHydrated } = useItineraryContext();
  const { getEntry, hydrated: journalHydrated } = useJournal();
  // the per-day spend line reads the expense store, READ-ONLY (no mutator consumed).
  const { expenses, hydrated: expensesHydrated } = useExpenses();
  const { rates } = useRates(useBudget().model.rates, codesToConvert(expenses));
  const prefersReducedMotion = useReducedMotion();

  // '' until mount (SSR-safe default). Resolved on mount + on a LIGHT 60s interval so a midnight
  // day-rollover extends the elapsed-day set without a reload (the set only changes at a day edge,
  // so a per-minute check is ample — no per-second render of 32 cards).
  const [nowDateStr, setNowDateStr] = useState<string>('');
  useEffect(() => {
    setNowDateStr(getTripDayDate());
    const timer = setInterval(() => setNowDateStr(getTripDayDate()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // The trip days that have already happened, oldest-first. Empty pre-trip / pre-mount.
  const elapsed = elapsedTripDates(nowDateStr);

  // Pre-trip / pre-mount (nothing elapsed) → render NOTHING (Home byte-unchanged before the trip).
  // Dormant/portfolio (clock outside the trip window) always takes this branch → byte-identical.
  if (elapsed.length === 0) return null;

  // During/after the trip but a store hasn't hydrated yet: reserve a min-height instead of null so
  // the island mount doesn't collapse→expand. Presentation only; all three
  // hydration gates matter because the recap pairs the plan + journal + expense domains.
  if (!itineraryHydrated || !journalHydrated || !expensesHydrated) {
    return (
      <section id="recap" aria-hidden="true" className="relative bg-surface py-12 sm:py-16 px-4 sm:px-6">
        <div
          data-testid="trip-recap-skeleton"
          className="mx-auto min-h-[320px] max-w-3xl border-hair border-border bg-surface-low"
        />
      </section>
    );
  }

  // Most-recent-first for display (Day N at the top). The pure core returns chronological order; the
  // ordering policy lives here in the view.
  const daysDesc = [...elapsed].reverse();

  // Optional top summary — a pure roll-up across every elapsed day (activities done vs planned).
  let doneTotal = 0;
  let plannedTotal = 0;
  for (const date of elapsed) {
    const s = summarizePlan(getDayPlan(date).items);
    doneTotal += s.done;
    plannedTotal += s.planned;
  }

  // FLOORED fade.
  // The animated branch now runs FADE_FLOOR → 1: shallow enough that the axe scan (which
  // runs WITHOUT reduced motion and can sample mid-animation) still sees the muted card text
  // ≥AA at the darkest frame. Reduced-motion branch left intact — it lands at 1.
  const reveal = prefersReducedMotion
    ? { hidden: { opacity: 0 }, show: { opacity: 1, transition: { duration: 0.3 } } }
    : {
        hidden: { opacity: FADE_FLOOR, y: 16 },
        show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: [0.22, 1, 0.36, 1] as const } },
      };

  return (
    <section
      id="recap"
      aria-labelledby="recap-title"
      data-testid="trip-recap"
      className="relative bg-surface py-12 sm:py-16 px-4 sm:px-6"
    >
      <div className="max-w-3xl mx-auto">
        {/* Section header — the days you've lived, and the run-rate across them. */}
        <header className="mb-6">
          <p className="pr mb-2 flex items-center gap-1.5">
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            Days so far
          </p>
          <h2 id="recap-title" className="text-display-lg text-ink-hi">
            The trip, day by day
          </h2>
          {plannedTotal > 0 && (
            <p data-testid="recap-summary" className="text-t-sm text-ink-mid mt-2" aria-live="polite">
              <span className="num text-n-sm text-ink-hi">{doneTotal}</span>
              <span className="sr-only"> of </span>
              <span aria-hidden="true"> of </span>
              {plannedTotal} activities done across {elapsed.length}{' '}
              {elapsed.length === 1 ? 'day' : 'days'}
            </p>
          )}
        </header>

        <div className="space-y-4">
          {daysDesc.map((date) => {
            // Day N: index within the chronological TRIP_DATES set. `elapsed` is chronological and
            // 1-based-from-the-first-trip-day, so the day number is its position + 1 in `elapsed`.
            const dayNumber = elapsed.indexOf(date) + 1;
            return (
              <RecapCard
                key={date}
                date={date}
                dayNumber={dayNumber}
                items={getDayPlan(date).items}
                entry={getEntry(date)}
                // The DAY's leg, which is also what the card formats with — an expense logged
                // against the other leg is not silently re-priced into this one's currency.
                spend={sumExpensesForDate(expenses, date, getCountryForDate(date), rates)}
                variants={reveal}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}

/**
 * One day's recap card: header (Day N — city + long date), the plan+actual (items with a done tick +
 * a "{done} of {planned} done" line), and the reflection (the day's journal entry, read-only). All
 * read-only; the only interactive element in the whole island is the "Open the planner" navigation
 * link on a zero-item day (below), which navigates, it does not mutate.
 */
function RecapCard({
  date,
  dayNumber,
  items,
  entry,
  spend,
  variants,
}: {
  date: string;
  dayNumber: number;
  items: ItineraryItem[];
  entry: JournalEntry | null;
  /** — that day's logged-expense total, in the day's leg-local currency. 0 = nothing logged. */
  spend: number;
  // The framer reveal variants built by the parent (the same shape the Today panel builds); the
  // reveal is reduced-motion gated by the parent's `prefersReducedMotion`.
  variants: Variants;
}) {
  const summary = summarizePlan(items);
  const headingId = `recap-day-${date}-heading`;

  return (
    <m.article
      initial="hidden"
      whileInView="show"
      viewport={{ once: true, amount: 0.15 }}
      variants={variants}
      aria-labelledby={headingId}
      data-testid={`recap-card-${date}`}
      className="border-hair border-border bg-surface-low p-5 sm:p-6"
    >
      {/* Header — "Day N — {city}" + the long date, mirroring the Today panel's header language. */}
      <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2 mb-4">
        <div>
          <h3 id={headingId} className="text-display-md text-ink-hi">
            Day <span className="tabular-nums">{dayNumber}</span>
            <span className="text-ink-lo mx-2" aria-hidden="true">
              —
            </span>
            {getCityForDate(date)}
          </h3>
          <p className="pr pr--lo mt-0.5">{formatDateLong(date)}</p>
        </div>
        {summary.planned > 0 && (
          <p data-testid={`recap-done-count-${date}`} className="text-t-sm text-ink-mid flex-shrink-0">
            <span className="num text-n-sm text-ink-hi">{summary.done}</span>
            <span className="sr-only"> of </span>
            <span aria-hidden="true"> of </span>
            {summary.planned} done
          </p>
        )}
      </header>

      {/* Plan + actual: the day's items, each with a done/not-done tick (read-only — no toggle). */}
      {items.length === 0 ? (
        <p data-testid={`recap-no-plan-${date}`} className="empty">
          No plans this day &mdash; a free day.
        </p>
      ) : (
        <ul
          data-testid={`recap-plan-${date}`}
          className="list -mx-5 sm:-mx-6"
          aria-label={`Plan for Day ${dayNumber}, ${getCityForDate(date)}`}
        >
          {items.map((item) => (
            <RecapItem key={item.id} item={item} date={date} />
          ))}
        </ul>
      )}

      {/* the day's logged-expense total — only when >0. */}
      {spend > 0 && (
        <p data-testid={`recap-spend-${date}`} className="mt-3 flex items-center gap-1.5 text-t-sm text-ink-mid">
          <Wallet className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
          Spent{' '}
          <span className="num text-ink-hi">{formatMoney(spend, legCurrency(getCountryForDate(date)))}</span>
        </p>
      )}

      {/* Reflection: the day's journal entry (read-only), mirroring journal-card's read view. */}
      <RecapReflection date={date} entry={entry} />
    </m.article>
  );
}

/** One read-only plan row: a done/not-done tick + title + time/category. No toggle — display only. */
export function RecapItem({ item, date }: { item: ItineraryItem; date: string }) {
  const done = item.done === true;
  const cat = CATEGORY_COLORS[item.category];
  const timeInfo = describeItemTime(item, date);

  return (
    // FILLED means committed, UNFILLED means not yet — one mark, and the row states the
    // same fact in words below it, so nothing here depends on the mark or on colour.
    <li
      data-testid="recap-plan-item"
      data-done={done ? 'true' : 'false'}
      data-mark={done ? 'struck' : 'hollow'}
      className="r"
    >
      <span aria-hidden="true" className={`mk ${done ? 'mk--struck' : 'mk--hollow'} mt-1`} />
      <span className="min-w-0">
        <h3 className="truncate">{item.title}</h3>
        {(timeInfo || cat) && (
          <span className="mt flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {timeInfo && (
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" aria-hidden="true" />
                {timeInfo.label}
                {timeInfo.badge && <span>{timeInfo.badge}</span>}
              </span>
            )}
            {cat && <span className="chip">{item.category}</span>}
          </span>
        )}
      </span>
      {/* The done state IN WORDS. It was sr-only against a colour-only tick; the mark is now
          redundant by design, so the word is visible and the screen reader gets one copy. */}
      <span className={`pr ${done ? '' : 'pr--lo'} mt-1`}>{done ? 'Done' : 'Not yet'}</span>
    </li>
  );
}

/** The day's journal reflection, READ-ONLY (mirrors journal-card's read view; no editor here). */
function RecapReflection({ date, entry }: { date: string; entry: JournalEntry | null }) {
  const mood = entry?.mood ? MOOD_META[entry.mood] : null;

  return (
    <div className="mt-4 border-t-2 border-border pt-3">
      <p className="pr mb-2 flex items-center gap-1.5">
        <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
        Reflection
      </p>

      {entry ? (
        <div data-testid={`recap-journal-${date}`} className="space-y-2">
          {(mood || entry.highlight) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {mood && (
                <span
                  data-testid={`recap-journal-mood-${date}`}
                  className="chip"
                >
                  <span aria-hidden="true">{mood.glyph}</span>
                  {mood.label}
                </span>
              )}
              {entry.highlight && (
                // DEF-2 (mirror of journal-card.tsx): the parent flex item needs min-w-0 +
                // max-w-full so it can shrink and the child's break-words engages.
                <span
                  data-testid={`recap-journal-highlight-${date}`}
                  className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-t-body font-semibold text-ink-hi"
                >
                  <Sparkles className="h-3.5 w-3.5 flex-shrink-0 text-ink-lo" aria-hidden="true" />
                  <span className="break-words min-w-0">{entry.highlight}</span>
                </span>
              )}
            </div>
          )}
          {entry.text && (
            <p
              data-testid={`recap-journal-body-${date}`}
              className="whitespace-pre-wrap break-words text-t-body leading-relaxed text-ink-hi"
            >
              {entry.text}
            </p>
          )}
        </div>
      ) : (
        <p data-testid={`recap-no-journal-${date}`} className="empty">
          Unwritten &mdash; nothing logged on this day.
        </p>
      )}
    </div>
  );
}
