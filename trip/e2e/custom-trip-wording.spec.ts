import { readFile } from 'node:fs/promises';
import { test, expect, seedTrip } from './fixtures';
import type { Page } from '@playwright/test';
import { HARBOUR_LOOP } from '../lib/__tests__/__fixtures__/harbour-loop';
import { walkLazySections } from './walk-lazy';

/** A trip you made never mentions the built-in trip's countries and never prints a raw leg id. */

const ROUTES = [
  '/', '/plan/', '/map/', '/journal/', '/recap/', '/log/', '/money/', '/trips/', '/settings/',
  '/travel/', '/flights/', '/lists/', '/lists/documents/', '/share/', '/more/', '/privacy/', '/terms/', '/contact/',
];
// The trip list names the built-in trip.
const NAMES_BUILT_IN_TRIP = ['/', '/trips/'];

const WORDS = /nepal|japan|kathmandu|pokhara|lalitpur|bhaktapur|nagarkot|osaka|kyoto|tokyo/i;
const RAW_LEG = /^main$|l1a2b3c4/i;

/** Text nodes, hidden ones included, plus named attributes, the title and the descriptions. */
function readPage(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out = [document.title];
    for (const m of document.querySelectorAll('meta[name*="description"], meta[property^="og:"]')) {
      out.push(m.getAttribute('content') ?? '');
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      // The country picker lists every country in the world.
      if (!walker.currentNode.parentElement?.closest('script, style, noscript, option')) {
        out.push(walker.currentNode.nodeValue ?? '');
      }
    }
    for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) {
      for (const el of document.querySelectorAll(`[${attr}]`)) out.push(el.getAttribute(attr) ?? '');
    }
    return out.map((s) => s.trim()).filter(Boolean);
  });
}

async function open(page: Page, route: string) {
  await page.goto(route, { waitUntil: 'load' });
  // Pages stay almost empty until the app has read who is signed in.
  await expect.poll(async () => (await readPage(page)).length, { timeout: 15_000 }).toBeGreaterThan(20);
  await walkLazySections(page);
  await expect(page.locator('[data-loading]')).toHaveCount(0, { timeout: 15_000 });
  if (route === '/money/') await page.getByTestId('budget-view-tab-expenses').click();
  if (route === '/settings/') {
    for (const group of ['trip', 'currency', 'data']) {
      await page.getByTestId(`settings-group-${group}-toggle`).click();
    }
  }
  await page.waitForTimeout(400);
}

for (const [when, now] of [['before the trip', '2027-02-01T15:00:00Z'], ['on the second leg', '2027-03-16T15:00:00Z']]) {
  test(`no route names another trip's countries or a raw leg id, ${when}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.clock.setFixedTime(new Date(now));
    await seedTrip(page);
    const found: string[] = [];
    for (const route of ROUTES) {
      await open(page, route);
      for (const s of await readPage(page)) {
        const text = NAMES_BUILT_IN_TRIP.includes(route) ? s.replace('Nepal × Japan', '') : s;
        if (WORDS.test(text) || RAW_LEG.test(text)) found.push(`${route} ${s.slice(0, 90)}`);
      }
    }
    expect([...new Set(found)]).toEqual([]);
  });
}

test('legs show their names, and downloads are named after the trip', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-03-16T15:00:00Z'));
  await seedTrip(page);
  await open(page, '/travel/');
  await expect(page.getByTestId('travel-sync-line')).toContainText('Merrow Isles');

  await open(page, '/settings/');
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('settings-export-expenses-csv').click(),
  ]);
  expect(csv.suggestedFilename()).toBe('harbour-loop-expenses.csv');
  const text = await readFile(await csv.path(), 'utf-8');
  expect(text).toContain('2027-03-09,Alder Coast,food,EUR,24.5');
  expect(text).toContain('2027-03-16,Merrow Isles,transportation,JPY,3200');
});

test('the photo band keeps its height without a photo, and Home links only to its own sections', async ({ page }) => {
  await page.goto('/journal/', { waitUntil: 'load' });
  const band = page.locator('.photo-header');
  await expect(band.locator('img').first()).toBeAttached();
  const before = (await band.boundingBox())!.height;

  await seedTrip(page);
  await page.goto('/journal/', { waitUntil: 'load' });
  await expect(band.locator('img')).toHaveCount(0);
  expect((await band.boundingBox())!.height).toBe(before);

  await page.goto('/', { waitUntil: 'load' });
  await expect(page.getByTestId('home-section-nav').getByRole('link')).toHaveText([/Overview/, /Journey/, /Dashboard/]);
});

test('a long leg name fits a 320px screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.setFixedTime(new Date('2027-03-09T15:00:00Z'));
  const long = 'Northern Peninsula, Saltmarsh and Merrowbridge Waterside';
  const { meta } = HARBOUR_LOOP;
  const legs = meta.config!.legs!.map((leg) => ({ ...leg, name: long }));
  await seedTrip(page, { ...HARBOUR_LOOP, meta: { ...meta, config: { ...meta.config!, legs } } });

  await open(page, '/travel/');
  const leg = page.getByTestId('travel-sync-line').getByText(long);
  expect((await leg.boundingBox())!.width).toBeLessThanOrEqual(160);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);

  await open(page, '/plan/');
  expect(await overflow()).toBeLessThanOrEqual(0);

  await open(page, '/money/');
  for (const id of ['hl-e1', 'hl-e2']) {
    const amount = page.getByTestId(`expense-item-${id}-amount`);
    await expect(amount).toContainText(long);
    expect(await amount.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  }
  expect(await overflow()).toBeLessThanOrEqual(0);
});
