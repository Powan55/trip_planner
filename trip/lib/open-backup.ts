/**
 * Opens a backup file as a new trip, or adds only the person's own things in it to the open trip.
 * (Restoring a trip into itself is `importTripBackup` in lib/trip-backup.ts.)
 *
 * A new trip gets a fresh id. All its data is stored under that id and counted again before the trip
 * is listed, so a stopped or refused import leaves no trip; key 60 names what has to be cleaned up.
 * Neither way changes a trip's shared data: whatever cannot be read, or is kept as it was, is counted.
 */
import type { DayPlan } from '@/lib/trip-data';
import { stampWholeBudget } from '@/core/budget/flatten';
import type { Expense } from '@/core/budget/expenses';
import { isCurrencyCode, type BudgetModel } from '@/core/budget/model';
import { loadExpenses } from '@/core/budget/storage';
import type { DocItem } from '@/core/docs/model';
import { loadDocs } from '@/core/docs/storage';
import { loadIce, sanitizeIce, saveIce, type IceCard } from '@/core/ice/ice';
import type { JournalEntry } from '@/core/journal/model';
import { loadJournal, saveJournal } from '@/core/journal/storage';
import type { PackingItem } from '@/core/packing/model';
import { loadPacking, packingSeed } from '@/core/packing/storage';
import { defaultBlobStore } from '@/core/photos/blob-store';
import { sanitizePhotos, type PhotoMeta } from '@/core/photos/model';
import { loadPhotos, savePhotos } from '@/core/photos/storage';
import type { MyPlace } from '@/core/places/model';
import {
  addVisit,
  confirmVisit,
  foldPlaceName,
  getVisitConfirmations,
  getVisited,
  tidyPlaceName,
  type VisitConfirmation,
} from '@/core/places/visited';
import { sanitizeItems as sanitizeLinks, type ShareItem } from '@/core/share/model';
import {
  DEFAULT_TRIP_ID,
  favoritesStore,
  getActiveTripId,
  getSyncCode,
  hasKey,
  isDemo,
  keyFor,
  keyForTrip,
  markTripCreatedHere,
  packingStore,
  readJson,
  removeKey,
  STORAGE_KEYS,
  deviceStore,
  unmarkTripCreatedHere,
  wasTripCreatedHere,
  writeJson,
  type TripScopedSlot,
} from '@/core/storage/gateway';
import { compareHlc, parse } from '@/core/sync/hlc';
import { markUnsent } from '@/core/sync/outbox';
import { firstSyncStamp, reorderSyncStamps } from '@/core/sync/stamp';
import { UNSAFE_CHARS } from '@/core/text';
import { getActiveTrip } from '@/core/trips';
import { nextTripColour } from '@/core/trips/colour';
import { NO_VIBE, PLACEHOLDER_CITY, PLACEHOLDER_DATE } from '@/core/trips/custom';
import {
  addStoredTrip,
  getKnownTrip,
  isLegId,
  isRealDay,
  listKnownTrips,
  queueTripMeta,
  readTripSyncQueue,
  sanitizeTripConfig,
  STOPS_MAX,
  tidyTripName,
  TRIP_DAYS_MAX,
  wipeForgottenTripData,
  type TripConfigBlock,
  type TripMeta,
} from '@/core/trips/registry';
import { makeEnvelope, type VaultEnvelope } from '@/core/vault/envelope';
import { parsePlans } from '@/core/vault/export-import';
import { detectVersion, extractPayload } from '@/core/vault/load-save';
import { CURRENT_ITINERARY_VERSION, runItineraryMigrations } from '@/core/vault/migrations';
import { parseItineraryPayload } from '@/core/vault/schema';
import { addDays } from '@/lib/booking';
import { currencyForCountry } from '@/lib/country-currency';
import { getTripId, isRemoteConfigured } from '@/lib/firebase-config';
import { ISO_COUNTRIES, ISO_COUNTRY_CODES } from '@/lib/iso-countries';
import { ownTimeMeta, readMeta, writeMeta, type Meta } from '@/lib/journal-dirty';
import { CREATE_PUSH_BUDGET_MS, publishNewTrip, settleWithin } from '@/lib/publish-trip';
import { BACKUP_VERSION, dataUrlToBlob, DOMAINS, isTripBackup, NEWER_VERSION, readBackupText } from '@/lib/trip-backup';
import { getActiveTraveler } from '@/lib/token-auth';
import { realClock } from '@/lib/trip-now';

type Raw = Record<string, unknown>;
type Slots = Partial<Record<TripScopedSlot, unknown>>;

/** What a trip holds, by storage slot. A slot the file does not have, or that cannot be read, is absent. */
interface TripData {
  itinerary?: DayPlan[];
  expenses?: Expense[];
  budget?: BudgetModel;
  docsChecklist?: DocItem[];
  myPlaces?: MyPlace[];
  packing?: PackingItem[];
  favorites?: string[];
  shareInbox?: ShareItem[];
  dayAnchors?: Record<string, string>;
  journal?: JournalEntry[];
  photos?: PhotoMeta[];
  ice?: IceCard;
}

export interface BackupCounts {
  plans: number;
  daysWithPlans: number;
  expenses: number;
  budgets: number;
  documentsTicked: number;
  documents: number;
  places: number;
  packing: number;
  favourites: number;
  links: number;
  anchors: number;
  journal: number;
  photos: number;
  pictures: number;
  /** Filled fields of the emergency card. */
  card: number;
}

export type UnreadablePart = Exclude<keyof BackupCounts, 'daysWithPlans' | 'documentsTicked'> | 'visits' | 'other';

export interface TravelHistory {
  countries: string[];
  cities: string[];
  confirmed: VisitConfirmation[];
}

