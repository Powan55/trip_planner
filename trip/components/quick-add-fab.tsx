'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Plus } from 'lucide-react';
import { TRIP_DATES } from '@/lib/trip-data';
import { getTodayInTripForWrite } from '@/lib/trip-now';
import { getSelectedDay } from '@/lib/selected-day';
import { GUIDE_SURFACES } from '@/lib/motion';
import { isRouteActive } from '@/lib/nav-routes';

/**
 * The only pages with the button: adding to the plan is a real intent there, and they have no add
 * button of their own. Anywhere else it covers a row (#353), on `/safety/` an emergency number.
 */
const ADD_ROUTES = ['/', '/share/', ...GUIDE_SURFACES];

/**
 * Quick-add FAB.
 *
 * A phone-only floating "add to plan" button that opens the custom-add dialog for a sensible
 * preset date. Shown only `<md`, and only on ADD_ROUTES. Parked at the bottom-right, above the
 * tab bar and clear of the home indicator.
 *
 * SEAMS (build against the contract; graceful no-op until the sibling lane merges):
 * - SEAM 1 — emit: on click we `window.dispatchEvent(new CustomEvent('quickadd:open', { detail:
 * { date } }))`. ships the listener (`quick-add-host.tsx`) that opens the dialog on that
 * date. Until merged there is no listener → the click is a harmless no-op (we do NOT build a
 * fallback dialog). The preset `date` is `getTodayInTripForWrite()?.date ?? getSelectedDay() ??
 * TRIP_DATES[0]` — i.e. today if we're mid-trip, else the day the calendar has focused, else
 * the first trip day.
 * - SEAM 2 — hide on dialog:'s dialog sets `document.body.dataset.dialogOpen = '1'` while
 * open. We observe that attribute with a MutationObserver and hide the FAB while it is present
 * (so the FAB never floats over an open dialog). Until merged the attribute never appears, so
 * the FAB simply never hides — acceptable in-lane.
 *
 * Z-LADDER: the FAB is `z-40` (presence/panel tier), deliberately BELOW the dialog tier
 * (z-50) and the token gate (z-70), so it can never sit over an open dialog's scrim — seam 2 is a
 * belt-and-braces reinforcement of the same guarantee.
 *
 * POSITION: `bottom = var(--tab-bar-h, 64px) + env(safe-area-inset-bottom) + 1rem`, so it always
 * floats one comfortable gap above the tab bar regardless of safe-area inset. `right-4`.
 *
 * A11y / motion: 56px target (well over the 44px min), `aria-label="Add to plan"`, and an
 * OUTWARD focus ring — an accent ring drawn inside an accent fill measures 1.00:1, so
 * `ring-offset` is load-bearing here rather than cosmetic. The press is a 3px translate and
 * a lip collapse, never a scale, so there is no transform for reduced motion to fork: the
 * globals.css collapse lands the lip instantly and the confirm is a state change, not a
 * movement. SSR-guarded throughout.
 */
export default function QuickAddFab() {
  const pathname = usePathname();
  // Seam 2: hidden while any dialog is open (body[data-dialog-open]).
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const body = document.body;
    const sync = () => setDialogOpen(body.dataset.dialogOpen === '1');
    sync(); // initial state (in case a dialog is already open on mount)
    const observer = new MutationObserver(sync);
    observer.observe(body, { attributes: true, attributeFilter: ['data-dialog-open'] });
    return () => observer.disconnect();
  }, []);

  // Seam 1: resolve the preset date and emit the open event. listens; no-op until then.
  const handleClick = () => {
    if (typeof window === 'undefined') return;
    const date = getTodayInTripForWrite()?.date ?? getSelectedDay() ?? TRIP_DATES[0];
    window.dispatchEvent(new CustomEvent('quickadd:open', { detail: { date } }));
  };

  if (!ADD_ROUTES.some((route) => isRouteActive(pathname, route))) return null;

  return (
    <>
    {/* Keyboard focus scrolls to the scroll-padding edge; the global one only clears the tab bar,
        so a right-edge control focused mid-list landed under this button (WCAG 2.4.11). Reserve
        the FAB band (1rem gap + 3.5rem button + 1rem breathing room) only while it is mounted. */}
    <style>{'@media (max-width:767.98px){html:root{scroll-padding-bottom:calc(var(--tab-bar-h,64px) + env(safe-area-inset-bottom) + 5.5rem)}}'}</style>
    <button
      type="button"
      data-testid="quick-add-fab"
      onClick={handleClick}
      aria-label="Add to plan"
      // While a dialog is open (seam 2) we keep the button MOUNTED but visually hidden instead
      // of unmounting: quick-add-host.tsx refocuses this element on dialog close, and a
      // disconnected node silently swallows that .focus() call, dropping focus to <body>. No
      // aria-hidden/tabIndex here — the refocus fires in AnimatePresence's onExitComplete,
      // before the dialog unmounts, so an aria-hidden FAB would receive focus while still
      // hidden from assistive tech (axe aria-hidden-focus). Not reachable by Tab regardless:
      // the open dialog is aria-modal with its own Tab trap. `opacity-0`, not `invisible`
      // (visibility:hidden) — visibility:hidden makes an element unfocusable in Chromium,
      // which would reproduce the exact bug this fixes.
      className={`md:hidden fixed right-4 z-40 inline-flex h-14 w-14 items-center justify-center rounded-[24px] border-2 border-transparent bg-primary text-primary-foreground transition-all [transition-duration:var(--duration-press)] hover:bg-[color:var(--text-mid)] active:translate-y-[2px]${dialogOpen ? ' opacity-0 pointer-events-none' : ''}`}
      // Float one gap above the tab bar; both offsets scale with the device safe-area.
      style={{ bottom: 'calc(var(--tab-bar-h, 64px) + env(safe-area-inset-bottom) + 1rem)' }}
    >
      <Plus className="h-6 w-6" aria-hidden="true" />
    </button>
    </>
  );
}
