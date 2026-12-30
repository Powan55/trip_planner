import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, seedTrip } from './fixtures';

/** A flight and a stay added on a small phone show up on /flights/, on paper and as tonight's stay. */

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test('add a flight and a two-night stay at 320px', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.setFixedTime(new Date('2027-02-01T15:00:00Z'));
  await seedTrip(page);
  await page.goto('/flights/', { waitUntil: 'load' });
  const bookings = page.getByTestId('trip-bookings');
  await expect(bookings.getByText('Nothing booked yet.')).toBeVisible({ timeout: 15_000 });

  await bookings.getByRole('button', { name: 'Add travel' }).click();
  const form = page.getByTestId('booking-form');
  await expect(form.getByLabel('Type')).toBeFocused();
  await form.locator('summary').click();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('alert')).toHaveText('Add a name to save.');
  await expect(form.getByLabel('Name *')).toBeFocused();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).include('[data-testid="trip-bookings"]').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations, JSON.stringify(axe.violations, null, 2)).toEqual([]);

  await form.getByLabel('Name *').fill('Fly to Merrow Bay');
  await form.getByLabel('Day', { exact: true }).selectOption('2027-03-15');
  await form.getByLabel('From').fill('Port Alder');
  await form.getByLabel('To', { exact: true }).fill('Merrow Bay');
  await form.getByLabel('Departs').fill('21:00');
  await form.getByLabel('Arrives').fill('12:45');
  await form.getByLabel('Arrival day').selectOption('Next day');
  await form.getByLabel('Arrival time zone').selectOption('Pacific/Chatham');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('alert')).toContainText('Arrives before it leaves');
  await form.getByLabel('Arrival day').selectOption('2 days later');
  await form.getByLabel('Booking reference').fill('LONGREFERENCEWITHOUTASPACE1234567890ABCD');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(bookings.getByRole('button', { name: 'Add travel' })).toBeFocused();

  await bookings.getByRole('button', { name: 'Add stay' }).click();
  await form.getByLabel('Name *').fill('Gull House');
  await form.getByLabel('Check-in day').selectOption('2027-03-10');
  await form.getByLabel('Check-out day').selectOption('2027-03-12');
  await form.getByLabel('Address').fill('4 Quay Street');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);

  await page.reload({ waitUntil: 'load' });
  const rows = bookings.getByRole('listitem');
  await expect(rows).toHaveCount(2, { timeout: 15_000 });
  await expect(rows.nth(0)).toContainText('Check-out Fri, Mar 12');
  await expect(rows.nth(1)).toContainText('Arrives 12:45 PM local time, 2 days later');
  await expect(rows.nth(1)).toContainText('Reference LONGREFERENCEWITHOUTASPACE1234567890ABCD');
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  for (const [day, there] of [['10', true], ['11', true], ['12', false]] as const) {
    await page.clock.setFixedTime(new Date(`2027-03-${day}T17:00:00Z`));
    await page.goto('/travel/', { waitUntil: 'load' });
    await expect(page.getByTestId('travel-sync-line')).toBeVisible({ timeout: 15_000 });
    const tonight = page.getByTestId('tonights-stay');
    if (there) await expect(tonight).toContainText('4 Quay Street');
    else await expect(tonight).toHaveCount(0);
  }

  await page.emulateMedia({ media: 'print' });
  await page.goto('/plan/', { waitUntil: 'load' });
  const block = page.getByTestId('print-itinerary').locator('.print-block');
  await expect(block).toContainText('Gull House', { timeout: 15_000 });
  await expect(block).toContainText('Reference LONGREFERENCEWITHOUTASPACE1234567890ABCD');
});
