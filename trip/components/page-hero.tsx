'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import OptimizedImage from '@/components/optimized-image';
import { isDefaultTrip } from '@/core/trips';
import { cn } from '@/lib/utils';

/**
 * PageHero — the per-page masthead.
 *
 * TWO SHAPES, ONE COMPONENT, and the shape follows the route's tier:
 *
 * - **Tier 2 (`/guides`, `/nepal`, `/japan`, `/flights`)** — a
 *   full-bleed photographic band: duotone-graded photography, a two-ramp scrim, an
 *   editorial title and ONE accent colour that says which route you are on. This is
 *   the whole of a Tier-2 route's loudness allowance; below the band those routes are
 *   Tier 3 again, which is why the band carries `data-tier="2-header"` — the loud
 *   tokens are legal inside that subtree and nowhere else on the page.
 * - **Tier 3 (`/plan`)** — the printed panel: a 2px rule on surface-1, a brand
 *   wash, no photography at all. Tier 3 forbids imagery, so its variant
 *   declares no photo and takes the original render path.
 *
 * THE ACCENT PER ROUTE, and every one of them is a token from `globals.css` — no
 * component in this file names a colour of its own:
 *
 *   /guides   --coral    | /nepal   --np-b (with the trip's colour on the h1)
 *   /flights  --mint     | /japan   --jp-a (with the trip's colour on the h1)
 *
 * PHOTOGRAPHY. Every image is already bundled and already attributed in
 * `public/images/CREDITS.md`; nothing new was fetched and nothing is hotlinked. Each
 * one was OPENED before it was chosen, and what it actually shows is recorded beside
 * it below — three other filenames in this repo point at one photograph whose
 * obvious-sounding name does not describe it, so the file name is not evidence.
 *
 * ALT TEXT. The band is decorative: `alt=""` plus `aria-hidden` on the wrapper, which
 * is the ruled treatment for a graded, scrimmed backdrop. The <h1> beside it carries
 * the meaning, and a screen reader that announced "Boudhanath stupa" on a page titled
 * "Nepal" would be adding noise, not information. Content photography elsewhere in the
 * app (guide cards, the Home gallery, journal entries) keeps its real descriptions.
 *
 * CONTRAST. Measured, not asserted, in `scripts/contrast-tokens.mjs`, which models both
 * scrim ramps and the duotone highlight cap: worst case behind ANY text pixel in the
 * band is 12.96:1 for the title over Nepal / 13.31:1 over Japan, 7.90 / 8.11 for the
 * subtitle, and 5.21-8.15 for the six accent eyebrows. Edit that harness with this file.
 *
 * MOTION. Tier 2 forbids ambient motion including in the header, so the band has no
 * Ken Burns, no parallax and no zoom — there is nothing here for reduced motion to
 * switch off. The one animation is `.animate-reveal-up` on the text block: a one-shot
 * entrance whose resting state is opacity 1, collapsed to ~0ms by the reduced-motion
 * block in globals.css, so it can never hold content invisible.
 *
 * ACCESSIBILITY. `as` controls the heading level so the hierarchy stays correct per
 * page (pages that already own an <h1> pass `as="h2"`); the band is a <header>
 * landmark; the photographic layers are one `aria-hidden` subtree containing no
 * focusable node, so nothing is hidden from a keyboard user by hiding it from AT.
 */

type HeroVariant = 'guides' | 'nepal' | 'japan' | 'flights' | 'plan';

interface PageHeroProps {
  variant: HeroVariant;
  title: string;
  eyebrow?: string;
  subtitle?: ReactNode;
  /** Heading level for the title. Default 'h1'. Use 'h2' on pages that already own an <h1>. */
  as?: 'h1' | 'h2';
  /** Optional extra classes on the outer <header> (e.g. spacing overrides at mount). */
  className?: string;
  /**
   * Extra classes on the TIER-3 PANEL — the bordered box, not the outer <header>, because
   * the panel is what carries the width and `px-gutter` on the header would nest inside a
   * caller's clamp. Merged with `cn`, so a caller's `max-w-*` replaces the 1200px default;
   * pass the width of the body below so the two edges line up. Ignored by the Tier-2
   * photographic band, which is full-bleed and has no panel.
   */
  panelClassName?: string;
}

interface HeroPhoto {
  /** Manifest key in `lib/image-manifest.json`. All six carry a 1024w derivative. */
  src: string;
  /** Which duotone the grade uses. Follows the PHOTO's country, not the route's. */
  country: 'np' | 'jp';
  /**
   * `object-position` for the band crop. Real photographs of real places do not put
   * their subject in the same place twice, and a full-bleed band is a much wider crop
   * than the source ratio — this is the knob that keeps the subject in frame.
   */
  focus: string;
}

interface HeroVariantConfig {
  /** A token from globals.css. Never a literal colour. */
  accent: string;
  /** Title treatment: the country gradient, or the solid display colour. */
  titleClass: string;
  /** Present ⇒ Tier-2 photographic band. Absent ⇒ the Tier-3 glass panel. */
  photo?: HeroPhoto;
  /** Tier-3 only: the brand tint layered over the glass fill. */
  wash?: string;
}