export interface BackupPreview {
  /** A suggestion, '' when the file gives none. */
  name: string;
  exportedAt?: string;
  /** Dates, places and sections. The currency of a section in `ask` is '' here. */
  config: TripConfigBlock;
  ask: { place: boolean; currencies: { legId: string; name: string }[] };
  counts: BackupCounts;
  /** Rows that cannot be read and are left out. `other`: parts this version does not take, a log of past trips among them. */
  unreadable: Partial<Record<UnreadablePart, number>>;
  photoBytes: number;
  /** Photos the file lists without a picture. */
  photosWithoutPicture: number;
  plansOutsideDates: number;
  plansWithoutDay: number;
  /** Stops over the limit. Their plans stay on their days. */
  stopsLeftOut: number;
  history: TravelHistory;
  data: TripData;
  /** Data URLs by photo id. Emptied while they are stored. */
  pictures: Map<string, string>;
  file: Blob;
  /** The ids the file names. Never stored: an id opens a trip. */
  tripIds: string[];
}

export interface HistoryAnswers {
  /** The ticked countries of `history`. */
  countries: string[];
  cities: boolean;
}

export interface NewTripAnswers extends HistoryAnswers {
  name: string;
  photos: boolean;
  /** Needed when `ask.place`. */
  place?: string;
  /** By leg id, one for each of `ask.currencies`. */
  currencies?: Record<string, string>;
}

export interface MyThingsAnswers extends HistoryAnswers {
  photos: boolean;
}

export type OnPhoto = (done: number, total: number) => void;

const NO_SPACE = 'There is not enough space on this device.';
const NO_PHOTO_STORE = 'This browser cannot store photos.';
const IN_DEMO = 'This does not work while the demo trip is open.';
const SIGNED_OUT = 'Sign in first.';
const CHANGED = 'Something else changed the data on this device.';
const BUSY = 'This is already running in another tab.';

const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const entriesOf = (v: unknown): [string, unknown][] => (isObject(v) ? Object.entries(v) : []);
const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0);
const isSet = (v: unknown) => v !== undefined && v !== null && v !== '' && v !== 0;

/** One count for the file, for what is written, and for what is read back. */
function countTrip(data: TripData, pictures: number): BackupCounts {
  const days = data.itinerary ?? [];
  const { legBudgets = {}, categoryBudgets = {} } = data.budget ?? {};
  const amounts = [legBudgets, ...Object.values(categoryBudgets)].flatMap((group) => Object.values(group ?? {}));
  return {
    plans: sum(days.map((d) => d.items.length)),
    daysWithPlans: days.filter((d) => d.items.length > 0).length,
    expenses: data.expenses?.length ?? 0,
    budgets: amounts.filter((n) => Number(n) > 0).length,
    documentsTicked: data.docsChecklist?.filter((d) => d.checked).length ?? 0,
    documents: data.docsChecklist?.length ?? 0,
    places: data.myPlaces?.length ?? 0,
    packing: data.packing?.length ?? 0,
    favourites: data.favorites?.length ?? 0,
    links: data.shareInbox?.length ?? 0,
    anchors: Object.keys(data.dayAnchors ?? {}).length,
    journal: data.journal?.length ?? 0,
    photos: data.photos?.length ?? 0,
    pictures,
    card: Object.keys(data.ice ?? {}).length,
  };
}

// Reading a file

const cleanCity = (raw: string) => {
  const city = raw.replace(UNSAFE_CHARS, ' ').trim();
  return city === PLACEHOLDER_CITY ? '' : city;
};

/** Order and conflict stamps belong to the trip the file was made of. */
function withoutStamps<T extends object>(row: T): T {
  const out = { ...row } as Raw;
  for (const key of ['rev', 'hlc', 'ord', 'doneHlc', 'fieldHlc', 'deleted']) delete out[key];
  return out as T;
}

/** A merge keeps one row per id, so the later of two gets its own. */
function withOwnIds<T extends { id: string }>(rows: T[], seen: Set<string>): T[] {
  return rows.map((row) => {
    const next = seen.has(row.id) ? { ...row, id: crypto.randomUUID() } : row;
    seen.add(next.id);
    return next;
  });
}

/** The rows of a list that can be read. Deleted ones are left out and are not a loss. */
function readRows<T extends object | string>(
  raw: unknown,
  clean: (live: unknown[]) => T[] | null,
): { rows?: T[]; lost: number } {
  if (raw === undefined || raw === null) return { lost: 0 };
  if (!Array.isArray(raw)) return { lost: 1 };
  const live = raw.filter((row) => !isObject(row) || row.deleted !== true);
  const rows = clean(live) ?? [];
  return { rows: rows.length > 0 || live.length === 0 ? rows : undefined, lost: live.length - rows.length };
}

function readDays(raw: unknown): { days: DayPlan[]; lost: number } {
  if (raw === undefined || raw === null) return { days: [], lost: 0 };
  const version = detectVersion(raw);
  const payload = version === null ? null : extractPayload(raw, version);
  if (version === null || !Array.isArray(payload)) return { days: [], lost: 1 };

  let total = 0;
  const rows: Raw[] = [];
  for (const day of payload) {
    const { items = [] } = Object(day) as { items?: unknown };
    const live = Array.isArray(items) ? items.filter((item) => !isObject(item) || item.deleted !== true) : [];
    total += isObject(day) && Array.isArray(items) ? live.length : 1;
    if (isObject(day)) rows.push({ ...day, items: live.filter(isObject) });
  }
  let migrated: unknown = rows;
  try {
    if (version <= CURRENT_ITINERARY_VERSION) migrated = runItineraryMigrations(rows, version);
  } catch {
    // no such version: read as it is
  }

  const byDate = new Map<string, DayPlan>();
  for (const day of parseItineraryPayload(migrated) ?? []) {
    if (!isRealDay(day.date)) continue;
    const first = byDate.get(day.date);
    byDate.set(day.date, { ...day, ...first, items: [...(first?.items ?? []), ...day.items] });
  }
  const seen = new Set<string>();
  const days = [...byDate.values()]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((day) => ({ ...day, city: cleanCity(day.city), items: withOwnIds(day.items, seen).map(withoutStamps) }));
  return { days, lost: total - sum(days.map((d) => d.items.length)) };
}

