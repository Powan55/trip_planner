import { describe, expect, it } from 'vitest';
import { assertCuratedChunk } from '../../scripts/gen-sw.mjs';

const CHUNK = '_next/static/chunks/places.js';
const SITE = 'lib\\with-curated-markers.ts -> @/lib/curated-markers';
const PLAN = 'app\\plan\\sections.tsx -> @/components/calendar-planner';
const files = (...names: string[]) => ({ files: names.map((n) => `static/chunks/${n}.js`) });
const NONE = new Set<string>();
const clean = { [SITE]: files('places', 'shared'), [PLAN]: files('planner', 'shared') };

describe('assertCuratedChunk', () => {
  it('passes when only the loader lists the chunk and it is precached', () => {
    expect(() => assertCuratedChunk([CHUNK], clean, [CHUNK], NONE)).not.toThrow();
  });

  it('fails when a second entry lists the chunk', () => {
    const manifest = { ...clean, [PLAN]: files('planner', 'places') };
    expect(() => assertCuratedChunk([CHUNK], manifest, [CHUNK], NONE)).toThrow('app/plan/sections.tsx');
  });

  it('fails when a second file loads the place list the same way', () => {
    const manifest = { ...clean, 'components\\x.tsx -> @/lib/curated-markers': files('places') };
    expect(() => assertCuratedChunk([CHUNK], manifest, [CHUNK], NONE)).toThrow('components/x.tsx');
  });

  it('fails when the list sits in a page bundle', () => {
    const page = '_next/static/chunks/app/plan/page.js';
    expect(() => assertCuratedChunk([page], clean, [page], NONE)).toThrow('a page or shared bundle');
  });

  it('fails when no chunk holds the list', () => {
    expect(() => assertCuratedChunk([], clean, [CHUNK], NONE)).toThrow('no chunk contains');
  });

  it('fails when the chunk is not precached', () => {
    expect(() => assertCuratedChunk([CHUNK], clean, [], NONE)).toThrow('not precached');
  });

  it('fails when a page loads the chunk up front', () => {
    expect(() => assertCuratedChunk([CHUNK], clean, [CHUNK], new Set([CHUNK]))).toThrow('first load');
  });
});
