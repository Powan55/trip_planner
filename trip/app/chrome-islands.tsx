'use client';

// (Next 15 migration): Next 15 forbids calling `dynamic(..., {ssr:false})`
// inside a Server Component module. `app/layout.tsx` is a Server Component (it
// exports `metadata`/`viewport`, which a Client Component cannot), so the
// app-chrome islands are declared HERE, in a client module, and imported back
// into the layout. Behavior is unchanged: same `dynamic({ssr:false})` island
// pattern, same tree positions in the layout.
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { openPalette, isPaletteMounted } from '@/lib/palette-open';
import { isDemo } from '@/core/storage/gateway';
import { isRemoteConfigured } from '@/lib/firebase-config';
import { shellOf } from '@/lib/nav-routes';

// The demo trip sends nothing to other sites, map tiles aside. AbortError, because any other failure
// reads as being offline (hooks/use-online.ts).
if (typeof window !== 'undefined' && isDemo()) {
  const send = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { origin } = new URL(input instanceof Request ? input.url : input, window.location.href);
    if (origin === window.location.origin || origin === 'https://tiles.openfreemap.org') return send(input, init);
    throw new DOMException('Off in the demo', 'AbortError');
  };
}

// D-598: once per page load, put the default pack on the account's shared trip. Outside the
// itinerary provider so a re-mount can't run it twice.
if (typeof window !== 'undefined' && isRemoteConfigured()) {
  void import('@/lib/account-share').then((m) => m.syncDefaultShare(), () => {});
}

// (#505): CommandPalette itself owns the real ⌘K/Ctrl+K listener, but it's a
// lazy chunk (below) and may not have attached it yet. This module IS always
// loaded (imported directly by the Server Component layout), so a tiny
// pre-load listener here catches the keystroke and hands it to
// `openPalette()`'s pending flag; it's a no-op once the real listener is up.
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (isPaletteMounted()) return;
    if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      openPalette();
    }
  });
}

// the Navbar + Footer are app-wide chrome — one persistent instance
// around all routes (client-side route transitions keep layout state).
export const Navbar = dynamic(() => import('@/components/navbar'), { ssr: false, loading: HeaderBox });

/** Holds the header's place until its chunk is here, so the page does not move (D-920). */
function HeaderBox() {
  const shell = shellOf(usePathname());
  if (!shell) return null;
  return (
    <div
      data-shell={shell}
      className={
        shell === 'trip' ? 'h-[var(--head-h)]' : 'h-[calc(60px+var(--safe-top))] md:h-[calc(68px+var(--safe-top))]'
      }
    />
  );
}
export const Footer = dynamic(() => import('@/components/footer'), { ssr: false });

// mobile bottom tab bar + quick-add FAB
// and the global `quickadd:open` host.
export const BottomTabBar = dynamic(() => import('@/components/bottom-tab-bar'), { ssr: false });
export const QuickAddFab = dynamic(() => import('@/components/quick-add-fab'), { ssr: false });
export const QuickAddHost = dynamic(() => import('@/components/quick-add-host'), { ssr: false });
// the global fast expense-log host — its OWN `expense:open`
// event + dialog, PARALLEL to QuickAddHost.
export const ExpenseLogHost = dynamic(() => import('@/components/expense-log-host'), { ssr: false });

// the `?trip=<token>` shared-link join handshake. Always mounted, renders
// null unless a `?trip=` link is opened — dynamic ssr:false so its Radix AlertDialog stays off
// the per-route First Load budget.
export const TripJoinHandshake = dynamic(() => import('@/components/trip-join-handshake'), { ssr: false });

// ⌘K / Ctrl+K command palette (cmdk + Radix Dialog + lucide icons) — off the
// per-route First Load budget, same as the other overlays above.
export const CommandPalette = dynamic(() => import('@/components/command-palette'), { ssr: false });
