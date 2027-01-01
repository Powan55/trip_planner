'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { CURRENCIES } from '@/core/budget/model';
import { formatDateLong, whenLabel } from '@/core/dates/trip-dates';
import { getActiveTripId } from '@/core/storage/gateway';
import { firstChars } from '@/core/text';
import { listKnownTrips, STOPS_MAX, tidyTripName, TRIP_NAME_MAX } from '@/core/trips/registry';
import { useJournal } from '@/hooks/use-journal';
import { currencyLabel } from '@/lib/country-currency';
import {
  addMyThings,
  clearStoppedImport,
  openAsNewTrip,
  readBackup,
  recognise,
  type BackupCounts,
  type BackupPreview,
  type MyThingsResult,
  type Recognised,
  type UnreadablePart,
} from '@/lib/open-backup';
import { isoLocal } from '@/lib/trip-draft';
import { CONTROL } from '@/components/trip-fields';

const NAMES: Record<keyof BackupCounts | UnreadablePart, [one: string, many: string]> = {
  plans: ['plan', 'plans'],
  daysWithPlans: ['day with plans', 'days with plans'],
  expenses: ['expense', 'expenses'],
  budgets: ['budget amount', 'budget amounts'],
  documents: ['document', 'documents'],
  documentsTicked: ['document ticked', 'documents ticked'],
  places: ['saved place', 'saved places'],
  packing: ['packing list item', 'packing list items'],
  favourites: ['favourite', 'favourites'],
  links: ['shared link', 'shared links'],
  anchors: ['map anchor', 'map anchors'],
  journal: ['journal day', 'journal days'],
  photos: ['photo', 'photos'],
  pictures: ['picture', 'pictures'],
  card: ['emergency card field', 'emergency card fields'],
  visits: ['visited place', 'visited places'],
  other: ['other part of the file', 'other parts of the file'],
};
const ROWS = (Object.keys(NAMES) as (keyof typeof NAMES)[]).filter(
  (key): key is keyof BackupCounts => key !== 'visits' && key !== 'other',
);
const some = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;
/** The sentence, or null when there is nothing to say. */
const when = (n: number, one: string, many: string) => (n > 0 ? `${n} ${n === 1 ? one : many}` : null);

const CURRENCY_OPTIONS = CURRENCIES.map((cur) => (
  <option key={cur} value={cur} className="bg-surface text-ink-hi">
    {currencyLabel(cur)}
  </option>
));

const TICK =
  'h-5 w-5 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface';
const TICK_LABEL =
  'flex min-h-tap min-w-0 cursor-pointer items-center gap-2.5 self-start py-1 text-t-body text-ink-hi [&:has(:disabled)]:cursor-not-allowed [&:has(:disabled)]:text-ink-lo';
const HEADING = 'pr pr--l break-words text-ink-hi outline-none';
const SMALL = 'break-words text-t-sm text-ink-mid';

const PROBLEM_ID = 'open-backup-problem';
const invalid = { 'aria-invalid': true, 'aria-describedby': PROBLEM_ID };

function Problem({ text }: { text: string }) {
  return (
    <p role="alert" id={PROBLEM_ID} tabIndex={-1} data-testid="open-backup-error" className="err break-words text-t-sm outline-none">
      {text}
    </p>
  );
}

function Lines({ lines }: { lines: (string | null | false)[] }) {
  const shown = lines.filter(Boolean);
  return shown.length === 0 ? null : (
    <ul className="flex flex-col gap-1 break-words text-t-body text-ink-hi">
      {shown.map((line) => (
        <li key={line as string}>{line}</li>
      ))}
    </ul>
  );
}

