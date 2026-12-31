'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { LOCAL_CURRENCIES } from '@/core/budget/model';
import { formatDate } from '@/core/dates/trip-dates';
import { TRIP_DAYS_MAX } from '@/core/trips/registry';
import { currencyLabel } from '@/lib/country-currency';
import {
  addDaysIso,
  draftCountries,
  draftDates,
  draftDays,
  spanDays,
  todayIso,
  type DraftCountry,
  type TripDraft,
} from '@/lib/trip-draft';
import DestinationPicker, { problemProps, ProblemText } from '@/components/destination-picker';

export const CONTROL =
  'min-h-tap min-w-0 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60';

/** Built once: 153 names are slow to look up on every key press. */
const CURRENCY_OPTIONS = LOCAL_CURRENCIES.map((cur) => (
  <option key={cur} value={cur} className="bg-surface text-ink-hi">
    {currencyLabel(cur)}
  </option>
));

/**
 * Dates, places and currencies of a trip draft. `problem` is shown under the field it names, which gets focus.
 * `children` go under the dates. An edited trip also has `money`, the legs that hold any, and
 * `currencyNote`, what a new currency does to it.
 */
export default function TripFields({
  draft,
  onDraft,
  problem,
  money,
  currencyNote,
  children,
}: {
  draft: TripDraft;
  onDraft: (change: Partial<TripDraft>) => void;
  problem: { field: string; text: string; row?: number } | null;
  money?: ReadonlySet<string>;
  currencyNote?: (country: DraftCountry) => string;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (problem) ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [problem]);

  const { start, end } = draftDates(draft);
  const days = draftDays(draft);
  let from = 0;
  const rows = draft.places.map((_, i) => {
    if (!days) return { when: '' };
    const first = formatDate(addDaysIso(start, from));
    from += days[i];
    const last = formatDate(addDaysIso(start, from - 1));
    if (days[i] === 0) return { days: 0, when: 'No days left for this place.' };
    return { days: days[i], when: days[i] === 1 ? first : `${first} – ${last}` };
  });

  const countries = draftCountries(draft, money);
  const several = countries.length > 1;
  const currencySelect = (country: DraftCountry, i: number) => {
    const { key, name, currency, unknown } = country;
    const id = i === 0 ? 'trips-hub-create-currency' : `trips-hub-create-currency-${key}`;
    const covers = several && unknown.length > 0;
    const refused = problem?.field === `currency-${key}`;
    const about = [covers && `${id}-covers`, currencyNote && !refused && `${id}-note`].filter(Boolean).join(' ');
    return (
      <div key={key} className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className={several ? 'break-words text-t-sm text-ink-mid' : 'pr pr--lo'}>
          {several ? name : 'Local currency'}
        </label>
        <select
          id={id}
          data-testid={id}
          value={currency}
          onChange={(e) => onDraft({ currencies: { ...draft.currencies, [key]: e.target.value } })}
          aria-describedby={about || undefined}
          {...(refused && problemProps(about))}
          className={`${CONTROL} max-w-full self-start`}
        >
          {!LOCAL_CURRENCIES.includes(currency) && <option value={currency}>{currency}</option>}
          {CURRENCY_OPTIONS}
        </select>
        {covers && (
          <p id={`${id}-covers`} className="break-words text-t-sm text-ink-mid">
            Also covers {unknown.join(', ')}.
          </p>
        )}
        {refused && problem && <ProblemText text={problem.text} />}
        {currencyNote && (
          <p role="status" id={`${id}-note`} data-testid={`${id}-note`} className="text-t-sm text-ink-mid">
            {refused ? '' : currencyNote(country)}
          </p>
        )}
      </div>
    );
  };
  const selects = countries.filter((c) => !c.stays).map(currencySelect);
  const staying = countries.filter((c) => c.stays);

  return (
    <div ref={ref} className="flex flex-col gap-3">
      <label className="flex min-h-tap cursor-pointer items-center gap-2.5 self-start text-t-body text-ink-hi">
        <input
          type="checkbox"
          checked={draft.undated}
          onChange={(e) => onDraft({ undated: e.target.checked })}
          data-testid="trips-hub-create-undated"
          className="h-5 w-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        />
        No dates yet
      </label>

      {!draft.undated && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor="trips-hub-create-start" className="pr pr--lo">
              Start date{!draft.stored && ' (optional, defaults to today)'}
            </label>
            <input
              id="trips-hub-create-start"
              data-testid="trips-hub-create-start"
              type="date"
              value={draft.start}
              // An existing trip often moves past its old end.
              max={(!draft.stored && draft.end) || undefined}
              onChange={(e) => onDraft({ start: e.target.value })}
              {...(problem?.field === 'start' && problemProps())}
              className={CONTROL}
            />
            {problem?.field === 'start' && <ProblemText text={problem.text} />}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor="trips-hub-create-end" className="pr pr--lo">
              End date{!draft.stored && ' (optional, defaults to +30 days)'}
            </label>
            {/* min/max express the span cap natively, so the date picker cannot even offer a
                year that would mint 73k trip days; `draftProblem` still re-checks it. */}
            <input
              id="trips-hub-create-end"
              data-testid="trips-hub-create-end"
              type="date"
              value={draft.end}
              min={draft.start || undefined}
              max={addDaysIso(draft.start || todayIso(), TRIP_DAYS_MAX - 1)}
              onChange={(e) => onDraft({ end: e.target.value })}
              {...(problem?.field === 'end' && problemProps())}
              className={CONTROL}
            />
            {problem?.field === 'end' && <ProblemText text={problem.text} />}
          </div>
        </div>
      )}

      {children}

      <DestinationPicker
        guesses={draft.stored?.cityCoords}
        places={draft.places}
        onPlaces={(places) => onDraft({ places })}
        text={draft.text}
        onText={(text) => onDraft({ text })}
        hint={
          draft.undated
            ? 'Places are kept in this order.'
            : draft.places.some((p) => p.days)
              ? 'Places without a number share the days that are left.'
              : 'With several destinations, the trip dates are split evenly across them, in order.'
        }
        schedule={draft.undated || draft.places.length < 2 ? undefined : { total: spanDays(start, end), rows }}
        problem={problem}
      />

      {several ? (
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="pr pr--lo">Local currency</legend>
          {selects}
        </fieldset>
      ) : (
        selects
      )}
      {draft.stored && (
        <p role="status" data-testid="trip-edit-stays" className="break-words text-t-sm text-ink-mid">
          {staying.map((c) => `${c.name} stays in Money because it has expenses or a budget.`).join(' ')}
        </p>
      )}
    </div>
  );
}
