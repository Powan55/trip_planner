import type { BrowserContext, Page, Request } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { anonTest as test, assertConciergeWired, expect, seedTrip, settleAnimations } from './fixtures';
import { walkLazySections } from './walk-lazy';
import { HARBOUR_LOOP } from '../lib/__tests__/__fixtures__/harbour-loop';

/**
 * The demo trip, opened and left in a real browser. The storage and clock rules are proven per time
 * zone in lib/__tests__/demo.test.ts.
 */

const TILES = 'https://tiles.openfreemap.org';

// The worker's install competes with the page for connections, and only the offline test needs it.
test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', serviceWorkers: 'block' });

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    const opened: string[] = [];
    Object.assign(window, { openedDatabases: opened });
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      opened.push(name);
      return open(name, version);
    };
  });
  await context.route(`${TILES}/**`, (route) =>
    route.fulfill(
      new URL(route.request().url()).pathname === '/planet'
        ? { json: { tilejson: '3.0.0', tiles: [`${TILES}/planet/stub/{z}/{x}/{y}.pbf`], minzoom: 0, maxzoom: 14 } }
        : { contentType: 'application/x-protobuf', body: '' },
    ),
  );
});

/** Databases this page has opened. Photos and the sync libraries keep theirs outside the tab. */
const databases = (page: Page) =>
  page.evaluate(() => (window as unknown as { openedDatabases: string[] }).openedDatabases);

const today = (page: Page) => page.locator('#today-title');

const dayHeader = (page: Page) => page.getByTestId('today-panel').locator('header').first().innerText();

async function expectDemoHome(page: Page) {
  await expect(page.getByTestId('navbar-demo')).toBeVisible({ timeout: 20_000 });
  await expect(today(page)).toHaveText('Day 4—Coimbra', { timeout: 20_000 });
}

async function openFromLanding(page: Page) {
  await page.goto('/', { waitUntil: 'load' });
  await page.getByTestId('landing-cta-demo').click();
  await expectDemoHome(page);
}

/** A signed-in person with the Harbour Loop open and an edit still waiting to be sent. */
async function seedPerson(page: Page) {
  await page.addInitScript((outbox: string) => {
    if (window.sessionStorage.getItem('__e2e_person__')) return;
    window.sessionStorage.setItem('__e2e_person__', '1');
    const slots: Record<string, string> = {
      tripPlannerToken: 'Robin',
      tripPlannerUserName: 'Robin',
      tripPlannerSyncCode: '22222222-2222-4222-8222-222222222222',
      nepal_japan_first_run_tour_seen: '1',
      nepal_japan_install_hint_dismissed: '1',
      [outbox]: JSON.stringify({ version: 1, dirty: { itinerary: ['2027-03-16'] } }),
    };
    for (const [key, value] of Object.entries(slots)) window.localStorage.setItem(key, value);
  }, `trip:${HARBOUR_LOOP.meta.id}:syncOutbox`);
  await seedTrip(page);
}

async function openFromTrips(page: Page) {
  await page.goto('/trips/', { waitUntil: 'load' });
  await page.getByTestId('trips-demo').click();
  await expectDemoHome(page);
}

const demoSlot = (page: Page, slot: string) =>
  page.evaluate((key) => JSON.parse(window.sessionStorage.getItem(key) ?? 'null'), `demo:trip:demo:${slot}`);

async function counts(page: Page) {
  const plan = (await demoSlot(page, 'itinerary')) as { payload: { items: unknown[] }[] };
  const expenses = (await demoSlot(page, 'expenses')) as unknown[];
  return [plan.payload.reduce((n, day) => n + day.items.length, 0), expenses.length];
}

/** Every address asked for, from the next page load on: the page that opens the demo is not the demo. */
function recordFromNextPage(page: Page) {
  const urls: string[] = [];
  let on = false;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) on = true;
  });
  page.context().on('request', (request: Request) => {
    if (on) urls.push(request.url());
  });
  return urls;
}

function otherHosts(page: Page, urls: string[]) {
  const own = new URL(page.url()).origin;
  const origins = urls.filter((url) => /^https?:/.test(url)).map((url) => new URL(url).origin);
  return [...new Set(origins)].filter((origin) => origin !== own);
}

