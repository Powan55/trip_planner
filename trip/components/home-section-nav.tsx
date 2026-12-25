'use client';

import { useEffect, useState } from 'react';
import { TRIP_DATES_PENDING } from '@/core/dates';
import { isDefaultTrip } from '@/core/trips';

/**
 * Home in-page sticky section nav — a slim `position:sticky` strip jumping to Home's
 * sections via their existing, unchanged ids (`hero`/`dashboard`/`inspiration` —
 * legacy v1 ids; the `timeline` anchor left with move to /plan). Real
 * `<a href="#id">` anchors: keyboard-focusable and
 * Enter-activated for free, and the smooth-scroll + reduced-motion behavior is ALREADY global
 * (`app/globals.css`: `html{scroll-behavior:smooth}`, neutralized to `auto` under
 * `prefers-reduced-motion`), so this component ships NO scroll JS of its own.
 * The visible focus ring is also free — the global `:focus-visible` fallback rule in
 * `globals.css` already rings every focusable element that doesn't set its own, so no
 * per-link focus-ring classes are needed here.
 *
 * `aria-current="true"` tracks whichever section occupies the reading band via a small native
 * `IntersectionObserver`. The below-the-fold sections mount
 * lazily, so their elements can appear a beat after this component
 * mounts; a short bounded poll attaches the observer to each target once it exists in the DOM.
 *
 * `position:sticky` (not `fixed`) reserves its own space in normal flow, so it can never
 * overlap page content on any breakpoint; `.home-nav`'s `top: var(--nav-h)` matches the fixed navbar so this
 * strip docks directly under it once it scrolls into sticky range. `z-20` — below the navbar
 * (`z-50`) AND below its mobile-menu scrim (`z-30`), so an open hamburger menu still overlays it.
 *
 * Kept a deliberately small, plain (non-`dynamic`) component: it must be present immediately
 * (its observer needs to attach as each section mounts) and Home's First Load JS budget is
 * tight — so its chrome lives in plain CSS classes (`.home-nav*`, `globals.css`)
 * rather than inline Tailwind utility strings repeated in the page's own JS chunk.
 */

// the 32-day timeline moved off Home to /plan/, so its in-page anchor is gone.
// DOM ORDER, always — the observer sets `aria-current` from whichever target occupies the
// reading band, so a link out of page order would report the wrong section. `journey` and
// `chapters` are issue #92's two new bands. `chapters` and `inspiration` only exist on the
// built-in trip, so a custom trip leaves both links out. The journey bar is empty until the trip
// has dates, so its link waits for them too.
const SECTIONS = [
  { id: 'hero', label: 'Overview' },
  { id: 'journey', label: 'Journey' },
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'chapters', label: 'Chapters' },
  { id: 'inspiration', label: 'Inspiration' },
]
  .filter(({ id }) => isDefaultTrip() || (id !== 'chapters' && id !== 'inspiration'))
  .filter(({ id }) => id !== 'journey' || !TRIP_DATES_PENDING);

const POLL_MS = 250;
const POLL_MAX_TRIES = 20; // ~5s ceiling; LazyVisible's idle fallback mounts within ~200ms anyway

export default function HomeSectionNav() {
  const [activeId, setActiveId] = useState<string>(SECTIONS[0].id);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;

    const seen = new Set<string>();
    const io = new IntersectionObserver(
      // A band near the top of the viewport: "active" = whichever section occupies the
      // reading area just under the sticky strip, not merely "any pixel on screen".
      (entries) => entries.forEach((e) => e.isIntersecting && setActiveId(e.target.id)),
      { rootMargin: '-15% 0px -70% 0px' },
    );

    const attach = () => {
      for (const { id } of SECTIONS) {
        if (seen.has(id)) continue;
        const el = document.getElementById(id);
        if (el) {
          io.observe(el);
          seen.add(id);
        }
      }
    };
    attach();

    let tries = 0;
    const timer =
      seen.size < SECTIONS.length
        ? setInterval(() => {
            attach();
            if (++tries >= POLL_MAX_TRIES || seen.size === SECTIONS.length) clearInterval(timer);
          }, POLL_MS)
        : undefined;

    return () => {
      io.disconnect();
      if (timer) clearInterval(timer);
    };
  }, []);

  return (
    // `.home-nav` STAYS on the outer element and is not merely legacy: it carries the
    // sticky offset, and it is the selector the print block in globals.css hides this
    // strip by. `.head` supplies the running-head grammar on the inner rail.
    <nav aria-label="Home sections" data-testid="home-section-nav" className="home-nav">
      {/* Full-bleed, not centred in a 1200px measure: `.head` paints a solid ground, so an
          inset rail would leave the outer strip's own fill showing either side of it. */}
      <div className="head">
        {SECTIONS.map(({ id, label }, i) => (
          <a
            key={id}
            href={`#${id}`}
            data-testid={`home-section-nav-${id}`}
            aria-current={activeId === id ? 'true' : undefined}
            className={`f flex min-h-tap flex-col justify-center${
              activeId === id ? ' f--live' : ''
            }`}
          >
            <span className="k">{String(i + 1).padStart(2, '0')}</span>
            <span className="v">{label}</span>
          </a>
        ))}
      </div>
    </nav>
  );
}
