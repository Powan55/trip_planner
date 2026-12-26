'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, Pencil, Plus, Share2, Trash2 } from 'lucide-react';
import {
  listKnownTrips,
  renameKnownTrip,
  removeKnownTrip,
  joinTrip,
  isOwnAccountToken,
  OWN_ACCOUNT_TOKEN_COPY,
  setTripConfig,
  getKnownTrip,
  readTripSyncQueue,
  queueTripMeta,
  unsyncedEditCountFor,
  localPhotoCountFor,
  TRIP_DAYS_MAX,
  type TripMeta,
  type TripConfigBlock,
} from '@/core/trips/registry';
import { VIBES, NO_VIBE } from '@/core/trips/custom';
import { LOCAL_CURRENCIES, type CurrencyCode } from '@/core/budget/model';
import { formatDateLong } from '@/core/dates/trip-dates';
import {
  getActiveTripId,
  getDefaultTripShareId,
  DEFAULT_TRIP_ID,
  getSyncCode,
  markTripCreatedHere,
} from '@/core/storage/gateway';
import { useActiveTraveler } from '@/hooks/use-active-traveler';
import { withBasePath } from '@/lib/utils';
import { isRemoteConfigured } from '@/lib/firebase-config';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';

const pad = (n: number) => String(n).padStart(2, '0');
/** A Date as `YYYY-MM-DD`, local time (matches the native date input's own value format). */
const isoLocal = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Today as `YYYY-MM-DD`, local time. */
const todayIso = (): string => isoLocal(new Date());
/** `isoDate + days`, local time. */
const addDaysIso = (iso: string, days: number): string => {
  const [y, m, d] = iso.split('-').map(Number);
  return isoLocal(new Date(y, m - 1, d + days));
};
/** Inclusive day count of `start..end`, local time. Both must be `YYYY-MM-DD`. */
const spanDays = (start: string, end: string): number => {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  return Math.round((Date.UTC(ye, me - 1, de) - Date.UTC(ys, ms - 1, ds)) / 86_400_000) + 1;
};

/**
 * How long trip creation waits for its remote writes before navigating anyway.
 *
 * WHY A BUDGET AT ALL: `window.location.assign` unloads the page in 370–740 ms, which aborts an
 * unawaited `pushTripMeta` mid-flight (measured: the doc was absent after 20 s of polling on 5 of
 * 6 creates; the identical call WITHOUT navigating landed in 179 ms). So the create path must
 * await. But a dead or crawling network must never make "create a trip" hang, hence the cap.
 *
 * WHY 5 s: 179 ms is the WARM number and is NOT the case to size for. It is warm because creating
 * requires being logged in, so the provider's domain-sync effects have already pulled the ~456 kB
 * firebase chunk and opened the WebChannel by the time this form is submitted — the create-time
 * cost is then one `setDoc` round-trip. 5 s covers ~10 round-trips at a 500 ms hotel-wifi RTT, and
 * leaves headroom for a partially-cold import. It does NOT cover a fully cold 456 kB fetch on a
 * throttled link (~9 s at 400 kbit/s); that case times out, navigates anyway, and falls back to
 * the two recovery paths in lib/trips-remote's header (the creator's next rename re-pushes; the
 * joiner's self-heal retries every page load).
 */
const CREATE_PUSH_BUDGET_MS = 5000;

/** Resolve when every push has settled, or when `ms` elapses — whichever is first. Never rejects
 * (`allSettled`), so a failing push can never leave the caller stranded before its navigation. */
function settleWithin(pushes: Promise<unknown>[], ms: number): Promise<unknown> {
  return Promise.race([
    Promise.allSettled(pushes),
    new Promise((resolve) => setTimeout(resolve, ms)),
  ]);
}

