'use client';

import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { DEFAULT_TRIP_ID } from '@/core/storage/gateway';
import { firstChars, UNSAFE_CHARS } from '@/core/text';
import { nextTripColour } from '@/core/trips/colour';
import { NO_VIBE } from '@/core/trips/custom';
import {
  editTripConfig,
  getKnownTrip,
  listKnownTrips,
  logTrip,
  renameKnownTrip,
  sanitizeTripConfig,
  setTripNote,
  tidyTripName,
  TRIP_DAYS_MAX,
  type TripMeta,
} from '@/core/trips/registry';
import DestinationPicker, {
  addTyped,
  pastYearProblem,
  problemProps,
  ProblemText,
  typedNameProblem,
} from '@/components/destination-picker';
import { CONTROL } from '@/components/trip-fields';
import { visitedCountryLine } from '@/lib/leg-label';
import { configToDraft, draftConfig, draftProblem, editedConfig, type TripDraft } from '@/lib/trip-draft';

/** The list is one document on the server, and one that is too big is never saved again. */
const LIST_MAX = 500;
const NOTE_MAX = 280;

const INPUT = `${CONTROL} placeholder:text-ink-lo`;

const nameFor = (places: string[]) => tidyTripName(visitedCountryLine(places));

interface Fields {
  draft: TripDraft;
  year: string;
  days: string;
  note: string;
}

const EMPTY: TripDraft = { undated: true, start: '', end: '', places: [], text: '', currencies: {} };

const fieldsOf = (trip?: TripMeta): Fields => ({
  draft: trip?.config ? configToDraft(trip.config) : EMPTY,
  year: trip?.config?.when?.slice(0, 4) ?? '',
  days: trip?.config?.days?.toString() ?? '',
  note: trip?.note?.text ?? '',
});

/** "Peru, 2014" typed as places: the year goes to its own field. */
function takeYear(fields: Fields): Fields {
  const { draft, year } = fields;
  const typed = draft.places.find(
    (p) => !p.match && !p.stop && !pastYearProblem(p.city) && (!year || year === p.city),
  );
  if (!typed) return fields;
  return { ...fields, year: typed.city, draft: { ...draft, places: draft.places.filter((p) => p !== typed) } };
}

/**
 * Adds an old trip to the list, or changes one. A trip that was opened keeps its places here: those
 * belong to its own edit form. `onSaved` gets the stored row and whether its config changed.
 */
