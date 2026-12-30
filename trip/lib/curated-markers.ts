// Fills the lookup tables in lib/itinerary-map.ts with the built-in trip's places. Only
// lib/with-curated-markers.ts loads this file; scripts/gen-sw.mjs fails the build otherwise.

import { MAP_MARKERS, type MapMarker } from '@/lib/map-data';
import { ALIAS_INDEX, AREA_INDEX, MARKER_BY_ID, normalizeArea } from '@/lib/itinerary-map';

// The city that CONTAINS a marker, read off its own `area` — but only when the area
// actually names a "District, City" pair. A single-segment area ("Nagarkot (~32 km)",
// "Hakone", "Bhaktapur") names the locality itself, not a container, so it yields null.
function containingCity(mk: MapMarker): string | null {
  if (!mk.area.includes(',')) return null;
  return mk.area.split(',').pop()!.trim().toLowerCase();
}

// An alias matches on WORD BOUNDARIES, never as a bare substring. `hay.includes(k)` let a short
// alias match INSIDE another word: "Asan Bazaar" strips to `asan`, which clears the
// discriminating-alias guard below (4 chars, and not its own city "kathmandu") and is a substring
// of "Basantapur" — the `location` on Kathmandu Durbar Square, a different site ~450 m away. It
// produced no wrong pin only because np-durbar-ktm precedes np-asan in MAP_MARKERS and the first
// hit wins, i.e. it was masked by array order: reordering the markers, or an item whose text says
// only "Basantapur", flips it silently. `tusa` (Restaurant TUSA) inside "Tusal, Boudha" is the
// same shape. Measured over the seed items + curated cards + marker names — the basis is
// 164 seed items + 142 registry cards + one row per marker, 462 haystacks: NOT ONE resolved pin
// changes — the only alias/haystack pairs that stop matching are those two, which array order
// was already hiding.
//
// The boundary wraps the WHOLE alias — aliases are multi-word ("kathmandu durbar", "asan bazaar")
// — and is applied per side only when that side's own edge character is a word character. Two
// aliases end in punctuation, "le sherpa & farmers'" and "kinkaku-ji (golden pavilion)", and a
// trailing `\b` after `'` or `)` demands a FOLLOWING word character, so those would never match at
// end of string. After a letter `\b` is the behaviour we want next to an apostrophe: `asan` still
// matches "Asan's". Metacharacters are escaped — marker names carry `(`, `)`, `&`, `.` and `'`.
function aliasPattern(alias: string): RegExp {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lead = /^\w/.test(alias) ? '\\b' : '';
  const tail = /\w$/.test(alias) ? '\\b' : '';
  return new RegExp(`${lead}${escaped}${tail}`, 'i');
}

// Precompute lowercased key fragments per marker, each compiled ONCE into its matcher: the
// per-item loop in `matchMarker` runs for every itinerary item on every render.
export const NAME_INDEX = MAP_MARKERS.map((mk) => {
  // A short, distinctive key: the primary proper-noun of the place name.
  const keys = [mk.name.toLowerCase()];
  // Add a few well-known short aliases so sample titles like "Sunset at
  // Boudhanath Stupa" or "Dawn at Fushimi Inari" resolve.
  const primary = mk.name
    .toLowerCase()
    .replace(/\(.*?\)/g, '') // drop parentheticals
    .replace(/\b(temple|stupa|square|taisha|shrine|market|crossing|grove|park|viewpoint|bazaar|castle|monastery|hotel|restaurant)\b/g, '')
    .trim();
  // the alias must still be DISCRIMINATING, not merely short. Stripping the
  // place-type word off "Osaka Castle" left "osaka" — the name of the city the marker
  // sits in — so every item that merely mentioned Osaka (a flight, a hotel checkout,
  // Universal Studios) was plotted at the castle: 19 wrong pins on the curated seed,
  // and a wrong pin looks exactly like a right pin. An alias that equals the marker's
  // own containing city cannot identify the marker, so it is dropped. Locality-level
  // aliases ("thamel", "shibuya", "fushimi inari") are unaffected — they name the
  // place, not its container. RE-MEASURED on the 164-item seed against the 156 markers and the
  // matcher below: `osaka` is the only alias the guard still drops, and re-admitting it puts 21
  // Japan-leg items on jp-osaka-castle while losing 0 correct ones. It was 19 at 27 markers —
  // the guard carries more weight now, not less.
  if (primary && primary.length >= 4 && primary !== containingCity(mk)) keys.push(primary);
  const aliases = keys.filter(Boolean);
  return { marker: mk, keys: aliases, patterns: aliases.map(aliasPattern) };
});

for (const mk of MAP_MARKERS) {
  MARKER_BY_ID.set(mk.id, mk);
  // Built from the `area` strings the markers already carry. First marker wins where two share
  // an area (Thamel, Shinjuku).
  const area = normalizeArea(mk.area);
  if (area && !AREA_INDEX.has(area)) AREA_INDEX.set(area, mk);
}

// Every alias of every marker in ONE flat list, LONGEST ALIAS FIRST — the order `matchMarker`
// scans, so the first hit is the MOST SPECIFIC hit rather than the earliest row in MAP_MARKERS.
//
// It used to be first-hit-in-array-order, and that is the same defect class the word-boundary
// fix above describes: position, not specificity, decided the winner. Concretely — np-thamel
// ('Thamel Bazaar', `area: 'Thamel, Kathmandu'`, alias `thamel`) sits at MAP_MARKERS index 4,
// and `containingCity` returns null for a SINGLE-SEGMENT area, so the discriminating-alias
// guard could never drop `thamel`: it names the locality, not a container. Every venue IN
// Thamel carries "Thamel" in its `location`, so "Breakfast at Pumpernickel Bakery / Thamel"
// (np-pumpernickel, index 42), "Chikusa Cafe, Jyatha / Jyatha, Thamel" (index 41) and "Museum
// of Nepali Art / Thamel, Kathmandu" (index 28) all resolved to Thamel Bazaar — three
// researched venues plotted at the district they sit in, and a wrong pin looks exactly like a
// right pin. `pumpernickel bakery` (19 chars) now beats `thamel` (6). Specificity, not position.
//
// Sorted ONCE at module scope, not per item: the per-item loop is the same single pass it
// always was. `sort` is stable in V8, so aliases of equal length keep MAP_MARKERS order and
// the result stays deterministic.
ALIAS_INDEX.push(
  ...NAME_INDEX.flatMap(({ marker, keys, patterns }) =>
    patterns.map((re, i) => ({ marker, alias: keys[i], re })),
  ).sort((a, b) => b.alias.length - a.alias.length),
);