function Rows({ rows }: { rows: [label: string, value: ReactNode, why?: string][] }) {
  return (
    <dl className="max-w-2xl text-t-body">
      {rows.map(([label, value, why]) => (
        <div key={label} className="flex flex-wrap justify-between gap-x-4 border-b-hair border-border py-1.5">
          <dt className="min-w-0 break-words text-ink-mid first-letter:uppercase">{label}</dt>
          <dd className="min-w-0 break-words text-ink-hi">{value}</dd>
          {why && <dd className={`basis-full ${SMALL}`}>{why}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** Keeps the account's journal coming in, so what this device lacks is known before anything is added. */
function HoldJournal() {
  useJournal();
  return null;
}

/** What of the person's own things came in, and what did not. */
function MyThings({ result }: { result: MyThingsResult }) {
  const { added, journalKept, cardKept, receiptsWithoutRow, leftInFile } = result;
  const rows = ROWS.flatMap((key): [string, number][] => {
    const n = (added as Partial<BackupCounts>)[key];
    return n ? [[NAMES[key][1], n]] : [];
  });
  return (
    <div data-testid="open-backup-added" className="flex flex-col gap-3">
      {rows.length > 0 ? (
        <>
          <p className="text-t-body text-ink-mid">Added to this trip:</p>
          <Rows rows={rows} />
        </>
      ) : (
        <p className="text-t-body text-ink-hi">
          Nothing was added to your journal, photos, packing list, favourites or emergency card.
        </p>
      )}
      <Lines
        lines={[
          journalKept.length > 0 &&
            `The file differs from your journal on these days. Your journal stays as it is: ${journalKept
              .map(formatDateLong)
              .join('; ')}.`,
          when(
            cardKept,
            'field of your emergency card differs from the file and stays as it is.',
            'fields of your emergency card differ from the file and stay as they are.',
          ),
          when(
            receiptsWithoutRow,
            'photo belongs to an expense or document this trip does not have.',
            'photos belong to expenses or documents this trip does not have.',
          ),
          when(
            leftInFile,
            'shared link or map anchor stays in the file. Only a new trip takes it.',
            'shared links and map anchors stay in the file. Only a new trip takes them.',
          ),
        ]}
      />
    </div>
  );
}

const sizeText = (bytes: number) => (bytes < 1e6 ? 'less than 1 MB' : `about ${Math.round(bytes / 1e6)} MB`);

interface OpenedFile {
  preview: BackupPreview;
  lowSpace: boolean;
}

type Done = { id: string; counts: BackupCounts; withPhotos: boolean } | { mine: MyThingsResult };

/** One file that was read: what is in it, the choices, and the result. */
function ChosenFile({
  file: { preview, lowSpace },
  onRunning,
  onOpened,
  onGo,
}: {
  file: OpenedFile;
  onRunning: (running: boolean) => void;
  onOpened: () => void;
  onGo: (id: string) => boolean;
}) {
  const { config, ask, counts, history, unreadable } = preview;
  const [picked, setPicked] = useState<'new' | 'mine' | null>(null);
  const [name, setName] = useState(preview.name);
  const [place, setPlace] = useState('');
  const [currencies, setCurrencies] = useState<Record<string, string>>({});
  const [unticked, setUnticked] = useState<string[]>([]);
  const [cities, setCities] = useState(true);
  const [photos, setPhotos] = useState(true);
  const [problem, setProblem] = useState<{ field: string; text: string } | null>(null);
  /** `known` as it was at the start: the new trip itself would match the file. */
  const [run, setRun] = useState<{ known: Recognised; done: number; total: number } | null>(null);
  const [partly, setPartly] = useState<MyThingsResult | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const busy = useRef(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => headingRef.current?.focus(), [done]);
  useEffect(() => {
    if (problem) boxRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]')?.focus();
  }, [problem]);

  const openId = getActiveTripId();
  const openName = listKnownTrips().find((t) => t.id === openId)?.name ?? 'the open trip';
  const known = run?.known ?? recognise(preview);
  const { sameFile, sameTrip, isOpen } = known;
  const match = sameFile ?? sameTrip;
  const elsewhere = match && !isOpen ? match : undefined;
  const possible = { new: !sameFile, mine: !elsewhere };
  const preset = !match ? 'new' : elsewhere ? null : 'mine';
  const mode = picked && possible[picked] ? picked : preset;

  const towns = new Set([...history.cities, ...history.confirmed.map((v) => v.city)]).size;
  const refuse = (field: string, text: string) => setProblem({ field, text });
  const problemAt = (field: string) => (problem?.field === field ? <Problem text={problem.text} /> : null);
  const go = (id: string) => {
    if (!onGo(id)) refuse('form', 'Could not open the trip. Please try again.');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy.current || !mode) return;
    const now = recognise(preview);
    if (
      getActiveTripId() !== openId ||
      now.sameFile?.id !== sameFile?.id ||
      now.sameTrip?.id !== sameTrip?.id ||
      now.isOpen !== isOpen
    ) {
      setPicked(null);
      return refuse('form', 'Your trips changed in the meantime. Check what is chosen and try again.');
    }
    if (mode === 'new') {
      if (!tidyTripName(name)) return refuse('name', 'Give the trip a name.');
      if (ask.place && !place.trim()) return refuse('place', 'Add at least one place.');
      const missing = ask.currencies.find(({ legId }) => !currencies[legId]);
      if (missing) return refuse(`currency-${missing.legId}`, 'Choose a currency.');
    }

    const answers = { photos, cities, countries: history.countries.filter((c) => !unticked.includes(c)) };
    const onPhoto = (stored: number, total: number) => setRun({ known: now, done: stored, total });
    let error = 'Something went wrong. Please try again.';
    busy.current = true;
    onRunning(true);
    setRun({ known: now, done: 0, total: 0 });
    setProblem(null);
    setPartly(null);
    try {
      if (mode === 'new') {
        const res = await openAsNewTrip(preview, { ...answers, name, place, currencies }, onPhoto);
        if (res.ok) {
          setDone({ id: res.id, counts: res.counts, withPhotos: photos });
          return onOpened();
        }
        error = res.error;
      } else {
        const res = await addMyThings(preview, answers, onPhoto);
        if (res.ok) return setDone({ mine: res });
        setPartly(res);
        error = res.error ?? error;
      }
    } catch (err) {
      console.warn('[open-backup] import failed:', err);
    } finally {
      busy.current = false;
      setRun(null);
      onRunning(false);
    }
    refuse('form', error);
  };

  const reload = (
    <button
      type="button"
      onClick={() => window.location.reload()}
      data-testid="open-backup-reload"
      className="btn self-start px-4"
    >
      Reload the page to see them
    </button>
  );

  if (done && 'mine' in done) {
    return (
      <div data-testid="open-backup-result" className="mt-4 flex flex-col gap-3">
        <h4 ref={headingRef} tabIndex={-1} className={HEADING}>
          Finished adding to {openName}
        </h4>
        <MyThings result={done.mine} />
        {reload}
      </div>
    );
  }

  if (done) {
    const why = (key: keyof BackupCounts) => {
      if (done.counts[key] === counts[key]) return undefined;
      return done.withPhotos ? 'Some pictures were on this device already.' : 'You left the photos out.';
    };
    return (
      <div ref={boxRef} data-testid="open-backup-result" className="mt-4 flex flex-col gap-3">
        <h4 ref={headingRef} tabIndex={-1} className={HEADING}>
          {tidyTripName(name)} is in your trips
        </h4>
        <Rows
          rows={ROWS.filter((key) => counts[key] + done.counts[key] > 0).map((key) => [
            NAMES[key][1],
            `${counts[key]} in the file, ${done.counts[key]} on this device`,
            why(key),
          ])}
        />
        <p className="max-w-2xl text-t-body text-ink-hi">Open the trip once so all of it reaches your account.</p>
        <p className="max-w-2xl text-t-body text-ink-hi">
          Photos stay on this device. On your other devices, open this file again and add your things.
        </p>
        {problemAt('form')}
        <button type="button" onClick={() => go(done.id)} data-testid="open-backup-go" className="btn self-start px-4">
          Go to the trip
        </button>
      </div>
    );
  }

  return (
    <div ref={boxRef} data-testid="open-backup-preview" className="mt-4 flex flex-col gap-3">
      <HoldJournal />
      <div>
        <h4 ref={headingRef} tabIndex={-1} className={HEADING}>
          {preview.name || 'A trip without a name'}
        </h4>
        {preview.exportedAt && (
          <p className="mt-2 text-t-body text-ink-mid">
            Made on {formatDateLong(isoLocal(new Date(preview.exportedAt)))}
          </p>
        )}
      </div>
      <Rows rows={ROWS.filter((key) => key !== 'card' && counts[key] > 0).map((key) => [NAMES[key][1], counts[key]])} />
      <Lines
        lines={[
          counts.card > 0 && 'Your emergency card is in the file.',
          ...(Object.entries(unreadable) as [UnreadablePart, number][]).map(
            ([part, n]) => `${some(n, NAMES[part])} cannot be read and will be left out.`,
          ),
          when(
            preview.photosWithoutPicture,
            'photo has no picture in this file. It was left out when the file was made.',
            'photos have no picture in this file. They were left out when the file was made.',
          ),
          when(preview.plansOutsideDates, "plan is outside the trip's dates.", "plans are outside the trip's dates."),
          when(preview.plansWithoutDay, 'plan has no day.', 'plans have no day.'),
          when(
            preview.stopsLeftOut,
            `place is over the limit of ${STOPS_MAX} and will be left out. Its plans stay on their days.`,
            `places are over the limit of ${STOPS_MAX} and will be left out. Their plans stay on their days.`,
          ),
        ]}
      />

      <form onSubmit={submit} noValidate>
        <fieldset disabled={run !== null} className="flex min-w-0 flex-col gap-4">
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="pr pr--lo">What to do with this file</legend>
            <div>
              <label className={TICK_LABEL}>
                <input
                  type="radio"
                  name="open-backup-mode"
                  checked={mode === 'new'}
                  disabled={!possible.new}
                  onChange={() => setPicked('new')}
                  aria-describedby={match ? 'open-backup-new-about' : undefined}
                  data-testid="open-backup-new"
                  className={TICK}
                />
                <span className="min-w-0 break-words">New trip from this file</span>
              </label>
              {match && (
                <p id="open-backup-new-about" className={`pl-8 ${SMALL}`}>
                  {sameFile
                    ? `You already opened this file as ${sameFile.name}.`
                    : `You already have this trip as ${match.name}. A new trip would be a second copy.`}
                </p>
              )}
            </div>
            <div>
              <label className={TICK_LABEL}>
                <input
                  type="radio"
                  name="open-backup-mode"
                  checked={mode === 'mine'}
                  disabled={!possible.mine}
                  onChange={() => setPicked('mine')}
                  aria-describedby="open-backup-mine-about"
                  data-testid="open-backup-mine"
                  className={TICK}
                />
                <span className="min-w-0 break-words">Add my private things to {openName}</span>
              </label>
              <div id="open-backup-mine-about" className={`flex flex-col gap-1 pl-8 ${SMALL}`}>
                <p>
                  Journal, photos, packing list, favourites and emergency card. The plan, money, documents, saved
                  places, shared links and map anchors stay as they are.
                </p>
                {!match && !isOpen && (
                  <p className="text-ink-hi">
                    This file was made from {preview.name || 'another trip'}, not from {openName}.
                  </p>
                )}
                {!elsewhere && known.journalOutsideDates > 0 && (
                  <p className="text-ink-hi">
                    {some(known.journalOutsideDates, NAMES.journal)} in the file{' '}
                    {known.journalOutsideDates === 1 ? 'is' : 'are'} outside the dates of {openName}.
                  </p>
                )}
                {elsewhere && <p className="text-ink-hi">Open {elsewhere.name} first.</p>}
              </div>
              {elsewhere && (
                <button
                  type="button"
                  onClick={() => go(elsewhere.id)}
                  data-testid="open-backup-go"
                  className="btn btn--2 ml-8 mt-2 px-4"
                >
                  <span className="min-w-0 break-words">Go to {elsewhere.name}</span>
                </button>
              )}
            </div>
          </fieldset>

          {mode === 'new' && (
            <>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="open-backup-name" className="pr pr--lo">
                  Trip name
                </label>
                <input
                  id="open-backup-name"
                  data-testid="open-backup-name"
                  value={name}
                  onChange={(e) => {
                    setName(firstChars(e.target.value, TRIP_NAME_MAX));
                    setProblem(null);
                  }}
                  required
                  autoComplete="off"
                  {...(problem?.field === 'name' && invalid)}
                  className={CONTROL}
                />
                {problemAt('name')}
              </div>
              <Rows
                rows={[
                  [
                    'Dates',
                    config.start && config.end
                      ? `${formatDateLong(config.start)} – ${formatDateLong(config.end)}`
                      : config.when
                        ? whenLabel(config.when)
                        : 'No dates yet',
                  ],
                  ...(ask.place ? [] : [['Places', config.destinations.join(', ')] as [string, string]]),
                ]}
              />
              {ask.place && (
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor="open-backup-place" className="pr pr--lo">
                    Where does the trip go?
                  </label>
                  <input
                    id="open-backup-place"
                    data-testid="open-backup-place"
                    value={place}
                    onChange={(e) => {
                      setPlace(e.target.value);
                      setProblem(null);
                    }}
                    required
                    autoComplete="off"
                    {...(problem?.field === 'place' && invalid)}
                    className={CONTROL}
                  />
                  {problemAt('place')}
                </div>
              )}
              {ask.currencies.map(({ legId, name: section }) => (
                <div key={legId} className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={`open-backup-currency-${legId}`} className="pr pr--lo break-words">
                    {section ? `Currency in ${section}` : 'Currency'}
                  </label>
                  <select
                    id={`open-backup-currency-${legId}`}
                    data-testid={`open-backup-currency-${legId}`}
                    value={currencies[legId] ?? ''}
                    onChange={(e) => {
                      setCurrencies({ ...currencies, [legId]: e.target.value });
                      setProblem(null);
                    }}
                    required
                    {...(problem?.field === `currency-${legId}` && invalid)}
                    className={`${CONTROL} max-w-full self-start`}
                  >
                    <option value="" className="bg-surface text-ink-hi">
                      Choose a currency
                    </option>
                    {CURRENCY_OPTIONS}
                  </select>
                  {problemAt(`currency-${legId}`)}
                </div>
              ))}
            </>
          )}

          {mode && history.countries.length + towns > 0 && (
            <fieldset className="flex min-w-0 flex-col">
              <legend className="pr pr--lo">Places you have been</legend>
              {history.countries.map((country) => (
                <label key={country} className={TICK_LABEL}>
                  <input
                    type="checkbox"
                    checked={!unticked.includes(country)}
                    onChange={(e) =>
                      setUnticked(e.target.checked ? unticked.filter((c) => c !== country) : [...unticked, country])
                    }
                    className={TICK}
                  />
                  <span className="min-w-0 break-words">{country}</span>
                </label>
              ))}
              {towns > 0 && (
                <label className={TICK_LABEL}>
                  <input type="checkbox" checked={cities} onChange={(e) => setCities(e.target.checked)} className={TICK} />
                  Cities ({towns})
                </label>
              )}
            </fieldset>
          )}

          {mode && counts.photos > 0 && (
            <div>
              {lowSpace && (
                <p id="open-backup-space" data-testid="open-backup-space" className="break-words text-t-body text-ink-hi">
                  This device may not have enough space for the photos. You can leave them out and add them later.
                </p>
              )}
              <label className={TICK_LABEL}>
                <input
                  type="checkbox"
                  checked={photos}
                  onChange={(e) => setPhotos(e.target.checked)}
                  aria-describedby={lowSpace ? 'open-backup-space' : undefined}
                  data-testid="open-backup-photos"
                  className={TICK}
                />
                Photos ({counts.photos}
                {counts.pictures > 0 && `, ${sizeText(preview.photoBytes)}`})
              </label>
            </div>
          )}

          {problemAt('form')}
          {partly && <MyThings result={partly} />}
          {partly && Object.values(partly.added).some(Boolean) && reload}
          {mode && (
            <button type="submit" aria-busy={run !== null} data-testid="open-backup-submit" className="btn self-start px-4">
              {mode === 'new' ? (run ? 'Opening…' : 'Open as a new trip') : run ? 'Adding…' : 'Add my things'}
            </button>
          )}
        </fieldset>
        <p role="status" data-testid="open-backup-progress" className="mt-2 text-t-body text-ink-hi">
          {run && run.total > 0 ? `Photo ${run.done} of ${run.total}` : ''}
        </p>
        {run && <p className="text-t-body text-ink-mid">Keep this page open until it is done.</p>}
      </form>
    </div>
  );
}

async function freeSpace(): Promise<number> {
  try {
    const { quota = Infinity, usage = 0 } = await navigator.storage.estimate();
    return quota - usage;
  } catch {
    return Infinity;
  }
}

/** Opens a backup file as a trip of its own, or adds only the person's own things in it to the open trip. */
export default function OpenBackup({
  onOpened,
  onGo,
}: {
  /** A trip was added to the list. */
  onOpened: () => void;
  /** Opens a trip and leaves the page. False when that did not work. */
  onGo: (id: string) => boolean;
}) {
  const [file, setFile] = useState<(OpenedFile & { key: number }) | null>(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [running, setRunning] = useState(false);
  const latest = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => void clearStoppedImport(), []);
  useEffect(() => {
    if (error) boxRef.current?.querySelector<HTMLElement>('[role="alert"]')?.focus();
  }, [error]);

  const choose = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files?.[0];
    e.target.value = ''; // the same file again still fires `change`
    if (!chosen) return;
    const key = ++latest.current;
    setFile(null);
    setError('');
    setReading(true);
    const [preview, free] = await Promise.all([readBackup(chosen), freeSpace()]);
    if (key !== latest.current) return;
    setReading(false);
    if ('error' in preview) setError(preview.error);
    else setFile({ key, preview, lowSpace: free < preview.photoBytes });
  };

  return (
    <div
      ref={boxRef}
      data-testid="open-backup"
      className="border-y-2 border-border bg-surface-low px-gut py-4"
    >
      <h3 className="pr pr--l text-ink-hi">Open a backup</h3>
      <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
        Make a new trip from a backup file, or add only your own private things in it to the trip that is open.
      </p>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={running}
        aria-busy={reading}
        data-testid="open-backup-choose"
        className="btn btn--2 mt-3 px-4"
      >
        <Upload className="h-4 w-4" aria-hidden="true" />
        Choose backup file
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="application/json,.json,.gz,application/gzip"
        onChange={choose}
        disabled={running}
        aria-label="Choose a backup file to open"
        tabIndex={-1}
        data-testid="open-backup-input"
        className="sr-only"
      />
      <p role="status" className="mt-2 text-t-body text-ink-mid">
        {reading ? 'Reading the file…' : ''}
      </p>
      {error && <Problem text={error} />}
      {file && <ChosenFile key={file.key} file={file} onRunning={setRunning} onOpened={onOpened} onGo={onGo} />}
    </div>
  );
}
