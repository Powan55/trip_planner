import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const place = (name: string, admin1: string, country_code: string, timezone: string, latitude: number, longitude: number) => ({
  name, admin1, country_code, timezone, latitude, longitude, feature_code: 'PPLA', population: 900_000,
});
const PLACES = [
  place('Lima', 'Lima Province', 'PE', 'America/Lima', -12.04318, -77.02824),
  place('La Paz', 'La Paz Department', 'BO', 'America/La_Paz', -16.5, -68.15),
  place('Cusco', 'Cuzco Department', 'PE', 'America/Lima', -13.53188, -71.96701),
];

test.beforeEach(async ({ page }) => {
  await page.route('https://geocoding-api.open-meteo.com/**', (route) => {
    const name = new URL(route.request().url()).searchParams.get('name');
    return route.fulfill({ json: { results: PLACES.filter((p) => p.name === name) } });
  });
});

const home = (page: Page) => page.waitForURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
/** Presses Tab until this control has focus. */
async function tabTo(page: Page, id: string) {
  for (let i = 0; i < 40; i++) {
    if (await page.evaluate((want) => document.activeElement?.id === want, id)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${id}`);
}

test('two countries and back, with the keyboard at 320 px and 200% text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/trips/');
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));

  await page.getByTestId('trips-hub-create-name').focus();
  await page.keyboard.type('Andes');
  await tabTo(page, 'trips-hub-create-start');
  await page.keyboard.type('05012027');
  await tabTo(page, 'trips-hub-create-end');
  await page.keyboard.type('05092027');
  await tabTo(page, 'trips-hub-create-destinations');
  for (const { name } of PLACES) {
    await page.keyboard.type(name);
    await expect(page.getByTestId('destination-options').getByRole('option')).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
  }
  const when = page.getByTestId('destination-when');
  await expect(when).toHaveText(['Sat, May 1 – Mon, May 3', 'Tue, May 4 – Thu, May 6', 'Fri, May 7 – Sun, May 9']);

  await tabTo(page, 'trips-hub-create-destinations-days-0');
  await page.keyboard.type('5');
  await page.keyboard.press('Enter');
  await expect(when).toHaveText(['Sat, May 1 – Wed, May 5', 'Thu, May 6 – Fri, May 7', 'Sat, May 8 – Sun, May 9']);
  const up = page.getByRole('button', { name: 'Move Lima up' });
  await page.keyboard.press('Tab');
  await expect(up).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(up).toBeFocused();
  await expect(page.getByTestId('trips-hub-create')).toHaveText('Create trip');

  await expect(page.getByLabel('Peru')).toHaveValue('PEN');
  await expect(page.getByLabel('Bolivia')).toHaveValue('BOB');
  const hub = new AxeBuilder({ page }).include('[data-testid="trips-hub"]');
  expect((await hub.analyze()).violations.map((v) => v.id)).toEqual([]);
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(sideways).toBeLessThanOrEqual(0);

  await page.getByTestId('trips-hub-create').press('Enter');
  await home(page);
  await page.goto('/money/');
  await expect(page.getByRole('heading', { level: 3, name: / leg$/ })).toHaveText(['Peru leg', 'Bolivia leg']);
});

test('a trip without dates is listed as one after a reload', async ({ page }) => {
  await page.goto('/trips/');
  await page.getByTestId('trips-hub-create-name').fill('Someday');
  await page.getByTestId('trips-hub-create-undated').check();
  await expect(page.getByTestId('trips-hub-create-start')).toHaveCount(0);
  await page.getByTestId('trips-hub-create-destinations').fill('Lima, La Paz');
  await page.getByTestId('trips-hub-create').click();
  await home(page);
  await page.goto('/trips/');
  await page.reload();
  await expect(page.getByTestId('trips-hub-row-1')).toContainText(/Someday.*No dates yet · Joined/);
});
