import { test, expect } from '@playwright/test';
import { registerMocks } from '../../mocks/registerMocks';

// Viewports representative of iPad portrait/landscape and a small phone
const VIEWPORTS = [
  { width: 390, height: 844, label: 'phone' },
  { width: 834, height: 1112, label: 'ipad-portrait' },
  { width: 1112, height: 834, label: 'ipad-landscape' },
];

// Long strings to stress overflow
const LONG_NAME = 'UltraSuperMegaExtendedBlocklistNameWithoutSpacesToTestOverflowHandling1234567890';
const LONG_DESC = 'This description containsSupercalifragilisticexpialidociousWordsAndALongURLLikeHttps://ExampleVeryLongDomainNameThatShouldWrapProperlyAndNotOverflowEvenOnTabletViewports to verify wrapping and clamping work.';

async function registerLongBlocklists(page: import('@playwright/test').Page) {
  await registerMocks(page, { authenticated: true });
  await page.route(/\/api\/v1\/blocklists(\/?|\?.*)$/i, async (route) => {
    const body = JSON.stringify([
      {
        blocklist_id: 'long-one',
        name: LONG_NAME,
        description: LONG_DESC,
        homepage: 'https://example.com/this/is/a/very/long/path/that/should/wrap/properly/in/the/tooltip',
        entries: '123456',
        last_modified: new Date().toISOString(),
      },
      // Add a few normal lists to create a realistic grid
      ...Array.from({ length: 5 }).map((_, i) => ({
        blocklist_id: `normal-${i}`,
        name: `Normal ${i}`,
        description: 'Short description',
        homepage: 'https://example.com',
        entries: '100',
        last_modified: new Date().toISOString(),
      }))
    ]);
    await route.fulfill({ status: 200, contentType: 'application/json', body });
  });
}

// These tests set their own viewport, so the project's device descriptor is irrelevant;
// run once per engine (Chromium desktop + WebKit iPhone) instead of on every project.
for (const vp of VIEWPORTS) {
  test.describe(`@layout blocklists overflow (${vp.label})`, { tag: ['@desktop', '@ios'] }, () => {
    test.beforeEach(async ({ page }) => {
      await registerLongBlocklists(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });
    });

    test('long text does not cause horizontal overflow and Updated is on its own row', async ({ page }) => {
      await page.goto('/blocklists');
      const firstCard = page.getByTestId('blocklist-card').first();
      await expect(firstCard).toBeVisible();
      await page.waitForTimeout(150);

      const hasOverflowX = await page.evaluate(() => {
        const de = document.documentElement;
        const body = document.body;
        const maxScrollWidth = Math.max(de.scrollWidth, body.scrollWidth);
        const clientWidth = de.clientWidth;
        return maxScrollWidth > clientWidth + 1;
      });
      expect(hasOverflowX).toBeFalsy();

      // (Optional) visual regression currently disabled to reduce flakiness; enable when stable
      // if (['phone','ipad-portrait'].includes(vp.label)) {
      //   await expect(firstCard).toHaveScreenshot(`blocklist-card-${vp.label}.png`, { maxDiffPixels: 3000 });
      // }

      const entriesLocator = firstCard.locator('span', { hasText: /entries$/ }).first();
      const updatedLocator = firstCard.locator('span', { hasText: /^Updated / }).first();
      await expect(entriesLocator).toBeVisible();
      await expect(updatedLocator).toBeVisible();
      const [entriesBox, updatedBox] = await Promise.all([
        entriesLocator.boundingBox(),
        updatedLocator.boundingBox(),
      ]);
      expect(entriesBox).not.toBeNull();
      expect(updatedBox).not.toBeNull();
      if (entriesBox && updatedBox) {
        expect(updatedBox.y).toBeGreaterThan(entriesBox.y + entriesBox.height - 4);
      }

      const updatedTextAny = await firstCard.locator('text=/^Updated /').first().innerText();
      expect(updatedTextAny).toMatch(/^Updated (?:~)?/);
    });
  });
}