const usableAmount = (row: unknown) => {
  const amount = isObject(row) ? row.amount : undefined;
  const n = typeof amount === 'string' && amount.trim() ? Number(amount) : amount;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
};

function readBudget(raw: unknown, legOf: (id: string) => string): { budget?: BudgetModel; lost: number } {
  if (raw === undefined || raw === null) return { lost: 0 };
  const clean = DOMAINS.budget.validate(raw);
  if (!clean || !isObject(raw)) return { lost: 1 };
  // The validator adds the sections of the open trip.
  const own = <T>(map: Partial<Record<string, T>>, inFile: unknown): Record<string, T> =>
    Object.fromEntries(
      entriesOf(inFile).flatMap(([leg]) => {
        const value = leg !== '__proto__' && Object.prototype.hasOwnProperty.call(map, leg) ? map[leg] : undefined;
        return value === undefined ? [] : [[legOf(leg), value]];
      }),
    );
  const budget: BudgetModel = {
    version: 1,
    homeCurrency: clean.homeCurrency,
    rates: clean.rates,
    legBudgets: own(clean.legBudgets, raw.legBudgets),
    categoryBudgets: own(clean.categoryBudgets, raw.categoryBudgets),
  };
  const amounts = [
    ...entriesOf(raw.legBudgets).map(([, v]) => v),
    ...entriesOf(raw.categoryBudgets).flatMap(([, group]) => (isObject(group) ? Object.values(group) : [group])),
  ].filter(isSet).length;
  const rates = entriesOf(raw.rates).filter(([, v]) => isSet(v)).length - Object.keys(budget.rates).length;
  const home = isSet(raw.homeCurrency) && raw.homeCurrency !== budget.homeCurrency ? 1 : 0;
  return { budget, lost: amounts - countTrip({ budget }, 0).budgets + rates + home };
}

function readHistory(raw: unknown): { history: TravelHistory; lost: number } {
  const { countries, cities, confirmed } = Object(raw) as Raw;
  const tidy = (v: unknown) => {
    const name = tidyPlaceName(v);
    return name.ok ? name.value : '';
  };
  const names = (list: unknown) => readRows(list, (rows) => rows.map(tidy).filter(Boolean));
  const visits = readRows(confirmed, (rows) =>
    rows.flatMap((row): VisitConfirmation[] => {
      const { city, country, at } = Object(row) as Raw;
      const name = tidy(city);
      return name && typeof at === 'string' && at.trim() ? [{ city: name, country: tidy(country), at: at.trim() }] : [];
    }),
  );
  const [land, town] = [names(countries), names(cities)];
  const once = (list: string[]) => [...new Map(list.map((name) => [foldPlaceName(name), name] as const)).values()];
  const seen = visits.rows ?? [];
  return {
    history: {
      countries: once([...(land.rows ?? []), ...seen.map((v) => v.country).filter(Boolean)]),
      cities: once(town.rows ?? []),
      confirmed: seen,
    },
    lost: land.lost + town.lost + visits.lost,
  };
}

const countryAt = (name: string) => ISO_COUNTRIES.findIndex((c) => c.toLowerCase() === name.trim().toLowerCase());

/** A currency only when it is certain, else ''. */
function certainCurrency(rows: Expense[], country: number): string {
  const codes = new Set(rows.flatMap((row) => row.currency ?? []));
  if (country >= 0) codes.add(currencyForCountry(ISO_COUNTRY_CODES[country]));
  // A row without a code is in the section's currency, which is what is being looked for.
  const known = country >= 0 || rows.every((row) => row.currency);
  return codes.size === 1 && known ? [...codes][0] : '';
}

/** The config with its currencies as the file states them: the sanitizer puts USD where it has none. */
function withStatedCurrencies(config: TripConfigBlock, raw: Raw, expenses: Expense[]): TripConfigBlock {
  const codeIn = (v: unknown) => (typeof v === 'string' && isCurrencyCode(v.trim()) ? v.trim() : '');
  const certain = (leg: string, country: number) => certainCurrency(expenses.filter((e) => e.leg === leg), country);
  const inFile = (Array.isArray(raw.legs) ? raw.legs : []).map((leg) => Object(leg) as Raw);
  const legs = config.legs?.map((leg) => ({
    ...leg,
    currency: codeIn(inFile.find(({ id }) => id === leg.id)?.currency) || certain(leg.id, countryAt(leg.name)),
  }));
  const currency = codeIn(raw.currency) || (legs ? legs[0].currency : certain('main', -1));
  return { ...config, ...(legs ? { legs } : {}), currency };
}

