import { test, expect } from './fixtures';

// An installed app on a phone with a notch draws under the status bar. Force --safe-top and check
// that the header clears it, and that only the strip behind the clock stays once it has scrolled away.
test.use({ viewport: { width: 390, height: 844 } });

const STATUS_BAR = 59;

for (const path of ['/log/', '/plan/', '/nepal/']) {
  test(`the header and the content clear the status bar on ${path}`, async ({ page }) => {
    await page.goto(path, { waitUntil: 'load' });
    await page.addStyleTag({ content: `:root{--safe-top:${STATUS_BAR}px !important}` });
    const nav = page.getByTestId('navbar');
    await expect(nav).toBeVisible();
    await expect(page.locator('main h1').first()).toBeAttached();
    const navBox = (await nav.boundingBox())!;
    expect(navBox.y).toBe(0);
    const first = (await nav.locator('a:visible').first().boundingBox())!;
    expect(first.y).toBeGreaterThanOrEqual(STATUS_BAR);
    const main = (await page.locator('#main').boundingBox())!;
    expect(main.y).toBeGreaterThanOrEqual(navBox.y + navBox.height);

    await page.evaluate(() => window.scrollTo({ top: 600, behavior: 'instant' }));
    await page.waitForTimeout(300);
    expect((await nav.boundingBox())!.y).toBeLessThan(-400);
    const stuck = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('main *')]
        .filter((e) => getComputedStyle(e).position === 'sticky')
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.bottom > 0 && r.top < 200)
        .map((r) => r.top),
    );
    if (path === '/plan/') expect(stuck.length).toBeGreaterThan(0);
    for (const top of stuck) expect(top).toBeGreaterThanOrEqual(STATUS_BAR - 1);

    // The strip is opaque, and under every dialog.
    const strip = await page.evaluate(() => {
      const s = getComputedStyle(document.body, '::before');
      return { position: s.position, height: parseFloat(s.height), colour: s.backgroundColor };
    });
    expect(strip).toEqual({ position: 'fixed', height: STATUS_BAR + 2, colour: 'rgb(14, 27, 32)' });
  });
}

test('signed out, a legal page clears the status bar without a header', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto('/privacy/', { waitUntil: 'load' });
  await page.addStyleTag({ content: `:root{--safe-top:${STATUS_BAR}px !important}` });
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.getByTestId('navbar')).toHaveCount(0);
  expect((await page.locator('main').boundingBox())!.y).toBeGreaterThanOrEqual(STATUS_BAR);
  await context.close();
});
