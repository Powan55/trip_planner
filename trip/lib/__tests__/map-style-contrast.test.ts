import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildMapStyle } from '@/lib/map-style';
import { TRIP_COLOURS } from '@/core/trips/colour';

// The GL canvas is excluded from axe, so this and scripts/contrast-tokens.mjs are the only
// contrast checks the basemap gets.
const CSS = readFileSync(resolve(__dirname, '../../app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const TRIP_MAP = readFileSync(resolve(__dirname, '../../components/trip-map.tsx'), 'utf8');

function lum(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function over(fg: string, bg: string, a: number) {
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  return '#' + [1, 3, 5].map((i) => Math.round(ch(fg, i) * a + ch(bg, i) * (1 - a)).toString(16).padStart(2, '0')).join('');
}

type Layer = { id: string; type: string; paint: Record<string, string> };
const THEMES = [
  ['dark', ':root {'],
  ['light', 'html.light {'],
] as const;

describe.each(THEMES)('basemap contrast, %s', (theme, selector) => {
  const layers = buildMapStyle(theme).layers as Layer[];
  const paint = (id: string) => layers.find((l) => l.id === id)!.paint;
  const land = paint('brand-navy-underlay')['background-color'];
  const grounds = { land, water: paint('water')['fill-color'], park: paint('park')['fill-color'] };
  const block = CSS.slice(CSS.indexOf(selector), CSS.indexOf('}', CSS.indexOf(selector)));
  const opacity = Number(TRIP_MAP.match(/'line-color': trip,[^}]*?'line-opacity': ([\d.]+)/)?.[1]);

  it('labels read at 4.5:1 on land, water and parks, with a halo of land', () => {
    const labels = layers.filter((l) => l.type === 'symbol');
    expect(labels).toHaveLength(4);
    for (const l of labels) {
      expect(l.paint['text-halo-color']).toBe(land);
      for (const [name, ground] of Object.entries(grounds)) {
        expect(ratio(l.paint['text-color'], ground), `${l.id} on ${name}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each([...TRIP_COLOURS])('the %s route reads at 3:1 on land, water and parks, as drawn', (name) => {
    const line = block.match(new RegExp(`--line-${name}: (#[0-9A-F]{6});`))![1];
    expect(opacity).toBeGreaterThan(0);
    for (const [ground, hex] of Object.entries(grounds)) {
      expect(ratio(over(line, hex, opacity), hex), `${name} on ${ground}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('roads stay quieter than any route', () => {
    const roads = ['road-minor', 'road-major', 'road-motorway'].map((id) => ratio(paint(id)['line-color'], land));
    expect(Math.max(...roads)).toBeLessThan(2.5);
  });
});

it('the two themes differ only in colour', () => {
  const [dark, light] = THEMES.map(([theme]) => JSON.stringify(buildMapStyle(theme)));
  expect(dark).not.toBe(light);
  expect(dark.replace(/#[0-9A-F]{6}/g, '')).toBe(light.replace(/#[0-9A-F]{6}/g, ''));
});