/** Every place the navigation offers, the map last: it is the one that may load tiles. */
async function walkDemo(page: Page, atEach: (route: string) => Promise<void>) {
  const linked: string[] = [];
  for (const [from, last] of [['/trips/', 'tab-bar-you'], ['/plan/', 'tab-bar-journal'], ['/lists/', 'lists-nav-documents']]) {
    await page.goto(from, { waitUntil: 'load' });
    await expect(page.getByTestId(last)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('navbar')).toBeVisible();
    linked.push(
      ...(await page
        .locator(':is([data-testid="navbar"], [data-testid="tab-bar"], [data-testid="plan-links"], [aria-label="Lists"]) a')
        .evaluateAll((links) => links.map((a) => new URL((a as HTMLAnchorElement).href).pathname))),
    );
  }
  const routes = [...new Set(linked)].filter((route) => route !== '/map/').sort();
  expect(routes).toEqual([
    '/', '/flights/', '/journal/', '/lists/', '/lists/documents/', '/log/', '/money/', '/plan/', '/recap/', '/settings/', '/share/', '/trips/',
  ]);
  for (const route of [...routes, '/map/']) {
    await page.goto(route, { waitUntil: 'load' });
    await expect(page.getByTestId('navbar-demo'), route).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('h1').first(), route).toBeVisible({ timeout: 20_000 });
    await walkLazySections(page);
    expect(await databases(page), route).toEqual([]);
    await atEach(route);
  }
  await page.goto('/travel/', { waitUntil: 'load' });
  await expect(page.getByTestId('travel-agenda')).toBeVisible({ timeout: 20_000 });
  expect(await databases(page), '/travel/').toEqual([]);
}

test('a visitor opens it by keyboard, changes it, starts over and leaves', async ({ page, context }) => {
  test.slow();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.getByTestId('landing-cta-login')).toBeFocused({ timeout: 20_000 });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('landing-cta-demo')).toBeFocused();
  await expect(page.getByTestId('landing-cta-demo')).toHaveAccessibleDescription(
    'No account needed. What you change stays in this tab.',
  );
  await page.keyboard.press('Enter');
  await expectDemoHome(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await counts(page)).toEqual([33, 12]);

  const first = page.getByTestId('today-done-toggle-d4-1');
  await first.focus();
  await page.keyboard.press('Space');
  await expect(first).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/money/', { waitUntil: 'load' });
  await page.getByTestId('budget-view-tab-expenses').click();
  await page.getByTestId('expense-log-open').click();
  await page.getByTestId('expense-amount-input').fill('7');
  await page.getByTestId('expense-category-food').click();
  await page.getByTestId('expense-save').click();
  await expect(page.getByTestId('expense-dialog')).toHaveCount(0);
  expect(await counts(page)).toEqual([33, 13]);

  await page.goto('/', { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await expectDemoHome(page);
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  expect(await counts(page)).toEqual([33, 13]);

  const other = await context.newPage();
  await other.goto('/', { waitUntil: 'load' });
  await expect(other.getByTestId('landing-page')).toBeVisible({ timeout: 20_000 });
  await other.close();

  await page.getByTestId('navbar-demo').click();
  await page.getByTestId('demo-start-over').click();
  await expectDemoHome(page);
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  expect(await counts(page)).toEqual([33, 12]);

  await page.goto('/settings/', { waitUntil: 'load' });
  await page.getByTestId('demo-leave').click();
  await expect(page.getByTestId('landing-page')).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => Object.keys(window.sessionStorage).filter((k) => /demo/i.test(k)))).toEqual([]);
  expect(await page.evaluate(() => Object.keys(window.localStorage).filter((k) => /Token|KnownTrips|^trip:/.test(k)))).toEqual([]);
});

/** What the demo must not show anywhere. */
const OFF = [
  /sign-out/,
  /^photo/,
  'concierge-trigger',
  'home-trip-strip',
  'home-bento-weather',
  'weather-card',
  'offline-banner',
  'trips-hub',
  'settings-panel',
  'ice-card',
];

test('no page asks another site for anything, except map tiles on the map', async ({ page }) => {
  test.slow();
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.getByTestId('landing-cta-demo')).toBeVisible({ timeout: 20_000 });
  const urls = recordFromNextPage(page);
  await page.getByTestId('landing-cta-demo').click();
  await expectDemoHome(page);
  await walkLazySections(page);

  await walkDemo(page, async (route) => {
    if (route === '/map/') {
      await expect.poll(() => otherHosts(page, urls), { timeout: 20_000 }).toEqual([TILES]);
    } else {
      expect(otherHosts(page, urls), route).toEqual([]);
    }
    for (const id of OFF) expect(await page.getByTestId(id).count(), `${id} on ${route}`).toBe(0);
    expect(await page.getByText('Trip Token').count(), route).toBe(0);
  });
  expect(otherHosts(page, urls)).toEqual([TILES]);
});

