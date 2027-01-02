import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, openPalette, seedTrip, settleAnimations } from './fixtures';
import { HARBOUR_LOOP } from '../lib/__tests__/__fixtures__/harbour-loop';

/** The two levels of navigation (D-920): Trips, Log and the person; five tabs inside a trip. */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const LONG_NAME = 'Seven villages between Saltmarsh and Merrowbridge Waterside!'; // 60 characters

const header = (page: Page) => page.getByTestId('navbar');

async function open(page: Page, path: string) {
  await page.goto(path, { waitUntil: 'load' });
  await expect(header(page)).toBeVisible({ timeout: 20_000 });
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Address, then the presses that lead there from the open trip's overview. */
const PLACES: [string, string[]][] = [
  ['/plan/', ['plan']],
  ['/map/', ['map']],
  ['/lists/', ['lists']],
  ['/lists/documents/', ['lists', 'lists-nav-documents']],
  ['/money/', ['money']],
  ['/journal/', ['journal']],
  ['/flights/', ['plan', 'plan-link-flights']],
  ['/recap/', ['plan', 'plan-link-recap']],
  ['/share/', ['plan', 'plan-link-share']],
  ['/guides/', ['plan', 'plan-link-guides']],
  ['/safety/', ['plan', 'plan-link-safety']],
  ['/travel/', ['navbar-travel-mode']],
  ['/trips/', ['navbar-back']],
  ['/log/', ['navbar-back', 'log']],
  ['/settings/', ['navbar-back', 'you']],
];

for (const width of [320, 1280]) {
  test(`everything is two presses or fewer from an open trip, at ${width}px`, async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width, height: 740 });
    const bar = width < 768 ? 'tab-bar' : 'navbar-link';
    // A plain name is a link in the bars; the rest are test ids.
    const press = (name: string) => page.getByTestId(name.includes('-') ? name : `${bar}-${name}`).click();

    for (const [address, presses] of PLACES) {
      expect(presses.length, address).toBeLessThanOrEqual(2);
      await open(page, '/');
      for (const name of presses) await press(name);
      await expect(page).toHaveURL(address);
    }

    // From Trips the open trip's row is the first press. It lands on the overview, so a page that
    // hangs under a tab is one press further.
    for (const [address, presses] of PLACES) {
      await open(page, '/trips/');
      const direct = { '/log/': 'log', '/settings/': 'you' }[address];
      const path = address === '/trips/' ? [] : direct ? [direct] : presses;
      if (path.length > 0 && !direct) await page.getByTestId('trips-hub-list').locator('a[href="/"]').click();
      for (const name of path) await press(name);
      await expect(page).toHaveURL(address);
    }
  });
}

test('the bars show the level you are on, and say where you are in words', async ({ page }) => {
  test.slow();
  const current = () =>
    page
      .locator('[data-testid="navbar"] nav [aria-current]:visible, [data-testid="tab-bar"]:visible [aria-current]')
      .evaluateAll((links) => links.map((a) => `${a.textContent} ${a.getAttribute('aria-current')}`));
  // By role, so only what is displayed counts.
  const nav = (name: string) => page.getByRole('navigation', { name, exact: true });

  for (const [path, phone, desktop] of [
    ['/', [], ['Trips true']],
    ['/plan/', ['Plan page'], ['Trips true', 'Plan page']],
    ['/lists/documents/', ['Lists true'], ['Trips true', 'Lists true']],
    ['/flights/', ['Plan true'], ['Trips true', 'Plan true']],
    ['/trips/', ['Trips page'], ['Trips page']],
    ['/log/', ['Log page'], ['Log page']],
    ['/privacy/', [], []],
  ] as [string, string[], string[]][]) {
    await page.setViewportSize(PHONE);
    await open(page, path);
    const inTrip = desktop.includes('Trips true');
    await expect(header(page)).toHaveAttribute('data-shell', inTrip ? 'trip' : 'top');
    await expect(page.getByTestId('tab-bar').getByRole('listitem')).toHaveCount(inTrip ? 5 : 3);
    expect(await current(), `${path} on a phone`).toEqual(phone);
    await expect(nav('Main')).toHaveCount(inTrip ? 0 : 1);
    await expect(nav('This trip')).toHaveCount(inTrip ? 1 : 0);

    await page.setViewportSize(DESKTOP);
    await expect(page.getByTestId('tab-bar')).toBeHidden();
    expect(await current(), `${path} on a desktop`).toEqual(desktop);
    await expect(nav('Main')).toHaveCount(1);
    await expect(nav('This trip')).toHaveCount(inTrip ? 1 : 0);
  }
  await page.getByTestId('navbar-link-you').click();
  await expect(page).toHaveURL('/settings/');
  await expect(page.getByTestId('navbar-link-you')).toHaveAttribute('aria-current', 'page');
});

