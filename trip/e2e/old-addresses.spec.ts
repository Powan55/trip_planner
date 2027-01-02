import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import oldAddresses from '../lib/old-addresses.json';

/** Something only that screen's island draws. A new target without one fails here. */
const BODY: Record<string, string> = {
  '/lists/': 'packing-checklist',
  '/lists/documents/': 'preflight-checks',
  '/log/': 'visited-places-panel',
  '/settings/': 'settings-panel',
};

const ROWS = Object.entries(oldAddresses);

async function lands(page: Page, from: string, to: string) {
  await page.goto(`${from}?a=1#part`, { waitUntil: 'load' });
  await expect(page).toHaveURL(`${to}?a=1#part`);
  expect(BODY[to], `${to} has no anchor in this file`).toBeTruthy();
  await expect(page.getByTestId(BODY[to])).toBeVisible({ timeout: 20_000 });
}

test.describe('old addresses, answered by the host', () => {
  test.use({ serviceWorkers: 'block' });

  for (const [from, to] of ROWS) {
    test(`${from} goes to ${to}`, async ({ page, request }) => {
      for (const path of [from, from.slice(0, -1)]) {
        const res = await request.get(`${path}?a=1`, { maxRedirects: 0 });
        expect(res.status(), path).toBe(302);
        expect(res.headers().location, path).toBe(`${to}?a=1`);
      }
      await lands(page, from, to);
    });
  }
});

test.describe('old addresses, offline', () => {
  test('the worker answers every one of them', async ({ page, context }) => {
    expect(ROWS.length).toBeGreaterThan(0);
    await page.goto('/', { waitUntil: 'load' });
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    await context.setOffline(true);
    for (const [from, to] of ROWS) {
      await lands(page, from, to);
      await lands(page, from.slice(0, -1), to);
    }
    await context.setOffline(false);
  });
});