/** Dates, places and sections worked out from the days of a file that does not state them. */
function configFromDays(
  days: DayPlan[],
  data: TripData,
  legNames: Map<string, string>,
): { config: TripConfigBlock; stopsLeftOut: number } {
  const dated = days.filter((d) => d.date !== PLACEHOLDER_DATE);
  const start = dated[0]?.date;
  const lastDay = dated[dated.length - 1]?.date;
  const latest = start && addDays(start, TRIP_DAYS_MAX - 1);
  const end = latest && lastDay && lastDay > latest ? latest : lastDay;

  const budgets = [data.budget?.legBudgets ?? {}, data.budget?.categoryBudgets ?? {}].flatMap((map) =>
    Object.entries(map).flatMap(([leg, v]) => (v ? [leg] : [])),
  );
  const ids = new Set([
    ...(dated.length > 0 ? dated : days).map((d) => d.country),
    ...days.filter((d) => d.items.length > 0).map((d) => d.country),
    ...(data.expenses ?? []).map((e) => e.leg),
    ...budgets,
    ...(data.myPlaces ?? []).map((p) => p.legId),
  ]);
  if (ids.size === 0) ids.add('main');
  const several = ids.size > 1 || !ids.has('main');

  const legs = [...ids].map((id) => {
    const rows = (data.expenses ?? []).filter((e) => e.leg === id);
    // A label is shown instead of the section on a day spent elsewhere, so it names one only if all days agree.
    const labels = new Set(days.filter((d) => d.country === id).map((d) => d.countryLabel ?? ''));
    const byId = countryAt(id);
    const country = byId >= 0 || labels.size !== 1 ? byId : countryAt([...labels][0]);
    return { id, name: ISO_COUNTRIES[country] ?? legNames.get(id) ?? id, currency: certainCurrency(rows, country) };
  });

  const stops: NonNullable<TripConfigBlock['stops']> = [];
  let city = '';
  for (const day of dated.length > 0 ? dated : days) {
    city = day.city || city;
    const last = stops[stops.length - 1];
    if (!city || (last && last.city === city && last.legId === (several ? day.country : undefined))) continue;
    if (end && day.date > end) continue;
    stops.push({ ...(start ? { date: day.date } : {}), city, ...(several ? { legId: day.country } : {}) });
  }
  const kept = stops.slice(0, STOPS_MAX);
  return {
    config: {
      ...(start && end ? { start, end } : {}),
      destinations: [...new Set(kept.map((s) => s.city))],
      vibe: NO_VIBE,
      ...(several ? { legs } : {}),
      currency: legs[0].currency,
      stops: kept,
      updatedAt: 0,
    },
    stopsLeftOut: stops.length - kept.length,
  };
}

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

/** What is read from beside the domains. The past trips in `log` are not. */
const ENVELOPE_KEYS = ['format', 'version', 'exportedAt', 'tripId', 'remoteId', 'domains', 'photos', 'trip', 'history', 'ice'];

const cannotRead = { error: 'Could not read that backup file. No changes were made to your trip.' };

/** Read a chosen file. Writes nothing and never rejects. */
export async function readBackup(file: Blob): Promise<BackupPreview | { error: string }> {
  const read = await readBackupText(file);
  if ('error' in read) return read;
  try {
    return await previewOf(file, read);
  } catch (err) {
    console.warn('[open-backup] could not read the file:', err);
    return cannotRead;
  }
}

async function previewOf(file: Blob, read: { text: string }): Promise<BackupPreview | { error: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    parsed = undefined;
  }
  const whole = isTripBackup(parsed);
  // An old export holds the plan and nothing else.
  if (!whole && (parsed === undefined || detectVersion(parsed) === null)) {
    const refused = parsePlans(read.text);
    return refused.ok ? cannotRead : { error: refused.error };
  }
  const env: Raw = whole ? { ...(parsed as object) } : { domains: { itinerary: parsed } };
  parsed = undefined;
  read.text = '';
  if (whole && !(typeof env.version === 'number' && env.version <= BACKUP_VERSION)) return { error: NEWER_VERSION };

  const domains = env.domains as Raw;
  const inFile = (key: string) => (Object.prototype.hasOwnProperty.call(domains, key) ? domains[key] : undefined);

  const legIds = new Map<string, string>();
  const legNames = new Map<string, string>();
  /** The id as it is, unless a trip cannot have it. */
  const legOf = (raw: string): string => {
    const name = raw.replace(UNSAFE_CHARS, ' ').trim();
    if (isLegId(raw)) return raw;
    const id = legIds.get(raw) ?? `l${crypto.randomUUID().slice(0, 8)}`;
    legIds.set(raw, id);
    legNames.set(id, name || id);
    return id;
  };

  const plan = readDays(inFile('itinerary'));
  const days = plan.days.map((day) => ({ ...day, country: legOf(day.country) }));
  const expenses = readRows(inFile('expenses'), (rows) => DOMAINS.expenses.validate(rows.filter(usableAmount)));
  const budget = readBudget(inFile('budget'), legOf);
  const documents = readRows(inFile('docsChecklist'), DOMAINS.docsChecklist.validate);
  const places = readRows(inFile('myPlaces'), DOMAINS.myPlaces.validate);
  const packing = readRows(inFile('packing'), DOMAINS.packing.validate);
  const favourites = readRows(inFile('favorites'), DOMAINS.favorites.validate);
  // The usual check drops every day outside the dates of the open trip.
  const links = readRows(inFile('shareInbox'), (rows) => sanitizeLinks(rows, isRealDay));
  const journal = readRows(inFile('journal'), DOMAINS.journal.validate);
  const anchors = inFile('dayAnchors');
  const dayAnchors = (DOMAINS.dayAnchors.validate(anchors) ?? undefined) as TripData['dayAnchors'];
  const { meta, blobs } = Object(env.photos) as Raw;
  const photos = readRows(meta, sanitizePhotos);
  const ice = sanitizeIce(env.ice);
  const { history, lost: visitsLost } = readHistory(env.history);

  const data: TripData = {
    itinerary: days.length > 0 ? days : undefined,
    expenses:
      expenses.rows && withOwnIds(expenses.rows, new Set()).map((row) => withoutStamps({ ...row, leg: legOf(row.leg) })),
    budget: budget.budget,
    docsChecklist: documents.rows?.map(withoutStamps),
    myPlaces: places.rows?.map((row) => withoutStamps({ ...row, legId: legOf(row.legId) })),
    packing: packing.rows,
    favorites: favourites.rows,
    shareInbox: links.rows,
    dayAnchors,
    journal: journal.rows,
    photos: photos.rows,
    ice: Object.keys(ice).length > 0 ? ice : undefined,
  };

  const listed = new Set(data.photos?.map((p) => p.id));
  const pictures = new Map<string, string>();
  const named = new Set(Array.isArray(meta) ? meta.map((row) => (Object(row) as Raw).id) : []);
  const unnamed = entriesOf(blobs).filter(([id]) => !named.has(id)).length;
  let photoBytes = 0;
  let badPictures = 0;
  for (const [id, url] of entriesOf(blobs)) {
    if (!listed.has(id)) continue;
    try {
      photoBytes += dataUrlToBlob(url as string).size;
      pictures.set(id, url as string);
    } catch {
      badPictures += 1;
    }
  }

  const trip = Object(env.trip) as Raw;
  const stated = sanitizeTripConfig(trip.config);
  const worked = stated ? null : configFromDays(days, data, legNames);
  const source = stated ? withStatedCurrencies(stated, trip.config as Raw, data.expenses ?? []) : worked!.config;
  const statedStops = stated && (trip.config as Raw).stops;
  const tripIds = [env.remoteId, env.tripId].filter((id): id is string => typeof id === 'string' && id !== '');
  const config: TripConfigBlock = {
    ...source,
    updatedAt: Math.min(source.updatedAt, Date.now()),
    importedFrom: {
      file: await hash(`${String(env.exportedAt ?? '')}\n${JSON.stringify(domains)}`),
      ...(tripIds.length > 0 ? { trip: await hash(tripIds[0]) } : {}),
    },
  };
  const sections = config.legs ?? [{ id: 'main', name: config.destinations.join(' × '), currency: config.currency }];
  const countries = (config.legs ?? []).map((l) => l.name).filter((name) => countryAt(name) >= 0);

  const plansOn = (test: (date: string) => boolean) =>
    sum(days.filter((d) => test(d.date)).map((d) => d.items.length));
  const outside = (date: string) => !config.start || date < config.start || date > config.end!;
  const unreadable: BackupPreview['unreadable'] = {
    plans: plan.lost,
    expenses: expenses.lost,
    budgets: budget.lost,
    documents: documents.lost,
    places: places.lost,
    packing: packing.lost,
    favourites: favourites.lost,
    links: links.lost,
    anchors: isObject(anchors) ? Object.keys(anchors).length - Object.keys(dayAnchors ?? {}).length : isSet(anchors) ? 1 : 0,
    journal: journal.lost,
    photos: unnamed + (unnamed === 0 || Array.isArray(meta) ? photos.lost : 0),
    pictures: badPictures,
    card: isObject(env.ice)
      ? Object.values(env.ice).filter(isSet).length - Object.keys(ice).length
      : isSet(env.ice) ? 1 : 0,
    visits: visitsLost,
    other:
      Object.keys(domains).filter((key) => key !== 'itinerary' && !Object.keys(DOMAINS).includes(key)).length +
      Object.keys(env).filter((key) => !ENVELOPE_KEYS.includes(key)).length,
  };
  return {
    name:
      tidyTripName(typeof trip.name === 'string' ? trip.name : '') ||
      tidyTripName(countries.join(' × ') || config.destinations[0] || ''),
    ...(typeof env.exportedAt === 'string' && !Number.isNaN(Date.parse(env.exportedAt)) ? { exportedAt: env.exportedAt } : {}),
    config,
    ask: {
      place: config.destinations.length === 0,
      currencies: sections.filter((s) => !s.currency).map((s) => ({ legId: s.id, name: s.name })),
    },
    counts: countTrip(data, pictures.size),
    unreadable: Object.fromEntries(Object.entries(unreadable).filter(([, n]) => n > 0)),
    photoBytes,
    photosWithoutPicture: listed.size - pictures.size - badPictures,
    plansOutsideDates: plansOn((date) => date !== PLACEHOLDER_DATE && outside(date)),
    plansWithoutDay: plansOn((date) => date === PLACEHOLDER_DATE),
    stopsLeftOut:
      worked?.stopsLeftOut ?? (Array.isArray(statedStops) ? statedStops.length - (stated!.stops?.length ?? 0) : 0),
    history,
    data,
    pictures,
    file,
    tripIds,
  };
}

