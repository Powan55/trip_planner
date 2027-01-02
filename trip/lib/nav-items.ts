import {
  BookOpen,
  Calendar,
  CircleUser,
  Inbox,
  ListChecks,
  Luggage,
  Map,
  Plane,
  BookMarked,
  Scroll,
  ShieldCheck,
  Stamp,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { TRIPS_HREF } from './nav-routes';

export { isRouteActive, normalizePath } from './nav-routes';

/**
 * Everything the navigation offers (D-920). Two levels: TOP_ITEMS outside a trip, TRIP_TABS inside
 * one, the same five for every trip. A phone shows the bar of the level it is on, a wide screen
 * shows both. Five is the most a 320px bar holds, so a page without a tab goes in PLAN_LINKS.
 */
export type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Only the built-in trip has this page. */
  defaultTripOnly?: true;
};

export const TOP_ITEMS: NavItem[] = [
  { label: 'Trips', href: TRIPS_HREF, icon: Luggage },
  { label: 'Log', href: '/log/', icon: Stamp },
  // Shown under the person's own name when there is one.
  { label: 'You', href: '/settings/', icon: CircleUser },
];

export const TRIP_TABS: NavItem[] = [
  { label: 'Plan', href: '/plan/', icon: Calendar },
  { label: 'Map', href: '/map/', icon: Map },
  { label: 'Lists', href: '/lists/', icon: ListChecks },
  { label: 'Money', href: '/money/', icon: Wallet },
  { label: 'Journal', href: '/journal/', icon: BookOpen },
];

/** The row on /plan/ (components/plan-links.tsx). */
export const PLAN_LINKS: NavItem[] = [
  { label: 'Flights and stays', href: '/flights/', icon: Plane },
  { label: 'Recap', href: '/recap/', icon: Scroll },
  { label: 'Shared links', href: '/share/', icon: Inbox },
  { label: 'Guides', href: '/guides/', icon: BookMarked, defaultTripOnly: true },
  // Nepal and Japan's emergency numbers and phrasebook: wrong, and unsafe, on any other trip.
  { label: 'Safety', href: '/safety/', icon: ShieldCheck, defaultTripOnly: true },
];

function titleCase(slug: string): string {
  return slug.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

// Where a route goes, in words. Only Plan's links are named differently from their address.
export function routeLabel(route: string, hash?: string): string {
  const page =
    PLAN_LINKS.find((item) => item.href === route)?.label ??
    (route.split('/').filter(Boolean).map(titleCase).join(' · ') || 'Home');
  return hash ? `${page} · ${titleCase(hash.slice(1))}` : page;
}