/**
 * `/trips/` hub island — the POST-LOGIN landing
 * and the first-class select / create / add surface over the known-trips registry. Three
 * stacked cards, reusing the Settings TripGroup card/input/button styling verbatim so the
 * two surfaces read as one system:
 *
 * Every secret on this page is a **Trip Token** — one trip's capability, and the thing you share
 * to plan together. The account itself is a username + password (D-660) and never appears here.
 *
 * 1. YOUR TRIPS — `listKnownTrips()` rows (default pack always first). The current row
 * (id-equal `getActiveTripId()`) links Home; any other row's main action is the
 * switch primitive: `joinTrip(id)`, then a full navigation to Home only if the switch landed. Pencil =
 * inline rename via `renameKnownTrip`. Per-row "Copy link"
 * builds the same `?trip=` share URL as Settings: for a non-default pack the id
 * IS the capability token. The DEFAULT pack is a LOCAL-ONLY SAMPLE (#10 —
 * `NEXT_PUBLIC_TRIP_ID` is retired, `getTripId()` returns '' for it): it has no remote path,
 * so it has no shareable token, its copy buttons are never rendered, and its subtitle says
 * "Sample — on this device only".
 * 2. CREATE A TRIP — required name AND required destinations → `joinTrip(uuid,
 * name)`, then AWAIT the remote meta push under a budget, then navigate Home (the
 * navigation used to abort that push in flight and leave joiners with a contentless trip;
 * see `CREATE_PUSH_BUDGET_MS`). The minted uuid IS that trip's Trip Token.
 * 3. ADD A TRIP BY TRIP TOKEN — pasted Trip Token + optional name → `joinTrip(token, name)` +
 * navigate Home, with honest copy about the reality: a Trip Token cannot be
 * verified in advance.
 *
 * LOGIN GATE: creating a trip and adding one
 * by Trip Token both require a LOGGED-IN user, as do rename / forget / switch and every share
 * affordance (a Trip Token, raw or in a `?trip=` URL, is a live write capability). With no guest
 * mode, an unidentified visitor never visibly reaches this page at all — TokenGate's wall covers
 * it — so `canManage`'s false branch is defense-in-depth, not a real visitor-facing state.
 *
 * A11y: real list semantics, labels on every input, ≥44px touch targets, visible focus rings,
 * `aria-live` on the copy confirmation. No animation (utility page). Storage is read post-mount
 * only (ssr:false island; mount-gate mirrors settings-panel).
 */