test("a signed-in person's own data is untouched", async ({ page }) => {
  await seedPerson(page);
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.getByTestId('navbar-brand')).toHaveText('Harbour Loop', { timeout: 20_000 });
  // Without the assistant in this build, its absence from the demo would mean nothing.
  await assertConciergeWired(page);
  await page.goto('/trips/', { waitUntil: 'load' });
  await expect(page.getByTestId('trips-demo')).toBeVisible({ timeout: 20_000 });
  const own = () => page.evaluate(() => Object.entries({ ...window.localStorage }).sort());
  const before = await own();
  expect(before.map(([key]) => key)).toContain(`trip:${HARBOUR_LOOP.meta.id}:syncOutbox`);

  await page.getByTestId('trips-demo').click();
  await expectDemoHome(page);
  await expect(page.getByTestId('concierge-trigger')).toHaveCount(0);
  await page.getByTestId('today-done-toggle-d4-1').click();
  await page.getByTestId('today-quick-add').fill('Buy postcards');
  await page.getByTestId('today-quick-add').press('Enter');
  await expect(page.getByTestId('today-panel')).toContainText('Buy postcards');
  expect(await own()).toEqual(before);

  await page.getByTestId('navbar-demo').click();
  await expect(page.getByTestId('trips-hub')).toHaveCount(0);
  await page.getByTestId('demo-leave').click();
  await expect(page.getByTestId('navbar-brand')).toHaveText('Harbour Loop', { timeout: 20_000 });
  await expect(page.getByTestId('navbar-demo')).toHaveCount(0);
  expect(await own()).toEqual(before);
});

test.describe('west of the trip', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  for (const [name, instant] of [
    ['the last day of February in a leap year', '2028-02-29T23:58:00Z'],
    ['New Year', '2026-12-31T23:58:00Z'],
  ]) {
    test(`it stays on day 4 past midnight: ${name}`, async ({ page }) => {
      await page.clock.install({ time: new Date(instant) });
      await openFromLanding(page);
      const day = await dayHeader(page);
      await page.clock.fastForward('05:00');
      const passed = await page.evaluate((day4) => new Date().toISOString().slice(0, 10) > day4, instant.slice(0, 10));
      expect(passed).toBe(true);
      await expect(today(page)).toHaveText('Day 4—Coimbra');
      expect(await dayHeader(page)).toBe(day);
      await page.reload({ waitUntil: 'load' });
      await expectDemoHome(page);
      expect(await dayHeader(page)).toBe(day);
    });
  }
});

test('an invitation opened in a demo tab shows the invitation', async ({ page }) => {
  await openFromLanding(page);
  await page.goto('/?trip=11111111-1111-4111-8111-111111111111', { waitUntil: 'load' });
  await expect(page.getByTestId('token-gate-invite')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('navbar-demo')).toHaveCount(0);
});

async function expectAxeClean(page: Page) {
  await settleAnimations(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => v.impact !== 'minor').map((v) => `${v.id} × ${v.nodes.length}`)).toEqual([]);
}

test('landing, Home and the panel are accessible, and no form offers a photo', async ({ page }) => {
  test.slow();
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.getByTestId('landing-cta-demo')).toBeVisible({ timeout: 20_000 });
  await expectAxeClean(page);
  await page.getByTestId('landing-cta-demo').click();
  await expectDemoHome(page);
  await walkLazySections(page);
  await expectAxeClean(page);

  await page.getByTestId('journal-write-prompt').click();
  await expect(page.getByTestId('journal-editor')).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);

  await page.goto('/money/', { waitUntil: 'load' });
  await page.getByTestId('budget-view-tab-expenses').click();
  await page.locator('[data-testid^="expense-item-edit-"]').first().click();
  await expect(page.getByTestId('expense-dialog')).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);

  await page.goto('/lists/documents/', { waitUntil: 'load' });
  await page.locator('[data-testid^="docs-details-toggle-"]').first().click();
  await expect(page.locator('[data-testid^="docs-note-"]').first()).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);

  for (const route of ['/trips/', '/settings/']) {
    await page.goto(route, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { level: 2, name: 'This is a demo' })).toBeVisible({ timeout: 20_000 });
    await expectAxeClean(page);
  }
});

