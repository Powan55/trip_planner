import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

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
  await expect(page.getByRole('heading', { name: 'Edit dates' })).toBeFocused();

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
