// Contrast harness for the colour tokens. Exits 1 on any failure.
//   npm run contrast-check     (or: node scripts/contrast-tokens.mjs)
//
// Computes WCAG contrast for every token pairing the app uses, so a token edit that breaks
// one fails CI with the pair named.
//
// The hexes are a pinned mirror of app/globals.css and tailwind.config.ts: keep them in step,
// in the same commit. Ratios come from the mirror on purpose, so a value change is a two-file
// decision. The tail checks the mirror still matches what those files declare.
//
// Over photography the worst-case pixel is knowable: the duotone grade's darken layer caps
// every channel at --duo-*-high, so the brightest pixel is over(--scrim-ink, --duo-*-high, a).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
const lin = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const L = h => { const [r, g, b] = hex(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [L(a), L(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const ch = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const over = (fg, bg, a) => '#' + ch(fg).map((v, i) =>
  Math.round(v * a + ch(bg)[i] * (1 - a)).toString(16).padStart(2, '0')).join('');
// A white speck of film grain (overlay at .06) doubles the channel. No grain ships any more; it
// stays on the photo pairs that were always measured through it, as headroom.
const grain = c => '#' + ch(c).map(v => {
  const b = v / 255, o = b <= 0.5 ? Math.min(1, 2 * b) : 1;
  return Math.round(255 * (b * 0.94 + o * 0.06)).toString(16).padStart(2, '0');
}).join('');
// One decimal: whole numbers don't round-trip, and globals.css declares these colours in both
// HSL and RGB.
const hsl = h => {
  const [r, g, b] = hex(h); const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let H = 0; if (d) H = mx === r ? ((g - b) / d + (g < b ? 6 : 0)) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const Li = (mx + mn) / 2, S = d ? d / (1 - Math.abs(2 * Li - 1)) : 0;
  return `${+(H * 60).toFixed(1)} ${+(S * 100).toFixed(1)}% ${+(Li * 100).toFixed(1)}%`;
};

// The names a trip can have, read from the app so a new one cannot ship without tokens.
const NAMES = readFileSync(resolve(APP_ROOT, 'core/trips/colour.ts'), 'utf8')
  .match(/TRIP_COLOURS = \[([^\]]*)\]/)?.[1].match(/[\w-]+/g) ?? [];

// One palette per theme. themePairs, tmPairs and the token mirror below run over every entry.
const THEMES = {
  dark: {
    scope: ':root',
    tmScope: "html[data-tm-legibility='high']",
    lineTint: 0.14,
    c: {
      page: '#0E1B20', panel: '#16282F', overlay: '#22353D',
      ink: '#EAF2F4', mid: '#A3B7BE',
      border: '#2B4049', borderUI: '#7C949D', focus: '#7FB0FF',
      onAccent: '#0E1B20', tint: '#EAF2F4',
      destructive: '#F4717A', onDestructive: '#0E1B20',
      vermilion: '#FF8A6B', blue: '#7FB0FF', green: '#5CCB8C', ochre: '#E3B341',
      magenta: '#F58CC6', teal: '#4CC7D3', violet: '#B7A2FF',
      // Drawn only on their own line colour.
      'land-vermilion': '#8E2411', 'land-blue': '#173F8F', 'land-green': '#0F5A38',
      'land-ochre': '#7A4A06', 'land-magenta': '#86195B', 'land-teal': '#0B5560', 'land-violet': '#42289B',
      'sun-vermilion': '#FFE48F', 'sun-blue': '#FFE08A', 'sun-green': '#FFF0A8',
      'sun-ochre': '#FFF3C4', 'sun-magenta': '#FFE48F', 'sun-teal': '#FFF0A8', 'sun-violet': '#FFE48F',
      onTrip: '#10242B',
      // lib/map-style.ts, under the names MAP_MIRROR gives them. No token holds the world map's land yet.
      mapLand: '#1A2D35', mapWater: '#0A1418', mapPark: '#1A332F', mapBuilding: '#2A3F48', mapLabel: '#A3B7BE',
      worldLand: '#2B4049',
      // Travel Mode high legibility: darker surfaces, brighter text.
      tmSurface: '#050B0D', tmLow: '#0A1418', tmRaised: '#0E1B20', tmOverlay: '#16282F',
      tmHi: '#FFFFFF', tmMid: '#E3ECEF', tmBorder: '#7C949D',
    },
  },
  light: {
    scope: 'html.light',
    tmScope: "html.light[data-tm-legibility='high']",
    lineTint: 0.10,
    c: {
      page: '#EEF2F3', panel: '#FFFFFF', overlay: '#DDE4E7',
      ink: '#10242B', mid: '#47606A',
      border: '#CBD6DA', borderUI: '#6B828B', focus: '#1B5FCC',
      onAccent: '#FFFFFF', tint: '#10242B',
      destructive: '#B42335', onDestructive: '#FFFFFF',
      vermilion: '#C4351A', blue: '#1B5FCC', green: '#1A7543', ochre: '#8A6100',
      magenta: '#B3257E', teal: '#0B7480', violet: '#6C4BC4',
      'land-vermilion': '#FFB53D', 'land-blue': '#FFA48C', 'land-green': '#A9DD8A',
      'land-ochre': '#F2BC3D', 'land-magenta': '#FF9FC6', 'land-teal': '#7FDCCB', 'land-violet': '#C3B0FF',
      'sun-vermilion': '#FFE48F', 'sun-blue': '#FFC928', 'sun-green': '#FFC928',
      'sun-ochre': '#FFE9B0', 'sun-magenta': '#FFC928', 'sun-teal': '#FFB08A', 'sun-violet': '#FFC928',
      onTrip: '#FFFFFF',
      mapLand: '#F8FAFA', mapWater: '#CFDEE4', mapPark: '#E4ECE4', mapBuilding: '#D3DBDD', mapLabel: '#47606A',
      worldLand: '#BCC9CE',
      tmSurface: '#FFFFFF', tmLow: '#FFFFFF', tmRaised: '#FFFFFF', tmOverlay: '#EEF2F3',
      tmHi: '#000000', tmMid: '#1A2F37', tmBorder: '#10242B',
    },
  },
};

const pinned = (c, n) => c[n] && c[`land-${n}`] && c[`sun-${n}`];
const hasPins = n => Object.values(THEMES).every(({ c }) => pinned(c, n));
// A name without pins is reported below; leaving it out here keeps the rest of the run readable.
const LINES = NAMES.filter(hasPins);
// components/trip-map.tsx draws the route at this opacity.
const ROUTE_OPACITY = 0.85;

// Colours that belong to no theme: photo grading, the parchment page, and fixed content colours.
const F = {
  gold400: '#FFC43D', gold500: '#d4a843', sakura300: '#FFB1D8', sakura400: '#FF8FC7', sakura500: '#e88fa2',
  himalaya400: '#FF8A3D', himalaya500: '#e67635',
  // paperLo binds first if --paper changes; re-measure it then.
  paper: '#DCCDAE', onPaper: '#2A2036', paperMid: '#3E334D', paperLo: '#524563',
  inkNepal: '#8E0E30', inkJapan: '#223C7C', inkGreen: '#0C5849',
  duoNpHigh: '#F5D4AC', duoJpHigh: '#EFC6D6',
  // The grade also floors every channel, so edges are checked at both ends.
  duoNpShadow: '#2E1408',
  scrimInk: '#0A0714',
};

// [label, fg, bg, target]  4.5 = body · 3 = large (>=24px, or >=18.66px bold) / UI edge
function themePairs({ c, lineTint }) {
  const mapGrounds = [['land', c.mapLand], ['water', c.mapWater], ['park', c.mapPark], ['building', c.mapBuilding]];
  const hover = over(c.tint, c.panel, 0.05);
  const pressed = over(c.tint, c.panel, 0.09);
  const selected = over(c.tint, c.panel, 0.10);
  const grounds = [['page', c.page], ['panel', c.panel], ['overlay', c.overlay],
                   ['hover wash 5%', hover], ['pressed wash 9%', pressed], ['selected wash 10%', selected]];
  return [
    ['-- TEXT ON SOLID FILLS --'],
    ...grounds.map(([n, g]) => [`text-hi on ${n}`, c.ink, g, 4.5]),
    ...grounds.map(([n, g]) => [`text-mid and -lo on ${n}`, c.mid, g, 4.5]),

    // An entrance starts at FADE_FLOOR (0.95) and axe can sample that frame.
    ['-- THE DARKEST FRAME OF AN ENTRANCE (opacity .95 over the page) --'],
    ['text-hi on page, fading', over(c.ink, c.page, 0.95), c.page, 4.5],
    ['text-mid on page, fading', over(c.mid, c.page, 0.95), c.page, 4.5],
    ['text-hi on panel, fading', over(c.ink, c.page, 0.95), over(c.panel, c.page, 0.95), 4.5],
    ['text-mid on panel, fading', over(c.mid, c.page, 0.95), over(c.panel, c.page, 0.95), 4.5],

    ['-- CONTROLS --'],
    ['page colour on ink (button)', c.page, c.ink, 4.5],
    ['page colour on text-mid (button hover)', c.page, c.mid, 4.5],
    ['outline button label on its hover fill (overlay)', c.ink, c.overlay, 4.5],
    ['outline button edge vs its hover fill, 1.4.11', c.ink, c.overlay, 3],
    ['text-lo on overlay (disabled button)', c.mid, c.overlay, 4.5],
    ['control edge vs page, 1.4.11', c.borderUI, c.page, 3],
    ['control edge vs panel, 1.4.11', c.borderUI, c.panel, 3],
    ['control edge vs overlay, 1.4.11', c.borderUI, c.overlay, 3],
    ['focus ring vs page, 1.4.11', c.focus, c.page, 3],
    ['focus ring vs panel, 1.4.11', c.focus, c.panel, 3],
    ['focus ring vs overlay, 1.4.11', c.focus, c.overlay, 3],

    ['-- ERRORS AND THE DANGER BUTTON --'],
    ['error as text on page', c.destructive, c.page, 4.5],
    ['error as text on panel', c.destructive, c.panel, 4.5],
    ['error on its own 8% hover, page', c.destructive, over(c.destructive, c.page, 0.08), 4.5],
    ['error on its own 8% hover, panel', c.destructive, over(c.destructive, c.panel, 0.08), 4.5],
    ['text on the error fill', c.onDestructive, c.destructive, 4.5],

    // The six status accents (--marigold and friends) are aliases of these.
    ['-- THE TRIP COLOURS --'],
    ...LINES.flatMap(n => {
      const ownTint = over(c[n], c.panel, lineTint);
      return [
        [`${n} on page`, c[n], c.page, 4.5],
        [`${n} on panel`, c[n], c.panel, 4.5],
        [`${n} on hover wash 5%`, c[n], hover, 4.5],
        [`${n} on its own ${Math.round(lineTint * 100)}% tint, panel`, c[n], ownTint, 4.5],
        [`text-mid on ${n} ${Math.round(lineTint * 100)}% tint, panel`, c.mid, ownTint, 4.5],
        [`${n} on overlay, 1.4.11`, c[n], c.overlay, 3],
        [`${n} on world map land`, c[n], c.worldLand, 3],
        [`on-accent on ${n}`, c.onAccent, c[n], 4.5],
        [`on-trip lettering on ${n}`, c.onTrip, c[n], 4.5],
        [`${n}: its land shape on it`, c[`land-${n}`], c[n], 3],
      ];
    }),

    ['-- THE ROUTE ON THE MAP --'],
    ...LINES.flatMap(n => mapGrounds.map(([g, ground]) =>
      [`${n} route on map ${g}`, over(c[n], ground, ROUTE_OPACITY), ground, 3])),
    ...mapGrounds.map(([g, ground]) => [`map label on ${g}`, c.mapLabel, ground, 4.5]),
  ];
}

// These run in dark only: photographs, the parchment page and the fixed content colours do not
// follow the theme.
const D = THEMES.dark.c;

// Every translucent stop of each scrim, in source order. The ratios use these numbers, and the
// mirror pass at the end checks them against the rule itself in globals.css.
const SCRIMS = {
  '.hero-scrim': { ink: '--surface', stops: [0.9, 0.84, 0.84, 0.92] },
  // The first three stops are the flat scrim under the navbar, the rest the band ramp.
  '.photo-header__scrim': { ink: '--scrim-ink-rgb', stops: [0.62, 0.62, 0, 0.52, 0.56, 0.86, 0.94] },
  '.photo-header__body': { ink: '--scrim-ink-rgb', stops: [0, 0.62, 0.78] },
  '.door-wall-scrim': { ink: '--scrim-ink-rgb', stops: [0.76] },
  '.plate .ramp': { ink: '--scrim-ink-rgb', stops: [0, 0, 0.72, 0.88, 0.97] },
  '.plate .chip': { ink: '--surface', stops: [0.86] },
};
const stopsOf = selector => SCRIMS[selector].stops;

// Hero text over the photo, at the scrim's floor. Sized against pure white, because the
// custom-trip gradient and the SVG fallback have no darken cap.
const heroFloor = over(D.page, '#FFFFFF', Math.min(...stopsOf('.hero-scrim')));
const heroTop = over(D.page, '#FFFFFF', stopsOf('.hero-scrim')[0]);
// Must-See stamp on an ungraded guide photo, so worst case is pure white.
const stampScrim = over(F.scrimInk, '#FFFFFF', 0.9);

// .photo-header: two stacked ramps (keep in step with globals.css):
//   band scrim  .52 at 0%  ->  .56 at 30%  ->  .86 at 72%  ->  .94 at 90%  -> the page
//   text floor  0 at 0px   ->  .62 at 68px ->  .78 at 100%  (body padding-top 92px, so all
//                                              text sits at floor >= .62)
// hdrMin is the worst case (.52 under .62). Changing the 92px padding or the 68px stop
// invalidates it.
const hdr = (cap, scrimA, floorA) => over(F.scrimInk, grain(over(F.scrimInk, cap, scrimA)), floorA);
const [, , , bandTop, , bandRest] = stopsOf('.photo-header__scrim');
const [, textFloor, textRest] = stopsOf('.photo-header__body');
const npHdrMin = hdr(F.duoNpHigh, bandTop, textFloor);
const jpHdrMin = hdr(F.duoJpHigh, bandTop, textFloor);
const npHdrRest = hdr(F.duoNpHigh, bandRest, textRest);
const jpHdrRest = hdr(F.duoJpHigh, bandRest, textRest);

// .plate: ramp stops are offsets from --plate-split, so the caption row line always lands at
// 0.72 + (4/12) * 0.16 = 0.773 whatever the split. plate-ramp-frame.test.ts checks the CSS
// keeps tracking it. No duotone cap on plates, so the worst pixel is white.
const [, , rampLo, rampHi] = stopsOf('.plate .ramp');
const plateRow = grain(over(F.scrimInk, '#FFFFFF', rampLo + (4 / 12) * (rampHi - rampLo)));
// .plate .chip gets its own ground, measured on bare white since the chip can sit above the ramp.
const plateChip = grain(over(D.page, '#FFFFFF', stopsOf('.plate .chip')[0]));

// The sign-in view: the auth card floats over the Nepal-graded cover under a flat scrim. The
// panel's edge is checked against both ends of the photo (D-332).
const [doorAlpha] = stopsOf('.door-wall-scrim');
const doorWall = grain(over(F.scrimInk, F.duoNpHigh, doorAlpha));
const doorWallLo = grain(over(F.scrimInk, F.duoNpShadow, doorAlpha));

// Passport sheet mid-entrance: the fade darkens the paper too, so both sides move.
const paperFading = over(F.paper, D.page, 0.95);
const inkGreenFading = over(F.inkGreen, D.page, 0.95);

const PEOPLE = readFileSync(resolve(APP_ROOT, 'lib/token-auth.ts'), 'utf8')
  .match(/ACCENT_PALETTE = \[([^\]]*)\]/)?.[1].match(/#[0-9A-Fa-f]{6}/g) ?? [];

const darkOnlyPairs = [
  ['-- TEXT OVER PHOTOGRAPHY (worst-case pixel, not average) --'],
  ['title (hi) on NP header', D.ink, npHdrMin, 4.5],
  ['title (hi) on JP header', D.ink, jpHdrMin, 4.5],
  ['subtitle (mid) on NP header', D.mid, npHdrMin, 4.5],
  ['subtitle (mid) on JP header', D.mid, jpHdrMin, 4.5],
  ['subtitle (mid) at the NP header rest position', D.mid, npHdrRest, 4.5],
  ['subtitle (mid) at the JP header rest position', D.mid, jpHdrRest, 4.5],
  ['navbar link (white/70) over NP header', over(D.ink, npHdrMin, 0.7), npHdrMin, 4.5],
  ['navbar link (white/70) over JP header', over(D.ink, jpHdrMin, 0.7), jpHdrMin, 4.5],
  // The country <h1>s take the trip's colour, the eyebrows on the other pages a fixed one.
  ...LINES.flatMap(n => [[`${n} on NP header`, D[n], npHdrMin, 4.5], [`${n} on JP header`, D[n], jpHdrMin, 4.5]]),

  ['-- THE PHOTOGRAPHIC PLATE (ramp alpha at the caption row top) --'],
  ['plate title (hi)', D.ink, plateRow, 4.5],
  ['plate blurb (mid)', D.mid, plateRow, 4.5],
  ['chapter 01 numeral (marigold), large', D.ochre, plateRow, 3],
  ['chapter 02 numeral (pink), large', D.magenta, plateRow, 3],
  ...LINES.map(n => [`${n} on the chip ground`, D[n], plateChip, 4.5]),

  ['-- THE FRONT DOOR --'],
  ['outline button edge (hi) on the cover, 1.4.11', D.ink, npHdrMin, 3],
  ['chapter 01 numeral (marigold) on NP, large', D.ochre, npHdrMin, 3],
  ['chapter 02 numeral (pink) on JP, large', D.magenta, jpHdrMin, 3],
  ['closing button label (hi) on on-accent', D.ink, D.onAccent, 4.5],
  ['closing button focus ring vs its offset gap', D.focus, D.page, 3],
  ['closing button offset gap vs the green block', D.page, D.green, 3],
  ['text-hi over the cover behind the panel', D.ink, doorWall, 4.5],
  ['text-mid over the cover behind the panel', D.mid, doorWall, 4.5],
  // 2 at the bright end is a project floor for a container edge, not WCAG; 3 isn't reachable
  // there without spending an accent on a border.
  ['auth panel edge on the cover, brightest', D.borderUI, doorWall, 2],
  ['auth panel edge on the cover, darkest', D.borderUI, doorWallLo, 3],

  ['-- THE HOME HERO (one scrim, worst pixel = pure white) --'],
  ['hero title (hi) at the scrim floor', D.ink, heroFloor, 4.5],
  ['hero copy (mid) at the scrim floor', D.mid, heroFloor, 4.5],
  ['hero title (hi), darkest reveal frame', over(D.ink, heroFloor, 0.95), heroFloor, 4.5],
  ['hero copy (mid), darkest reveal frame', over(D.mid, heroFloor, 0.95), heroFloor, 4.5],
  ['hero copy (mid) at the ramp top', D.mid, heroTop, 4.5],

  ['-- FIXED CONTENT COLOURS --'],
  ...LINES.map(n => [`Must-See stamp (${n}) on .9 scrim, white px`, D[n], stampScrim, 4.5]),
  ...['himalaya400', 'gold400', 'sakura400', 'sakura300'].flatMap(k =>
    [[`${k} on page`, F[k], D.page, 4.5], [`${k} on panel`, F[k], D.panel, 4.5]]),
  ...PEOPLE.flatMap(p => [[`person ${p} on page`, p, D.page, 4.5], [`person ${p} on panel`, p, D.panel, 4.5]]),

  ['-- PASSPORT PARCHMENT (D-294) --'],
  ['on-paper ink on paper', F.onPaper, F.paper, 4.5],
  ['paper-mid on paper', F.paperMid, F.paper, 4.5],
  ['paper-lo on paper', F.paperLo, F.paper, 4.5],
  ['nepal stamp ink and focus ring on paper', F.inkNepal, F.paper, 4.5],
  ['japan stamp ink on paper', F.inkJapan, F.paper, 4.5],
  ['green stamp ink on paper', F.inkGreen, F.paper, 4.5],
  ['tightest stamp ink (green), darkest reveal frame', inkGreenFading, paperFading, 4.5],
  ['the sheet itself vs the page, darkest reveal frame', paperFading, D.page, 3],
];

// Travel Mode high legibility, per tier and surface name, three checks:
//   1. Raise: TM must beat normal mode. Not enough alone, since the darker surfaces raise every
//      pair even if the tiers were never overridden.
//   2. Outdoor floor of 12:1, not 4.5: the mode is for direct sunlight.
//   3. hi must differ from mid and lo, or setting them all to white would pass 1 and 2.
// [label, normal fg, normal bg, TM fg, TM bg]
const TM_FLOOR = 12;
const tmPairs = ({ c }) => [['hi', c.ink, c.tmHi], ['mid and -lo', c.mid, c.tmMid]]
  .flatMap(([tier, nFg, tFg]) => [
    ['--surface', c.page, c.tmSurface], ['--surface-low', c.panel, c.tmLow],
    ['--surface-raised', c.panel, c.tmRaised], ['--surface-overlay', c.overlay, c.tmOverlay],
  ].map(([sName, nBg, tBg]) => [`text-${tier} on ${sName}`, nFg, nBg, tFg, tBg]));

// These MUST FAIL: they encode the rules the system depends on. If one starts passing, a value
// moved and the rule it backs should be revisited on purpose.
const LT = THEMES.light.c;
const guards = [
  ...Object.entries(THEMES).flatMap(([t, { c }]) => [
    [`${t}: divider as a control edge, page (=> --border-ui)`, c.border, c.page, 3],
    [`${t}: divider as a control edge, panel (=> --border-ui)`, c.border, c.panel, 3],
    // Why every focus ring needs its offset gap.
    ...LINES.map(n => [`${t}: focus ring straight onto ${n}`, c.focus, c[n], 3]),
    ...LINES.map(n => [`${t}: text-hi on ${n} (=> --on-accent)`, c.ink, c[n], 4.5]),
    [`${t}: text-hi on the error fill (=> --on-accent)`, c.ink, c.destructive, 4.5],
  ]),
  // Why --now-screen is lower in light. Vermilion binds first.
  ['light: vermilion on its own 14% tint, panel', LT.vermilion, over(LT.vermilion, LT.panel, 0.14), 4.5],
  // Why a focus ring is never drawn translucent.
  ['light: focus ring at 60%, page', over(LT.focus, LT.page, 0.6), LT.page, 3],
  ['light: focus ring at 60%, panel', over(LT.focus, LT.panel, 0.6), LT.panel, 3],
  // The sun is decoration: nothing may depend on seeing it.
  ...LINES.map(n => [`dark: ${n}: its sun on it`, D[`sun-${n}`], D[n], 3]),
  // --border must never be an edge over the photo, and the auth panel is not separated from the
  // cover by contrast, which is why its edge is --border-ui (D-332).
  ['divider as an edge over the cover', D.border, npHdrMin, 3],
  ['auth panel fill vs the cover behind it', D.panel, doorWall, 3],
  ['divider as the auth panel edge', D.border, doorWall, 2],
  // Why .passport-page has its own focus ring.
  ['blue focus ring on parchment (=> --ink-nepal)', D.focus, F.paper, 3],
];

// Mirror check: each pinned hex must still match what globals.css and tailwind.config.ts
// declare, so a token edit that skips this file fails here. Nothing above reads these.
// One channel of tolerance covers HSL rounding.
const CHANNEL_TOLERANCE = 1;

/** Custom-property declarations per selector, with selector lists split. Innermost blocks only,
 *  so an at-rule wrapper (`@layer base`) contributes its inner `:root` and never its prelude. */
function declarations(css) {
  const bySelector = new Map();
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const prelude = m[1].replace(/\s+/g, ' ').trim();
    if (prelude === '' || prelude.startsWith('@')) continue;
    for (const selector of prelude.split(',').map(s => s.trim())) {
      for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
        if (!bySelector.has(selector)) bySelector.set(selector, new Map());
        const bag = bySelector.get(selector);
        bag.set(d[1], [...(bag.get(d[1]) ?? []), d[2].trim()]);
      }
    }
  }
  return bySelector;
}

const CSS = readFileSync(resolve(APP_ROOT, 'app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const DECLS = declarations(CSS);

/** The `background` of every rule naming exactly this selector, as `ink/alpha` stops. */
function scrimRules(selector) {
  return [...CSS.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
    .filter(m => m[1].split(',').some(s => s.replace(/\s+/g, ' ').trim() === selector))
    .flatMap(m => [...m[2].matchAll(/(?:^|[;\s])background(?:-color|-image)?\s*:([^;]+)/g)].map(b => b[1]))
    .map(bg => [...bg.matchAll(/rgb\(\s*var\((--[\w-]+)\)\s*\/\s*([^)]+?)\s*\)/g)].map(s => `${s[1]}/${+s[2]}`).join(' '));
}
const TW_SRC = readFileSync(resolve(APP_ROOT, 'tailwind.config.ts'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

/** A `family: { step: '#hex' }` entry from the Tailwind theme, or null. */
function twColor(family, step) {
  const fam = TW_SRC.match(new RegExp(`(?:^|[\\s{,])${family}:\\s*\\{([^}]*)\\}`));
  const one = fam?.[1].match(new RegExp(`(?:^|[\\s{,])${step}:\\s*'([^']+)'`));
  return one?.[1] ?? null;
}

/** sRGB channels of an `H S% L%` triplet, or null when the value is not one. */
function hslChannels(value) {
  const m = value.match(/^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/);
  if (!m) return null;
  const [h, s, l] = [+m[1], +m[2] / 100, +m[3] / 100];
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor((h % 360) / 60)];
  return [r, g, b].map(v => Math.round((v + l - c / 2) * 255));
}

// Three declaration forms, because globals.css writes the same colour three ways: hex, an HSL
// triplet for the shadcn keys, and bare RGB channels. All three are compared as channels.
const FORM = {
  hex: v => (/^#[0-9a-f]{6}$/i.test(v) ? ch(v) : null),
  hsl: hslChannels,
  rgb: v => (/^\d+\s+\d+\s+\d+$/.test(v) ? v.split(/\s+/).map(Number) : null),
};

// [declaration, pinned key, form], checked on each theme's own selector.
const THEME_MIRROR = [
  ['--background', 'page', 'hsl'], ['--navy-900', 'page', 'rgb'],
  ['--secondary', 'panel', 'hsl'], ['--navy-850', 'panel', 'rgb'],
  ['--card', 'panel', 'hsl'], ['--popover', 'panel', 'hsl'], ['--navy-800', 'panel', 'rgb'],
  ['--muted', 'overlay', 'hsl'], ['--navy-700', 'overlay', 'rgb'],
  ['--foreground', 'ink', 'hsl'], ['--card-foreground', 'ink', 'hsl'],
  ['--popover-foreground', 'ink', 'hsl'], ['--secondary-foreground', 'ink', 'hsl'],
  ['--text-hi', 'ink', 'hex'], ['--primary', 'ink', 'hsl'], ['--accent', 'ink', 'hsl'],
  ['--accent-scroll', 'ink', 'hsl'],
  ['--primary-foreground', 'page', 'hsl'], ['--accent-foreground', 'page', 'hsl'],
  ['--text-mid', 'mid', 'hex'], ['--text-lo', 'mid', 'hex'], ['--muted-foreground', 'mid', 'hsl'],
  ['--on-accent', 'onAccent', 'hex'], ['--tint', 'tint', 'rgb'],
  ['--destructive', 'destructive', 'hsl'], ['--destructive-foreground', 'onDestructive', 'hsl'],
  ['--border', 'border', 'hsl'], ['--input', 'borderUI', 'hsl'], ['--border-ui', 'borderUI', 'hex'],
  ['--ring', 'focus', 'hsl'],
  ...LINES.flatMap(n => [[`--line-${n}`, n, 'hex'], [`--land-${n}`, `land-${n}`, 'hex'], [`--sun-${n}`, `sun-${n}`, 'hex']]),
  ['--on-trip', 'onTrip', 'hex'],
];
const TM_MIRROR = [
  ['--surface', 'tmSurface', 'rgb'], ['--surface-low', 'tmLow', 'rgb'],
  ['--surface-raised', 'tmRaised', 'rgb'], ['--surface-overlay', 'tmOverlay', 'rgb'],
  ['--foreground', 'tmHi', 'hsl'], ['--text-hi', 'tmHi', 'hex'],
  ['--text-mid', 'tmMid', 'hex'], ['--text-lo', 'tmMid', 'hex'], ['--muted-foreground', 'tmMid', 'hsl'],
  ['--border', 'tmBorder', 'hsl'],
];
const FIXED_MIRROR = [
  ['--paper', 'paper', 'hex'], ['--on-paper', 'onPaper', 'hex'],
  ['--paper-mid', 'paperMid', 'hex'], ['--paper-lo', 'paperLo', 'hex'],
  ['--ink-nepal', 'inkNepal', 'hex'], ['--ink-japan', 'inkJapan', 'hex'], ['--ink-green', 'inkGreen', 'hex'],
  ['--duo-np-high', 'duoNpHigh', 'hex'], ['--duo-jp-high', 'duoJpHigh', 'hex'],
  ['--duo-np-shadow', 'duoNpShadow', 'hex'],
  ['--scrim-ink', 'scrimInk', 'hex'], ['--scrim-ink-rgb', 'scrimInk', 'rgb'],
];
// [scope, declaration, pinned hex, form]. `scope` is the selector the value must be declared on:
// travel mode re-declares --text-mid and --surface-* with different values.
const MIRROR = [
  ...Object.values(THEMES).flatMap(t => [
    ...THEME_MIRROR.map(([name, key, form]) => [t.scope, name, t.c[key], form]),
    ...TM_MIRROR.map(([name, key, form]) => [t.tmScope, name, t.c[key], form]),
  ]),
  ...FIXED_MIRROR.map(([name, key, form]) => [':root', name, F[key], form]),
];

// Measured through the token they point at: the surfaces components paint with, the six status
// accents, and the trip's colour under each name components read it by. [scope, name, value]
const ALIASES = [
  ...Object.entries({
    '--surface': '--navy-900', '--surface-low': '--navy-850',
    '--surface-raised': '--navy-800', '--surface-overlay': '--navy-700',
    '--marigold': '--line-ochre', '--coral': '--line-vermilion', '--mint': '--line-green',
    '--volt': '--line-blue', '--violet': '--line-violet', '--pink': '--line-magenta',
    '--trip': '--border-ui',
  }).map(([name, target]) => [':root', name, `var(${target})`]),
  ...Object.values(THEMES).map(t => [t.scope, '--now-screen', `${Math.round(t.lineTint * 100)}%`]),
  ...NAMES.flatMap(n => [['--trip', 'line'], ['--trip-land', 'land'], ['--trip-sun', 'sun']]
    .map(([name, part]) => [`[data-trip-colour='${n}']`, name, `var(--${part}-${n})`])),
  ...[':root', '[data-trip-colour]'].flatMap(scope =>
    ['--now', '--np-a', '--np-b', '--jp-a', '--jp-b'].map(name => [scope, name, 'var(--trip)'])),
];

// tailwind.config.ts is the other half of the mirror.
const TW_MIRROR = [
  ['gold', 400, 'gold400'], ['gold', 500, 'gold500'],
  ['sakura', 300, 'sakura300'], ['sakura', 400, 'sakura400'], ['sakura', 500, 'sakura500'],
  ['himalaya', 400, 'himalaya400'], ['himalaya', 500, 'himalaya500'],
];

const mirrorProblems = [];
let mirrored = 0;

// Every colour must be declared in both themes: a forgotten one keeps its dark value on a light
// page while every ratio above still passes. These belong to photographs and to the parchment.
const ONE_THEME = new Set([...FIXED_MIRROR.map(([name]) => name), '--duo-jp-shadow', '--bind-hi', '--bind-lo']);
const isColour = v => Object.values(FORM).some(parse => parse(v)) || /^(#|(rgb|hsl|hwb|lab|lch|oklab|oklch|color)a?\()/i.test(v);
const colourTokens = scope => [...(DECLS.get(scope) ?? [])]
  .filter(([name, values]) => values.some(isColour) && !ONE_THEME.has(name)).map(([name]) => name);
let paired = 0;
for (const key of ['scope', 'tmScope']) {
  const [dark, light] = [THEMES.dark[key], THEMES.light[key]];
  const [inDark, inLight] = [colourTokens(dark), colourTokens(light)];
  for (const name of inDark) {
    if (inLight.includes(name)) paired++;
    else mirrorProblems.push(`${name} is a colour in ${dark} but not in ${light}, so it would stay dark in light`);
  }
  for (const name of (DECLS.get(light) ?? new Map()).keys()) {
    if (!inDark.includes(name) && name !== '--now-screen') mirrorProblems.push(`${name} is set in ${light} but is not a colour in ${dark}`);
  }
}
for (const [scope, name, pin, form] of MIRROR) {
  const declared = DECLS.get(scope)?.get(name);
  const want = ch(pin);
  if (!declared) {
    mirrorProblems.push(`${scope} { ${name} } is gone — ${pin} is pinned against a token that no longer exists`);
    continue;
  }
  if (declared.length > 1) {
    mirrorProblems.push(`${scope} { ${name} } is declared ${declared.length} times (${declared.join(' / ')}) — which one is the mirror?`);
    continue;
  }
  const got = FORM[form](declared[0]);
  if (!got) {
    mirrorProblems.push(`${scope} { ${name}: ${declared[0]} } is no longer a ${form} value — ${pin} cannot be checked against it`);
    continue;
  }
  const drift = Math.max(...got.map((v, i) => Math.abs(v - want[i])));
  if (drift > CHANNEL_TOLERANCE) {
    mirrorProblems.push(`${scope} { ${name}: ${declared[0]} } renders rgb(${got.join(' ')}) but is pinned at ${pin} = rgb(${want.join(' ')}) — off by ${drift}/255`);
    continue;
  }
  mirrored++;
}
for (const [scope, name, want] of ALIASES) {
  const declared = DECLS.get(scope)?.get(name);
  if (declared?.length === 1 && declared[0] === want) mirrored++;
  else mirrorProblems.push(`${scope} { ${name} } should be ${want}, found ${declared?.join(' / ') ?? 'nothing'}`);
}
if (NAMES.length < 7) mirrorProblems.push(`read ${NAMES.length} trip colours from core/trips/colour.ts, expected at least 7`);
for (const [t, { c }] of Object.entries(THEMES)) for (const n of NAMES.filter(name => !pinned(c, name))) {
  mirrorProblems.push(`trip colour ${n} has no ${t} line, land and sun colours pinned in this script`);
}
const MAP_SRC = readFileSync(resolve(APP_ROOT, 'lib/map-style.ts'), 'utf8');
const MAP_GROUNDS = MAP_SRC.slice(MAP_SRC.indexOf('const GROUNDS'));
const MAP_MIRROR = [
  ['BRAND', MAP_SRC.match(/BRAND = \{([^}]*)\}/)?.[1], [['navy900', D.page]]],
  // Buildings take the minor road colour.
  ...Object.entries(THEMES).map(([t, { c }]) => [`${t} map`, MAP_GROUNDS.match(new RegExp(`${t}: \\{([^}]*)\\}`))?.[1],
    [['land', c.mapLand], ['water', c.mapWater], ['park', c.mapPark], ['roadMinor', c.mapBuilding], ['label', c.mapLabel]]]),
];
for (const [where, block, rows] of MAP_MIRROR) for (const [name, pin] of rows) {
  const declared = block?.match(new RegExp(`\\b${name}: '(#[0-9a-fA-F]{6})'`))?.[1];
  if (declared?.toUpperCase() === pin.toUpperCase()) mirrored++;
  else mirrorProblems.push(`lib/map-style.ts ${where} ${name} is ${declared ?? 'gone'} but is pinned at ${pin}`);
}
const routeOpacity = readFileSync(resolve(APP_ROOT, 'components/trip-map.tsx'), 'utf8')
  .match(/'line-color': trip,[^}]*?'line-opacity': ([\d.]+)/)?.[1];
if (Number(routeOpacity) === ROUTE_OPACITY) mirrored++;
else mirrorProblems.push(`the route line in components/trip-map.tsx has opacity ${routeOpacity ?? 'nothing'} but is pinned at ${ROUTE_OPACITY}`);
for (const [selector, { ink, stops }] of Object.entries(SCRIMS)) {
  const rules = scrimRules(selector);
  const want = stops.map(a => `${ink}/${a}`).join(' ');
  if (rules.length === 1 && rules[0] === want) mirrored++;
  else if (rules.length === 0) mirrorProblems.push(`${selector} has no background rule in app/globals.css, so its scrim is unmeasured`);
  else mirrorProblems.push(`${selector} background is ${rules.join(' AND ')} but is measured as ${want}`);
}
for (const [family, step, key] of TW_MIRROR) {
  const declared = twColor(family, step);
  if (!declared) {
    mirrorProblems.push(`tailwind.config.ts ${family}-${step} is gone — ${key} ${F[key]} is pinned against it`);
    continue;
  }
  if (declared.toUpperCase() !== F[key].toUpperCase()) {
    mirrorProblems.push(`tailwind.config.ts ${family}-${step} is ${declared} but ${key} is pinned at ${F[key]}`);
    continue;
  }
  mirrored++;
}
// Fails closed: zero parsed declarations means the file moved or a parser stopped matching, and
// every row above passed vacuously.
if ((DECLS.get(':root')?.size ?? 0) === 0) {
  mirrorProblems.push('no :root custom properties parsed out of app/globals.css — the mirror pass proves nothing');
}
if (PEOPLE.length !== 6) {
  mirrorProblems.push(`read ${PEOPLE.length} person colours from lib/token-auth.ts, expected 6`);
}

let fail = 0;
function runPairs(title, pairs) {
  const count = pairs.filter(p => p.length > 1).length;
  console.log(`\n===== ${title}: ${count} pairs =====`);
  console.log('pair'.padEnd(50), 'fg'.padEnd(9), 'bg'.padEnd(9), ' ratio  target  verdict');
  for (const [label, fg, bg, target] of pairs) {
    if (target === undefined) { console.log('\n' + label); continue; }
    const r = ratio(fg, bg), ok = r >= target;
    if (!ok) fail++;
    console.log(label.padEnd(50), fg.padEnd(9), bg.padEnd(9),
      r.toFixed(2).padStart(6), '  ', String(target).padEnd(6), ok ? 'PASS' : '*** FAIL ***');
  }
  return count;
}
const counts = Object.entries(THEMES).map(([name, theme]) => runPairs(`${name} theme`, themePairs(theme)));
if (new Set(counts).size !== 1) mirrorProblems.push(`the themes were checked on different numbers of pairs: ${counts.join(' and ')}`);
runPairs('dark only', darkOnlyPairs);

console.log('\nguards (each MUST stay below its threshold, proving the rule is load-bearing):');
for (const [label, fg, bg, t] of guards) {
  const r = ratio(fg, bg), ok = r < t;
  if (!ok) fail++;
  console.log(('  ' + label).padEnd(58), r.toFixed(2).padStart(6), ` <${t}  `, ok ? 'guard ok' : 'GUARD BROKEN');
}

for (const [name, theme] of Object.entries(THEMES)) {
  console.log(`\ntravel mode, outdoor high legibility, ${name} (each tier x surface MUST rise AND clear ${TM_FLOOR}:1):`);
  console.log('  ' + 'pair'.padEnd(38), 'normal', '    high', '  floor   verdict');
  for (const [label, nFg, nBg, tFg, tBg] of tmPairs(theme)) {
    const n = ratio(nFg, nBg), h = ratio(tFg, tBg), ok = h > n && h >= TM_FLOOR;
    if (!ok) fail++;
    console.log('  ' + label.padEnd(38), n.toFixed(2).padStart(6), h.toFixed(2).padStart(7),
      '  ', String(TM_FLOOR).padEnd(6),
      ok ? `RAISE +${(h - n).toFixed(2)}`
         : h <= n ? '*** FAIL (NOT A RAISE) ***'
         : `*** FAIL (below the ${TM_FLOOR}:1 outdoor floor) ***`);
  }
  const { tmHi, tmMid } = theme.c;
  const distinct = tmHi.toUpperCase() !== tmMid.toUpperCase();
  if (!distinct) fail++;
  console.log('  ' + 'hi differs from mid and lo'.padEnd(38), `${tmHi}  ${tmMid}`,
    distinct ? '  DISTINCT' : '  *** FAIL (the tiers collapsed onto one value) ***');
}

console.log('\nhex -> hsl (the form the shadcn tokens in globals.css take):');
for (const [name, { c }] of Object.entries(THEMES))
  for (const k of Object.keys(c)) console.log('  ' + `${name} ${k}`.padEnd(20), c[k], ` hsl(${hsl(c[k])})`);

fail += mirrorProblems.length;
console.log(
  `\nmirror identity (every pin above must still be what app/globals.css and tailwind.config.ts declare, +/-${CHANNEL_TOLERANCE}/255):`,
);
if (mirrorProblems.length) for (const p of mirrorProblems) console.log('  *** MIRROR BROKEN *** ' + p);
else console.log(`  ${mirrored} declaration(s) checked across ${DECLS.get(':root').size} :root properties — every mirrored token still matches\n  ${paired} colour(s) declared in both themes`);

console.log(fail ? `\n${fail} PROBLEM(S)` : '\nALL PAIRINGS PASS, ALL GUARDS HOLD, THE MIRROR IS INTACT');
process.exit(fail ? 1 : 0);
