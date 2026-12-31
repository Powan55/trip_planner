import { anonTest as test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * Axe accessibility scan for the `/lists/documents` route. The moderate-or-higher gate catches
 * duplicate landmark names (#708); lower-impact findings remain advisory. Signs in with a real
 * Trip Token. Scanned in BOTH states: the freshly-seeded template (all unchecked) and a
 * partially-checked-with-note state
 * (proves the line-through/checked styling and the note input introduce no new violation).
 */

async function gotoAsTraveler(page: Page, path: string, token = 'Alex') {
  await page.addInitScript((t: string) => {
    window.localStorage.setItem('tripPlannerToken', t);
    window.localStorage.setItem('tripPlannerUserName', t);
    window.localStorage.setItem('nepal_japan_first_run_tour_seen', '1');
    window.localStorage.setItem('nepal_japan_install_hint_dismissed', '1'); // dismiss app-wide install toast (duration:Infinity poisons axe scans)
  }, token);
  await page.goto(path, { waitUntil: 'load' });
  await page
    .waitForFunction(
      () => !('serviceWorker' in navigator) || navigator.serviceWorker.controller !== null,
      null,
      { timeout: 15_000 },
    )
    .catch(() => {
      /* no SW / already stable — proceed */
    });
  await expect(page.locator('h1').first()).toBeVisible();
}

async function assertNoModerateOrHigher(page: Page, label: string, testInfo: import('@playwright/test').TestInfo) {
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((v) =>
    v.impact === 'moderate' || v.impact === 'serious' || v.impact === 'critical',
  );
  for (const v of results.violations) {
    const line = `[${v.impact ?? 'n/a'}] ${v.id}: ${v.help} (${v.nodes.length} node${v.nodes.length === 1 ? '' : 's'})`;
    testInfo.annotations.push({ type: `axe:${v.impact ?? 'unknown'}`, description: line });
    console.log(`  axe ${label} ${line}`);
  }
  expect(
    blocking,
    `moderate-or-higher a11y violations on ${label}: ${blocking.map((v) => `${v.id} [${v.impact}]`).join('; ')}`,
  ).toEqual([]);
}

test.describe('axe — /lists/documents template state (run twice for determinism)', () => {
  for (const run of [1, 2] as const) {
    test(`axe run ${run}: /lists/documents template state has zero moderate-or-higher violations`, async ({ page }, testInfo) => {
      await gotoAsTraveler(page, '/lists/documents/');
      await expect(page.getByTestId('docs-checklist')).toBeVisible();
      await assertNoModerateOrHigher(page, `/lists/documents template (run ${run})`, testInfo);
    });
  }
});

test.describe('axe — /lists/documents partially checked with a note', () => {
  test('checked items + a filled note introduce zero moderate-or-higher violations', async ({ page }, testInfo) => {
    await gotoAsTraveler(page, '/lists/documents/');
    await expect(page.getByTestId('docs-checklist')).toBeVisible();

    await page.getByTestId('docs-item-passport-validity').check();
    await page.getByTestId('docs-item-online-checkin').check();
    await page.getByTestId('docs-details-toggle-travel-insurance').click();
    const note = page.getByTestId('docs-note-travel-insurance');
    await note.fill('Policy #A-4471');
    await note.blur();

    await assertNoModerateOrHigher(page, '/lists/documents partially checked + note', testInfo);
  });
});