test('changing level moves focus to the page, back returns, and the tab title follows', async ({ page }) => {
  await seedTrip(page);
  for (const viewport of [PHONE, DESKTOP]) {
    await page.setViewportSize(viewport);
    await open(page, '/money/');
    await expect(page).toHaveTitle('Money · Harbour Loop');
    await page.getByTestId('navbar-back').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/trips/');
    await expect(page.locator('#main')).toBeFocused();
    await expect(header(page)).toHaveAttribute('data-shell', 'top');
    await expect(page).toHaveTitle('Trips · Trip Journey');

    await page.goBack();
    await expect(page).toHaveURL('/money/');
    await expect(page.locator('#main')).toBeFocused();
    await expect(header(page)).toHaveAttribute('data-shell', 'trip');
    await expect(page).toHaveTitle('Money · Harbour Loop');
  }
});

for (const [where, viewport, link] of [
  ['tab bar', PHONE, 'tab-bar-money'],
  ['header', DESKTOP, 'navbar-link-money'],
] as const) {
  test(`pressing the tab you are on scrolls up and the page keeps answering, in the ${where}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize(viewport);
    await open(page, '/money/');
    await expect(page.getByTestId('budget-panel')).toBeVisible();
    await settleAnimations(page);
    if (viewport === PHONE) await page.evaluate(() => window.scrollTo({ top: 400, behavior: 'instant' }));
    await page.evaluate(() => {
      const gaps: number[] = [];
      Object.assign(window, { gaps });
      let last = performance.now();
      const frame = (now: number) => {
        gaps.push(now - last);
        last = now;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.getByTestId(link).click();
    await page.waitForTimeout(1_800);
    const longest = await page.evaluate(() => Math.max(...(window as unknown as { gaps: number[] }).gaps));
    expect(longest).toBeLessThan(300);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page).toHaveURL('/money/');
  });
}

test('a 60-character trip name fits 320px, online and off', async ({ page, context }) => {
  expect(LONG_NAME).toHaveLength(60);
  await seedTrip(page, { ...HARBOUR_LOOP, meta: { ...HARBOUR_LOOP.meta, name: LONG_NAME } });
  for (const width of [320, 768, 1000, 1280, 1440]) {
    await page.setViewportSize({ width, height: 740 });
    await open(page, '/map/');
    await expect(page.getByTestId('concierge-trigger')).toBeVisible();
    for (const offline of [false, true]) {
      await context.setOffline(offline);
      if (offline) await expect(page.getByTestId('offline-banner')).toBeVisible();
      await expect(page.getByTestId('navbar-brand')).toHaveText(LONG_NAME);
      expect(await sideways(page), `${width}px`).toBe(0);
      const boxes = await header(page)
        .locator(':is(a, button, [data-testid="offline-banner"]):visible')
        .evaluateAll((els) =>
          els.map((el) => ({ row: el.getBoundingClientRect(), chip: el.getAttribute('data-testid') === 'offline-banner' })),
        );
      for (const { row, chip } of boxes) {
        expect(row.left).toBeGreaterThanOrEqual(0);
        expect(row.right).toBeLessThanOrEqual(width);
        if (!chip) expect(Math.round(row.height)).toBeGreaterThanOrEqual(44);
      }
      // Nothing in a row lies over its neighbour.
      for (const [i, a] of boxes.entries()) {
        for (const b of boxes.slice(i + 1)) {
          const apart =
            a.row.right <= b.row.left + 0.5 || b.row.right <= a.row.left + 0.5 || a.row.bottom <= b.row.top + 0.5 || b.row.bottom <= a.row.top + 0.5;
          expect(apart, `${width}px`).toBe(true);
        }
      }
      expect((await page.getByTestId('navbar-brand').boundingBox())!.width, `${width}px`).toBeGreaterThanOrEqual(44);
    }
    await context.setOffline(false);
  }
});

test('the assistant and Travel Mode are mounted once, in a trip only', async ({ page }) => {
  await open(page, '/plan/');
  await expect(page.getByTestId('concierge-trigger')).toHaveCount(1);
  await expect(page.getByTestId('navbar-travel-mode')).toHaveCount(1);
  for (const path of ['/trips/', '/log/', '/settings/']) {
    await open(page, path);
    await expect(page.getByTestId('concierge-trigger')).toHaveCount(0);
    await expect(page.getByTestId('navbar-travel-mode')).toHaveCount(0);
  }
});

test.describe('while the header is still loading', () => {
  test.use({ serviceWorkers: 'block' });

  for (const viewport of [PHONE, DESKTOP]) {
    for (const path of ['/map/', '/trips/']) {
      test(`${path} does not move at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await open(page, path);
        // Hold back the chunk that draws the header, found by what it holds.
        const chunk = await page.evaluate(async () => {
          const files = performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.endsWith('.js'));
          for (const file of files) if ((await (await fetch(file)).text()).includes('navbar-wordmark')) return file;
          return null;
        });
        expect(chunk).not.toBeNull();
        await page.route(chunk!, async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          await route.continue();
        });
        const top = () => page.locator('#main').evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
        await page.reload({ waitUntil: 'commit' });
        await expect(page.locator('#main')).toBeAttached({ timeout: 20_000 });
        await expect(header(page)).toHaveCount(0);
        const before = await top();
        await expect(header(page)).toBeVisible({ timeout: 20_000 });
        expect(await top()).toBe(before);
        expect(before).toBeGreaterThan(55);
      });
    }
  }
});

