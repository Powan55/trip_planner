'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useOnline } from '@/hooks/use-online';
import { searchPlaces, type FoundPlace } from '@/lib/city-geocode';
import { countryName } from '@/lib/iso-countries';

const SEARCH_DELAY_MS = 300;
const OPTIONS_MAX = 8;
const INPUT_ID = 'trips-hub-create-destinations';

/** `city` is the text the trip stores; without a `match` nobody picked it from the search. */
export interface ChosenPlace {
  city: string;
  match?: FoundPlace;
}

const countryOf = (p: FoundPlace) => (p.countryCode && countryName(p.countryCode)) || p.country || p.countryCode;
const detailOf = (p: FoundPlace) => [p.region, countryOf(p)].filter(Boolean).join(', ');
const labelOf = (p: FoundPlace) => [p.name, detailOf(p)].filter(Boolean).join(', ');
/** What the city text leaves unsaid; every name `addPicked` gives is the start of the label. */
const restOf = (city: string, p: FoundPlace) => labelOf(p).slice(city.length).replace(/^, /, '');

/** Adds comma-separated names as typed. Repeating a chosen name means the same place again. */
export function addTyped(places: ChosenPlace[], text: string): ChosenPlace[] {
  return text
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
    .reduce((list, city) => [...list, { city, match: list.find((p) => p.city === city)?.match }], places);
}

/** The city text keys coordinates and stops, so a different place of the same name gets a longer one. */
function addPicked(places: ChosenPlace[], match: FoundPlace): ChosenPlace[] {
  const label = labelOf(match);
  const same = places.find((p) => p.match && labelOf(p.match) === label);
  const names = [match.name, match.region ? `${match.name}, ${match.region}` : label, label];
  const city = same?.city ?? names.find((name) => !places.some((p) => p.city === name)) ?? label;
  return [...places, { city, match }];
}

/** Towns and islands that say where they are, one row per visible text, in the order of the reply. */
function optionsFrom(places: FoundPlace[]): FoundPlace[] {
  const labels = new Set<string>();
  return places
    .filter((p) => /^(PPL|ISL)/.test(p.featureCode ?? '') && detailOf(p))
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

/** The destinations box of the create form: search and pick, or type a name and keep it. */
export default function DestinationPicker({
  places,
  onPlaces,
  text,
  onText,
}: {
  places: ChosenPlace[];
  onPlaces: (places: ChosenPlace[]) => void;
  text: string;
  onText: (text: string) => void;
}) {
  const [answer, setAnswer] = useState<{ to: string; search: Search }>();
  const [active, setActive] = useState(-1);
  const [focused, setFocused] = useState(false);
  const [note, setNote] = useState('');
  const online = useOnline();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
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
        search: reply.status === 'ok' ? { status: 'ok', options: optionsFrom(reply.places) } : reply,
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
  }, [text]);

  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const options = focused && search?.status === 'ok' ? search.options : [];
  const open = options.length > 0;
  const listed = text.includes(',') ? addTyped([], text).length : 0;

  const add = (next: ChosenPlace[]) => {
    onPlaces(next);
    onText('');
    setNote(`Added ${next.slice(places.length).map((p) => p.city).join(', ')}.`);
  };

  const remove = (index: number) => {
    stopSearch.current();
    onPlaces(places.filter((_, i) => i !== index));
    setNote(`Removed ${places[index].city}.`);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Safari reports the Enter that ends a composition as keyCode 229 with isComposing false.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      // Always, so a second press never creates the trip by accident.
      e.preventDefault();
      const next = open && options[active] ? addPicked(places, options[active]) : addTyped(places, text);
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
        Destinations (comma-separated)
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
                onClick={() => add(addPicked(places, place))}
                className={`min-h-tap cursor-pointer break-words px-3 py-2.5 text-t-body border-b-hair border-[color:hsl(var(--border))] last:border-b-0 ${i === active ? 'bg-[rgb(62_216_255_/_0.10)] text-ink-hi shadow-[inset_3px_0_0_hsl(var(--accent))]' : 'text-ink-hi hover:bg-white/5'}`}
              >
                {place.name} <span className="text-t-sm text-ink-mid">{detailOf(place)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p role="status" data-testid="destination-status" className="text-t-sm text-ink-mid">
        {search ? searchText(search) : listed ? `Commas separate places. This adds ${listed}.` : note}
      </p>
      {places.length > 0 && (
        <ol aria-label="Chosen destinations" data-testid="destination-chosen" className="flex flex-col">
          {places.map(({ city, match }, i) => (
            <li
              key={`${i}-${city}`}
              className="flex min-h-tap items-center gap-2 border-b-hair border-border py-1 last:border-b-0"
            >
              <span className="min-w-0 flex-1 break-words text-t-body text-ink-hi">
                {city}{' '}
                <span className="text-t-sm text-ink-mid">
                  {match
                    ? restOf(city, match)
                    : `Not found yet. No weather, map position or time zone until it is.${online ? '' : ' We look it up when you are online.'}`}
                </span>
              </span>
              <button
                type="button"
                aria-label={`Remove ${city}`}
                onClick={() => remove(i)}
                className="inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center rounded-r1 text-ink-mid hover:text-ink-hi outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      )}
      <p id={`${INPUT_ID}-hint`} className="text-t-sm text-ink-lo">
        With several destinations, the trip dates are split evenly across them, in order.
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
