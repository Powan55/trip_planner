import { test, expect, pinClock } from './fixtures';

test('skip link has a target when signed in, and is absent on the wall', async ({ page, browser }) => {
  await page.goto('/');
  await expect(page.locator('#main')).toBeAttached();
  await expect(page.locator('a[href="#main"]')).toHaveCount(1);

  const ctx = await browser.newContext();
  await pinClock(ctx);
  const wall = await ctx.newPage();
  await wall.goto('/');
  await expect(wall.locator('#main')).toHaveCount(0);
  await expect(wall.locator('a[href="#main"]')).toHaveCount(0);
  await ctx.close();
});

test('on phones the Plan, Map and Money titles are for screen readers only', async ({ page }) => {
  const title = page.locator('main h1');
  for (const path of ['/plan/', '/map/', '/money/']) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    await expect(title).toHaveCount(1);
    await expect(title).toBeVisible();
    expect((await page.locator('main > header, main > div > header').first().boundingBox())!.height).toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 1280, height: 800 });
    expect((await title.boundingBox())!.height).toBeGreaterThan(20);
  }
});
