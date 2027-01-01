'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useDraftOnBlur } from '@/hooks/use-draft-on-blur';
import {
  User,
  LogOut,
  Coins,
  Info,
  RefreshCw,
  DatabaseZap,
  Trash2,
  Download,
  Upload,
  AlertTriangle,
  KeyRound,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { useActiveTraveler } from '@/hooks/use-active-traveler';
import { signIn, DEFAULT_TRAVELER_NAME } from '@/lib/token-auth';
import { itemMatchesAuthor, itemAuthors, type AuthorFilter } from '@/lib/author-filter';
import { syncPriorNames } from '@/lib/prior-names-sync';
import {
  getActiveTripId,
  getDefaultTripShareId,
  DEFAULT_TRIP_ID,
  getSyncCode,
  identityStore,
} from '@/core/storage/gateway';
import SignOutConfirm from '@/components/sign-out-confirm';
import TripInviteButton from '@/components/trip-invite-button';
import { getKnownTrip, joinTrip } from '@/core/trips/registry';
import { TRIP_DATES, TRIP_DATES_PENDING } from '@/core/dates';
import { PLACEHOLDER_DATE } from '@/core/trips';
import { isRemoteConfigured } from '@/lib/firebase-config';
import { currencyLabel } from '@/lib/country-currency';
import { useBudget } from '@/hooks/use-budget';
import { rateDateText, useRates } from '@/hooks/use-rates';
import { useItineraryContext } from '@/components/itinerary-provider';
import { useExpenses } from '@/hooks/use-expenses';
import { useDocs } from '@/hooks/use-docs';
import { useJournal } from '@/hooks/use-journal';
import { usePhotos } from '@/hooks/use-photos';
import { expensesToCsvBlob } from '@/lib/expense-csv';
import { itineraryToIcsBlob } from '@/lib/itinerary-ics';
import { tripFileName } from '@/lib/trip-file-name';
import { exportExpenses, parseExpenseBackup } from '@/lib/expense-export';
import { compressToBlob, decompressBlobOrText, supportsCompression } from '@/core/vault/compression';
import { downloadBlob } from '@/lib/download-blob';
import { currencySymbol, CURRENCIES, LEGS, legCurrency, type CurrencyCode } from '@/core/budget/model';
import { codesToConvert } from '@/core/budget/expenses';
import BackupRestore from '@/components/backup-restore';
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';

/**
 * Settings page panel — a grouped, progressively-disclosed
 * `/settings` island, mounted once via `app/settings/sections.tsx`. Collapsible
 * groups built on native `<details>/<summary>`:
 *
 * 1. IDENTITY — the active traveler's name + Sign out. made sign-out a FULL LOCAL
 * TEARDOWN, not just an identity clear (`wipeAllTripData()` — every trip-scoped domain in
 * BOTH namespaces, plus the app-scoped pointers/lists and `travelMode`) — the previous
 * traveler's trip data must not leak to the next person on a shared device. That makes it a
 * real, unrecoverable-in-this-window destructive action, so it is confirm-gated (via the
 * shared `<SignOutConfirm>`) with a backup offer, not the old no-confirm click. "Forget this
 * device" goes further still and also deletes every photo stored on this device.
 *

 * 2. CURRENCY & RATES — the home/display-currency toggle + the two exchange-rate overrides,
 * RELOCATED from `budget-panel.tsx`. Rates still write through `useBudget().commit`; the home
 * currency is per person (D-599) and never written to the shared budget. Testids are preserved (`budget-currency-*`,
 * `budget-rate-*`) so the DOM contract is stable, just on `/settings` now.
 *
 * 3. DATA MANAGEMENT — Export/Import surfaced via the reused `<BackupRestore>` panel (
 * discoverable here), plus per-domain "clear all" actions behind Radix `AlertDialog` confirms.
 * Each clear REUSES its domain's proven mechanic so it PROPAGATES under sync and stays cleared
 * on reload:
 * - Itinerary → `clearAll()` folds `clearDay`'s tombstone-all over every day in ONE commit.
 * - Expenses → `clearAll()` tombstones all rows via the delete path in ONE commit.
 * - Budget → `reset()` LWW-writes the seed with a fresh HLC so it wins the next merge.
 * - Journal → `clearAll()` is a LOCAL wipe ONLY.
 * Dormant, every clear is a plain local wipe.
 *
 * A11y / house style: ruled instrument blocks, labelled disclosure buttons, ≥44px touch targets,
 * visible focus rings, `aria-live` on the sign-out state. No notifications group.
 */

export default function SettingsPanel() {
  const { traveler } = useActiveTraveler();

  // Post-mount gate: `useActiveTraveler` yields the inert signed-out snapshot on the server + first
  // paint. Read the resolved name only after mount so the identity row never flashes a wrong value.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const name = mounted ? traveler?.name ?? null : null;

  /**
   * who is on a trip is shown only to an identified traveler, and so is every trip-mutating
   * registry action (create / add / switch). With no guest mode, an unidentified visitor never
   * visibly reaches this page — TokenGate's wall covers it — but `{children}` still mounts
   * underneath the wall, so this gate is kept as defense-in-depth on that hidden render. False until mounted so nothing flashes before storage is read.
   */
  const identified = mounted && traveler !== null;

  // The sync pill links to #trip-access; the group is a closed <details> inside a lazy island, so
  // the browser's own anchor jump finds nothing. Open it and scroll on mount and on later hash
  // changes (the pill is also on this page). popstate covers history pushState navigations.
  useEffect(() => {
    const openFromHash = () => {
      if (window.location.hash !== '#trip-access') return;
      const el = document.getElementById('trip-access') as HTMLDetailsElement | null;
      if (!el) return;
      el.open = true;
      el.scrollIntoView();
    };
    openFromHash();
    window.addEventListener('hashchange', openFromHash);
    window.addEventListener('popstate', openFromHash);
    return () => {
      window.removeEventListener('hashchange', openFromHash);
      window.removeEventListener('popstate', openFromHash);
    };
  }, []);

  return (
    <section
      aria-labelledby="settings-title"
      className="mx-auto w-full max-w-5xl pb-16"
      data-testid="settings-panel"
    >
      <div className="flex flex-col gap-4">
        <SettingsGroup
          testId="settings-group-identity"
          icon={<User className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          title="Identity"
          summary="Who your edits are attributed to"
          defaultOpen
        >
          <IdentityGroup name={name} />
        </SettingsGroup>

        <SettingsGroup
          testId="settings-group-trip"
          icon={<KeyRound className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          title="Trip"
          summary="Go back to your main trip, or manage all your trips"
        >
          {identified ? <TripGroup /> : <SignInRequired what="trip" />}
        </SettingsGroup>

        {/* #10 — TRIP ACCESS. Hidden ENTIRELY on a build with no sync configured: there is no
            roster to read and nobody to invite, so the group would only explain an absence. `isRemoteConfigured()` is a pure
            build-time env read, identical on the server and the client, so gating on it directly
            cannot desynchronise hydration. */}
        {isRemoteConfigured() && (
          <SettingsGroup
            id="trip-access"
            testId="settings-group-access"
            icon={<Users className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
            title="Trip access"
            summary="Invite people to this trip, and see who is on it"
          >
            {identified ? <TripAccess /> : <SignInRequired what="sync" />}
          </SettingsGroup>
        )}

        <SettingsGroup
          testId="settings-group-currency"
          icon={<Coins className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          title="Currency & rates"
          summary="Display currency and exchange-rate overrides"
        >
          <CurrencyGroup />
        </SettingsGroup>

        <SettingsGroup
          testId="settings-group-data"
          icon={<DatabaseZap className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          title="Data management"
          summary="Back up, restore, or clear your trip data"
        >
          <DataGroup />
        </SettingsGroup>
      </div>
    </section>
  );
}

/** A collapsible settings group — native `<details>` for keyboard + a11y with zero JS state. */
function SettingsGroup({
  id,
  testId,
  icon,
  title,
  summary,
  defaultOpen,
  children,
}: {
  id?: string;
  testId: string;
  icon: React.ReactNode;
  title: string;
  summary: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details
      id={id}
      open={defaultOpen}
      data-testid={testId}
      className="group overflow-hidden border-y-2 border-border bg-surface-low"
    >
      <summary
        data-testid={`${testId}-toggle`}
        className="flex min-h-tap cursor-pointer list-none items-center gap-3 px-gut py-4 transition-colors hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
      >
        {icon}
        <span className="min-w-0 flex-1">
          {/* The group title is the section heading, not decoration: without it the page went
              <h1> straight to the cards' <h3> and axe's heading-order failed. <h2> inside the
              <summary>'s span mirrors travel-essentials-card.tsx. Tailwind preflight zeroes
              heading font-size/weight/margin, so `.pr` fully controls it; the `block` class is
              dropped because <h2> already is one. */}
          <h2 className="pr pr--l text-ink-hi">{title}</h2>
          <span className="block text-t-body text-ink-mid">{summary}</span>
        </span>
        <span
          aria-hidden="true"
          className="text-ink-lo transition-transform group-open:rotate-90"
        >
          ›
        </span>
      </summary>
      <div className="border-t-hair border-border px-gut py-6">{children}</div>
    </details>
  );
}

/**
 * Placeholder for the groups above, shown only if this ever rendered without an identified traveler. With no guest mode this is unreachable in
 * practice — TokenGate's wall already covers the whole viewport whenever `!traveler` — kept as
 * defense-in-depth. No key, no link, no code: just an honest explanation. The wall itself (not
 * this page) is where a visitor actually logs in, so there is no action to offer here.
 */
function SignInRequired({ what }: { what: 'trip' | 'sync' }) {
  return (
    <div
      data-testid={`settings-signin-required-${what}`}
      className="border-hair border-border bg-surface-raised px-gut py-4"
    >
      <h3 className="pr pr--l text-ink-hi">Log in to unlock this</h3>
      <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
        {what === 'trip'
          ? 'Your trips belong to your account, so they are only shown to a logged-in user.'
          : 'Trip access names the people on a trip, so it’s only shown to a logged-in user.'}
      </p>
    </div>
  );
}

/** Identity group: the signed-in traveler + a Sign out control. Unreachable unidentified. */
function IdentityGroup({ name }: { name: string | null }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="pr pr--lo">Signed in as</p>
          <p
            data-testid="settings-identity-name"
            aria-live="polite"
            className="num mt-1 text-n-md text-ink-hi"
          >
            {name ?? 'Not signed in'}
          </p>
          <p className="mt-1 max-w-md text-t-body text-ink-mid">
            {name
              ? 'Your itinerary edits are attributed to you across the shared trip.'
              : 'Log in to attribute your edits.'}
          </p>
        </div>
        {/* With no guest mode this page is only ever visibly reached signed-in, so `name`
            is always truthy here in practice. Sign-out is now a confirm-gated full
            teardown (see the module doc comment), not a bare onClick. */}
        <SignOutConfirm testId={name ? 'settings-sign-out' : 'settings-sign-in'}>
          <button
            type="button"
            data-testid={name ? 'settings-sign-out' : 'settings-sign-in'}
            className="btn btn--2 self-start px-4"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            {name ? 'Sign out' : 'Sign in'}
          </button>
        </SignOutConfirm>
      </div>
      {/* Rename (Decision 2026-07-30): login is now token-only, so the display name defaults to "Traveler"
          on a fresh device — this is where a signed-in traveler sets/changes it. `signIn` rewrites
          both identity slots + fires identity:changed, so the chip/attribution update live (no reload). */}
      {name && <RenameIdentity current={name} />}
      {/* (Q3) — claim the items you stamped under a name you used to go by. */}
      {name && <ClaimOldName current={name} />}
      {name && <ExportAccount />}
      {/* "Forget this device" — settings-only, strictly more destructive than sign-out: ALSO
          deletes every locally-stored photo (IndexedDB, app-scoped) and the lifetime travel
          history (D-503). Gated on `name` like Rename
          above (meaningless when not signed in). */}
      {name && (
        <div className="border-hair border-border bg-surface-raised px-gut py-4">
          <h3 className="pr pr--l text-ink-hi">Forget this device</h3>
          <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
            Signs out and permanently deletes every photo and your travel history (visited places
            and passport stamps) stored on this device. Use this before
            handing the device to someone else or giving it away.
          </p>
          <SignOutConfirm testId="settings-forget-device" forgetDevice>
            <button
              type="button"
              data-testid="settings-forget-device"
              className="btn btn--2 btn--danger mt-3 px-4"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Forget this device
            </button>
          </SignOutConfirm>
        </div>
      )}
    </div>
  );
}

function ExportAccount() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const run = async () => {
    setBusy(true);
    setStatus('Preparing your file…');
    try {
      const { downloadAccountExport } = await import('@/lib/account-export');
      const { errors } = await downloadAccountExport();
      setStatus(
        errors[0]?.path === '(server)'
          ? 'Downloaded. Server unreachable; the file has only this browser’s data.'
          : errors.length
          ? `Downloaded. ${errors.length} item${errors.length === 1 ? '' : 's'} could not be read and ${errors.length === 1 ? 'is' : 'are'} listed in the file.`
          : 'Downloaded.',
      );
    } catch {
      setStatus('Could not build the file. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border-hair border-border bg-surface-raised px-gut py-4">
      <h3 className="pr pr--l text-ink-hi">Export all my data</h3>
      <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
        Downloads one JSON file with your account, every trip you belong to (including what other
        travellers added to shared trips), your journal, and what this browser stores. Photos are
        not included; use the trip backup for those. Your emergency card is not included; a trip
        backup can include it.
      </p>
      <p className="mt-2 max-w-2xl text-t-body text-ink-hi">
        This file contains your account key and trip links. Anyone who has it can open and edit
        your trips, so keep it private and don&rsquo;t attach it to messages.
      </p>
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        data-testid="settings-export-account"
        className="btn btn--2 mt-3 px-4"
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        Export all my data
      </button>
      <p role="status" data-testid="settings-export-account-status" className="mt-2 text-t-body text-ink-mid">
        {status}
      </p>
    </div>
  );
}

/** Editable display name for a signed-in traveler. `signIn` is the one primitive that writes both
 * identity slots (name + token) the app reads, so a rename is just a re-sign-in with the new name.
 *
 * The rename also PUBLISHES to `trips/{userToken}/profile/identity`, so the name is
 * an attribute of the account and survives to a device that has never seen this browser's
 * localStorage. Fire-and-forget is correct here — unlike the door and `createTrip()`, this surface
 * does NOT navigate, so there is no in-flight write to kill (the structural reason needs no
 * timeout branch). A publish that fails is retried by the provider's mount reconciler on the next
 * page load. Gated + lazily imported so the dormant build still pulls no firebase. */
function RenameIdentity({ current }: { current: string }) {
  const [value, setValue] = useState(current);
  const trimmed = value.trim();
  const dirty = trimmed !== '' && trimmed !== current;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty || !signIn(trimmed)) return;
        const code = getSyncCode();
        if (!isRemoteConfigured() || !code) return;
        void import('@/lib/trips-remote')
          .then(({ pushAccountIdentity }) => pushAccountIdentity(code, trimmed))
          .catch((err) => console.warn('[settings] account identity publish unavailable:', err));
      }}
      className="flex flex-col gap-2 sm:flex-row sm:items-end"
    >
      <label className="flex-1">
        <span className="pr pr--lo">Display name</span>
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={24}
          autoComplete="off"
          autoCapitalize="words"
          spellCheck={false}
          data-testid="settings-identity-rename-input"
          className="mt-1 min-h-tap w-full rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-overlay px-3 py-2.5 text-t-body text-ink-hi placeholder:text-ink-lo focus:outline-none focus:ring-2 focus:ring-ring"
        />
      </label>
      <button
        type="submit"
        disabled={!dirty}
        data-testid="settings-identity-rename-save"
        className="btn btn--2 px-4"
      >
        Save
      </button>
    </form>
  );
}

/** The open trip's way into the same view its row on the Trips page opens. */
function TripAccess() {
  const id = getActiveTripId();
  if (id === DEFAULT_TRIP_ID) {
    return (
      <p data-testid="settings-access-sample" className="max-w-2xl text-t-body text-ink-mid">
        Nobody else can be invited to this trip. Create one from your Trips page to plan with someone.
      </p>
    );
  }
  const trip = getKnownTrip(id) ?? { id, name: 'this trip' };
  return (
    <div className="flex flex-col items-start gap-4">
      <p className="max-w-2xl break-words text-t-body text-ink-mid">
        Invite people to {trip.name}, see who is on it, or leave it.
      </p>
      <TripInviteButton trip={trip} testId="settings-trip-invite" />
    </div>
  );
}

/**
 * (Q3) — claim the itinerary items stamped with a name you used to go by.
 *
 * A rename rewrites no stamps, so the pre-rename items keep the old name and you appear as two
 * people in the traveller filter — and the item card renders `by {item.updatedBy}` literally, so
 * seeding the old name into `priorNames` alone would fix the FILTER while the cards still read
 * "by Traveler". The owner asked for the stored rewrite; this is it.
 *
 * 🔴 WHY THIS IS A BUTTON AND NOT A VAULT MIGRATION. `DEFAULT_TRAVELER_NAME` is the literal
 * 'Traveler' — also the login placeholder for any token that resolves to no roster name. A stored
 * 'Traveler' stamp is therefore AMBIGUOUS between "the owner before his rename" and "somebody else
 * on a placeholder login", and the vault SYNCS, so a blanket unattended sweep would fold the second
 * into the first on every device. The count shown before the button is the entire safety mechanism:
 * it hands the ambiguity to the one person who knows whether anyone else ever used a placeholder
 * login. The name is an INPUT, not a hardcoded 'Traveler', because another traveller may need this
 * too — 'Traveler' is only the prefill.
 *
 * It also records the claimed name via `identityStore.addPriorName`, which is what keeps FUTURE
 * filtering correct for anything the rewrite cannot reach (remote items that arrive later, other
 * devices) — already wired into `itemMatchesAuthor` and `distinctAuthors`.
 *
 * SCOPE, stated so it is not mistaken for complete (it was widened to three stores, and only
 * three): itinerary items (`createdBy`/`updatedBy`/`doneBy`), expenses (`createdBy`/`updatedBy`)
 * and documents (`updatedBy`) — all on the ACTIVE trip.
 *
 * 🔴 `Expense.paidBy` and `Expense.split[]` ARE OUT OF SCOPE AND ARE NEVER WRITTEN. They hold the
 * same display-name strings, so a rename genuinely could reach them — but they are money, not
 * attribution: `core/budget/settlement.ts` de-duplicates split members before dividing the bill, so
 * renaming into a split that already contains the new name drops the divisor and re-points every
 * balance. The owner narrowed his own ruling to attribution after seeing that arithmetic.
 */

/** The per-store match counts behind the preview. `total` is what the button claims. */
interface ClaimCounts {
  items: number;
  expenses: number;
  docs: number;
  total: number;
}

/**
 * "2 itinerary items", "2 itinerary items and 1 expense", "2 itinerary items, 1 expense and 1
 * document". A store with nothing stamped is LEFT OUT entirely — the owner reads this screen and
 * "0 expenses" is noise that makes a real number harder to check.
 */
function describeClaim(c: ClaimCounts): string {
  const parts: string[] = [];
  if (c.items > 0) parts.push(`${c.items} itinerary item${c.items === 1 ? '' : 's'}`);
  if (c.expenses > 0) parts.push(`${c.expenses} expense${c.expenses === 1 ? '' : 's'}`);
  if (c.docs > 0) parts.push(`${c.docs} document${c.docs === 1 ? '' : 's'}`);
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function ClaimOldName({ current }: { current: string }) {
  const { plans, claimAuthorship } = useItineraryContext();
  const { expenses, claimAuthorship: claimExpenses } = useExpenses();
  const { items: docItems, claimAuthorship: claimDocs } = useDocs();
  const [value, setValue] = useState(DEFAULT_TRAVELER_NAME);
  const [claimed, setClaimed] = useState<number | null>(null);
  const from = value.trim();
  const isSelf = from !== '' && from === current;

  // The preview count, derived live from the three shared stores. The itinerary side uses the SAME
  // predicate the traveller filter uses (`itemMatchesAuthor` over updatedBy/createdBy/doneBy) —
  // never a second, drifting definition. The other two match the exact fields their store rewrites,
  // so the previewed number is always the number that changes. `expenses` is already
  // tombstone-filtered by the hook; docs are filtered here (v1 never writes one, but the field is).
  const counts = useMemo<ClaimCounts>(() => {
    if (!from || isSelf) return { items: 0, expenses: 0, docs: 0, total: 0 };
    const filter: AuthorFilter = { kind: 'author', name: from };
    let items = 0;
    for (const plan of plans) {
      for (const item of plan.items ?? []) if (itemMatchesAuthor(item, filter, null)) items++;
    }
    const exp = expenses.filter((e) => e.createdBy === from || e.updatedBy === from).length;
    const docs = docItems.filter((d) => d.deleted !== true && d.updatedBy === from).length;
    return { items, expenses: exp, docs, total: items + exp + docs };
  }, [plans, expenses, docItems, from, isSelf]);

  const matches = counts.total;

  // Nothing stamped with any name but the current one = nothing anyone could claim (#1122).
  const hasClaimable = useMemo(
    () =>
      plans.some((p) => (p.items ?? []).some((i) => itemAuthors(i).some((a) => !!a && a !== current))) ||
      expenses.some((e) => [e.createdBy, e.updatedBy].some((a) => !!a && a !== current)) ||
      docItems.some((d) => d.deleted !== true && !!d.updatedBy && d.updatedBy !== current),
    [plans, expenses, docItems, current],
  );
  if (!hasClaimable && claimed === null) return null;

  const status = isSelf
    ? `“${current}” is your current name. Enter the name you used before.`
    : from === ''
      ? 'Enter the name you used before.'
      : matches === 0
        ? `Nothing is stamped “${from}”. There is nothing to claim.`
        : `${describeClaim(counts)} ${matches === 1 ? 'is' : 'are'} stamped “${from}”. Claim ${matches === 1 ? 'it' : 'them'} as yours?`;

  return (
    <div
      data-testid="settings-claim-old-name"
      className="border-hair border-border bg-surface-raised px-gut py-4"
    >
      <h3 className="pr pr--l text-ink-hi">Claim items under an old name</h3>
      <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
        If you renamed yourself, everything you added before the rename is still stamped with the
        old name — so you show up twice in the traveller filter. Claiming rewrites those stamps to
        “{current}” across your plan, your expenses and your document checklist.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (matches === 0) return;
          // Record the claimed name FIRST, then rewrite. Order is load-bearing: `claimAuthorship`
          // commits, and commit dispatches `itinerary:changed` SYNCHRONOUSLY — which is exactly
          // the event `useAuthorFilter` re-reads `priorNames` on. Recording afterwards would leave
          // "My edits" one event behind until some unrelated edit happened to fire. Safe to do up
          // front: the button is disabled unless `matches > 0`, computed with the same predicate
          // the store scans. This is the-C mechanism, reused — it is what keeps FUTURE
          // filtering correct for anything the rewrite cannot reach (items that sync in later).
          identityStore.addPriorName(from);
          void syncPriorNames(from);
          // Three small store calls, one per store — each commits once and returns what IT
          // changed. The sum is what the preview promised.
          setClaimed(claimAuthorship(from) + claimExpenses(from) + claimDocs(from));
        }}
        className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end"
      >
        <label className="flex-1">
          <span className="pr pr--lo">Old name</span>
          <input
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setClaimed(null);
            }}
            maxLength={24}
            autoComplete="off"
            spellCheck={false}
            data-testid="settings-claim-name-input"
            className="mt-1 min-h-tap w-full rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-overlay px-3 py-2.5 text-t-body text-ink-hi placeholder:text-ink-lo focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </label>
        <button
          type="submit"
          disabled={matches === 0}
          data-testid="settings-claim-name-submit"
          className="btn btn--2 px-4"
        >
          {matches === 1 ? 'Claim 1 entry' : `Claim ${matches} entries`}
        </button>
      </form>
      {/* The count preview IS the safety gate — it must be readable before the button is pressed,
          and announced for a screen reader as the typed name changes. */}
      <p
        aria-live="polite"
        data-testid="settings-claim-name-status"
        className="mt-2 max-w-2xl text-t-body text-ink-mid"
      >
        {claimed === null
          ? status
          : `Claimed ${claimed} entr${claimed === 1 ? 'y' : 'ies'} as “${current}”.`}
      </p>
      {matches > 0 && claimed === null && (
        <p className="mt-1 max-w-2xl text-t-sm text-ink-mid">
          Check that number first. It counts everything carrying that exact name — including
          anything a fellow traveller left while logged in as “{DEFAULT_TRAVELER_NAME}” — and the
          rewrite syncs to every device. Only the “added by” and “last edited by” stamps change.
          Who paid for a shared expense, and how it splits, stay exactly as they are, so the old
          name does not leave the money side: Settle up keeps showing “{from}” in its balances, and
          a shared expense is still filed as paid by “{from}” on its paid-by chips, not by you.
        </p>
      )}
    </div>
  );
}