// What this device already has

export interface Recognised {
  /** The trip this very file was opened as before. */
  sameFile?: TripMeta;
  /** Another trip opened from a backup of the same trip, or the trip the file was made of. */
  sameTrip?: TripMeta;
  /** The file is of the trip that is open. */
  isOpen: boolean;
  /** Journal days in the file outside the dates of the open trip. */
  journalOutsideDates: number;
}

export function recognise(preview: BackupPreview): Recognised {
  const open = getActiveTripId();
  const from = preview.config.importedFrom!;
  const trips = [...listKnownTrips()].sort((a, b) => Number(b.id === open) - Number(a.id === open));
  const sameFile = trips.find((t) => t.config?.importedFrom?.file === from.file);
  const sameTrip = trips.find(
    (t) =>
      (from.trip && t.config?.importedFrom?.trip === from.trip) ||
      (t.id !== DEFAULT_TRIP_ID && preview.tripIds.includes(t.id)),
  );
  const { start, end, undated } = getActiveTrip();
  return {
    sameFile,
    sameTrip,
    isOpen:
      sameFile || sameTrip
        ? [sameFile?.id, sameTrip?.id].includes(open)
        : preview.tripIds.some((id) => id === open || id === getTripId()),
    journalOutsideDates: undated ? 0 : (preview.data.journal ?? []).filter((e) => e.date < start || e.date > end).length,
  };
}

// Writing

/** Null when another tab is at it. */
async function alone<T>(work: () => Promise<T>): Promise<T | null> {
  if (typeof navigator === 'undefined' || !navigator.locks) return work();
  return navigator.locks.request('trip-import', { ifAvailable: true }, (lock) => (lock ? work() : null));
}

/** Whose device this is right now, or null when signed out. */
const account = () => (getActiveTraveler() ? (getSyncCode()?.trim() ?? '') : null);

/** The pictures of the file, read again when an earlier try already used some up. */
async function takePictures(preview: BackupPreview): Promise<{ pictures: Map<string, string> } | { error: string }> {
  if (preview.pictures.size === preview.counts.pictures) return { pictures: preview.pictures };
  const again = await readBackup(preview.file);
  if ('error' in again) return again;
  preview.pictures = again.pictures;
  return { pictures: again.pictures };
}