test('forced colours still show the current tab, and only that one', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  const marked = (selector: string) =>
    page.locator(selector).evaluateAll((links) =>
      links
        .filter((a) =>
          [a, ...a.querySelectorAll('*')].some((el) => {
            const s = getComputedStyle(el);
            return [s.borderTopWidth, s.borderBottomWidth].some((w) => parseFloat(w) >= 5) && s.borderStyle !== 'none';
          }),
        )
        .map((a) => a.textContent),
    );
  await page.setViewportSize(PHONE);
  await open(page, '/money/');
  expect(await marked('[data-testid="tab-bar"] a')).toEqual(['Money']);
  await page.setViewportSize(DESKTOP);
  expect(await marked('[data-testid="navbar"] nav a')).toEqual(['Trips', 'Money']);
});

test('each shell is accessible', async ({ page }) => {
  for (const viewport of [PHONE, DESKTOP]) {
    await page.setViewportSize(viewport);
    for (const path of ['/plan/', '/trips/']) {
      await open(page, path);
      await settleAnimations(page);
      const { violations } = await new AxeBuilder({ page })
        .include('[data-testid="navbar"]')
        .include('[data-testid="tab-bar"]')
        .analyze();
      expect(violations.map((v) => `${v.id} × ${v.nodes.length}`), `${path} at ${viewport.width}px`).toEqual([]);
    }
  }
});

test('the search buttons open the command palette', async ({ page }) => {
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  for (const [viewport, path, id] of [
    [PHONE, '/plan/', 'plan-search'],
    [PHONE, '/trips/', 'navbar-search'],
    [DESKTOP, '/map/', 'navbar-search'],
  ] as const) {
    await page.setViewportSize(viewport);
    await open(page, path);
    await page.getByTestId(id).click();
    await expect(palette).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(id)).toBeFocused();
  }
});

for (const [word, address] of [
  ['Journal', '/journal/'],
  ['Safety', '/safety/'],
  ['Recap', '/recap/'],
  ['budget', '/money/'],
  ['stamps', '/log/'],
]) {
  test(`searching "${word}" goes to ${address}`, async ({ page }) => {
    await open(page, '/');
    await openPalette(page);
    const input = page.getByPlaceholder('Jump to a section…');
    await input.fill(word);
    await expect(page.getByRole('option').first()).toBeVisible();
    await input.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0);
    await expect(page).toHaveURL(address);
  });
}

test('the guides page leads to both countries and is accessible', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, '/guides/');
  for (const country of ['nepal', 'japan']) {
    await expect(page.getByTestId(`guides-country-${country}`)).toBeVisible();
    for (const topic of ['photography', 'nightlife', 'essentials']) {
      await expect(page.getByTestId(`guides-${country}-${topic}`)).toBeVisible();
    }
  }
  const { violations } = await new AxeBuilder({ page }).include('main').analyze();
  expect(violations.filter((v) => v.impact !== 'minor').map((v) => v.id)).toEqual([]);
  await page.getByTestId('guides-nepal-photography').click();
  await expect(page).toHaveURL(/\/nepal\/?#photography$/);
});
