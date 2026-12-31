'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUp, X } from 'lucide-react';
import { useOnline } from '@/hooks/use-online';
import { COUNTRY_FEATURE, searchPlaces, type FoundPlace } from '@/lib/city-geocode';
import { countryCodeOf, countryName } from '@/lib/iso-countries';
import { getNow } from '@/lib/trip-now';
import { PLACE_NAME_MAX, tidyPlaceName } from '@/core/places/visited';
import type { TripConfigBlock } from '@/core/trips/registry';

const SEARCH_DELAY_MS = 300;
const OPTIONS_MAX = 8;
const INPUT_ID = 'trips-hub-create-destinations';

/** `city` is the text the trip stores; without a `match` nobody picked it from the search. */
export interface ChosenPlace {
  city: string;
  match?: FoundPlace;
  /** The country the text itself names, where a country can be typed as a place. A match comes first. */
  countryCode?: string;
  /** Only when typed by the person. Without it the place shares the days that are left. */
  days?: number;
  /** The stored stop this place came from, when a trip is edited. */
  stop?: NonNullable<TripConfigBlock['stops']>[number];
}

export const countryOf = (p: Pick<FoundPlace, 'country' | 'countryCode'>) => (p.countryCode && countryName(p.countryCode)) || p.country || p.countryCode;
const isCountry = (p: FoundPlace) => COUNTRY_FEATURE.test(p.featureCode ?? '');
const detailOf = (p: FoundPlace) => (isCountry(p) ? 'Country' : [p.region, countryOf(p)].filter(Boolean).join(', '));
const labelOf = (p: FoundPlace) => [p.name, detailOf(p)].filter(Boolean).join(', ');
/** What the city text leaves unsaid; every name `addPicked` gives is the start of the label. */
const restOf = (city: string, p: FoundPlace) => labelOf(p).slice(city.length).replace(/^, /, '');

/** Whether a row stands for a whole country. A place read back from a trip has no feature, so there its name decides. */
function namesCountry({ city, match, countryCode, stop }: ChosenPlace): boolean {
  if (match?.featureCode) return isCountry(match);
  const code = match?.countryCode ?? countryCode ?? stop?.countryCode;
  return !!code && countryCodeOf(city) === code;
}

const FIRST_YEAR = 1900;
/** Why the text is not the year of a trip that is over. */
export function pastYearProblem(text: string): string | undefined {
  if (!/^\d{4}$/.test(text)) return 'Enter the year, like 2014.';
  if (Number(text) > getNow().getFullYear()) return 'That year is still to come.';
  if (Number(text) < FIRST_YEAR) return `The earliest year is ${FIRST_YEAR}.`;
}

/** Adds comma-separated names as typed. Repeating a chosen name means the same place again. */
export function addTyped(places: ChosenPlace[], text: string, countries = false): ChosenPlace[] {
  return text
    .split(',')
    .flatMap((name) => {
      const tidy = tidyPlaceName(name);
      return tidy.ok ? [tidy.value] : [];
    })
    .reduce((list, city) => {
      const match = list.find((p) => p.city === city)?.match;
      const countryCode = countries && !match ? countryCodeOf(city) : undefined;
      return [...list, { city, match, ...(countryCode ? { countryCode } : {}) }];
    }, places);
}

/** Why a name in the text cannot be stored. `addTyped` leaves such a name out, so ask first. */
export function typedNameProblem(text: string): string | undefined {
  const reasons = text.split(',').map((name) => {
    const tidy = tidyPlaceName(name);
    return tidy.ok ? undefined : tidy.reason;
  });
  if (reasons.includes('too-long')) return `A place name can have ${PLACE_NAME_MAX} characters at most.`;
  if (reasons.includes('unreadable')) return 'A place name needs a letter or a number.';
}

/** A place read back from the trip has no region, but it still has its position. */
const isSame = (a: FoundPlace, b: FoundPlace) => labelOf(a) === labelOf(b) || (a.lat === b.lat && a.lng === b.lng);

