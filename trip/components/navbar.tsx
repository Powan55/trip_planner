'use client';

import { useCallback, useLayoutEffect, useMemo, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { ChevronLeft, Compass, Search } from 'lucide-react';
import ScrollProgress from '@/components/scroll-progress';
import { OfflineChip } from '@/components/offline-banner';
import { useActiveTraveler } from '@/hooks/use-active-traveler';
import { useEnterTravelMode } from '@/hooks/use-travel-mode';
import { useViewTransition } from '@/hooks/use-view-transition';
import { TOP_ITEMS, TRIP_TABS, type NavItem } from '@/lib/nav-items';
import { currentFor, shellOf, TRIPS_HREF } from '@/lib/nav-routes';
import { getActiveTrip, isDefaultTrip, tripPhase } from '@/core/trips';
import { listKnownTrips } from '@/core/trips/registry';
import { getActiveTripId, isDemo } from '@/core/storage/gateway';
import { isConciergeAllowedForActiveTrip } from '@/lib/concierge-config';
import { openPalette } from '@/lib/palette-open';
import { getTripDayDate } from '@/lib/trip-now';
import { followTripName } from '@/lib/trip-title';

// A chunk of its own (Radix dialog and the chat hook), and it renders nothing when not configured.
const ConciergeChat = dynamic(() => import('@/components/concierge-chat'), { ssr: false });

const ROW = 'items-center px-[20px] md:px-[max(32px,calc(50vw-624px))]';
const LINK = 'relative min-h-tap items-center px-[14px] text-t-body font-semibold text-ink-hi hover:text-ink-mid';

/**
 * The header (D-920). Part of the page, so it scrolls away with it. On a top-level screen it is the
 * wordmark, Trips, Log, search and the person. In a trip it is the way back, the trip's name, its
 * tabs, its actions and a line in its colour; a wide screen shows the first row above that.
 * app/chrome-islands.tsx holds its place while this chunk loads: keep the heights in step
 * (60 or 74px on a phone, 68 or 148px from md, plus the status bar).
 */
export default function Navbar() {
  const pathname = usePathname();
  const shell = shellOf(pathname);
  const { traveler } = useActiveTraveler();

  // Read again on the way back in: the name can be changed on Trips without a reload.
  const trip = useMemo(
    () =>
      shell === 'trip'
        ? {
            name: listKnownTrips().find((t) => t.id === getActiveTripId())?.name ?? 'My trip',
            begun: ['active', 'past'].includes(tripPhase(getActiveTrip(), getTripDayDate())),
          }
        : null,
    [shell],
  );

  // A layout effect, so it stops before the next page's own title is in place.
  const tabTitle = trip && !isDefaultTrip() ? trip.name : null;
  useLayoutEffect(() => (tabTitle ? followTripName(tabTitle) : undefined), [tabTitle]);

  const navigate = useViewTransition();
  const enterTravel = useEnterTravelMode();
  // <Link> keeps prefetch and the real address; only a plain click goes through the transition.
  const go = useCallback(
    (href: string) => (e: ReactMouseEvent<HTMLAnchorElement>) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      navigate(href);
    },
    [navigate],
  );

  if (!shell) return null;

  // The marker is a border that exists only on the current link: forced colours drops a background
  // and paints a transparent border.
  const link = (item: NavItem, colour: string, children: ReactNode = item.label, display = 'flex') => {
    const current = currentFor(pathname, item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={go(item.href)}
        data-testid={`navbar-link-${item.label.toLowerCase()}`}
        aria-current={current}
        className={`${LINK} ${display}`}
      >
        {children}
        {current && (
          <span
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 border-b-[5px]"
            style={{ borderColor: colour }}
          />
        )}
      </Link>
    );
  };

  const chips = (
    <>
      {isDemo() && (
        <Link
          href={TRIPS_HREF}
          onClick={go(TRIPS_HREF)}
          data-testid="navbar-demo"
          aria-label="Demo trip: what this is, start over or leave"
          className="chip min-h-tap min-w-tap shrink-0 justify-center px-2 transition-colors hover:bg-white/5 hover:text-ink-hi"
        >
          Demo
        </Link>
      )}
      <OfflineChip />
    </>
  );

  return (
    <>
      <ScrollProgress />
      <header data-testid="navbar" data-shell={shell} className="relative pt-[var(--safe-top)]">
        <div className={`${trip ? 'hidden md:flex' : 'flex'} min-h-[60px] gap-2 md:min-h-[68px] ${ROW}`}>
          {/* Short of room, the name wraps under the edge and the mark stays. */}
          <Link
            href={TRIPS_HREF}
            onClick={go(TRIPS_HREF)}
            data-testid="navbar-wordmark"
            className="flex h-tap min-w-tap flex-wrap content-start items-center gap-x-[10px] overflow-hidden text-[calc(20rem/17)] font-extrabold text-ink-hi [font-stretch:125%]"
          >
            <span aria-hidden="true" className="flex h-tap items-center">
              <span className="h-[10px] w-[28px] rounded-[5px] bg-[color:var(--text-hi)]" />
            </span>
            <span className="whitespace-nowrap">Trip Journey</span>
          </Link>
          {!trip && chips}
          <nav aria-label="Main" className="ml-[28px] hidden gap-[6px] md:flex">
            {TOP_ITEMS.filter((item) => item.label !== 'You').map((item) => link(item, 'var(--text-hi)'))}
          </nav>
          <div className="ml-auto flex min-w-0 shrink-0 items-center">
            <button
              type="button"
              data-testid="navbar-search"
              onClick={openPalette}
              aria-keyshortcuts="Control+K Meta+K"
              className="inline-flex min-h-tap min-w-tap items-center justify-center gap-2 text-t-body font-semibold text-ink-hi hover:text-ink-mid md:px-[14px]"
            >
              <Search className="h-5 w-5" aria-hidden="true" />
              <span className="sr-only md:not-sr-only">Search</span>
            </button>
            {TOP_ITEMS.filter((item) => item.label === 'You').map((item) =>
              link(
                item,
                'var(--text-hi)',
                <span className="max-w-[12rem] truncate">{traveler?.name || item.label}</span>,
                'hidden md:flex',
              ),
            )}
          </div>
        </div>

        {trip && (
          <>
            <div className={`flex gap-[4px] pb-[12px] pt-[6px] md:gap-2 md:pb-[18px] min-[1000px]:gap-[18px] ${ROW}`}>
              <Link
                href={TRIPS_HREF}
                onClick={go(TRIPS_HREF)}
                data-testid="navbar-back"
                className="flex min-h-tap min-w-tap shrink-0 items-center gap-[4px] text-t-body font-semibold text-ink-hi hover:text-ink-mid"
              >
                <ChevronLeft className="h-[22px] w-[22px]" aria-hidden="true" />
                <span className="sr-only md:not-sr-only">Trips</span>
              </Link>
              <div className="flex min-w-0 items-center gap-2">
                <Link
                  href="/"
                  onClick={go('/')}
                  data-testid="navbar-brand"
                  className="flex min-h-tap min-w-0 items-center text-[calc(21rem/17)] font-[750] leading-[1.3] tracking-[-0.015em] text-ink-hi [font-stretch:112%] min-[1000px]:text-[calc(30rem/17)]"
                >
                  <span className="truncate">{trip.name}</span>
                </Link>
                {chips}
              </div>
              <div className="ml-auto flex shrink-0 items-center min-[1000px]:gap-[18px]">
                <nav aria-label="This trip" className="hidden md:flex">
                  {TRIP_TABS.map((item) => link(item, 'var(--trip)'))}
                </nav>
                {/* The trip's actions. Each is one 44px item, mounted once for every width. */}
                <div data-testid="navbar-actions" className="flex items-center gap-[4px] md:gap-2">
                  {isConciergeAllowedForActiveTrip() && <ConciergeChat />}
                  <button
                    type="button"
                    onClick={() => enterTravel(navigate)}
                    data-testid="navbar-travel-mode"
                    aria-label="Enter Travel Mode"
                    className="inline-flex min-h-tap min-w-tap items-center justify-center gap-1.5 rounded-r1 border-hair border-[color:var(--border-ui)] bg-[rgb(var(--surface-low))] px-2.5 font-sans text-t-label font-semibold text-ink-hi transition-colors hover:bg-[rgb(var(--surface-overlay))] xl:px-3.5"
                  >
                    <Compass className="h-4 w-4" aria-hidden="true" />
                    <span className="hidden whitespace-nowrap xl:inline">Travel Mode</span>
                  </button>
                </div>
              </div>
            </div>
            {/* Double until the trip begins. */}
            <div
              aria-hidden="true"
              data-testid="navbar-line"
              className={`border-t-[12px] border-[color:var(--trip)] md:mr-[calc(max(32px,50vw-624px)+130px)] ${
                trip.begun ? 'md:rounded-r-[6px]' : 'border-double'
              }`}
            />
          </>
        )}
      </header>
    </>
  );
}
