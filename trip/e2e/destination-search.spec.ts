import AxeBuilder from '@axe-core/playwright';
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

  await page.keyboard.press('Enter');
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
