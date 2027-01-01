import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const FROZEN = JSON.parse(
  readFileSync(path.join(__dirname, '../lib/__tests__/__fixtures__/trip-backup-v7.10.3.json'), 'utf8'),
);
// The frozen photo is eight bytes that no browser can draw.
const PICTURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const FILE = { ...FROZEN, photos: { ...FROZEN.photos, blobs: { 'ph-1': PICTURE } } };
const LATER = {
  ...FILE,
  exportedAt: '2026-12-01T12:00:00.000Z',
  domains: {
    ...FILE.domains,
    itinerary: { ...FILE.domains.itinerary, payload: [] },
    journal: [...FILE.domains.journal, { ...FILE.domains.journal[0], date: '2031-05-04', text: 'Seals on the slipway' }],
  },
  photos: {
    meta: [...FILE.photos.meta, { ...FILE.photos.meta[0], id: 'ph-2', owner: { kind: 'journal', date: '2031-05-04' } }],
    blobs: { ...FILE.photos.blobs, 'ph-2': PICTURE },
  },
};
const packed = (env: object) => ({
  name: 'trip-backup.json.gz',
  mimeType: 'application/gzip',
  buffer: gzipSync(JSON.stringify(env)),
});

async function gotoTrips(page: Page) {
  await page.goto('/trips/', { waitUntil: 'load' });
  await expect(page.getByTestId('open-backup-choose')).toBeVisible({ timeout: 15_000 });
}
const choose = (page: Page, env: object) => page.getByTestId('open-backup-input').setInputFiles(packed(env));
const activeTrip = (page: Page) => page.evaluate(() => localStorage.getItem('tripPlannerActiveTrip'));
const plansOf = (page: Page, id: string | null) =>
  page.evaluate((trip) => localStorage.getItem(`trip:${trip}:itinerary`), id);
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const violations = async (page: Page) =>
  (await new AxeBuilder({ page }).include('[data-testid="open-backup"]').analyze()).violations.map((v) => v.id);
async function tabTo(page: Page, testId: string) {
  for (let i = 0; i < 60; i++) {
    if (await page.evaluate((id) => (document.activeElement as HTMLElement | null)?.dataset.testid === id, testId)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${testId}`);
}
async function expectPhoto(page: Page, day: string) {
  const picture = page.getByTestId(`journal-browse-photos-${day}`).locator('img');
  await expect(picture).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
}

test('a backup opens as a new trip, with the keyboard at 320 px and 200% text', async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 320, height: 640 });
  // Before the page loads: one added next to the key press comes too late to catch the dialog.
  page.on('filechooser', (chooser) => chooser.setFiles(packed(FILE)));
  await gotoTrips(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
    document.documentElement.style.letterSpacing = '0.7px';
  });
  await tabTo(page, 'open-backup-choose');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Port Alder', exact: true })).toBeFocused();
  await expect(page.getByTestId('open-backup-preview')).toContainText('Made on Tuesday, November 24, 2026');
  expect(await violations(page)).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  await tabTo(page, 'open-backup-submit');
  await page.keyboard.press('Enter');
  const currency = page.getByTestId('open-backup-currency-main');
  await expect(currency).toBeFocused();
  await expect(page.getByTestId('open-backup-error')).toHaveText('Choose a currency.');
  expect(await violations(page)).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.keyboard.type('euro');
  await expect(currency).toHaveValue('EUR');
  await tabTo(page, 'open-backup-submit');
  await page.keyboard.press('Enter');

  await expect(page.getByRole('heading', { name: 'Port Alder is in your trips' })).toBeFocused({ timeout: 15_000 });
  const rows = page.getByTestId('open-backup-result').locator('dl > div');
  await expect(rows.filter({ hasText: /^plans/ })).toHaveText('plans4 in the file, 4 on this device');
  await expect(rows.filter({ hasText: /^pictures/ })).toHaveText('pictures1 in the file, 1 on this device');
  await expect(page.getByTestId('trips-hub-list')).toContainText('Port Alder');
  expect(await violations(page)).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  await tabTo(page, 'open-backup-go');
  await Promise.all([page.waitForURL((url) => url.pathname === '/'), page.keyboard.press('Enter')]);
  await expect(page.getByTestId('home-trip-strip').locator('[aria-current="true"]')).toHaveText('Port Alder', { timeout: 15_000 });
  await page.goto('/journal/');
  await expectPhoto(page, '2031-05-03');
  await page.reload();
  await expectPhoto(page, '2031-05-03');
});

test('the same file is not a second trip, and a later one adds only the private things', async ({ page }) => {
  test.slow();
  await gotoTrips(page);
  await choose(page, FILE);
  await page.getByTestId('open-backup-currency-main').selectOption('EUR');
  await page.getByTestId('open-backup-submit').click();
  await page.getByTestId('open-backup-go').click();
  await page.waitForURL((url) => url.pathname === '/');
  const trip = await activeTrip(page);

  await gotoTrips(page);
  const plans = await plansOf(page, trip);
  await choose(page, FILE);
  await expect(page.getByText('You already opened this file as Port Alder.')).toBeVisible();
  await expect(page.getByTestId('open-backup-new')).toBeDisabled();
  await page.getByTestId('open-backup-submit').click();
  await expect(page.getByTestId('open-backup-added')).toContainText('Nothing was added to your journal');

  await choose(page, LATER);
  await expect(page.getByText('A new trip would be a second copy.')).toBeVisible();
  await expect(page.getByTestId('open-backup-mine')).toBeChecked();
  expect(await violations(page)).toEqual([]);
  await page.getByTestId('open-backup-submit').click();
  const added = page.getByTestId('open-backup-added').locator('dl > div');
  await expect(added).toHaveText(['journal days1', 'photos1', 'pictures1']);
  expect(await violations(page)).toEqual([]);
  await Promise.all([page.waitForEvent('load'), page.getByTestId('open-backup-reload').click()]);
  await expect(page.getByTestId('trips-hub-row-2')).toHaveCount(0);
  expect(await activeTrip(page)).toBe(trip);
  expect(await plansOf(page, trip)).toBe(plans);

  await page.goto('/journal/');
  await expectPhoto(page, '2031-05-04');
  await page.reload();
  await expectPhoto(page, '2031-05-04');
});

test('a backup opens without a connection', async ({ page, context }) => {
  test.slow();
  await gotoTrips(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', null, { timeout: 60_000 });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('open-backup-choose')).toBeVisible({ timeout: 15_000 });
  await choose(page, FILE);
  await page.getByTestId('open-backup-currency-main').selectOption('EUR');
  await page.getByTestId('open-backup-submit').click();
  await page.getByTestId('open-backup-go').click();
  await page.waitForURL((url) => url.pathname === '/');
  await expect(page.getByTestId('home-trip-strip').locator('[aria-current="true"]')).toHaveText('Port Alder', { timeout: 15_000 });
});

test('Settings points to it for a backup of another trip', async ({ page }) => {
  await page.goto('/settings/');
  await page.getByTestId('settings-group-data-toggle').click({ timeout: 15_000 });
  await page.getByRole('link', { name: 'Open it on the Trips page.' }).click();
  await expect(page.getByTestId('open-backup')).toBeVisible({ timeout: 15_000 });
});
