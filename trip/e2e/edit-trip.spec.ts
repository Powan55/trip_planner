import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { stubRates, test, expect } from './fixtures';

const ID = '11111111-2222-4333-8444-555566667777';
const TRIP = {
  id: ID,
  name: 'Two weeks in the Andes',
  joinedAt: Date.UTC(2027, 0, 5),
  updatedAt: Date.UTC(2027, 0, 5),
  config: {
    start: '2027-05-01',
    end: '2027-05-09',
    destinations: ['Lima', 'Cusco'],
    vibe: 'none',
    currency: 'PEN',
    stops: [
      { date: '2027-05-01', city: 'Lima' },
      { date: '2027-05-05', city: 'Cusco' },
    ],
    updatedAt: 0,
  },
};
const day = (date: string, ...titles: string[]) => ({
  date,
  city: 'Lima',
  country: 'main',
  items: titles.map((title) => ({ id: title.toLowerCase().replace(/ /g, '-'), title, category: 'cultural' })),
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ({ trip, days }) => {
      if (localStorage.getItem('tripPlannerKnownTrips')) return;
      localStorage.setItem('tripPlannerKnownTrips', JSON.stringify([trip]));
      localStorage.setItem('tripPlannerActiveTrip', trip.id);
      localStorage.setItem(`trip:${trip.id}:itinerary`, JSON.stringify(days));
    },
    { trip: TRIP, days: [day('2027-05-01', 'Museum'), day('2027-05-08', 'Salt pans', 'Market')] },
  );
});

