import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const row = (admin1: string, population: number, latitude: number, longitude: number, feature_code = 'PPL') => ({
  name: 'Springfield',
  admin1,
  country: 'United States',
  country_code: 'US',
  timezone: 'America/Chicago',
  feature_code,
  population,
  latitude,
  longitude,
});

test('picks a destination with the keyboard at 320 px and 200% text', async ({ page }) => {
  await page.route('https://geocoding-api.open-meteo.com/**', (route) =>
    route.fulfill({
      json: {
        results: [
          row('Missouri', 169176, 37.21533, -93.29824, 'PPLA2'),
          row('Illinois', 116250, 39.80172, -89.64371, 'PPLA'),
          row('Illinois', 0, 39.84, -89.67, 'AIRP'),
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/trips/');
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));

  await page.getByTestId('trips-hub-create-name').fill('Road trip');
  const box = page.getByTestId('trips-hub-create-destinations');
  await box.focus();
  await page.keyboard.type('Springfield');
  const options = page.getByTestId('destination-options').getByRole('option');
  await expect(options).toHaveCount(2);
  await expect(page.getByTestId('destination-status')).toHaveText('2 places found.');
  await expect(box).not.toHaveAttribute('aria-activedescendant');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('destination-options').getByRole('option', { selected: true })).toHaveText('Springfield Illinois, United States');
  await expect(options.nth(1)).toBeInViewport({ ratio: 1 });
  const hub = new AxeBuilder({ page }).include('[data-testid="trips-hub"]');
  expect((await hub.analyze()).violations.map((v) => v.id)).toEqual([]);
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await sideways()).toBeLessThanOrEqual(0);

  await page.keyboard.press('Enter');
  await page.keyboard.type('Nowhereville');
  await expect(options).toHaveCount(2);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('destination-chosen').getByRole('listitem')).toHaveText([
    'Springfield Illinois, United States',
    'Nowhereville Not found yet. No weather, map position or time zone until it is.',
  ]);
  expect((await hub.analyze()).violations.map((v) => v.id)).toEqual([]);
  expect(await sideways()).toBeLessThanOrEqual(0);

  await page.getByTestId('trips-hub-create').press('Enter');
  await page.waitForURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
  const trips = await page.evaluate(() => localStorage.getItem('tripPlannerKnownTrips'));
  expect(JSON.parse(trips!).find((t: { name: string }) => t.name === 'Road trip').config).toMatchObject({
    destinations: ['Springfield', 'Nowhereville'],
    stops: [
      { city: 'Springfield', tz: 'America/Chicago', countryCode: 'US', lat: 39.80172, lng: -89.64371 },
      { city: 'Nowhereville' },
    ],
  });
});

test.describe('with eight results', () => {
  const REGIONS = ['Missouri', 'Massachusetts', 'Illinois', 'Oregon', 'Ohio', 'Vermont', 'Virginia', 'Tennessee'];

  test.beforeEach(async ({ page }) => {
    await page.route('https://geocoding-api.open-meteo.com/**', (route) =>
      route.fulfill({ json: { results: REGIONS.map((region, i) => row(region, 1000, 30 + i, -90)) } }),
    );
    await page.goto('/trips/');
    await page.getByTestId('trips-hub-create-name').fill('Road trip');
    await page.getByTestId('trips-hub-create-destinations').focus();
    await page.keyboard.type('Springfield');
    await expect(page.getByTestId('destination-options').getByRole('option')).toHaveCount(8);
  });

  const chosen = (page: Page) => page.getByTestId('destination-chosen').getByRole('listitem');
  /** Sent without waiting for one another, on a slowed page. */
  const pressFast = async (page: Page, ...keys: string[]) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    await Promise.all(keys.map((key) => page.keyboard.press(key)));
  };

  test('Enter right after more typing keeps the typed name', async ({ page }) => {
    await pressFast(page, 'ArrowDown', 'x', 'Enter');
    await expect(chosen(page)).toHaveText([/^Springfieldx Not found yet/]);
  });

  test('a double Enter adds one place and does not create the trip', async ({ page }) => {
    await pressFast(page, 'ArrowDown', 'Enter', 'Enter');
    await expect(chosen(page)).toHaveText(['Springfield Missouri, United States']);
    await page.waitForTimeout(1000);
    await expect(chosen(page)).toHaveCount(1);
    await expect(page.getByTestId('trips-hub-create')).toHaveText('Create trip');
  });

  test('Tab moves on to the next control', async ({ page }) => {
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('destination-options')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Open-Meteo' })).toBeFocused();
  });
});
