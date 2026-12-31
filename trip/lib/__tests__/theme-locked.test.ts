import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Light is complete in the tokens but most screens still hold fixed dark colours (D-919), so
 * nothing may offer it. Delete this file with the change that adds the switch.
 */
const APP = resolve(__dirname, '../..');
const read = (file: string) => readFileSync(join(APP, file), 'utf8');
const sources = ['app', 'components', 'core', 'hooks', 'lib'].flatMap((dir) =>
  (readdirSync(join(APP, dir), { recursive: true }) as string[])
    .map((f) => join(dir, f).replaceAll('\\', '/'))
    .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__')),
);

describe('nobody can reach the light theme yet', () => {
  it('nothing in the app sets a theme or touches its stored value', () => {
    expect(sources.length).toBeGreaterThan(200);
    expect(sources.filter((f) => /\bsetTheme\b/.test(read(f)))).toEqual([]);
    expect(sources.filter((f) => /STORAGE_KEYS\.theme\b|tripPlannerTheme/.test(read(f))).sort()).toEqual([
      'app/layout.tsx',
      'core/storage/gateway.ts',
    ]);
  });

  it("the provider starts dark and ignores the phone's setting", () => {
    const provider = read('app/layout.tsx').match(/<ThemeProvider[\s\S]*?\n {8}>/)?.[0];
    expect(provider).toContain('defaultTheme="dark"');
    expect(provider).toContain('enableSystem={false}');
    expect(provider).toContain('storageKey={STORAGE_KEYS.theme}');
  });
});