/** The one name in the list this place was picked for: not found yet, and no other place is called that. */
function rowToFill(places: ChosenPlace[], match: FoundPlace): number {
  const named = places.filter((p) => p.city.toLowerCase() === match.name.toLowerCase());
  const open = named.filter((p) => !p.match);
  return open.length === 1 && named.every((p) => !p.match || isSame(p.match, match)) ? places.indexOf(open[0]) : -1;
}

/** The city text keys coordinates and stops, so a different place of the same name gets a longer one. */
function addPicked(places: ChosenPlace[], match: FoundPlace): ChosenPlace[] {
  const label = labelOf(match);
  const same = places.find((p) => p.match && isSame(p.match, match));
  const names = [match.name, match.region ? `${match.name}, ${match.region}` : label, label];
  const city = same?.city ?? names.find((name) => !places.some((p) => p.city === name)) ?? label;
  return [...places, { city, match }];
}

/** Towns, islands and maybe countries that say where they are, one row per visible text, in the order of the reply. */
function optionsFrom(places: FoundPlace[], countries: boolean): FoundPlace[] {
  const labels = new Set<string>();
  return places
    .filter((p) => (/^(PPL|ISL)/.test(p.featureCode ?? '') || (countries && isCountry(p))) && detailOf(p))
    .filter((p) => !labels.has(labelOf(p)) && labels.add(labelOf(p)))
    .slice(0, OPTIONS_MAX);
}

type Search = { status: 'searching' | 'offline' | 'failed' } | { status: 'ok'; options: FoundPlace[] };

function searchText(search: Search): string {
  if (search.status === 'ok') {
    const n = search.options.length;
    if (n === 0) return 'No match. Try the local or English spelling, or keep it as typed.';
    return n === 1 ? '1 place found.' : `${n} places found.`;
  }
  if (search.status === 'searching') return 'Searching…';
  if (search.status === 'offline') return 'You are offline. Keep the name as typed.';
  return 'Search is not working right now. Try again, or keep the name as typed.';
}

const CREDIT_LINK =
  'underline underline-offset-2 hover:text-ink-hi transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

const PROBLEM_ID = 'trips-hub-create-problem';
/** Ties a field to the form's one problem message. */
export const problemProps = (describedBy?: string) => ({
  'aria-invalid': true,
  'aria-describedby': [describedBy, PROBLEM_ID].filter(Boolean).join(' '),
});

export function ProblemText({ text }: { text: string }) {
  return (
    <p role="alert" id={PROBLEM_ID} data-testid="trips-hub-create-date-error" className="err basis-full text-t-sm">
      {text}
    </p>
  );
}

const keyOf = (places: ChosenPlace[], i: number) =>
  `${places[i].city}#${places.slice(0, i).filter((p) => p.city === places[i].city).length}`;

const ROW_BUTTON =
  'inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center rounded-r1 text-ink-mid hover:text-ink-hi outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