const VARIANTS: Record<HeroVariant, HeroVariantConfig> = {
  // Sensō-ji, Asakusa: the main hall's sweeping tiled roof and red timber frontage,
  // the great lantern in the entrance bay, incense smoke, a crowd walking up to it
  // under a clear sky. Landscape. The chooser page fronts both countries and no single
  // bundled photograph shows both, so it takes the one that most reads as "somewhere
  // you would want a guide".
  guides: {
    accent: 'var(--coral)',
    titleClass: 'text-[color:var(--text-hi)]',
    photo: { src: '/images/japan/ja1.jpg', country: 'jp', focus: 'center 44%' },
  },
  // Boudhanath, Kathmandu: the whitewashed dome and gilded spire, the Buddha's painted
  // eyes on the harmika, prayer-flag lines running out to the corners, blue sky.
  nepal: {
    accent: 'var(--np-b)',
    titleClass: 'text-gradient-himalaya',
    photo: { src: '/images/featured/boudhanath.jpg', country: 'np', focus: 'center 38%' },
  },
  // Mount Fuji from Ōwakudani, Hakone — which is on the itinerary: the snow-capped
  // cone filling a cloudless sky above a dark forested ridge. Already a 2:1 crop, so
  // it loses almost nothing to the band.
  japan: {
    accent: 'var(--jp-a)',
    titleClass: 'text-gradient-sakura',
    photo: { src: '/images/featured/mount-fuji.jpg', country: 'jp', focus: 'center 52%' },
  },
  // The Great Himalayan Range from Dhulikhel: snow peaks along the horizon under a
  // huge clear sky, the valley hazing out below them. The crop is pushed down the
  // frame because the peaks sit low in the source; the foreground clutter it picks up
  // lands in the darkest part of the scrim.
  flights: {
    accent: 'var(--mint)',
    titleClass: 'text-[color:var(--text-hi)]',
    photo: { src: '/images/nepal/na19.jpg', country: 'np', focus: 'center 74%' },
  },
  // TIER 3 — /plan. No photography, by rule.
  plan: {
    accent: 'hsl(var(--accent-scroll))',
    titleClass: 'text-[color:var(--text-hi)]',
    wash: 'var(--hero-wash)',
  },
};

export default function PageHero({
  variant,
  title,
  eyebrow,
  subtitle,
  as = 'h1',
  className = '',
  panelClassName,
}: PageHeroProps) {
  const { accent, titleClass, photo, wash } = VARIANTS[variant];
  const Heading = as;
  // Set after mount so the first render matches the static page.
  const [custom, setCustom] = useState(false);
  useEffect(() => setCustom(!isDefaultTrip()), []);

  const copy = (
    <>
      {eyebrow && (
        <p className="pr mb-3" style={{ color: accent }}>
          {eyebrow}
        </p>
      )}
      <Heading className={`text-display-lg ${titleClass}`}>{title}</Heading>
      {subtitle && (
        // --t-lead: the ONE paragraph on a surface. Never `text-base`, which is off this
        // scale and does not move under the outdoor root bump.
        <p className={`mt-3 max-w-2xl text-t-lead ${photo ? 'text-ink-mid' : 'text-[color:var(--text-mid)]'}`}>
          {subtitle}
        </p>
      )}
    </>
  );

  // ---- Tier 3: the printed panel ----
  // The glass is gone (there are no card shadows and no glass in this direction) and so
  // is the entrance: content is present when you arrive. The two carve-outs on that rule
  // are /recap's scroll storytelling and the front-door hero, and neither is this.
  if (!photo) {
    return (
      <header className={`px-gutter pb-[26px] pt-[14px] md:pb-[36px] md:pt-[28px] ${className}`}>
        <div
          className={cn(
            'relative overflow-hidden mx-auto max-w-[1200px] border-2 border-[hsl(var(--border))] bg-[rgb(var(--surface-low))] rounded-r1 px-6 py-8 sm:px-10 sm:py-12',
            panelClassName,
          )}
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{ background: wash }}
          />
          <div className="relative">{copy}</div>
        </div>
      </header>
    );
  }

  // ---- Tier 2: the photographic band ----
  // The body's 92px top padding is what holds every text pixel below the local scrim
  // floor's 68px stop.
  //
  // No `fallback` is passed to OptimizedImage deliberately: if the raster ever fails,
  // the duotone layers collapse onto the page field and the band degrades to a flat
  // dark masthead — darker than the graded worst case the harness measures, because
  // the thing that made that case worst was the highlight cap the photo supplied. A
  // fallback graphic would be a second design to maintain for a case that already
  // lands somewhere more legible than the one that is measured.
  return (
    <header
      data-tier="2-header"
      data-country={custom ? undefined : photo.country}
      className={`photo-header ${className}`}
      style={{ ['--photo-focus']: photo.focus } as CSSProperties}
    >
      <div className="photo-header__media" aria-hidden="true">
        {/* The photos are of Nepal and Japan. A trip you made keeps the band without one. */}
        {!custom && (
          <>
            <OptimizedImage src={photo.src} alt="" fill sizes="100vw" priority />
            <span className="photo-header__duo-lo" />
            <span className="photo-header__duo-hi" />
          </>
        )}
        <span className="photo-header__scrim" />
      </div>

      <div className="photo-header__body">
        <div className="mx-auto w-full max-w-[1200px] px-gutter">{copy}</div>
      </div>
    </header>
  );
}