// Document-level scroll is masked by `overflow-x-hidden` on the app content wrapper,
// so a horizontally-overflowing inner container shows up as clipped content rather than
// a page scrollbar. This guards against that by asserting that no element extends past
// the viewport's right edge, across every blocklists tab.
test.describe('@layout blocklists no inner horizontal overflow', { tag: ['@desktop', '@ios'] }, () => {
  test.beforeEach(async ({ page }) => {
    await registerMocks(page, { authenticated: true });
    await page.setViewportSize({ width: 390, height: 844 });
  });

  async function maxRightOverflow(page: import('@playwright/test').Page): Promise<number> {
    return page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      let worst = 0;
      document.querySelectorAll('main *').forEach((el) => {
        const right = el.getBoundingClientRect().right;
        if (right - vw > worst) worst = right - vw;
      });
      return Math.round(worst);
    });
  }

  for (const tab of ['Lists', 'Categories', 'Services']) {
    test(`${tab} tab content stays within the viewport`, async ({ page }) => {
      await page.goto('/blocklists');
      await page.getByRole('tab', { name: tab }).click();
      await page.waitForTimeout(400);
      const overflow = await maxRightOverflow(page);
      expect(overflow).toBeLessThanOrEqual(1);
    });
  }
});

// Real lists have six-digit entry counts and dates like "Updated ~2 months ago". The
// card footers must show them in full at every grid width, including 4 columns.
test.describe('@layout blocklist card footers are not truncated', { tag: ['@desktop', '@ios'] }, () => {
  const DAY = 24 * 60 * 60 * 1000;
  const changed = new Date(Date.now() - 75 * DAY).toISOString();
  const list = (id: string, extra: Record<string, unknown> = {}) => ({
    blocklist_id: id,
    name: `List ${id}`,
    description: 'Blocks ads, trackers and telemetry across many sites and apps, long enough to fill the card.',
    homepage: 'https://example.com',
    entries: 412345,
    last_modified: changed,
    content_changed_at: changed,
    stale: true,
    stale_after_days: 30,
    kind: 'general',
    tags: [],
    ...extra,
  });
  const catalogs = {
    stale: [
      ...['a', 'b', 'c', 'd'].map((id) => list(id)),
      ...['apple', 'samsung'].map((v) => list(`hagezi_native_${v}`, { tags: ['hagezi', 'native'] })),
      ...['gambling', 'dating', 'gaming', 'drugs'].map((c) => list(`cat-${c}`, { kind: 'category', category: c })),
    ],
    fresh: [
      ...['a', 'b', 'c', 'd'].map((id) => list(id, { stale: false, content_changed_at: new Date().toISOString() })),
      ...['apple', 'samsung'].map((v) => list(`hagezi_native_${v}`, { tags: ['hagezi', 'native'], stale: false })),
      ...['gambling', 'dating', 'gaming', 'drugs'].map((c) => list(`cat-${c}`, { kind: 'category', category: c, stale: false })),
    ],
  };

  async function truncatedFooterText(page: import('@playwright/test').Page): Promise<string[]> {
    return page.evaluate(() => {
      const cards = document.querySelectorAll('[data-testid="blocklist-card"], [data-testid="category-card"]');
      const cut: string[] = [];
      cards.forEach((card) => {
        card.querySelectorAll('span').forEach((el) => {
          const text = el.textContent?.trim() ?? '';
          const visible = el.getClientRects().length > 0;
          if (!visible || !/entries|ago/.test(text)) return;
          const clippedX = el.scrollWidth > el.clientWidth + 1;
          const clippedY = el.getBoundingClientRect().bottom > card.getBoundingClientRect().bottom - 4;
          if (clippedX || clippedY) cut.push(text);
        });
      });
      return cut;
    });
  }

  for (const [kind, catalog] of Object.entries(catalogs)) {
    for (const width of [390, 768, 1024, 1280, 1440, 1600]) {
      test(`entries and update time fit at ${width}px (${kind})`, async ({ page }) => {
        await registerMocks(page, { authenticated: true });
        await page.route(/\/api\/v1\/blocklists(\/?|\?.*)$/i, (route) =>
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(catalog) }));
        await page.setViewportSize({ width, height: 1000 });
        await page.goto('/blocklists');
        await expect(page.getByTestId('blocklist-card').first()).toBeVisible();
        expect(await truncatedFooterText(page)).toEqual([]);

        await page.getByRole('tab', { name: 'Categories' }).click();
        await expect(page.getByTestId('category-card').first()).toBeVisible();
        expect(await truncatedFooterText(page)).toEqual([]);
      });
    }
  }
});