/**
 * Trip group: the way back to the main trip, and the link to the Trips page.
 *
 * 🔴-F — CREATE WAS DELETED FROM THIS SURFACE ON PURPOSE. DO NOT ADD IT BACK. It minted a
 * `crypto.randomUUID()` pack named "New trip" with NO config and NO meta push, so a joiner reading
 * the trip's meta doc learned nothing about it. `trips-hub.tsx` (`/trips/`) is the ONE correct
 * create path: it takes a required name, dates, destinations and a vibe, and awaits the meta +
 * list pushes under a budget before navigating. Two create paths with different guarantees is the
 * defect; one path is the fix.
 */
function TripGroup() {
  // Read while rendering: the panel only shows this once it is mounted in the browser.
  const onSharedTrip = getActiveTripId() !== DEFAULT_TRIP_ID;
  // A device with no id reads '' and stays local-only until account-share moves it (D-811).
  const defaultSynced = isRemoteConfigured() && getDefaultTripShareId() !== '';

  // Always a way back to the grandfathered default pack. Writing DEFAULT_TRIP_ID makes
  // getActiveTripId() id-equal the default, so keyFor() grandfathers every slot back to the legacy
  // literal keys and the user sees their own main-trip data again. switch = write + reload.
  const switchToMain = () => {
    joinTrip(DEFAULT_TRIP_ID);
    window.location.reload();
  };

  return (
    <div className="flex flex-col gap-4">
      {/* On a non-default pack only: banner + a way back to the grandfathered main trip. */}
      {onSharedTrip && (
        <div
          data-testid="settings-trip-shared-banner"
          className="border-hair border-[color:var(--border-ui)] bg-surface-raised px-gut py-4"
        >
          <h3 className="pr pr--l flex items-center gap-2 text-ink-hi">
            <ShieldAlert className="h-4 w-4 shrink-0 text-ink-lo" aria-hidden="true" />
            You&rsquo;re on a shared trip
          </h3>
          <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
            This browser is viewing a trip you created or joined. Your own itinerary and data are
            safe on your main trip — switch back any time.
          </p>
          <button
            type="button"
            onClick={switchToMain}
            data-testid="settings-trip-switch-main"
            className="btn mt-3 px-4"
          >
            Switch to my main trip
          </button>
        </div>
      )}

      {!onSharedTrip && (
        <p data-testid="settings-trip-default-note" className="max-w-2xl text-t-body text-ink-mid">
          {defaultSynced
            ? 'This is the shared trip. It syncs for everyone on it. '
            : 'This is the sample trip. It lives on this device only. '}
          Create a trip from your Trips page to plan with someone.
        </p>
      )}

      {/* Settings stays the secondary surface — the full list/rename/switch UX lives on
          the dedicated /trips/ hub. Standard internal-link pattern (next/link, basePath-aware). */}
      <Link
        href="/trips/"
        data-testid="settings-trip-manage-link"
        className="inline-flex min-h-tap items-center gap-1 self-start rounded-r1 px-1 text-t-body font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Manage all trips &rarr;
      </Link>
    </div>
  );
}

