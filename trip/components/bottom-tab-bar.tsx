'use client';

import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { TOP_ITEMS, TRIP_TABS } from '@/lib/nav-items';
import { currentFor, shellOf } from '@/lib/nav-routes';
import { useActiveTraveler } from '@/hooks/use-active-traveler';
import { useViewTransition } from '@/hooks/use-view-transition';

/**
 * The phone's tab bar (D-920), below `md` only: Trips, Log and the person on a top-level screen,
 * the trip's five tabs inside one. `.nav` in globals.css carries the look and the fixed position.
 *
 * - It sits at z-50: over page content and the presence bar (z-40), under the front door (z-70).
 * - Height contract: the bar publishes its height as `--tab-bar-h` on <html>, and everything that
 *   floats above it reads `var(--tab-bar-h, 64px)`, so the fallback covers first paint.
 */
const TAB_BAR_HEIGHT_PX = 64;

export default function BottomTabBar() {
  const pathname = usePathname();
  const shell = shellOf(pathname);
  const { traveler } = useActiveTraveler();
  // Tab pressed but route not yet changed: lights data-active only (aria-current stays real).
  const [pending, setPending] = useState<{ href: string; from: string } | null>(null);
  const pendingHref = pending && pending.from === pathname ? pending.href : null;
  useEffect(() => setPending(null), [pathname]);

  // <Link> keeps prefetch and the real address; only a plain click goes through the transition.
  const navigate = useViewTransition();
  const go = useCallback(
    (href: string) => (e: ReactMouseEvent<HTMLAnchorElement>) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      navigate(href);
    },
    [navigate],
  );

  useEffect(() => {
    document.documentElement.style.setProperty('--tab-bar-h', `${TAB_BAR_HEIGHT_PX}px`);
  }, []);

  if (!shell) return null;
  const inTrip = shell === 'trip';

  return (
    <nav
      data-testid="tab-bar"
      aria-label={inTrip ? 'This trip' : 'Main'}
      className="nav block md:hidden z-50"
    >
      <ul
        className={`grid items-stretch ${inTrip ? 'grid-cols-5' : 'grid-cols-3'}`}
        style={{ height: `${TAB_BAR_HEIGHT_PX}px` }}
      >
        {(inTrip ? TRIP_TABS : TOP_ITEMS).map((item) => {
          const current = currentFor(pathname, item.href);
          const lit = pendingHref ? item.href === pendingHref : Boolean(current);
          const Icon = item.icon;
          return (
            <li key={item.href} className="flex min-w-0">
              <Link
                href={item.href}
                onClick={go(item.href)}
                // Pointer only: keyboard Enter/Space get no early highlight (acceptable).
                onPointerDown={(e) => {
                  if (e.button === 0) setPending({ href: item.href, from: pathname });
                }}
                onPointerCancel={() => setPending(null)}
                onPointerLeave={() => setPending(null)}
                data-testid={`tab-bar-${item.label.toLowerCase()}`}
                aria-current={current}
                data-active={lit ? 'true' : undefined}
                className="relative min-w-0 flex-1"
              >
                {/* A border that exists only on the lit tab: forced colours drops a background and
                    paints a transparent border. */}
                {lit && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 top-0 border-t-[5px]"
                    style={{ borderColor: inTrip ? 'var(--trip)' : 'var(--text-hi)' }}
                  />
                )}
                <Icon className="h-[22px] w-[22px] shrink-0" aria-hidden="true" />
                <span className="max-w-full truncate px-1">
                  {item.label === 'You' ? traveler?.name || item.label : item.label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