/** Adds what is ticked to the person's record. False when it could not be stored. */
function addHistory({ countries, cities, confirmed }: TravelHistory, answers: HistoryAnswers): boolean {
  const ticked = new Set(answers.countries.map(foldPlaceName));
  const has = (country: string) => ticked.has(foldPlaceName(country));
  const visits = answers.cities ? confirmed.filter((v) => !v.country || has(v.country)) : [];
  const skipped = new Set(confirmed.filter((v) => v.country && !has(v.country)).map((v) => foldPlaceName(v.city)));
  const lands = countries.filter(has);
  const towns = answers.cities ? cities.filter((city) => !skipped.has(foldPlaceName(city))) : [];
  for (const country of lands) addVisit({ country });
  for (const city of towns) addVisit({ city });
  for (const visit of visits) confirmVisit(visit, visit.at);

  const stored = getVisited();
  const missing = (names: string[], list: string[]) =>
    names.some((name) => !list.some((entry) => foldPlaceName(entry) === foldPlaceName(name)));
  return !(
    missing(lands, stored.countries) ||
    missing(towns, stored.cities) ||
    missing(visits.map((v) => v.city), getVisitConfirmations().confirmed.map((v) => v.city))
  );
}

/** Name, dates, places and currencies as the person left them, or what is still missing. */
function finalConfig(preview: BackupPreview, answers: NewTripAnswers): TripConfigBlock | { error: string } {
  let { config } = preview;
  if (preview.ask.place) {
    const city = cleanCity(answers.place ?? '');
    if (!city) return { error: 'Add at least one place.' };
    const legId = config.legs?.[0].id;
    config = {
      ...config,
      destinations: [city],
      stops: [{ ...(config.start ? { date: config.start } : {}), city, ...(legId ? { legId } : {}) }],
    };
  }
  const answered: Record<string, string> = {};
  for (const { legId, name } of preview.ask.currencies) {
    const given = Object.prototype.hasOwnProperty.call(answers.currencies ?? {}, legId) && answers.currencies![legId];
    if (!isCurrencyCode(given)) return { error: name ? `Choose a currency for ${name}.` : 'Choose a currency.' };
    answered[legId] = given;
  }
  const legs = config.legs?.map((leg) => ({ ...leg, currency: leg.currency || answered[leg.id] }));
  const clean = sanitizeTripConfig({
    ...config,
    ...(legs ? { legs } : {}),
    currency: config.currency || (legs?.[0].currency ?? answered.main),
    colour: config.colour ?? nextTripColour(listKnownTrips()),
  });
  return clean ?? { error: 'The dates or places in this file cannot be used.' };
}

/** What is stored for a trip that is not open. */
function readStored(id: string): TripData {
  const slot = <T>(name: TripScopedSlot) => readJson<T | undefined>('local', keyForTrip(id, name), undefined);
  return {
    itinerary: slot<VaultEnvelope<DayPlan[]>>('itinerary')?.payload,
    expenses: slot('expenses'),
    budget: slot('budget'),
    docsChecklist: slot('docsChecklist'),
    myPlaces: slot('myPlaces'),
    packing: slot('packing'),
    favorites: slot('favorites'),
    shareInbox: slot('shareInbox'),
    dayAnchors: slot('dayAnchors'),
    journal: slot('journal'),
    photos: slot('photos'),
    ice: slot('ice'),
  };
}

/** The slots of the new trip, stamped as rows made here and now when the trip will sync. */
function slotsFor(data: TripData): Slots {
  const sync = isRemoteConfigured();
  const now = realClock.now().getTime();
  const actor = deviceStore.getId();
  const fresh = <T extends object>(row: T): T => (sync ? { ...row, ...firstSyncStamp(now, actor) } : row);
  const { itinerary, expenses = [], budget, docsChecklist, myPlaces, journal, ...rest } = data;
  return {
    ...rest,
    itinerary:
      itinerary &&
      makeEnvelope(
        CURRENT_ITINERARY_VERSION,
        // A merge sorts rows without an order of their own by id.
        itinerary.map((day) => ({
          ...day,
          items: sync ? reorderSyncStamps(day.items.map(fresh), now, actor) : day.items,
        })),
        new Date(now).toISOString(),
      ),
    // Both money slots are always stored: without them the trip counts as not loaded.
    expenses: expenses.map(fresh),
    budget: budget
      ? sync ? stampWholeBudget(budget, now, actor) : budget
      : { version: 1, homeCurrency: 'USD', rates: {}, legBudgets: {}, categoryBudgets: {} },
    docsChecklist: docsChecklist?.map(fresh),
    myPlaces: myPlaces?.map(fresh),
    journal,
    journalSync: sync && journal?.length ? Object.fromEntries(journal.map((e) => [e.date, ownTimeMeta(e)])) : undefined,
  };
}

interface ImportRecord {
  id: string;
  /** The photos whose pictures were not on this device before. Undoing the import deletes those. */
  photos: PhotoMeta[];
}

const readRecord = () => readJson<Partial<ImportRecord> | null>('local', STORAGE_KEYS.tripImport, null);

/** The trip is listed: only its name and config still have to be sent. */
function finishListed(id: string): void {
  if (isRemoteConfigured()) {
    queueTripMeta(id);
    if (!readTripSyncQueue().meta.includes(id)) return; // refused: the record makes the next visit try again
  }
  removeKey('local', STORAGE_KEYS.tripImport);
}

async function undoImport(id: string, photos: PhotoMeta[]): Promise<void> {
  await wipeForgottenTripData(id, photos);
  unmarkTripCreatedHere(id);
  if (readRecord()?.id === id) removeKey('local', STORAGE_KEYS.tripImport);
}

async function clearLeftover(): Promise<void> {
  if (!hasKey('local', STORAGE_KEYS.tripImport)) return;
  const { id, photos } = readRecord() ?? {};
  if (typeof id !== 'string' || !id || id === DEFAULT_TRIP_ID) return removeKey('local', STORAGE_KEYS.tripImport);
  if (getKnownTrip(id)) return finishListed(id);
  await undoImport(id, sanitizePhotos(photos));
}

