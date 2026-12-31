import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const NOTE = 'Rain on the ruins, sun by noon';

test.beforeEach(async ({ page }) => {
  await page.route('https://geocoding-api.open-meteo.com/**', (route) =>
    route.fulfill({
      json: {
        results: [
          { name: 'Peru', country: 'Peru', country_code: 'PE', feature_code: 'PCLI', timezone: 'America/Lima', population: 34576665, latitude: -10, longitude: -75.25 },
          { name: 'Peru', admin1: 'Indiana', country: 'United States', country_code: 'US', feature_code: 'PPLA2', timezone: 'America/Indiana/Indianapolis', population: 11060, latitude: 40.75365, longitude: -86.06888 },
        ],
      },
    }),
  );
});

/** 200% text, with the wider letters of the fonts on other systems. */
const bigText = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
    document.documentElement.style.letterSpacing = '0.7px';
  });
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const violations = async (page: Page, inside: string) =>
  (await new AxeBuilder({ page }).include(inside).analyze()).violations.map((v) => v.id);
async function tabTo(page: Page, testId: string, key = 'Tab') {
  for (let i = 0; i < 60; i++) {
    if (await page.evaluate((id) => (document.activeElement as HTMLElement | null)?.dataset.testid === id, testId)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${key} never reached ${testId}`);
}

test('log an old trip, with the keyboard at 320 px and 200% text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/trips/');
  await expect(page.getByTestId('trips-hub-log')).toBeVisible({ timeout: 15_000 });
  await bigText(page);
  await tabTo(page, 'trips-hub-log');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Add an old trip' })).toBeFocused();

  await tabTo(page, 'trips-hub-create-destinations');
  await page.keyboard.type('Peru');
  await expect(page.getByRole('option')).toHaveText(['Peru Country', 'Peru Indiana, United States']);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await tabTo(page, 'log-trip-save');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Enter the year' })).toHaveText('Enter the year, like 2014.');
  await expect(page.getByTestId('log-trip-year')).toBeFocused();
  await expect(page.getByTestId('destination-name')).toHaveText('Peru Country');
  expect(await violations(page, '[data-testid="trips-hub"]')).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  await page.keyboard.type('2014');
  await tabTo(page, 'log-trip-note');
  await page.keyboard.type(NOTE);
  await tabTo(page, 'log-trip-save');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('trips-hub-status')).toHaveText('Added Peru, 2014.');
  const main = page.getByRole('button', { name: /^Peru 2014 · Peru/ });
  await expect(main).toBeFocused();
  expect(await violations(page, '[data-testid="trips-hub"]')).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  await page.reload();
  await expect(page.getByTestId('trips-hub-note-text-1')).toHaveText(NOTE, { timeout: 15_000 });
  await bigText(page);
  await main.press('Enter');
  await expect(page.getByRole('heading', { name: 'Edit Peru' })).toBeFocused();
  await expect(page.getByTestId('log-trip-year')).toHaveValue('2014');
  expect(await violations(page, '[data-testid="log-trip"]')).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await tabTo(page, 'log-trip-cancel');
  await page.keyboard.press('Enter');
  await expect(main).toBeFocused();
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('trip:')))).toEqual([]);

  await page.goto('/passport/');
  await expect(page.getByTestId('passport-stamp-Peru')).toBeVisible({ timeout: 15_000 });
});

test('an old trip has no chip on Home until it is opened', async ({ page }) => {
  await page.goto('/trips/');
  await page.getByTestId('trips-hub-log').click();
  await page.getByTestId('trips-hub-create-destinations').fill('Peru, 2014');
  await page.getByTestId('log-trip-save').click();
  await expect(page.getByTestId('trips-hub-status')).toHaveText('Added Peru, 2014.');

  await page.goto('/');
  const strip = page.getByTestId('home-trip-strip');
  await expect(strip.getByTestId('home-trip-chip-0')).toBeVisible({ timeout: 15_000 });
  await expect(strip).not.toContainText('Peru');

  await page.goto('/trips/');
  await page.getByTestId('trips-hub-row-1').getByRole('button').first().click();
  await page.getByTestId('log-trip-open').click();
  await page.waitForURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
  await expect(strip.locator('[aria-current="true"]')).toHaveText('Peru', { timeout: 15_000 });
});

test('deleting an old trip says so and leaves focus on the page', async ({ page }) => {
  await page.goto('/trips/');
  await page.getByTestId('trips-hub-log').click();
  await page.getByTestId('trips-hub-create-destinations').fill('UK, 2015');
  await page.getByTestId('log-trip-save').click();
  await expect(page.getByTestId('trips-hub-row-1')).toContainText('2015 · United Kingdom');
  await page.getByTestId('trips-hub-forget-1').press('Enter');
  await page.getByTestId('trips-hub-forget-action').press('Enter');
  await expect(page.getByTestId('trips-hub-status')).toHaveText('Deleted UK.');
  await expect(page.getByTestId('trips-hub-log')).toBeFocused();
});