test('its controls fit at 320px with text twice as large', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const controls = async (ids: string[]) => {
    const boxes = () => Promise.all(ids.map((id) => page.getByTestId(id).boundingBox()));
    for (const box of await boxes()) expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
    // The extra spacing stands in for wider fonts than this machine's.
    await page.addStyleTag({ content: 'html{font-size:200%}*{letter-spacing:.7px!important}' });
    await expect(page.locator('html')).toHaveCSS('font-size', '32px');
    await settleAnimations(page);
    for (const box of await boxes()) expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  };
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.getByTestId('landing-cta-demo')).toBeVisible({ timeout: 20_000 });
  await settleAnimations(page);
  await controls(['landing-cta-demo']);
  await page.getByTestId('landing-cta-demo').click();
  await expect(page.getByTestId('navbar-demo')).toBeVisible({ timeout: 20_000 });
  await page.goto('/trips/', { waitUntil: 'load' });
  await expect(page.getByTestId('demo-leave')).toBeVisible({ timeout: 20_000 });
  await controls(['navbar-demo', 'demo-start-over', 'demo-leave']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test.describe('when it cannot be loaded', () => {
  const breakFile = (context: BrowserContext) => context.route('**/demo-trip.json', (route) => route.abort());

  test('the landing page says so, and starting over keeps what was changed', async ({ page, context }) => {
    await breakFile(context);
    await page.goto('/', { waitUntil: 'load' });
    await page.getByTestId('landing-cta-demo').click();
    await expect(page.getByRole('alert').filter({ hasText: 'The demo could not open' })).toBeVisible();
    await expect(page.getByTestId('landing-cta-demo')).toBeEnabled();
    await context.unroute('**/demo-trip.json');
    await page.getByTestId('landing-cta-demo').click();
    await expectDemoHome(page);
    await page.getByTestId('today-done-toggle-d4-1').click();

    await breakFile(context);
    await page.getByTestId('navbar-demo').click();
    await page.getByTestId('demo-start-over').click();
    await expect(page.getByTestId('demo-error')).toContainText('could not start over');
    await page.goto('/', { waitUntil: 'load' });
    await expectDemoHome(page);
    await expect(page.getByTestId('today-done-toggle-d4-1')).toHaveAttribute('aria-pressed', 'true');
  });

  test('starting over with no room left ends on the landing page', async ({ page }) => {
    await openFromLanding(page);
    await page.getByTestId('navbar-demo').click();
    await expect(page.getByTestId('demo-start-over')).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'tripPlannerDemo') throw new DOMException('full', 'QuotaExceededError');
        set.call(this, key, value);
      };
    });
    await page.getByTestId('demo-start-over').click();
    await expect(page.getByTestId('landing-page')).toBeVisible({ timeout: 20_000 });
  });
});

test.describe('offline', () => {
  test.use({ serviceWorkers: 'allow' });

  test('it opens without a network after the first visit', async ({ page, context }) => {
    await page.goto('/', { waitUntil: 'load' });
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', null, { timeout: 25_000 });
    await expect(page.getByTestId('landing-cta-demo')).toBeVisible({ timeout: 20_000 });
    await context.setOffline(true);
    await page.getByTestId('landing-cta-demo').click();
    await expectDemoHome(page);
  });
});

test.describe('on a build with sync', { tag: '@firebase' }, () => {
  test.skip(!process.env.E2E_FIREBASE, 'needs the Firebase-configured CI build');

  test('a signed-in person sends nothing from the demo', async ({ page, context }) => {
    test.slow();
    await context.route(/googleapis\.com|firebaseapp\.com|firebaseio\.com|gstatic\.com/, (route) => route.abort());
    await seedPerson(page);
    const before: string[] = [];
    page.on('request', (request) => before.push(request.url()));
    await page.goto('/trips/', { waitUntil: 'load' });
    await expect(page.getByTestId('trips-demo')).toBeVisible({ timeout: 20_000 });
    // The person's own page does call out, so silence afterwards means something.
    await expect.poll(() => before.some((url) => /googleapis\.com/.test(url)), { timeout: 20_000 }).toBe(true);
    expect(await databases(page)).not.toEqual([]);

    const urls = recordFromNextPage(page);
    await page.getByTestId('trips-demo').click();
    await expectDemoHome(page);
    await page.getByTestId('today-done-toggle-d4-1').click();
    await walkDemo(page, async (route) => {
      if (route !== '/map/') expect(otherHosts(page, urls), route).toEqual([]);
    });
    expect(otherHosts(page, urls).filter((origin) => origin !== TILES)).toEqual([]);
  });
});