/** Finish or remove what an import that was stopped left behind. Does nothing while one is running. */
export async function clearStoppedImport(): Promise<void> {
  if (isDemo()) return;
  await alone(clearLeftover);
}

export type OpenResult = { ok: true; id: string; counts: BackupCounts } | { ok: false; error: string };

/**
 * Write the file as a new trip and list it. The open trip stays open: call `joinTrip(id)` and load a
 * page to go there. `counts` is what this device holds afterwards, read back from storage.
 */
export async function openAsNewTrip(
  preview: BackupPreview,
  answers: NewTripAnswers,
  onPhoto?: OnPhoto,
): Promise<OpenResult> {
  if (isDemo()) return { ok: false, error: IN_DEMO };
  if (account() === null) return { ok: false, error: SIGNED_OUT };
  const name = tidyTripName(answers.name);
  if (!name) return { ok: false, error: 'Give the trip a name.' };
  const config = finalConfig(preview, answers);
  if ('error' in config) return { ok: false, error: config.error };

  const result = (await alone(() => storeNewTrip(preview, answers, name, config, onPhoto))) ?? { ok: false, error: BUSY };
  if (result.ok && isRemoteConfigured()) await publishNewTrip(result.id, { name, config });
  return result;
}

async function storeNewTrip(
  preview: BackupPreview,
  answers: NewTripAnswers,
  name: string,
  config: TripConfigBlock,
  onPhoto?: OnPhoto,
): Promise<OpenResult> {
  const nothing = (reason: string): OpenResult => ({ ok: false, error: `${reason} Nothing was added.` });
  const who = account();
  if (who === null) return { ok: false, error: SIGNED_OUT };
  const already = () => recognise(preview).sameFile;
  await clearLeftover();
  if (hasKey('local', STORAGE_KEYS.tripImport)) return nothing(NO_SPACE);
  if (already()) return { ok: false, error: `You already opened this file as ${already()!.name}.` };

  const taken = answers.photos ? await takePictures(preview) : { pictures: new Map<string, string>() };
  if ('error' in taken) return { ok: false, error: taken.error };
  const { pictures } = taken;
  const data: TripData = answers.photos ? preview.data : { ...preview.data, photos: undefined };
  const metas = data.photos ?? [];
  const onDevice = new Set(await defaultBlobStore.list());
  const added = metas.filter((m) => !onDevice.has(m.id));

  const id = crypto.randomUUID();
  const fail = async (reason: string): Promise<OpenResult> => {
    await undoImport(id, added);
    return nothing(reason);
  };
  try {
    const record: ImportRecord = { id, photos: added };
    if (!writeJson('local', STORAGE_KEYS.tripImport, record)) return await fail(NO_SPACE);
    for (const [slot, value] of Object.entries(slotsFor(data)) as [TripScopedSlot, unknown][]) {
      if (value !== undefined && !writeJson('local', keyForTrip(id, slot), value)) return await fail(NO_SPACE);
    }
    // Before the trip is listed: another device that opens it first would else replace it with empty days.
    const marked = markUnsent(id, {
      itinerary: data.itinerary?.map((d) => d.date) ?? [],
      expenses: [...new Set(data.expenses?.map((e) => e.leg))],
      budget: data.budget ? ['model'] : [],
      docs: data.docsChecklist ? ['checklist'] : [],
      places: data.myPlaces ? ['list'] : [],
    });
    markTripCreatedHere(id);
    if (!marked || !wasTripCreatedHere(id)) return await fail(NO_SPACE);

    let expected = 0;
    let done = 0;
    const total = pictures.size;
    for (const { id: photo } of metas) {
      const url = pictures.get(photo);
      const there = onDevice.has(photo) && !!(await defaultBlobStore.get(photo))?.size;
      if (account() !== who) return await fail(CHANGED);
      if (!there && url) {
        const put = await defaultBlobStore.putWithId(photo, dataUrlToBlob(url));
        if (!put.ok) return await fail(put.reason === 'quota' ? NO_SPACE : NO_PHOTO_STORE);
      }
      if (there || url) expected += 1;
      if (url) onPhoto?.(++done, total);
      pictures.delete(photo);
    }

    let found = 0;
    for (const { id: photo } of metas) if ((await defaultBlobStore.get(photo))?.size) found += 1;
    // No await from here on: another tab may sign out or change the list in between.
    const counts = countTrip(readStored(id), found);
    const same = JSON.stringify(counts) === JSON.stringify(countTrip(data, expected));
    if (!same || account() !== who || readRecord()?.id !== id) {
      return await fail(CHANGED);
    }
    if (already()) return await fail('This file was just opened in another tab.');
    if (!addHistory(preview.history, answers)) return await fail(NO_SPACE);
    if (!addStoredTrip(id, name, config)) return await fail(NO_SPACE);
    finishListed(id);
    return { ok: true, id, counts };
  } catch (err) {
    console.warn('[open-backup] import failed:', err);
    return fail('The file could not be opened as a trip.');
  }
}

export interface MyThingsResult {
  ok: boolean;
  error?: string;
  /** What was added before it finished or stopped. */
  added: { photos: number; pictures: number; journal: number; packing: number; favourites: number; card: number };
  /** Journal days where the file says something else than what stays, here or in the account. */
  journalKept: string[];
  /** Fields of the emergency card where the file says something else than what stays here. */
  cardKept: number;
  /** Receipts and scans of an expense or document this trip does not have. */
  receiptsWithoutRow: number;
  /** Shared links and map anchors, which only a new trip takes. */
  leftInFile: number;
}

/**
 * Add the file's journal, photos, packing list, favourites, emergency card and travel history to the
 * open trip. What is there stays, and the plan, money, documents and saved places are not touched.
 * Can be repeated: a second run adds only what is still missing. Caller reloads.
 */
