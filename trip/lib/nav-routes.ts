// Which bars a page gets. No icons: app/chrome-islands.tsx needs this in the first load.
import { GUIDE_SURFACES } from './motion';

/** Where "Trips" goes, everywhere in the bars. */
export const TRIPS_HREF = '/trips/';

/** Pages of a trip that have no tab of their own. They light Plan. */
export const UNDER_PLAN = ['/flights/', '/recap/', '/share/', '/safety/', ...GUIDE_SURFACES];

const TRIP_PAGES = ['/', '/plan/', '/map/', '/lists/', '/money/', '/journal/', ...UNDER_PLAN];

// Trailing-slash-agnostic pathname compare ('' and '/' both mean Home).
export function normalizePath(p: string | null): string {
  const stripped = (p ?? '/').replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}

// Active when the pathname IS the route or sits below it.
// Home is exact-match only, otherwise it would claim every route.
export function isRouteActive(pathname: string | null, href: string): boolean {
  const current = normalizePath(pathname);
  const target = normalizePath(href);
  if (target === '/') return current === '/';
  return current === target || current.startsWith(`${target}/`);
}

/** The bars around a page: the open trip's, the top level's, or none at all in Travel Mode. */
export function shellOf(pathname: string | null): 'trip' | 'top' | null {
  if (isRouteActive(pathname, '/travel/')) return null;
  return TRIP_PAGES.some((page) => isRouteActive(pathname, page)) ? 'trip' : 'top';
}

/** `aria-current` for a link in the bars: 'page' on the page itself, 'true' on the one it belongs under. */
export function currentFor(pathname: string | null, href: string): 'page' | 'true' | undefined {
  if (normalizePath(pathname) === normalizePath(href)) return 'page';
  const under =
    isRouteActive(pathname, href) ||
    (href === '/plan/' && UNDER_PLAN.some((page) => isRouteActive(pathname, page))) ||
    (href === TRIPS_HREF && shellOf(pathname) === 'trip');
  return under ? 'true' : undefined;
}