/**
 * Currency & rates group — the home-currency toggle + exchange-rate overrides RELOCATED from
 * `budget-panel.tsx`. Rates write through `useBudget().commit`; the home currency is per person
 * (D-599) via `setHomeCurrency`.
 */
function CurrencyGroup() {
  const { model, commit, setHomeCurrency } = useBudget();
  const { expenses } = useExpenses();

  const setRate = (currency: CurrencyCode, value: string) => {
    // 0 means "not saved": `ratePerUsd` and the write path both drop it, so anything that isn't a
    // positive number collapses to it here (#120).
    const n = value === '' ? 0 : Number(value);
    const rate = Number.isFinite(n) && n > 0 ? n : 0;
    commit((cur) => ({ ...cur, rates: { ...cur.rates, [currency]: rate } }));
  };

  const resetRates = () => {
    commit((cur) => ({ ...cur, rates: {} }));
  };

  const home = model.homeCurrency;
  const tripCodes = [...new Set(['USD', ...LEGS.map(legCurrency)])];
  const chips = [...new Set([...tripCodes, home])];
  // A chosen one stays in the list: without it the arrow keys would start from the top each time.
  const others = CURRENCIES.filter((c) => !tripCodes.includes(c));
  const rateCodes = codesToConvert(expenses, home);
  const { rates, asOf, last, loading } = useRates(model.rates, rateCodes);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {/* Home / display currency toggle */}
      <fieldset className="border-hair border-border bg-surface-raised px-gut py-4">
        <legend className="pr pr--l px-1 text-ink-hi">Show totals in</legend>
        <div data-testid="budget-currency-toggle" className="mt-2 flex flex-wrap gap-2">
          {chips.map((cur) => {
            const active = home === cur;
            return (
              <button
                key={cur}
                type="button"
                aria-pressed={active}
                onClick={() => setHomeCurrency(cur)}
                data-testid={`budget-currency-${cur.toLowerCase()}`}
                className={`chip min-h-tap px-4 ${
                  active ? 'chip--struck bg-[rgb(62_216_255/0.10)]' : 'chip--hollow hover:bg-white/[0.05]'
                }`}
              >
                {currencySymbol(cur) !== cur && <span aria-hidden="true">{currencySymbol(cur)}</span>}
                {cur}
              </button>
            );
          })}
        </div>
        <div className="mt-3 flex flex-col gap-1">
          <label htmlFor="budget-currency-other" className="pr pr--lo">
            Another currency
          </label>
          <select
            id="budget-currency-other"
            data-testid="budget-currency-other"
            value={others.includes(home) ? home : ''}
            onChange={(e) => setHomeCurrency(e.target.value)}
            className="min-h-tap w-full min-w-0 rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-overlay px-3 py-2.5 text-t-body text-ink-hi focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <option value="" disabled className="bg-surface text-ink-hi">
              Choose a currency
            </option>
            {others.map((cur) => (
              <option key={cur} value={cur} className="bg-surface text-ink-hi">
                {currencyLabel(cur)}
              </option>
            ))}
          </select>
        </div>
      </fieldset>

      {/* One field per currency this trip converts; none when every amount is in the home currency. */}
      {rateCodes.length > 0 && (
      <fieldset className="border-hair border-border bg-surface-raised px-gut py-4">
        <legend className="pr pr--l px-1 text-ink-hi">Exchange rates</legend>
        <p className="mt-1 flex items-center gap-1.5 text-t-sm text-ink-mid">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Units per 1 US dollar. A rate typed here is saved for everyone on this trip.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {rateCodes.map((c) => (
            <RateField
              key={c}
              id={`budget-rate-${c.toLowerCase()}`}
              label={currencySymbol(c) === c ? `${c} per $1` : `${currencySymbol(c)} (${c}) per $1`}
              fetched={asOf[c] ? rates[c] : undefined}
              source={
                model.rates[c]
                  ? 'Saved with this trip'
                  : rateDateText([asOf[c]], last) ?? (loading ? 'Getting rates' : 'No rate. Type one.')
              }
              value={model.rates[c] ?? 0}
              onChange={(v) => setRate(c, v)}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={resetRates}
          data-testid="budget-rate-reset"
          className="btn btn--2 mt-3 px-3"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Use latest rates
        </button>
      </fieldset>
      )}
    </div>
  );
}

/** A labelled rate input: the saved rate, or the fetched one as its placeholder, with the source below. */
function RateField({
  id,
  label,
  fetched,
  source,
  value,
  onChange,
}: {
  id: string;
  label: string;
  fetched: number | undefined;
  source: string;
  value: number;
  onChange: (value: string) => void;
}) {
  // Show the empty string when the stored rate is the "unset" sentinel 0 (so the fetched rate
  // shows through as the placeholder); otherwise the typed number. This keeps a mid-edit blank possible.
  const display = value === 0 ? '' : String(value);
  const draft = useDraftOnBlur(display, onChange);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="pr pr--lo">
        {label}
      </label>
      <input
        id={id}
        data-testid={id}
        type="number"
        inputMode="decimal"
        min={0}
        step="any"
        placeholder={fetched === undefined ? undefined : String(fetched)}
        aria-describedby={`${id}-source`}
        {...draft}
        className="min-h-tap w-full rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-overlay px-3 py-2 num text-t-body text-ink-hi placeholder:text-ink-lo focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      />
      <p id={`${id}-source`} data-testid={`${id}-source`} className="text-t-sm text-ink-mid">
        {source}
      </p>
    </div>
  );
}

/** Data-management group: Export/Import (reused BackupRestore) + per-domain clears behind confirms. */
function DataGroup() {
  const { clearAll: clearItinerary, plans } = useItineraryContext();
  const { expenses, clearAll: clearExpenses, restoreExpenses } = useExpenses();
  const { reset: resetBudget } = useBudget();
  const { clearAll: clearJournal } = useJournal();
  const { photos, removePhoto } = usePhotos();

  // "Day photos" render inside the journal entry, so clearing the journal has to free them too —
  // otherwise the blobs stay on the device with nothing left in the UI pointing at them (#119).
  const handleClearJournal = () => {
    const dayPhotos = photos.filter((p) => p.owner.kind === 'journal');
    if (clearJournal() === false) return;
    void (async () => {
      for (const photo of dayPhotos) await removePhoto(photo.id);
    })();
  };

  // Same for receipts: their expenses are gone, so the photos would be unreachable.
  const handleClearExpenses = () => {
    const receipts = photos.filter((p) => p.owner.kind === 'expense');
    if (clearExpenses() === false) return;
    void (async () => {
      for (const photo of receipts) await removePhoto(photo.id);
    })();
  };

  // CSV export of the logged expenses (read-only over `useExpenses`; no store change).
  // Mirrors BackupRestore's Blob/URL.createObjectURL download idiom exactly.
  const handleExportCsv = () => {
    // BOM-prefixed (see `expensesToCsvBlob`) — without it Excel on Windows decodes the download
    // with the system codepage and a non-ASCII note or name arrives as mojibake.
    downloadBlob(expensesToCsvBlob(expenses), tripFileName('expenses.csv'));
  };

  const hasItems = (day: (typeof plans)[number]) => day.items.some((item) => !item.deleted);
  const datedPlans = plans.filter((d) => d.date !== PLACEHOLDER_DATE);
  const hasItineraryItems = datedPlans.some(hasItems);
  const hasUndatedItems = plans.some((d) => d.date === PLACEHOLDER_DATE && hasItems(d));

  // #259 — calendar export (.ics) so itinerary items can reach a phone's lock screen / alarms.
  // Same Blob/URL.createObjectURL/<a download> idiom as the CSV/JSON exports above.
  const handleExportIcs = () => {
    downloadBlob(itineraryToIcsBlob(datedPlans), tripFileName('itinerary.ics'));
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Export / Import — the reused panel, discoverable from settings. */}
      <BackupRestore />

      {/* Calendar export — one .ics file with every item on a dated day as a VEVENT, importable into
          a phone's calendar app for lock-screen/alarm reminders (#259). Disabled when there is
          nothing to export. */}
      <div className="border-hair border-border bg-surface-raised px-gut py-4">
        <h3 className="pr pr--l text-ink-hi">Export to calendar</h3>
        <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
          Download your itinerary as a calendar file (.ics) you can import into your phone&rsquo;s
          calendar app for reminders.
        </p>
        <button
          type="button"
          onClick={handleExportIcs}
          disabled={!hasItineraryItems}
          aria-describedby={hasUndatedItems ? 'settings-export-ics-note' : undefined}
          data-testid="settings-export-itinerary-ics"
          className="btn btn--2 mt-3 px-4"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Export itinerary (.ics)
        </button>
        {hasUndatedItems && (
          <p id="settings-export-ics-note" className="mt-2 text-t-body text-ink-mid">
            Plans without a date are not in the file.
          </p>
        )}
      </div>

      {/* Expense CSV export — a spreadsheet-ready sibling to the whole-trip JSON export
          above. Disabled when there is nothing to export (empty-safe: no zero-row file). */}
      <div className="border-hair border-border bg-surface-raised px-gut py-4">
        <h3 className="pr pr--l text-ink-hi">Export expenses</h3>
        <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
          Download every logged expense as a spreadsheet-ready CSV file.
        </p>
        <button
          type="button"
          onClick={handleExportCsv}
          disabled={expenses.length === 0}
          data-testid="settings-export-expenses-csv"
          className="btn btn--2 mt-3 px-4"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Export expenses (CSV)
        </button>
      </div>

      {/* Expenses backup / restore JSON — expenses get their OWN export
          file/schema, NOT an extension of the itinerary Vault above. */}
      <ExpensesBackupRestore expenses={expenses} restoreExpenses={restoreExpenses} />

      {/* Per-domain clears — each behind a Radix AlertDialog confirm. */}
      <div className="border-hair border-border bg-surface-raised px-gut py-4">
        <h3 className="pr pr--l text-ink-hi">Clear trip data</h3>
        <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
          Permanently remove data for one area of the trip. On a shared trip this clears it for
          everyone; the journal is always private to you.
        </p>
        <ul className="mt-4">
          <ClearRow
            testId="settings-clear-itinerary"
            label="Itinerary"
            description="Every planned activity across all days."
            title="Clear the whole itinerary?"
            body={`This removes every planned activity${TRIP_DATES_PENDING ? '' : ` from ${TRIP_DATES.length === 1 ? 'the 1 day' : `all ${TRIP_DATES.length} days`}`}. On a shared trip it clears the itinerary for everyone. This cannot be undone.`}
            confirmLabel="Clear itinerary"
            onConfirm={clearItinerary}
          />
          <ClearRow
            testId="settings-clear-expenses"
            label="Expenses"
            description="Every logged expense and split."
            title="Clear all expenses?"
            body="This removes every logged expense. On a shared trip it clears expenses for everyone. It also removes receipt photos from this device. This cannot be undone."
            confirmLabel="Clear expenses"
            onConfirm={handleClearExpenses}
          />
          <ClearRow
            testId="settings-clear-budget"
            label="Budget"
            description="Reset budgets and clear the exchange rates saved with this trip."
            title="Reset the budget?"
            body="This resets every leg and category budget and clears the exchange rates saved with this trip. On a shared trip it resets the budget for everyone. This cannot be undone."
            confirmLabel="Reset budget"
            onConfirm={resetBudget}
          />
          <ClearRow
            testId="settings-clear-journal"
            label="Journal"
            description="Every private journal entry, on this device."
            title="Clear the journal?"
            body="This removes every journal entry from this browser, and its day photos from this device. Your other signed-in devices keep their copy, and other travellers never see it. This cannot be undone."
            confirmLabel="Clear journal"
            onConfirm={handleClearJournal}
          />
        </ul>
      </div>
    </div>
  );
}