export default function LogTripForm({
  trip,
  onSaved,
  onOpen,
  onCancel,
}: {
  trip?: TripMeta;
  onSaved: (trip: TripMeta, configChanged: boolean) => void;
  /** Turns the entry into a trip with days. False when that did not work. */
  onOpen: (id: string) => boolean;
  onCancel: () => void;
}) {
  const [base, setBase] = useState(trip);
  const [fields, setFields] = useState(() => fieldsOf(trip));
  const [problem, setProblem] = useState<{ field: string; text: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => {
    if (problem) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [problem]);

  const { draft, year, days, note } = fields;
  const withPlaces = !base || base.listOnly === true;
  const withYear = withPlaces || base.config?.when !== undefined;

  const edit = (change: Partial<Fields>) => {
    setFields((f) => ({ ...f, ...change }));
    setProblem(null);
  };

  /** What is stored now, or undefined after saying why not. */
  const store = (): { trip: TripMeta; configChanged: boolean } | undefined => {
    const refuse = (field: string, text: string) => setProblem({ field, text });
    const failed = () => refuse('form', 'Could not save. Please try again.');

    let ready = fields;
    if (withPlaces) {
      const refused = typedNameProblem(draft.text);
      if (refused) return void refuse('places', refused);
      ready = takeYear({ ...fields, draft: { ...draft, places: addTyped(draft.places, draft.text, true), text: '' } });
      setFields(ready);
      if (ready.draft.places.length === 0) return void refuse('places', 'Add at least one place.');
      const found = draftProblem(ready.draft);
      if (found) return void refuse('places', found.text);
    }
    const typedDays = ready.days.trim();
    const length = typedDays ? Number(typedDays) : undefined;
    if (withYear) {
      const wrong = pastYearProblem(ready.year.trim());
      if (wrong) return void refuse('year', wrong);
      if (length !== undefined && !(/^\d+$/.test(typedDays) && length >= 1 && length <= TRIP_DAYS_MAX)) {
        return void refuse('length', `Days must be a number from 1 to ${TRIP_DAYS_MAX}.`);
      }
    }
    const text = ready.note.replace(UNSAFE_CHARS, ' ').trim();
    const typedYear = ready.year.trim();

    if (!base) {
      const trips = listKnownTrips();
      if (trips.filter((t) => t.id !== DEFAULT_TRIP_ID).length >= LIST_MAX) {
        return void refuse('form', `Your list is full: ${LIST_MAX} trips.`);
      }
      const config = sanitizeTripConfig({
        ...draftConfig(ready.draft, NO_VIBE),
        colour: nextTripColour(trips),
        when: typedYear,
        days: length,
      });
      const added = config && logTrip(nameFor(config.destinations), config, text);
      return added ? { trip: added, configChanged: true } : void failed();
    }

    const now = getKnownTrip(base.id);
    if (!now) return void refuse('form', 'This trip was deleted, so it cannot be saved.');
    if (!now.config) return void failed();
    // Untouched, it may be older than the stored one.
    const noteTyped = ready.note !== (base.note?.text ?? '');
    if (now.config.updatedAt !== base.config?.updatedAt || now.listOnly !== base.listOnly) {
      setBase(now);
      setFields({ ...fieldsOf(now), ...(noteTyped ? { note: ready.note } : {}) });
      return void refuse('form', 'This trip was changed on another device. Check it and save again.');
    }
    const { stored } = ready.draft;
    const edited = withPlaces && stored ? editedConfig({ ...ready.draft, stored }, now.config) : stored;
    // `stored` back means no change, and a lookup may have filled in places since then.
    const places = edited === stored ? now.config : edited;
    const when = now.config.when?.startsWith(typedYear) ? now.config.when : typedYear;
    const config = places && (withYear ? sanitizeTripConfig({ ...places, when, days: length }) : places);
    if (!config) return void failed();
    // Before the config: refused after it, the next try would take the new config for someone else's.
    if (noteTyped && !setTripNote(now.id, text)) return void failed();
    const configChanged = JSON.stringify(config) !== JSON.stringify(now.config);
    if (configChanged && !editTripConfig(now.id, config)) return void failed();
    const name = nameFor(config.destinations);
    if (withPlaces && name !== now.name && now.name === nameFor(now.config.destinations)) renameKnownTrip(now.id, name);
    return { trip: getKnownTrip(now.id)!, configChanged };
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const saved = store();
    if (saved) onSaved(saved.trip, saved.configChanged);
  };

  const open = () => {
    const saved = store();
    if (!saved || onOpen(saved.trip.id)) return;
    setBase(saved.trip);
    setFields(fieldsOf(saved.trip));
    setProblem({ field: 'form', text: 'Could not open it. Please try again.' });
  };

  return (
    // The browser's own message for an empty place box would hide the one below.
    <form
      ref={formRef}
      onSubmit={save}
      noValidate
      data-testid="log-trip"
      className="border-y-2 border-border bg-surface-low px-gut py-4"
    >
      <h3 ref={titleRef} tabIndex={-1} className="pr pr--l break-words text-ink-hi outline-none">
        {!base ? 'Add an old trip' : base.listOnly ? `Edit ${base.name}` : `Note for ${base.name}`}
      </h3>
      <div className="mt-3 flex flex-col gap-3">
        {withPlaces && (
          <DestinationPicker
            label="Where did you go?"
            countries
            places={draft.places}
            onPlaces={(places) => edit(takeYear({ ...fields, draft: { ...draft, places } }))}
            text={draft.text}
            onText={(text) => {
              setFields((f) => ({ ...f, draft: { ...f.draft, text } }));
              setProblem(null);
            }}
            hint="A city or a country, then another if you like."
            problem={problem}
            guesses={draft.stored?.cityCoords}
          />
        )}
        {withYear && (
          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <label htmlFor="log-trip-year" className="pr pr--lo">
                Year
              </label>
              <input
                id="log-trip-year"
                data-testid="log-trip-year"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={10}
                value={year}
                onChange={(e) => edit({ year: e.target.value })}
                {...(problem?.field === 'year' && problemProps())}
                className={INPUT}
              />
              {problem?.field === 'year' && <ProblemText text={problem.text} />}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <label htmlFor="log-trip-days" className="pr pr--lo">
                Days away (optional)
              </label>
              <input
                id="log-trip-days"
                data-testid="log-trip-days"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={10}
                value={days}
                onChange={(e) => edit({ days: e.target.value })}
                {...(problem?.field === 'length' && problemProps())}
                className={INPUT}
              />
              {problem?.field === 'length' && <ProblemText text={problem.text} />}
            </div>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="log-trip-note" className="pr pr--lo">
            One thing you remember (optional)
          </label>
          <input
            id="log-trip-note"
            data-testid="log-trip-note"
            type="text"
            autoComplete="off"
            value={note}
            onChange={(e) => edit({ note: firstChars(e.target.value, NOTE_MAX) })}
            className={INPUT}
          />
        </div>

        {problem?.field === 'form' && <ProblemText text={problem.text} />}
        <div className="flex flex-wrap gap-2">
          <button type="submit" data-testid="log-trip-save" className="btn px-4">
            {!base && <Plus className="h-4 w-4" aria-hidden="true" />}
            {base ? 'Save' : 'Add to log'}
          </button>
          <button type="button" onClick={onCancel} data-testid="log-trip-cancel" className="btn btn--2 px-4">
            Cancel
          </button>
        </div>
        {base?.listOnly && (
          <div className="flex flex-col items-start gap-1">
            <button
              type="button"
              onClick={open}
              aria-describedby="log-trip-open-about"
              data-testid="log-trip-open"
              className="btn btn--2 px-4"
            >
              Open as a trip
            </button>
            <p id="log-trip-open-about" className="text-t-sm text-ink-mid">
              Adds days, money, journal and photos.
            </p>
          </div>
        )}
      </div>
    </form>
  );
}
