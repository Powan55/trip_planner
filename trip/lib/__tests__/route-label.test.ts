// The palette's meta line printed raw slugs ("home #dashboard", "plan"), which read as a
// lowercase typo of the row's own title once the type pull-back put both in sentence-case sans.

import { describe, it, expect } from 'vitest';
import { PLAN_LINKS, TRIP_TABS, routeLabel } from '@/lib/nav-items';

describe('routeLabel', () => {
  it('uses the name the navigation uses', () => {
    for (const item of [...TRIP_TABS, ...PLAN_LINKS]) {
      expect(routeLabel(item.href)).toBe(item.label);
    }
    expect(routeLabel('/settings/')).toBe('Settings');
  });

  it('names the routes the navigation has no entry for', () => {
    expect(routeLabel('/nepal/')).toBe('Nepal');
    expect(routeLabel('/japan/')).toBe('Japan');
  });

  it('appends a sub-anchor as a section name', () => {
    expect(routeLabel('/', '#dashboard')).toBe('Home · Dashboard');
    expect(routeLabel('/', '#inspiration')).toBe('Home · Inspiration');
    expect(routeLabel('/nepal/', '#photography')).toBe('Nepal · Photography');
    expect(routeLabel('/nepal/', '#nightlife')).toBe('Nepal · Nightlife');
  });

  it('keeps nested segments and hyphenated anchors readable', () => {
    expect(routeLabel('/nepal/pokhara/')).toBe('Nepal · Pokhara');
    expect(routeLabel('/plan/', '#day-two')).toBe('Plan · Day two');
  });

  it('never returns a slug', () => {
    const routes = ['/', '/plan/', '/flights/', '/nepal/', '/japan/', '/map/', '/journal/',
      '/safety/', '/lists/', '/lists/documents/', '/money/', '/share/', '/recap/', '/trips/',
      '/log/', '/settings/'];
    for (const route of routes) {
      expect(routeLabel(route)).toMatch(/^[A-Z]/);
      expect(routeLabel(route)).not.toContain('/');
    }
  });
});