export async function addMyThings(
  preview: BackupPreview,
  answers: MyThingsAnswers,
  onPhoto?: OnPhoto,
): Promise<MyThingsResult> {
  const { counts } = preview;
  const result: MyThingsResult = {
    ok: false,
    added: { photos: 0, pictures: 0, journal: 0, packing: 0, favourites: 0, card: 0 },
    journalKept: [],
    cardKept: 0,
    receiptsWithoutRow: 0,
    leftInFile: counts.links + counts.anchors,
  };
  if (isDemo()) return { ...result, error: IN_DEMO };
  if (account() === null) return { ...result, error: SIGNED_OUT };
  const error = await alone(() => mergeMyThings(preview, answers, result, onPhoto).then((e) => e ?? ''));
  if (error === null) return { ...result, error: BUSY };
  return error ? { ...result, error } : { ...result, ok: true };
}

/** Fills in `result`. Returns why it stopped, if it did. */
async function mergeMyThings(
  preview: BackupPreview,
  answers: MyThingsAnswers,
  result: MyThingsResult,
  onPhoto?: OnPhoto,
): Promise<string | undefined> {
  const { data } = preview;
  const { added } = result;
  const again = 'Open the file again to add the rest.';
  const full = `${NO_SPACE} ${again}`;
  const trip = getActiveTripId();
  const who = account();
  const moved = () => getActiveTripId() !== trip || account() !== who;
  const stopped = `The open trip changed in another tab. ${again}`;
  const { sameFile, sameTrip, isOpen } = recognise(preview);
  const match = sameFile ?? sameTrip;
  if (match && !isOpen) return `Open ${match.name} first.`;

  if (answers.photos && data.photos) {
    const taken = await takePictures(preview);
    if ('error' in taken) return taken.error;
    if (moved()) return stopped;
    const ours = loadPhotos();
    const have = new Set(ours.map((p) => p.id));
    const more = data.photos.filter((p) => !have.has(p.id));
    // The list first: a photo listed without its picture is filled in by the next run.
    if (more.length > 0 && !savePhotos([...ours, ...more])) return full;
    added.photos = more.length;
    const rows = new Set([...loadExpenses().filter((e) => !e.deleted), ...loadDocs()].map((row) => row.id));
    result.receiptsWithoutRow = data.photos.filter(
      ({ owner }) =>
        (owner.kind === 'expense' && !rows.has(owner.expenseId)) || (owner.kind === 'docs' && !rows.has(owner.itemId)),
    ).length;

    const { pictures } = taken;
    const total = pictures.size;
    for (const { id } of data.photos) {
      const url = pictures.get(id);
      if (!url) continue;
      if (moved()) return stopped;
      if (!(await defaultBlobStore.get(id))?.size) {
        const put = await defaultBlobStore.putWithId(id, dataUrlToBlob(url));
        if (!put.ok) return put.reason === 'quota' ? full : `${NO_PHOTO_STORE} ${again}`;
        added.pictures += 1;
      }
      pictures.delete(id);
      onPhoto?.(total - pictures.size, total);
    }
    if (moved()) return stopped;
  }

  const entries = loadJournal();
  const marks = readMeta();
  const newMarks: Record<string, Meta> = {};
  const text = (e: JournalEntry) => JSON.stringify([e.text, e.mood, e.highlight]);
  const days = (data.journal ?? []).filter((entry) => {
    const here = entries.find((e) => e.date === entry.date);
    const mark = ownTimeMeta(entry);
    const deleted = marks[entry.date]?.deletedAt && compareHlc(parse(marks[entry.date].hlc), parse(mark.hlc)) >= 0;
    if (here ? text(here) !== text(entry) : deleted) result.journalKept.push(entry.date);
    if (here || deleted) return false;
    newMarks[entry.date] = mark;
    return true;
  });
  if (days.length > 0) {
    if (!saveJournal([...entries, ...days])) return full;
    added.journal = days.length;
    if (isRemoteConfigured()) {
      writeMeta({ ...marks, ...newMarks });
      const sent = import('@/lib/journal-remote').then((m) => m.flushPendingJournal());
      await settleWithin([sent], CREATE_PUSH_BUDGET_MS);
      if (moved()) return stopped;
      // The account can hold a later text for the day, or its removal, that this device had not loaded.
      const now = loadJournal();
      const replaced = days.filter((day) => !now.some((e) => e.date === day.date && text(e) === text(day)));
      result.journalKept.push(...replaced.map((day) => day.date));
      added.journal -= replaced.length;
    }
  }

  const list = loadPacking();
  const untouched = !hasKey('local', keyFor('packing')) || JSON.stringify(list) === JSON.stringify(packingSeed());
  const listed = new Set(untouched ? [] : list.map((row) => row.id));
  const rows = (data.packing ?? []).filter((row) => !listed.has(row.id));
  if (rows.length > 0) {
    const next = untouched ? rows : [...list, ...rows];
    if (JSON.stringify(next) !== JSON.stringify(list)) {
      if (!packingStore.set(next)) return full;
      added.packing = rows.length;
    }
  }

  const stars = favoritesStore.get<unknown[]>([]);
  const newStars = [...new Set(data.favorites)].filter((star) => !stars.includes(star));
  if (newStars.length > 0) {
    if (!favoritesStore.set([...stars, ...newStars])) return full;
    added.favourites = newStars.length;
  }

  const card = loadIce();
  const fields = Object.entries(data.ice ?? {}) as [keyof IceCard, string][];
  const empty = fields.filter(([field]) => !card[field]);
  result.cardKept = fields.filter(([field, value]) => card[field] && card[field] !== value).length;
  if (empty.length > 0) {
    if (!saveIce({ ...card, ...Object.fromEntries(empty) })) return full;
    added.card = empty.length;
  }

  if (!addHistory(preview.history, answers)) return full;
}