const bigText = (page: Page) => page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
async function tabTo(page: Page, testId: string, key = 'Tab') {
  for (let i = 0; i < 60; i++) {
    if (await page.evaluate((id) => (document.activeElement as HTMLElement | null)?.dataset.testid === id, testId)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${key} never reached ${testId}`);
}

test('cut a trip short and move a plan back in, with the keyboard at 320 px and 200% text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/trips/');
  await expect(page.getByTestId('trips-hub-edit-dates')).toBeVisible({ timeout: 15_000 });
  await bigText(page);
  await tabTo(page, 'trips-hub-edit-dates');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Edit trip' })).toBeFocused();

  await tabTo(page, 'trips-hub-create-end');
  await page.keyboard.type('05072027');
  await expect(page.getByTestId('trip-edit-outside')).toHaveText(
    '2 plans will be outside the dates. They are kept and listed on Plan.',
  );
  expect((await new AxeBuilder({ page }).include('[data-testid="trip-edit"]').analyze()).violations.map((v) => v.id)).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await tabTo(page, 'trip-edit-save');
  await page.keyboard.press('Enter');

  await page.waitForURL(/\/plan\/$/, { timeout: 15_000 });
  const outside = page.getByTestId('calendar-outside');
  await expect(outside).toContainText('Outside your trip dates', { timeout: 15_000 });
  await expect(outside.getByRole('button')).toHaveText(['Sat, May 8 · 2 plans']);
  await bigText(page);
  await tabTo(page, 'calendar-outside-2027-05-08');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Saturday, May 8, 2027' })).toBeFocused();
  await expect(page.getByTestId('calendar-quick-add')).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include('#itinerary').analyze()).violations.map((v) => v.id)).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  await tabTo(page, 'calendar-toolbar-overflow', 'Shift+Tab');
  await page.keyboard.press('Enter');
  await tabTo(page, 'calendar-select-toggle');
  await page.keyboard.press('Enter');
  await tabTo(page, 'calendar-item-select-market');
  await page.keyboard.press('Space');
  await tabTo(page, 'calendar-bulk-move-select', 'Shift+Tab');
  await page.keyboard.type('Fri');
  await expect(outside.getByRole('button')).toHaveText(['Sat, May 8 · 1 plan']);
  await page.reload();
  await expect(outside.getByRole('button')).toHaveText(['Sat, May 8 · 1 plan'], { timeout: 15_000 });
  await page.getByTestId('day-strip-2027-05-07').click();
  await expect(page.getByTestId('calendar-item-market')).toBeVisible();
});

test('a trip that moves takes its plans along', async ({ page }) => {
  await page.goto('/trips/');
  await page.getByTestId('trips-hub-edit-dates').click();
  await page.getByTestId('trips-hub-create-start').focus();
  await page.keyboard.type('05152027');
  await expect(page.getByTestId('trips-hub-create-end')).toHaveValue('2027-05-23');
  await expect(page.getByLabel('Move the plans too, 14 days later')).toBeChecked();
  await page.getByTestId('trip-edit-save').click();
  await page.waitForURL(/\/plan\/$/, { timeout: 15_000 });
  await expect(page.getByTestId('calendar-item-museum')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Saturday, May 15, 2027' })).toBeVisible();
  await expect(page.getByTestId('calendar-outside')).toHaveCount(0);
});

test('add a country and change its currency, with the keyboard at 320 px and 200% text', async ({ page }) => {
  await stubRates(page, { PEN: 3.7, BOB: 6.9, EUR: 0.9 });
  await page.route('https://geocoding-api.open-meteo.com/**', (route) =>
    route.fulfill({
      json: {
        results: [
          {
            name: 'La Paz', admin1: 'La Paz', country: 'Bolivia', country_code: 'BO', timezone: 'America/La_Paz',
            feature_code: 'PPLA', population: 812799, latitude: -16.5, longitude: -68.15,
          },
        ],
      },
    }),
  );
  await page.addInitScript(
    ([id, legs]) => {
      const trips = JSON.parse(localStorage.getItem('tripPlannerKnownTrips')!);
      const trip = trips.find((t: { id: string }) => t.id === id);
      if (trip.config.updatedAt === 0) trip.config = { ...trip.config, ...(legs as object) };
      localStorage.setItem('tripPlannerKnownTrips', JSON.stringify(trips));
      if (localStorage.getItem(`trip:${id}:budget`)) return;
      localStorage.setItem(`trip:${id}:budget`, JSON.stringify({ version: 1, homeCurrency: 'USD', legBudgets: { main: 1000 } }));
    },
    [ID, { stops: TRIP.config.stops.map((s) => ({ ...s, countryCode: 'PE', tz: 'America/Lima' })) }] as const,
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/trips/');
  await expect(page.getByTestId('trips-hub-edit-dates')).toBeVisible({ timeout: 15_000 });
  await bigText(page);
  await tabTo(page, 'trips-hub-edit-dates');
  await page.keyboard.press('Enter');

  await tabTo(page, 'trips-hub-create-destinations');
  await page.keyboard.type('La Paz');
  await expect(page.getByTestId('destination-options').getByRole('option')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('destination-when')).toHaveText(['Sat, May 1 – Tue, May 4', 'Wed, May 5 – Thu, May 6', 'Fri, May 7 – Sun, May 9']);
  await tabTo(page, 'trips-hub-create-currency');
  await page.keyboard.type('USD');
  await expect(page.getByTestId('trips-hub-create-currency-note')).toHaveText(/^The budget of 1,000 PEN becomes 270\.27 USD, at the rate of /);
  await tabTo(page, 'trips-hub-create-currency-BO');
  await page.keyboard.type('EUR');
  await expect(page.getByTestId('trips-hub-create-currency-BO')).toHaveValue('EUR');
  expect((await new AxeBuilder({ page }).include('[data-testid="trip-edit"]').analyze()).violations.map((v) => v.id)).toEqual([]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await tabTo(page, 'trip-edit-save');
  await page.keyboard.press('Enter');

  await page.waitForURL(/\/plan\/$/, { timeout: 15_000 });
  await page.goto('/money/');
  const sections = page.locator('[data-testid^="budget-leg-"][data-leg]');
  await expect(sections).toHaveCount(2, { timeout: 15_000 });
  await expect(sections.nth(0)).toContainText('Total budget (USD)');
  await expect(sections.nth(1)).toContainText('Total budget (EUR)');
  await expect(page.getByTestId('budget-leg-main-input')).toHaveValue('270.27');
});

for (const width of [320, 390]) {
  test(`the name of a trip has room next to its buttons at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/trips/');
    const row = page.getByTestId('trips-hub-row-1');
    const name = await row.getByText(TRIP.name).boundingBox();
    expect(name!.width).toBeGreaterThan(80);
    const link = (await row.getByRole('link').boundingBox())!;
    for (const button of await row.getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      const apart = box.x >= link.x + link.width || box.y >= link.y + link.height;
      expect(apart, (await button.textContent()) ?? '').toBe(true);
    }
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });
}