export default function TripsHub() {
  const { traveler } = useActiveTraveler();
  const [trips, setTrips] = useState<TripMeta[] | null>(null);
  const [activeId, setActiveId] = useState<string>(DEFAULT_TRIP_ID);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedTokenId, setCopiedTokenId] = useState<string | null>(null);
  /** #547 — clipboard write can reject (insecure origin / denied permission); when it does, show
   * the raw value as selectable text instead of silently doing nothing. */
  const [copyFailure, setCopyFailure] = useState<{ id: string; value: string } | null>(null);
  const [createName, setCreateName] = useState('');
  const [createStart, setCreateStart] = useState('');
  const [createEnd, setCreateEnd] = useState('');
  const [createDestinations, setCreateDestinations] = useState('');
  const [createVibe, setCreateVibe] = useState('');
  const [createCurrency, setCreateCurrency] = useState<CurrencyCode>('USD');
  /** The one create-form validation message, or null. A string (not a boolean) because the form now
   * reports three distinct refusals and a shared `role="alert"` beats three of them. */
  const [createError, setCreateError] = useState<string | null>(null);
  /**: create now awaits its remote pushes (bounded) before navigating — so the button has a
   * real pending state, and a second submit during that window must not mint a second trip. */
  const [creating, setCreating] = useState(false);
  const [joinKey, setJoinKey] = useState('');
  const [joinName, setJoinName] = useState('');
  /** D-546 — the one refusal this form can now make: a token that could never compose a path. */
  const [joinError, setJoinError] = useState<string | null>(null);
  const [forgetId, setForgetId] = useState<string | null>(null);
  const [forgetLoss, setForgetLoss] = useState({ edits: 0, photos: 0 });
  // Read once after mount. A device with no id reads '' and stays local-only until account-share
  // moves a member's device across (D-811).
  const [defaultSynced, setDefaultSynced] = useState(false);

  useEffect(() => {
    setTrips(listKnownTrips());
    setActiveId(getActiveTripId());
    setDefaultSynced(isRemoteConfigured() && getDefaultTripShareId() !== '');
  }, []);

  const forgetTrip = forgetId ? (trips ?? []).find((t) => t.id === forgetId) : undefined;

  /**
   * gate. `trips !== null` is this island's existing post-mount signal, so this is false
   * during SSR/first paint too — the secrets and mutating controls never flash before storage is
   * read. With no guest mode an unidentified visitor never reaches this surface (the wall
   * covers it), so `!canManage` is defense-in-depth against the hidden-behind-the-wall render, not
   * a real reachable state.
   */
  const canManage = trips !== null && traveler !== null;

  /** The shareable capability token for a row, or null when none exists (see header). */
  const shareTokenFor = (id: string): string | null => {
    if (id !== DEFAULT_TRIP_ID) return id; // non-default pack: the id IS the token
    return null; // default pack: the shared trip or a local-only sample — no token to hand out
  };

  /**
   * Best-effort push of a row's name/config to its remote meta doc. Resolves the
   * REMOTE token via `shareTokenFor` (not the local id verbatim) — the default pack's local id
   * and its remote path differ; a null token (unconfigured default pack) is a silent
   * no-op. Dynamically imported so the /trips route never pulls firebase eagerly.
   *
   * RETURNS the in-flight promise (and never rejects) so a caller that is about to navigate
   * can await it under a budget — an unawaited push dies with the page. Callers that stay on the
   * page (`saveRename`) keep voiding it; that path was never broken.
   */
  const pushMetaFor = (id: string, name: string, config?: TripConfigBlock): Promise<void> => {
    const token = shareTokenFor(id);
    if (!token) return Promise.resolve();
    const updatedAt = getKnownTrip(id)?.updatedAt;
    return import('@/lib/trips-remote')
      .then(({ pushTripMeta }) => pushTripMeta(token, { name, config, updatedAt }))
      .catch((err) => console.warn('[trips-hub] trip meta push unavailable:', err));
  };

  /**
   * #10 — create the trip's remote doc, naming this device `owner`, BEFORE anything is written
   * underneath it. Ordering is structural, not stylistic: the members map can only be minted on
   * the create, and once it exists every write under `trips/{id}/**` is membership-gated. Same
   * shape as `pushMetaFor` — dynamically imported, never rejects — so it composes into the same
   * `settleWithin` budget below.
   */
  const createTripDocFor = (id: string): Promise<void> =>
    import('@/lib/trips-remote')
      .then(({ createTripDoc }) => createTripDoc(id))
      .catch((err) => console.warn('[trips-hub] trip doc create unavailable:', err));

  /**
   * #250 — one-shot, user-initiated geocode of this trip's destinations (via Nominatim's existing
   * throttled wrapper), so weather works for a city outside `lib/city-coords.ts`'s hand-maintained
   * table. Dynamically imported: `lib/city-geocode.ts` pulls in the Nominatim fetch client,
   * which must not join the eager route bundle. Best-effort, never rejects — same shape as
   * `pushMetaFor`/`createTripDocFor` above, so it composes into the same `settleWithin` budget.
   */
  const resolveCityCoordsFor = (id: string, destinations: string[]): Promise<void> =>
    import('@/lib/city-geocode')
      .then(({ resolveAndCacheCityCoords }) => resolveAndCacheCityCoords(id, destinations))
      .catch((err) => console.warn('[trips-hub] city coordinate resolve unavailable:', err));

  /**
   * Best-effort mirror of the updated known-trips list to the owner's User Token doc (Sync
   * Code, same key 28, same remote path) after any
   * list-changing action, so the change reaches their other devices. No-op when no code is set.
   * Dynamically imported so /trips never pulls firebase eagerly; self-gates dormant.
   * returns the in-flight promise (never rejects), same reason as `pushMetaFor`.
   */
  const pushSyncList = (): Promise<void> => {
    const code = getSyncCode();
    if (!code) return Promise.resolve();
    return import('@/lib/trips-remote')
      .then(({ pushTripList }) => pushTripList(code))
      .catch((err) => console.warn('[trips-hub] trip list push unavailable:', err));
  };

  const copyLink = async (id: string) => {
    const token = shareTokenFor(id);
    if (!token) return;
    const url = `${window.location.origin}${withBasePath('/')}?trip=${encodeURIComponent(token)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setCopyFailure(null);
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 2000);
    } catch {
      // clipboard blocked (permissions / insecure context) — fall back to selectable text.
      setCopyFailure({ id, value: url });
    }
  };

  /**
   * Copy the raw Trip Token (sharing a trip IS sharing its Trip Token — the `?trip=` link
   * is just a nicer envelope for the same secret). Same clipboard idiom as `copyLink`.
   */
  const copyToken = async (id: string) => {
    const token = shareTokenFor(id);
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      setCopiedTokenId(id);
      setCopyFailure(null);
      setTimeout(() => setCopiedTokenId((c) => (c === id ? null : c)), 2000);
    } catch {
      // clipboard blocked (permissions / insecure context) — fall back to selectable text.
      setCopyFailure({ id, value: token });
    }
  };

  // switch primitive: register + write the pointer, then a FULL navigation to Home so the
  // pack re-hydrates fresh and the switcher lands oriented (same target as the ?trip= handshake).
  const switchTo = (id: string) => {
    // A row written before `joinTrip` refused it (the account key, say) can still be listed;
    // navigating anyway would land Home on the trip it never left.
    if (!joinTrip(id)) return;
    window.location.assign(withBasePath('/'));
  };

  const saveRename = (e: React.FormEvent, id: string) => {
    e.preventDefault();
    const name = renameValue.trim();
    if (name) {
      renameKnownTrip(id, name);
      // Name only, so the config others stored stays as it is, unless ours never reached the
      // server: then this push is what gives joiners the dates.
      const owed = readTripSyncQueue().meta.includes(id);
      // Stays on the page, so fire-and-forget is correct here.
      void pushMetaFor(id, name, owed ? getKnownTrip(id)?.config : undefined);
      void pushSyncList();
    }
    setTrips(listKnownTrips());
    setRenamingId(null);
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return; // the button is disabled too, but Enter-in-the-field bypasses that
    const name = createName.trim();
    if (!name) return;
    // D2 defaults: dates → today..today+30d, vibe → NO_VIBE (D-810). Destinations have NO default:
    // the old one was the trip NAME, and destinations[0] is the leg's `fallbackCity`, which
    // `getCityForDate` returns for every day of the trip, which `runVisitAutocount` writes into the
    // LIFETIME visited-cities record — outside the trip namespace and outside `wipeAllTripData()`
    // by design (D-314). "Mum's 60th" was recorded forever as a city the user had visited.
    const start = createStart || todayIso();
    const end = createEnd || addDaysIso(start, 30);
    if (end < start) {
      setCreateError('End date must be on or after the start date.');
      return;
    }
    if (spanDays(start, end) > TRIP_DAYS_MAX) {
      setCreateError(`A trip can cover at most ${TRIP_DAYS_MAX} days (about two years).`);
      return;
    }
    const destinations = createDestinations
      .split(',')
      .map((d) => d.trim())
      .filter((d) => d.length > 0);
    if (destinations.length === 0) {
      setCreateError('Add at least one destination.');
      return;
    }
    setCreateError(null);
    const vibe = createVibe || NO_VIBE;
    const id = crypto.randomUUID();
    const config: TripConfigBlock = {
      start,
      end,
      destinations,
      vibe,
      currency: createCurrency,
      updatedAt: 0, // setTripConfig stamps its own updatedAt
    };
    if (destinations.length > 1) {
      // #1052 — split the span evenly: destination i begins on day floor(i * days / count).
      const days = spanDays(start, end);
      // More cities than days: only the first `days` get a day, so no two share a date.
      const cities = destinations.slice(0, days);
      config.stops = cities.map((city, i) => ({
        date: addDaysIso(start, Math.floor((i * days) / cities.length)),
        city,
      }));
    }
    markTripCreatedHere(id);
    // D-546 — same result check as join()/switchTo(): a minted uuid should always land, but
    // if it doesn't, surface the create error instead of pushing config for a trip nothing switched to.
    if (!joinTrip(id, name)) {
      setCreateError('Could not create the trip. Please try again.');
      return;
    }
    setTripConfig(id, config);
    // Queued up front: offline the trip doc write below never settles, so the meta push never starts.
    if (isRemoteConfigured()) queueTripMeta(id);
    // The trip is registered locally above; the remote meta doc is what a JOINER reads to
    // learn the trip's dates/destinations. Navigating without awaiting the push aborted it in
    // flight, so the joiner's /plan rendered no day cells at all. Await both pushes under one
    // shared budget, then navigate whatever happened (see CREATE_PUSH_BUDGET_MS).
    setCreating(true);
    // #10 — the trip DOC first, THEN the pushes that live underneath it. The order is structural:
    // the members map can only be minted on the create, and from the moment it exists every write
    // under `trips/{id}/**` is membership-gated, so the creator has to already be in it. Chained
    // inside ONE `settleWithin` rather than awaited twice, so the whole sequence still shares the
    // single navigation budget — a dead network must not make "create a trip" hang for 2×.
    await settleWithin(
      [
        createTripDocFor(id).then(() =>
          Promise.allSettled([pushMetaFor(id, name, config), pushSyncList()]),
        ),
        resolveCityCoordsFor(id, destinations),
      ],
      CREATE_PUSH_BUDGET_MS,
    );
    window.location.assign(withBasePath('/'));
  };

  /**
   * Forget a trip: drop it from this browser's list + tombstone it (so the Sync-Code
   * merge purges it instead of resurrecting it), then mirror to the owner's other devices. This does
   * NOT delete the trip's cloud data — the confirm copy says so. Forgetting the ACTIVE trip switches
   * the pointer to the default pack inside `removeKnownTrip`, so we navigate Home to re-hydrate.
   */
  const confirmForget = () => {
    const id = forgetId;
    if (!id) return;
    const wasActive = id === activeId;
    removeKnownTrip(id);
    void pushSyncList();
    setForgetId(null);
    if (wasActive) {
      window.location.assign(withBasePath('/'));
      return;
    }
    setTrips(listKnownTrips());
  };

  const join = (e: React.FormEvent) => {
    e.preventDefault();
    const id = joinKey.trim();
    if (!id) return;
    // D-546 — `joinTrip` resolves which namespace the token names (a `pack:` share id keeps the
    // browser on the default pack with its legs, offsets and guides; anything else is a custom
    // trip) and reports whether the pointer landed. Navigating regardless used to look like the
    // paste had worked while leaving the browser exactly where it was.
    if (!joinTrip(id, joinName.trim() || undefined)) {
      setJoinError(
        isOwnAccountToken(id)
          ? OWN_ACCOUNT_TOKEN_COPY
          : 'That Trip Token can’t be used. Check it was copied whole — chat apps often cut long codes short.',
      );
      return;
    }
    // same unawaited-push-then-navigate shape as create was, but NOT the defect —
    // the trip-list push self-heals on the next load (subscribeTripList re-pushes local extras),
    // and no peer depends on it. Left fire-and-forget deliberately; revisit only if that
    // self-heal is ever shown not to fire.
    void pushSyncList();
    window.location.assign(withBasePath('/'));
  };

  return (
    <section
      aria-labelledby="trips-hub-title"
      data-testid="trips-hub"
      className="mx-auto w-full max-w-5xl pb-16"
    >
      <h2 id="trips-hub-title" className="sr-only">
        Your trips: select one, create a trip, or add a trip by Trip Token
      </h2>
      <div className="flex flex-col gap-4">
        {/* 1 — Every trip this browser knows. */}
        <div className="border-y-2 border-border bg-surface-low px-gut py-4">
          <h3 className="pr pr--l text-ink-hi">Your trips</h3>
          <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
            Every trip this browser has created or joined. Tap one to switch to it.
          </p>
          <ul data-testid="trips-hub-list" className="mt-3 flex flex-col gap-2">
            {(trips ?? []).map((t, i) => {
              const isCurrent = t.id === activeId;
              const token = shareTokenFor(t.id);
              // The default pack is the shared trip on a build with sync, and a local-only sample
              // (nothing syncs, nothing to share) on one without.
              const subtitle =
                t.id === DEFAULT_TRIP_ID
                  ? defaultSynced
                    ? 'Shared trip — synced'
                    : 'Sample — on this device only'
                  : // through the shared formatter, which pins 'en-US' — a bare
                    // `toLocaleDateString()` rendered `2026/8/21` on a ja-JP device next to the
                    // app's own `Aug 21, 2026`.
                    `Joined ${formatDateLong(isoLocal(new Date(t.joinedAt)))}`;
              return (
                <li
                  key={t.id}
                  data-testid={`trips-hub-row-${i}`}
                  className="flex min-h-tap flex-wrap items-center gap-2 border-b-hair border-border py-2 last:border-b-0"
                >
                  {renamingId === t.id ? (
                    <form
                      onSubmit={(e) => saveRename(e, t.id)}
                      className="flex min-w-0 flex-1 items-center gap-2"
                    >
                      <label htmlFor={`trips-hub-rename-input-${i}`} className="sr-only">
                        New name for {t.name}
                      </label>
                      <input
                        id={`trips-hub-rename-input-${i}`}
                        data-testid={`trips-hub-rename-input-${i}`}
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        maxLength={40}
                        autoFocus
                        autoComplete="off"
                        className="min-h-tap min-w-0 flex-1 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi placeholder:text-ink-lo focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                      />
                      <button
                        type="submit"
                        data-testid={`trips-hub-rename-save-${i}`}
                        className="btn px-4"
                      >
                        Save
                      </button>
                    </form>
                  ) : (
                    <>
                      {isCurrent ? (
                        <Link
                          href="/"
                          className="flex min-h-tap min-w-0 flex-1 flex-col justify-center rounded-r1 px-2 py-1.5 no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="flex items-center gap-2">
                            <span className="truncate text-t-body font-semibold text-ink-hi">{t.name}</span>
                            <span className="chip chip--struck shrink-0">Current</span>
                          </span>
                          <span className="text-t-sm text-ink-mid">{subtitle}</span>
                        </Link>
                      ) : canManage ? (
                        <button
                          type="button"
                          onClick={() => switchTo(t.id)}
                          className="flex min-h-tap min-w-0 flex-1 flex-col justify-center rounded-r1 px-2 py-1.5 text-left transition-colors hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="truncate text-t-body font-semibold text-ink-hi">{t.name}</span>
                          <span className="text-t-sm text-ink-mid">{subtitle} · tap to switch</span>
                        </button>
                      ) : (
                        // Unidentified render: readable, but switching is a trip-mutating registry
                        // action — see canManage's docstring above.
                        <div className="flex min-h-tap min-w-0 flex-1 flex-col justify-center px-2 py-1.5">
                          <span className="truncate text-t-body font-semibold text-ink-hi">{t.name}</span>
                          <span className="text-t-sm text-ink-mid">{subtitle}</span>
                        </div>
                      )}
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(t.id);
                            setRenameValue(t.name);
                          }}
                          data-testid={`trips-hub-rename-${i}`}
                          aria-label={`Rename ${t.name}`}
                          className="btn btn--2 min-w-tap px-0"
                        >
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                      {canManage && token !== null && (
                        <>
                          <button
                            type="button"
                            onClick={() => copyToken(t.id)}
                            data-testid={`trips-hub-copy-token-${i}`}
                            aria-label={`Copy the Trip Token for ${t.name}`}
                            className="btn btn--2 px-3"
                          >
                            {copiedTokenId === t.id ? (
                              <Check className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Copy className="h-4 w-4" aria-hidden="true" />
                            )}
                            {copiedTokenId === t.id ? 'Copied' : 'Trip Token'}
                          </button>
                          <button
                            type="button"
                            onClick={() => copyLink(t.id)}
                            data-testid={`trips-hub-copy-${i}`}
                            aria-label={`Copy share link for ${t.name}`}
                            className="btn btn--2 px-3"
                          >
                            {copiedId === t.id ? (
                              <Check className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Share2 className="h-4 w-4" aria-hidden="true" />
                            )}
                            {copiedId === t.id ? 'Copied' : 'Copy link'}
                          </button>
                        </>
                      )}
                      {copyFailure?.id === t.id && (
                        <div className="flex w-full flex-col gap-1.5 pt-1">
                          <p role="alert" data-testid={`trips-hub-copy-error-${i}`} className="err text-t-sm">
                            Couldn&rsquo;t copy automatically. Select the value below and copy it by hand.
                          </p>
                          <input
                            readOnly
                            value={copyFailure.value}
                            onFocus={(e) => e.currentTarget.select()}
                            aria-label={`Value to copy for ${t.name}`}
                            data-testid={`trips-hub-copy-fallback-${i}`}
                            className="min-h-tap w-full min-w-0 break-all rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 font-machine text-t-sm text-ink-hi focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                          />
                        </div>
                      )}
                      {canManage && t.id !== DEFAULT_TRIP_ID && (
                        <button
                          type="button"
                          onClick={() => {
                            setForgetLoss({ edits: unsyncedEditCountFor(t.id), photos: localPhotoCountFor(t.id) });
                            setForgetId(t.id);
                          }}
                          data-testid={`trips-hub-forget-${i}`}
                          aria-label={`Forget ${t.name}`}
                          className="btn btn--2 btn--danger min-w-tap px-0"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          <div aria-live="polite" className="sr-only">
            {copiedTokenId !== null
              ? 'Trip Token copied to clipboard'
              : copiedId !== null
                ? 'Share link copied to clipboard'
                : ''}
          </div>
        </div>

        {/* no create / join / secrets while unidentified. With no guest mode this
            is unreachable in practice (TokenGate's wall already covers the page) — kept as
            defense-in-depth. No action to offer: the wall itself is where a visitor logs in. */}
        {trips !== null && !canManage && (
          <div
            data-testid="trips-hub-signin-required"
            className="border-y-2 border-border bg-surface-low px-gut py-4"
          >
            <h3 className="pr pr--l text-ink-hi">Log in to manage trips</h3>
            <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
              Creating a trip, adding one by Trip Token, renaming and sharing all belong to an
              account &mdash; log in, or create an account in a few seconds.
            </p>
          </div>
        )}

        {/* 2 — Create, with a REQUIRED name. */}
        {canManage && (
        <form onSubmit={create} className="border-y-2 border-border bg-surface-low px-gut py-4">
          <h3 className="pr pr--l text-ink-hi">Create a trip</h3>
          <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
            Starts a fresh, empty trip with its own Trip Token. You&rsquo;ll switch to it now; copy
            that Trip Token (or its link) from the list above to invite anyone you want to plan with.
          </p>
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="trips-hub-create-name" className="pr pr--lo">
                Trip name
              </label>
              <input
                id="trips-hub-create-name"
                data-testid="trips-hub-create-name"
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder="e.g. Kerala 2027"
                maxLength={40}
                required
                autoComplete="off"
                className="min-h-tap min-w-0 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi placeholder:text-ink-lo focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              />
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <label htmlFor="trips-hub-create-start" className="pr pr--lo">
                  Start date (optional, defaults to today)
                </label>
                <input
                  id="trips-hub-create-start"
                  data-testid="trips-hub-create-start"
                  type="date"
                  value={createStart}
                  max={createEnd || undefined}
                  onChange={(e) => {
                    setCreateStart(e.target.value);
                    setCreateError(null);
                  }}
                  className="min-h-tap min-w-0 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <label htmlFor="trips-hub-create-end" className="pr pr--lo">
                  End date (optional, defaults to +30 days)
                </label>
                {/* min/max express the span cap natively, so the date picker cannot even offer a
                    year that would mint 73k trip days; the `create` guard still re-checks it. */}
                <input
                  id="trips-hub-create-end"
                  data-testid="trips-hub-create-end"
                  type="date"
                  value={createEnd}
                  min={createStart || undefined}
                  max={addDaysIso(createStart || todayIso(), TRIP_DAYS_MAX - 1)}
                  onChange={(e) => {
                    setCreateEnd(e.target.value);
                    setCreateError(null);
                  }}
                  className="min-h-tap min-w-0 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                />
              </div>
            </div>
            {createError && (
              <p role="alert" data-testid="trips-hub-create-date-error" className="err text-t-sm">
                {createError}
              </p>
            )}

            <div className="flex flex-col gap-1">
              <label htmlFor="trips-hub-create-destinations" className="pr pr--lo">
                Destinations (comma-separated)
              </label>
              <input
                id="trips-hub-create-destinations"
                data-testid="trips-hub-create-destinations"
                maxLength={120}
                value={createDestinations}
                onChange={(e) => {
                  setCreateDestinations(e.target.value);
                  setCreateError(null);
                }}
                placeholder="e.g. Kochi, Munnar, Alleppey"
                required
                autoComplete="off"
                aria-describedby="trips-hub-create-destinations-hint"
                className="min-h-tap min-w-0 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi placeholder:text-ink-lo focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              />
              <p id="trips-hub-create-destinations-hint" className="text-t-sm text-ink-lo">
                With several destinations, the trip dates are split evenly across them, in order.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="trips-hub-create-currency" className="pr pr--lo">
                Local currency
              </label>
              <select
                id="trips-hub-create-currency"
                data-testid="trips-hub-create-currency"
                value={createCurrency}
                onChange={(e) => setCreateCurrency(e.target.value as CurrencyCode)}
                className="min-h-tap min-w-0 self-start rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                {LOCAL_CURRENCIES.map((cur) => (
                  <option key={cur} value={cur} className="bg-surface text-ink-hi">
                    {cur}
                  </option>
                ))}
              </select>
            </div>

            <fieldset className="flex flex-col gap-2">
              <legend className="pr pr--lo">Vibe (optional)</legend>
              {/* B-5: `role="group"` + `aria-pressed`, not radiogroup/radio — the composite
                  role promises arrow-key navigation this toggle never implemented. */}
              <div role="group" aria-label="Trip vibe" className="flex flex-wrap gap-2">
                {Object.entries(VIBES).map(([key, vibe]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={createVibe === key}
                    data-testid={`trips-hub-create-vibe-${key}`}
                    onClick={() => setCreateVibe((v) => (v === key ? '' : key))}
                    className={`chip min-h-tap px-3 ${
                      createVibe === key
                        ? 'chip--struck bg-[rgb(62_216_255/0.10)]'
                        : 'chip--hollow hover:bg-white/[0.05]'
                    }`}
                  >
                    {vibe.label}
                  </button>
                ))}
              </div>
            </fieldset>

            <button
              type="submit"
              disabled={!createName.trim() || !createDestinations.trim() || creating}
              aria-busy={creating}
              data-testid="trips-hub-create"
              className="btn self-start px-4"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {creating ? 'Creating trip…' : 'Create trip'}
            </button>
          </div>
        </form>
        )}

        {/* 3 — Join by pasted key, with an optional name for the row. */}
        {canManage && (
        <form onSubmit={join} className="border-y-2 border-border bg-surface-low px-gut py-4">
          <h3 className="pr pr--l text-ink-hi">Add a trip by Trip Token</h3>
          <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
            Paste the Trip Token a friend shared with you to add their trip to your list and switch
            to it.
          </p>
          <div className="mt-3 flex flex-col gap-2">
            <label htmlFor="trips-hub-join-key" className="sr-only">
              Trip Token to add
            </label>
            <input
              id="trips-hub-join-key"
              data-testid="trips-hub-join-key"
              value={joinKey}
              onChange={(e) => {
                setJoinKey(e.target.value);
                setJoinError(null);
              }}
              placeholder="Paste a Trip Token"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-invalid={joinError !== null || undefined}
              aria-describedby={joinError ? 'trips-hub-join-error' : undefined}
              className="min-h-tap min-w-0 flex-1 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 font-machine text-t-body text-ink-hi placeholder:font-sans placeholder:text-ink-lo focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            />
            <div className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor="trips-hub-join-name" className="sr-only">
                Optional name for this trip
              </label>
              <input
                id="trips-hub-join-name"
                data-testid="trips-hub-join-name"
                value={joinName}
                onChange={(e) => setJoinName(e.target.value)}
                placeholder="Shared trip"
                maxLength={40}
                autoComplete="off"
                className="min-h-tap min-w-0 flex-1 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-raised px-3 py-2.5 text-t-body text-ink-hi placeholder:text-ink-lo focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              />
              <button
                type="submit"
                disabled={!joinKey.trim()}
                data-testid="trips-hub-join"
                className="btn btn--2 px-4"
              >
                Add trip
              </button>
            </div>
          </div>
          {joinError && (
            <p
              id="trips-hub-join-error"
              role="alert"
              data-testid="trips-hub-join-error"
              className="mt-2 max-w-2xl text-t-body text-amber-300"
            >
              {joinError}
            </p>
          )}
          <p className="mt-3 max-w-2xl text-t-sm text-ink-lo">
            A Trip Token opens one trip &mdash; it is not a login, and your own key never goes
            here. Trip Tokens can&rsquo;t be verified in advance: if the trip opens empty, it may be
            mistyped or the trip is brand new.
          </p>
        </form>
        )}
      </div>

      {/* forget confirm (reused Radix AlertDialog, mirrors the calendar clear/delete gate). */}
      <AlertDialog open={forgetId !== null} onOpenChange={(open) => { if (!open) setForgetId(null); }}>
        <AlertDialogContent className="rounded-r3 border-2 border-border bg-surface-low text-ink-hi" data-testid="trips-hub-forget-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Forget {forgetTrip?.name ?? 'this trip'}?</AlertDialogTitle>
            <AlertDialogDescription className="text-ink-mid">
              This removes the trip from your list on this browser (and your other synced devices). It
              does <strong className="font-semibold text-ink-hi">not</strong> delete the trip&rsquo;s
              cloud data &mdash; anyone holding its Trip Token can still open it, and pasting that
              Trip Token adds it back. Its photos are deleted from every signed-in device, and
              changes that haven&rsquo;t synced are lost. This device can&rsquo;t see unsynced
              changes on your other devices.
              {forgetLoss.edits > 0 && (
                <span className="mt-2 block font-semibold text-ink-hi" data-testid="trips-hub-forget-unsynced">
                  {forgetLoss.edits} {forgetLoss.edits === 1 ? 'change' : 'changes'} on this device{' '}
                  {forgetLoss.edits === 1 ? "hasn't" : "haven't"} synced yet and will be lost.
                </span>
              )}
              {forgetLoss.photos > 0 && (
                <span className="mt-2 block font-semibold text-ink-hi" data-testid="trips-hub-forget-photos">
                  {forgetLoss.photos} {forgetLoss.photos === 1 ? 'photo' : 'photos'} stored on this device will be deleted.
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="trips-hub-forget-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="trips-hub-forget-action"
              onClick={confirmForget}
              className="btn btn--danger"
            >
              Forget trip
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
