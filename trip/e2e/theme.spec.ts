import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { TRIP_COLOURS } from '../core/trips/colour';
import { anonTest as test, expect } from './fixtures';

/**
 * Light is not offered anywhere yet, so these write the stored value by hand. /privacy/ and
 * /terms/ stand in for every screen: they are plain text and need no account.
 */
const PAGE = { dark: [14, 27, 32], light: [238, 242, 243] } as const;
const BAR = { dark: '#0E1B20', light: '#EEF2F3' } as const;
type Theme = keyof typeof PAGE;
const rgb = (c: readonly number[]) => `rgb(${c.join(', ')})`;

const store = (page: Page, value: string) =>
  page.addInitScript((v) => localStorage.setItem('tripPlannerTheme', v), value);
const pageColour = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

function ratio(a: readonly number[], b: readonly number[]): number {
  const lum = (c: readonly number[]) =>
    c.map((v) => v / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("a phone set to light still gets dark", async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/privacy/');
  await expect(page.locator('html[data-trip-colour]')).toHaveCount(1); // the app has started
  expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches)).toBe(true);
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await expect(page.locator('html')).not.toHaveClass(/\blight\b/);
  expect(await pageColour(page)).toBe(rgb(PAGE.dark));
  expect(await page.evaluate(() => localStorage.getItem('tripPlannerTheme'))).toBeNull();
});

test('a stored light theme is there before any script file loads', async ({ page }) => {
  const policy: string[] = [];
  page.on('console', (m) => {
    if (/content security policy/i.test(m.text())) policy.push(m.text());
  });
  let blocked = 0;
  await page.route('**/_next/static/**/*.js', (route) => {
    blocked += 1;
    return route.abort();
  });
  await store(page, 'light');
  await page.goto('/privacy/');
  expect(blocked).toBeGreaterThan(0);
  await expect(page.locator('html[data-trip-colour]')).toHaveCount(0); // the app has not started
  await expect(page.locator('html')).toHaveClass(/\blight\b/);
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
  expect(await pageColour(page)).toBe(rgb(PAGE.light));
  expect(policy).toEqual([]);
});

for (const junk of ['purple', 'not a theme']) {
  test(`a stored "${junk}" gives dark`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await store(page, junk);
    await page.goto('/privacy/');
    await expect(page.locator('html[data-trip-colour]')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await pageColour(page)).toBe(rgb(PAGE.dark));
    expect(errors).toEqual([]);
  });
}

for (const theme of ['dark', 'light'] as Theme[]) {
  test.describe(theme, () => {
    test.beforeEach(({ page }) => store(page, theme));

    test('a toast and its close button read', async ({ page }) => {
      await page.goto('/privacy/');
      const toast = page.locator('[data-sonner-toast]');
      await expect(async () => {
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('trip:quota-exceeded')));
        await expect(toast).toBeVisible({ timeout: 500 });
      }).toPass();
      await expect(page.locator('[data-sonner-toaster]')).toHaveAttribute('data-sonner-theme', theme);

      const parts = await toast.evaluate((el) => {
        const channels = (v: string) => v.match(/[\d.]+/g)!.map(Number);
        const surface = getComputedStyle(el).backgroundColor;
        const read = (sel: string, own = false) => {
          const s = getComputedStyle(el.querySelector(sel)!);
          return { fg: channels(s.color), bg: channels(own ? s.backgroundColor : surface) };
        };
        return {
          title: read('[data-title]'),
          description: read('[data-description]'),
          action: read('[data-action]', true),
          close: read('[data-close-button]', true),
        };
      });
      for (const [part, { fg, bg }] of Object.entries(parts)) {
        expect(fg, `${part} text is solid`).toHaveLength(3);
        expect(bg, `${part} ground is solid`).toHaveLength(3);
        expect(ratio(fg, bg), part).toBeGreaterThanOrEqual(4.5);
      }
    });

    test('the seven trip colours reach the screen as declared', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/privacy/');
      await expect(page.locator('html[data-trip-colour]')).toHaveCount(1);
      const declared = await page.evaluate((names) => {
        return names.map((name, i) => {
          const el = document.createElement('div');
          el.dataset.tripColour = name;
          el.style.cssText = `position:fixed;left:0;top:${200 + i * 60}px;width:40px;height:40px;background:var(--trip)`;
          document.body.append(el);
          const hex = getComputedStyle(el).getPropertyValue('--trip').trim();
          return [1, 3, 5].map((n) => parseInt(hex.slice(n, n + 2), 16));
        });
      }, [...TRIP_COLOURS]);
      expect(new Set(declared.map(String)).size).toBe(7);

      const { data, info } = await sharp(await page.screenshot()).raw().toBuffer({ resolveWithObject: true });
      const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels).subarray(0, 3)];
      const close = (got: number[], want: readonly number[]) => Math.max(...got.map((v, i) => Math.abs(v - want[i])));
      for (const [i, name] of TRIP_COLOURS.entries()) {
        const swatch = at(20, 220 + i * 60);
        const ground = at(20, 250 + i * 60);
        expect(close(swatch, declared[i]), `${name}: ${swatch} for ${declared[i]}`).toBeLessThanOrEqual(1);
        expect(close(ground, PAGE[theme]), `page beside ${name}: ${ground}`).toBeLessThanOrEqual(1);
        expect(ratio(swatch, ground), name).toBeGreaterThanOrEqual(4.5);
      }
    });

    test('the browser bar takes the page colour and keeps it across pages', async ({ page }) => {
      await page.goto('/privacy/');
      const bar = page.locator('meta[name="theme-color"]');
      await expect(bar).toHaveAttribute('content', BAR[theme]);
      await page.locator('a[href*="/terms"]').first().click();
      await page.waitForURL('**/terms/');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(bar).toHaveCount(1);
      await expect(bar).toHaveAttribute('content', BAR[theme]);
    });

    test('forced colours keep the button edge and the focus outline', async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      await page.goto('/');
      const button = page.locator('.btn:not(.btn--2)').first();
      await expect(button).toBeVisible();
      await page.keyboard.press('Tab');
      await button.focus();
      const s = await button.evaluate((el) => {
        const { borderTopStyle, borderTopWidth, borderTopColor, outlineStyle, outlineWidth, outlineColor, backgroundColor } =
          getComputedStyle(el);
        const ground = getComputedStyle(document.body).backgroundColor;
        return { borderTopStyle, borderTopWidth, borderTopColor, outlineStyle, outlineWidth, outlineColor, backgroundColor, ground };
      });
      expect(s).toMatchObject({ borderTopStyle: 'solid', borderTopWidth: '2px', outlineStyle: 'solid', outlineWidth: '3px' });
      for (const colour of [s.borderTopColor, s.outlineColor]) {
        expect(colour).not.toMatch(/, 0\)$/);
        expect(colour).not.toBe(s.ground);
      }
    });
  });
}

for (const path of ['/privacy/', '/terms/']) {
  test(`axe finds nothing on ${path} in light`, async ({ page }) => {
    await store(page, 'light');
    await page.goto(path);
    await expect(page.locator('html[data-trip-colour]')).toHaveCount(1);
    expect(await pageColour(page)).toBe(rgb(PAGE.light));
    const { violations, passes } = await new AxeBuilder({ page }).analyze();
    expect(passes.length).toBeGreaterThan(0);
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  });
}