/**
 * Expenses backup/restore — mirrors `<BackupRestore>`'s export/confirm/import
 * shape, but over the expenses-only schema (`lib/expense-export.ts`) instead of the itinerary Vault.
 * Restore composes with `useExpenses().restoreExpenses` (tombstone-replace under sync; a
 * plain overwrite dormant) — the SAME merge machinery `clearAll`/`restorePlans` use. The
 * confirm step reuses the app's Radix `AlertDialog` (already imported here) CONTROLLED by
 * `pendingImport`, rather than duplicating BackupRestore's bespoke portal dialog.
 */
function ExpensesBackupRestore({
  expenses,
  restoreExpenses,
}: {
  expenses: ReturnType<typeof useExpenses>['expenses'];
  restoreExpenses: ReturnType<typeof useExpenses>['restoreExpenses'];
}) {
  const { repointExpense } = usePhotos();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pendingImport, setPendingImport] = useState<{ text: string; name: string } | null>(null);
  const [status, setStatus] = useState<
    { kind: 'idle' } | { kind: 'success'; message: string } | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const handleExport = async () => {
    const json = exportExpenses(expenses);
    // same gzip-via-CompressionStream helper the itinerary export uses, shared rather
    // than re-implemented — feature-detects and falls back to plain bytes automatically.
    const blob = await compressToBlob(json);
    const filename = tripFileName(supportsCompression() ? 'expenses.json.gz' : 'expenses.json');
    downloadBlob(blob, filename);
    setStatus({ kind: 'success', message: `Exported your expenses to ${filename}.` });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      // auto-detects gzip vs plain by magic bytes, so old plain-JSON expense backups
      // still import.
      const text = await decompressBlobOrText(file);
      setStatus({ kind: 'idle' });
      setPendingImport({ text, name: file.name });
    } catch {
      setStatus({ kind: 'error', message: 'Could not read that file. No changes were made to your expenses.' });
    }
  };

  const confirmImport = () => {
    if (!pendingImport) return;
    const parsed = parseExpenseBackup(pendingImport.text);
    setPendingImport(null);
    if (parsed.ok) {
      const ids = restoreExpenses(parsed.expenses);
      if (!ids) {
        setStatus({ kind: 'error', message: 'Could not save the imported expenses. No changes were made to your expenses.' });
        return;
      }
      for (const [from, to] of ids) repointExpense(from, to);
      setStatus({
        kind: 'success',
        message: 'Expenses imported. Your logged expenses have been replaced with the backup.',
      });
    } else {
      setStatus({ kind: 'error', message: parsed.error });
    }
  };

  return (
    <div className="border-hair border-border bg-surface-raised px-gut py-4">
      <h3 className="pr pr--l text-ink-hi">Expenses backup</h3>
      <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
        Save your logged expenses to a file, or restore them from a backup. This is a separate file
        from the whole-trip export above — it covers expenses only.
      </p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={handleExport}
          data-testid="settings-export-expenses-json"
          className="btn btn--2 px-4"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Export expenses (JSON)
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          data-testid="settings-import-expenses-trigger"
          className="btn px-4"
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          Restore expenses
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json,.gz,application/gzip"
          onChange={handleFileChange}
          data-testid="settings-import-expenses-input"
          aria-label="Choose an expenses backup file to restore"
          tabIndex={-1}
          className="sr-only"
        />
      </div>

      <div aria-live="polite" className="mt-3 min-h-[1.25rem]">
        {status.kind === 'success' && (
          <p data-testid="settings-import-expenses-status" className="text-t-body font-medium text-ink-hi">
            {status.message}
          </p>
        )}
        {status.kind === 'error' && (
          <p
            data-testid="settings-import-expenses-error"
            role="alert"
            className="err flex items-center gap-2 text-t-body font-medium"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {status.message}
          </p>
        )}
      </div>

      <AlertDialog
        open={pendingImport !== null}
        onOpenChange={(open) => {
          // Only clears the pending file (covers Escape / outside-click / either button's
          // own auto-close) — NEVER touches `status` here, so it can't race and clobber the
          // success/error `confirmImport` just set in the SAME click (fail-safe evidence
          // must stay visible to the user).
          if (!open) setPendingImport(null);
        }}
      >
        <AlertDialogContent
          className="rounded-r3 border-2 border-border bg-surface-low text-ink-hi"
          data-testid="settings-import-expenses-dialog"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your logged expenses?</AlertDialogTitle>
            <AlertDialogDescription className="text-t-body text-ink-mid">
              Importing <span className="font-machine text-t-sm text-ink-hi">{pendingImport?.name}</span> will
              replace your current expenses with the contents of that file. On a shared trip this
              replaces expenses for everyone. Older files without trip information can only be
              restored to an unshared trip; check that the file belongs to this trip. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              data-testid="settings-import-expenses-cancel"
              onClick={() => setStatus({ kind: 'idle' })}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              data-testid="settings-import-expenses-confirm"
              onClick={confirmImport}
              className="btn btn--danger"
            >
              Replace expenses
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** One clear-data row: a label + a destructive "Clear" button that opens a confirm dialog. */
function ClearRow({
  testId,
  label,
  description,
  title,
  body,
  confirmLabel,
  onConfirm,
}: {
  testId: string;
  label: string;
  description: string;
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  return (
    <li className="flex min-h-tap items-center justify-between gap-4 border-b-hair border-border py-3 last:border-b-0">
      <div className="min-w-0">
        <p className="text-t-body font-semibold text-ink-hi">{label}</p>
        <p className="text-t-sm text-ink-mid">{description}</p>
      </div>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <button
            type="button"
            data-testid={testId}
            className="btn btn--2 btn--danger shrink-0 px-3"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Clear
          </button>
        </AlertDialogTrigger>
        <AlertDialogContent
          className="rounded-r3 border-2 border-border bg-surface-low text-ink-hi"
          data-testid={`${testId}-dialog`}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription className="text-t-body text-ink-mid">{body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid={`${testId}-cancel`}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid={`${testId}-confirm`}
              onClick={onConfirm}
              className="btn btn--danger"
            >
              {confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

// Named exports for targeted component tests (offline gate, remove-confirm, clipboard fallback,
// aria-pressed currency toggle) — the default export is the whole `/settings` island.
export { TripGroup, CurrencyGroup, DataGroup };
