import { describe, it, expect } from 'vitest';
import { PLAN_LINKS, TOP_ITEMS, TRIP_TABS, isRouteActive } from '../nav-items';

describe('isRouteActive', () => {
  it('Home is exact-match only', () => {
    expect(isRouteActive('/', '/')).toBe(true);
    expect(isRouteActive('/nepal/', '/')).toBe(false);
    expect(isRouteActive('/plan/', '/')).toBe(false);
  });

  it('matches an exact sub-route', () => {
    expect(isRouteActive('/nepal/', '/nepal/')).toBe(true);
  });

  it('matches a nested path below the route', () => {
    expect(isRouteActive('/nepal/anything', '/nepal/')).toBe(true);
  });

  it('does not false-match on a route-name prefix', () => {
    expect(isRouteActive('/nepalese', '/nepal/')).toBe(false);
  });

  it('is trailing-slash-agnostic on both pathname and href', () => {
    expect(isRouteActive('/nepal', '/nepal/')).toBe(true);
    expect(isRouteActive('', '/')).toBe(true);
    expect(isRouteActive(null, '/')).toBe(true);
  });

  it('each item is active on its own address and on no other', () => {
    const items = [...TOP_ITEMS, ...TRIP_TABS, ...PLAN_LINKS];
    for (const item of items) {
      expect(items.filter((other) => isRouteActive(item.href, other.href))).toEqual([item]);
    }
  });
});

describe('the navigation (D-920)', () => {
  const list = (items: typeof TOP_ITEMS) => items.map((item) => `${item.label} ${item.href}`);

  it('has Trips, Log and the person at the top level', () => {
    expect(list(TOP_ITEMS)).toEqual(['Trips /trips/', 'Log /log/', 'You /settings/']);
  });

  it('has the same five tabs in every trip', () => {
    expect(list(TRIP_TABS)).toEqual(['Plan /plan/', 'Map /map/', 'Lists /lists/', 'Money /money/', 'Journal /journal/']);
    expect(TRIP_TABS.some((item) => item.defaultTripOnly)).toBe(false);
  });

  it('has the rest of a trip on Plan, and the guides and emergency numbers on the built-in trip only', () => {
    expect(list(PLAN_LINKS)).toEqual([
      'Flights and stays /flights/',
      'Recap /recap/',
      'Shared links /share/',
      'Guides /guides/',
      'Safety /safety/',
    ]);
    // Another country's emergency numbers must not be offered on a trip someone made.
    expect(PLAN_LINKS.filter((item) => item.defaultTripOnly).map((item) => item.label)).toEqual(['Guides', 'Safety']);
  });
});
