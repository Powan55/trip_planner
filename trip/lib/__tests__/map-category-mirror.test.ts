import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import colors from 'tailwindcss/colors';
import { CATEGORY_COLOR } from '@/lib/map-style';
import tailwindConfig from '@/tailwind.config';

/**
 * The map category palette is a HAND-SYNCED MIRROR with no compiler tie:
 *
 *   lib/map-style.ts      CATEGORY_COLOR   raw hex  -> the maplibre GL circle/symbol paint layers
 *   components/trip-map.tsx CATEGORY_STYLES Tailwind -> the DOM pin + filter chip + legend badge
 *
 * Change one side only and the map's markers disagree with its own chips — and until this
 * file existed, nothing in the suite noticed.
 *
 * This asserts the mirror in the direction that actually catches drift: the Tailwind FAMILY is
 * read out of the component source, its real hex is resolved from the Tailwind palette/config
 * (never hardcoded here), and that hex must equal the GL layer's. So it fails if either side
 * moves, AND if a family is paired with a hex that was hand-typed slightly wrong.
 */

const tripMapSrc = readFileSync(
  resolve(__dirname, '../../components/trip-map.tsx'),
  'utf8',
);

const globalsCss = readFileSync(resolve(__dirname, '../../app/globals.css'), 'utf8');

/** The first (dark) declaration of an HSL token, never the prose in the comments. */
function hslFromCss(token: string): string {
  const m = globalsCss.match(new RegExp(`${token}:\\s*([\\d.]+ [\\d.]+% [\\d.]+%)\\s*;`));
  if (!m) throw new Error(`no HSL triplet declared for ${token} in app/globals.css`);
  return m[1];
}

/** `'Day Trip': { icon: Bus, pin: 'bg-green-500 text-surface', ... }` -> ['Day Trip', 'green'] */
function pinFamiliesFromSource(): Map<string, string> {
  const out = new Map<string, string>();
  const re = /'?([A-Za-z ]+)'?:\s*\{\s*icon:[^}]*?pin:\s*'bg-([a-z]+)-500/g;
  for (const m of tripMapSrc.matchAll(re)) out.set(m[1].trim(), m[2]);
  return out;
}

/** Resolve `green` -> '#22c55e' from the real palette: brand scales first, then Tailwind's. */
function hexForFamily(family: string): string {
  const brand = (tailwindConfig.theme?.extend?.colors ?? {}) as Record<
    string,
    Record<string, string> | string
  >;
  const brandScale = brand[family];
  if (brandScale && typeof brandScale === 'object' && brandScale['500']) return brandScale['500'];
  const stock = (colors as unknown as Record<string, Record<string, string>>)[family];
  if (stock?.['500']) return stock['500'];
  throw new Error(`no 500 step found for Tailwind family "${family}"`);
}

describe('map category palette — GL hex vs DOM Tailwind class', () => {
  const families = pinFamiliesFromSource();
  const categories = Object.keys(CATEGORY_COLOR);

  // Fails CLOSED: if CATEGORY_STYLES is ever reformatted past the regex, this trips rather
  // than letting the suite pass having silently asserted nothing.
  it('parses a pin class for every category in CATEGORY_COLOR', () => {
    expect(categories).toHaveLength(7);
    expect([...families.keys()].sort()).toEqual([...categories].sort());
  });

  it.each(Object.keys(CATEGORY_COLOR))(
    '%s: the GL hex equals the 500 step of the DOM pin family',
    (category) => {
      const family = families.get(category);
      expect(family, `no pin class parsed for ${category}`).toBeTruthy();
      expect(CATEGORY_COLOR[category as keyof typeof CATEGORY_COLOR].toLowerCase()).toBe(
        hexForFamily(family!).toLowerCase(),
      );
    },
  );

  // One control colour under three names. If this fails, somebody moved a subset of them and
  // the controls now paint two colours.
  it('--primary, --accent and --accent-scroll are one value, and --ring is not', () => {
    const values = ['--primary', '--accent', '--accent-scroll'].map(hslFromCss);
    expect(new Set(values).size, `control colour disagrees: ${values.join(' | ')}`).toBe(1);
    expect(hslFromCss('--ring')).not.toBe(values[0]);
  });
});
