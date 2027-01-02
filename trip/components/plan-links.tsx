'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { isDefaultTrip } from '@/core/trips';
import { PLAN_LINKS } from '@/lib/nav-items';
import { openPalette } from '@/lib/palette-open';

const ITEM =
  'inline-flex min-h-tap shrink-0 items-center gap-2 whitespace-nowrap px-[10px] text-t-body font-semibold text-ink-mid no-underline hover:text-ink-hi focus-visible:[outline-offset:-3px]';

/** The trip's pages that have no tab of their own, and search: one row under Plan's title. */
export default function PlanLinks() {
  // Set after mount so the first render matches the static page.
  const [builtIn, setBuiltIn] = useState(false);
  useEffect(() => setBuiltIn(isDefaultTrip()), []);

  return (
    <nav
      aria-label="Also in this trip"
      data-testid="plan-links"
      // On a short phone the day strip moves up under the row's words, or the day's first plan would
      // start behind the tab bar. z-[21]: the links stay 44px high over the strip's empty top edge.
      className="flex gap-1 overflow-x-auto px-[10px] md:px-[calc(max(theme(spacing.gutter),50vw-600px)-10px)] max-md:[@media(max-height:699px)]:relative max-md:[@media(max-height:699px)]:z-[21] max-md:[@media(max-height:699px)]:-mb-[29px] max-md:[@media(max-height:699px)]:[&>*]:pb-[12px] print:hidden"
    >
      <button type="button" data-testid="plan-search" onClick={openPalette} className={ITEM}>
        <Search className="h-4 w-4" aria-hidden="true" />
        Search
      </button>
      {PLAN_LINKS.filter((item) => builtIn || !item.defaultTripOnly).map(({ label, href, icon: Icon }) => (
        <Link key={href} href={href} data-testid={`plan-link-${href.replaceAll('/', '')}`} className={ITEM}>
          <Icon className="h-4 w-4" aria-hidden="true" />
          {label}
        </Link>
      ))}
    </nav>
  );
}