/** The destinations box of the trip form: search and pick, or type a name and keep it. */
export default function DestinationPicker({
  places,
  onPlaces,
  text,
  onText,
  hint,
  schedule,
  problem,
  guesses = {},
  label = 'Destinations (comma-separated)',
  countries = false,
}: {
  places: ChosenPlace[];
  onPlaces: (places: ChosenPlace[]) => void;
  text: string;
  onText: (text: string) => void;
  hint: string;
  /** Present when the places share the days of the trip: its length, and per place its days and dates. */
  schedule?: { total: number; rows: { days?: number; when: string }[] };
  problem?: { field: string; text: string; row?: number } | null;
  /** By name, the places an edited trip has a position for. Without a match it is only a guess. */
  guesses?: object;
  label?: string;
  /** A whole country counts as a place too, picked or typed. */
  countries?: boolean;
}) {
  const [answer, setAnswer] = useState<{ to: string; search: Search }>();
  const [active, setActive] = useState(-1);
  const [focused, setFocused] = useState(false);
  const [note, setNote] = useState('');
  const online = useOnline();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const chosenRef = useRef<HTMLOListElement>(null);
  const movedTo = useRef(-1);
  const stopSearch = useRef(() => {});
  // A key can arrive before the effect below has cleared the answer to the previous text.
  const search = answer?.to === text ? answer.search : undefined;

  useEffect(() => {
    const query = text.trim();
    // A comma means a list of names is being typed.
    if (query.length < 2 || query.includes(',')) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setAnswer({ to: text, search: { status: 'searching' } });
      const reply = await searchPlaces(query, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setAnswer({
        to: text,
        search: reply.status === 'ok' ? { status: 'ok', options: optionsFrom(reply.places, countries) } : reply,
      });
    }, SEARCH_DELAY_MS);
    const stop = () => {
      clearTimeout(timer);
      controller.abort();
      setAnswer(undefined);
      setActive(-1);
    };
    stopSearch.current = stop;
    return stop;
  }, [text, countries]);

  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  // React keeps focus on a row that moves, except when one city follows itself: then only the content moves.
  useEffect(() => {
    if (movedTo.current < 0) return;
    chosenRef.current?.children[movedTo.current]?.querySelector<HTMLElement>('[data-move]')?.focus();
    movedTo.current = -1;
  }, [places]);

  const options = focused && search?.status === 'ok' ? search.options : [];
  const open = options.length > 0;
  const listed = text.includes(',')
    ? addTyped([], text).filter((p) => !countries || pastYearProblem(p.city)).length
    : 0;

  const add = (next: ChosenPlace[]) => {
    onPlaces(next);
    onText('');
    setNote(`Added ${next.slice(places.length).map((p) => p.city).join(', ')}.`);
  };

  const pick = (match: FoundPlace) => {
    const row = rowToFill(places, match);
    if (row < 0) return add(addPicked(places, match));
    onPlaces(places.map((p, i) => (i === row ? { ...p, match } : p)));
    onText('');
    setNote(`Found ${places[row].city}.`);
  };

  const remove = (index: number) => {
    stopSearch.current();
    onPlaces(places.filter((_, i) => i !== index));
    setNote(`Removed ${places[index].city}.`);
    inputRef.current?.focus();
  };

  const moveUp = (index: number) => {
    if (index === 0) return;
    stopSearch.current();
    const next = [...places];
    next.splice(index - 1, 2, places[index], places[index - 1]);
    onPlaces(next);
    setNote(`${places[index].city} is now ${index} of ${places.length}.`);
    movedTo.current = index - 1;
  };

  const setDays = (index: number, value: string) => {
    const days = Number.isInteger(Number(value)) && Number(value) >= 1 ? Number(value) : undefined;
    onPlaces(places.map((p, i) => (i === index ? { ...p, days } : p)));
  };

  let left = schedule?.total ?? 0;
  /** The row where the typed days run out. */
  const problemRow =
    problem?.field === 'days' ? (problem.row ?? places.findIndex((p) => (left -= p.days ?? 0) < 0)) : -1;

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Safari reports the Enter that ends a composition as keyCode 229 with isComposing false.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      // Always, so a second press never creates the trip by accident.
      e.preventDefault();
      const picked = open && options[active];
      if (picked) return pick(picked);
      const refused = typedNameProblem(text);
      if (refused) return setNote(refused);
      const next = addTyped(places, text, countries);
      if (next.length > places.length) add(next);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      stopSearch.current();
    } else if (open && e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % options.length);
    } else if (open && e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i <= 0 ? options.length : i) - 1);
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={INPUT_ID} className="pr pr--lo">
        {label}
      </label>
      <div className="relative">
        <input
          ref={inputRef}
          id={INPUT_ID}
          data-testid={INPUT_ID}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          aria-describedby={`${INPUT_ID}-hint`}
          {...(problem?.field === 'places' && problemProps(`${INPUT_ID}-hint`))}
          maxLength={120}
          value={text}
          onChange={(e) => {
            setNote('');
            onText(e.target.value);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setActive(-1);
          }}
          placeholder="e.g. Cusco, Ubud, Hoi An"
          required={places.length === 0}
          autoComplete="off"
          className="w-full min-h-tap min-w-0 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi placeholder:text-ink-lo focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        />
        {open && (
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Places found"
            // Browsers make a scrolling list a tab stop, and this one closes when the input loses focus.
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            data-testid="destination-options"
            className="absolute z-20 mt-1.5 w-full max-h-72 overflow-y-auto rounded-r1 bg-[rgb(var(--surface-low))] border-hair border-[color:var(--border-ui)]"
          >
            {options.map((place, i) => (
              <li
                key={labelOf(place)}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onClick={() => pick(place)}
                className={`min-h-tap cursor-pointer break-words px-3 py-2.5 text-t-body border-b-hair border-[color:hsl(var(--border))] last:border-b-0 ${i === active ? 'bg-[rgb(62_216_255_/_0.10)] text-ink-hi shadow-[inset_3px_0_0_hsl(var(--accent))]' : 'text-ink-hi hover:bg-white/5'}`}
              >
                {place.name} <span className="text-t-sm text-ink-mid">{detailOf(place)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {problem?.field === 'places' && <ProblemText text={problem.text} />}
      <p role="status" data-testid="destination-status" className="text-t-sm text-ink-mid">
        {note || (search ? searchText(search) : listed ? `Commas separate places. This adds ${listed}.` : '')}
      </p>
      {places.length > 0 && (
        <ol
          ref={chosenRef}
          aria-label="Chosen destinations"
          data-testid="destination-chosen"
          className="flex flex-col"
        >
          {places.map(({ city, match, days }, i) => (
            <li
              key={keyOf(places, i)}
              className="flex min-h-tap flex-wrap items-center gap-2 border-b-hair border-border py-1 last:border-b-0"
            >
              <span
                data-testid="destination-name"
                className={`min-w-0 break-words text-t-body text-ink-hi ${schedule ? 'basis-full' : 'flex-1'}`}
              >
                {city}{' '}
                <span className="text-t-sm text-ink-mid">
                  {countries && namesCountry(places[i])
                    ? 'Country'
                    : match
                      ? restOf(city, match)
                      : Object.prototype.hasOwnProperty.call(guesses, city)
                        ? 'Best guess. Search for it again to set its country and time zone.'
                        : `Not found yet. No weather, map position or time zone until it is.${online ? '' : ' We look it up when you are online.'}`}
                </span>
              </span>
              {schedule && i < places.length - 1 && (
                <>
                  <label htmlFor={`${INPUT_ID}-days-${i}`} className="pr pr--lo">
                    Days<span className="sr-only"> in {city}</span>
                  </label>
                  <input
                    id={`${INPUT_ID}-days-${i}`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={schedule.total > 0 ? schedule.total : undefined}
                    value={days ?? ''}
                    placeholder={schedule.rows[i].days?.toString()}
                    onChange={(e) => setDays(i, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.preventDefault();
                    }}
                    aria-describedby={`${INPUT_ID}-when-${i}`}
                    {...(i === problemRow && problemProps(`${INPUT_ID}-when-${i}`))}
                    className="num min-h-tap w-20 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi placeholder:text-ink-lo focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                  />
                </>
              )}
              {schedule && (
                <span
                  id={`${INPUT_ID}-when-${i}`}
                  data-testid="destination-when"
                  className="grow basis-24 text-t-sm text-ink-mid empty:hidden"
                >
                  {schedule.rows[i].when}
                </span>
              )}
              <span className="ml-auto flex shrink-0">
                {places.length > 1 && (
                  <button
                    type="button"
                    data-move
                    aria-label={`Move ${city} up`}
                    aria-disabled={i === 0 || undefined}
                    onClick={() => moveUp(i)}
                    className={`${ROW_BUTTON} aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:text-ink-mid`}
                  >
                    <ArrowUp className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
                <button type="button" aria-label={`Remove ${city}`} onClick={() => remove(i)} className={ROW_BUTTON}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </span>
              {i === problemRow && problem && <ProblemText text={problem.text} />}
            </li>
          ))}
        </ol>
      )}
      <p id={`${INPUT_ID}-hint`} className="text-t-sm text-ink-lo">
        {hint}
      </p>
      <p className="pr pr--lo">
        Place search by{' '}
        <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer" className={CREDIT_LINK}>
          Open-Meteo
        </a>
        , data from{' '}
        <a href="https://www.geonames.org/" target="_blank" rel="noopener noreferrer" className={CREDIT_LINK}>
          GeoNames
        </a>
      </p>
    </div>
  );
}
