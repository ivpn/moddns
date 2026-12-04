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

      const isBelowLg = vp.width < 1024;
      if (isBelowLg) {
        const entriesLocator = firstCard.locator('span', { hasText: /entries$/ }).first();
        // Mobile/tablet Updated is inside the second row which is `.lg:hidden` parent
        const updatedLocator = firstCard.locator('.lg\\:hidden span', { hasText: /^Updated / }).first();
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
      } else {
        const updatedInline = firstCard.locator('.lg\\:inline', { hasText: /^Updated / }).first();
        await expect(updatedInline).toBeVisible();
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

// Real lists have six-digit entry counts and dates like "Updated ~2 months ago". The card
// footer keeps the develop layout (a long "Updated" may truncate, full text on hover); it must
// stay inside the fixed-height card, with the Stale badge above the bottom-left control.
test.describe('@layout blocklist card footers fit the card', { tag: ['@desktop', '@ios'] }, () => {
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
    // A stale and a fresh list card share a row with the Hagezi Native group card at
    // every multi-column width: three cards fit one row of the 3- and 4-column grids.
    mixed: [
      ...['a', 'b'].map((id, i) => list(id, i % 2 ? { stale: false, content_changed_at: new Date().toISOString() } : {})),
      ...['apple', 'samsung'].map((v) => list(`hagezi_native_${v}`, { tags: ['hagezi', 'native'] })),
      ...['gambling', 'dating', 'gaming', 'drugs'].map((c, i) => list(`cat-${c}`, { kind: 'category', category: c, stale: i % 2 === 0 })),
    ],
  };

  // The badge sits directly above the card's bottom-left control (lists toggle or homepage button).
  async function misplacedBadges(page: import('@playwright/test').Page): Promise<string[]> {
    return page.evaluate(() => {
      const bad: string[] = [];
      document.querySelectorAll('[data-testid="stale-badge"]').forEach((badge) => {
        if (badge.getClientRects().length === 0) return;
        const card = badge.closest('[data-testid="blocklist-card"], [data-testid="category-card"]');
        if (!card) return;
        const controls = Array.from(card.querySelectorAll('button')).filter(
          (b) => b !== badge && b.getAttribute('role') !== 'switch' && b.getClientRects().length > 0,
        );
        const control = controls[controls.length - 1];
        const b = badge.getBoundingClientRect();
        const c = control?.getBoundingClientRect();
        // Vertical position is the visible icon: below lg the homepage button keeps a 44px
        // touch target centred on its 16px row, so its box reaches above the icon.
        const icon = control?.querySelector('svg')?.getBoundingClientRect() ?? c;
        if (!c || !icon || b.bottom > icon.top + 1 || Math.abs(b.left - c.left) > 6) bad.push(card.textContent?.slice(0, 30) ?? '');
      });
      return bad;
    });
  }

  async function truncatedFooterText(page: import('@playwright/test').Page): Promise<string[]> {
    return page.evaluate(() => {
      const cards = document.querySelectorAll('[data-testid="blocklist-card"], [data-testid="category-card"]');
      const cut: string[] = [];
      cards.forEach((card) => {
        card.querySelectorAll('span').forEach((el) => {
          const text = el.textContent?.trim() ?? '';
          const visible = el.getClientRects().length > 0;
          if (!visible || !/entries|ago/.test(text)) return;
          if (el.getBoundingClientRect().bottom > card.getBoundingClientRect().bottom - 4) cut.push(text);
        });
      });
      return cut;
    });
  }

  // Cards in one grid row end their footer text on the same line, inside the card's padding box,
  // and a Stale badge sits at the same height in every card of the row.
  async function rowMisalignment(page: import('@playwright/test').Page): Promise<string[]> {
    return page.evaluate(() => {
      const rows = new Map<number, { name: string; text: number; badge: number | null }[]>();
      const bad: string[] = [];
      document.querySelectorAll<HTMLElement>('[data-testid="blocklist-card"], [data-testid="category-card"]').forEach((card) => {
        if (card.getClientRects().length === 0) return;
        const r = card.getBoundingClientRect();
        const footer = card.firstElementChild?.lastElementChild;
        if (!footer) return;
        // Visible ink only: text leaves and icons, not wrappers around a button's touch target.
        const leaves = Array.from(footer.querySelectorAll('span, svg')).filter((e) => e.getClientRects().length > 0 && (e.tagName.toLowerCase() === 'svg' || e.children.length === 0));
        const name = card.textContent?.slice(0, 30) ?? '';
        if (leaves.length === 0) {
          bad.push(`${name}: no visible footer text`);
          return;
        }
        const text = Math.max(...leaves.map((e) => e.getBoundingClientRect().bottom)) - r.top;
        const cs = getComputedStyle(card);
        const inner = r.height - parseFloat(cs.paddingBottom) - parseFloat(cs.borderBottomWidth);
        if (text > inner + 0.5) bad.push(`${name}: footer ${text - inner}px into the padding`);
        const badge = card.querySelector('[data-testid="stale-badge"]');
        const top = Math.round(r.top);
        rows.set(top, [...(rows.get(top) ?? []), { name, text, badge: badge ? badge.getBoundingClientRect().top - r.top : null }]);
      });
      rows.forEach((cards) => {
        const texts = cards.map((c) => c.text);
        if (Math.max(...texts) - Math.min(...texts) > 0.5) bad.push(`footers ${texts.join('/')}: ${cards.map((c) => c.name).join(' | ')}`);
        const badges = cards.map((c) => c.badge).filter((b): b is number => b !== null);
        if (badges.length && Math.max(...badges) - Math.min(...badges) > 0.5) bad.push(`badges ${badges.join('/')}`);
      });
      return bad;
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
        expect(await misplacedBadges(page)).toEqual([]);
        expect(await rowMisalignment(page)).toEqual([]);

        await page.getByRole('tab', { name: 'Categories' }).click();
        await expect(page.getByTestId('category-card').first()).toBeVisible();
        expect(await truncatedFooterText(page)).toEqual([]);
        expect(await misplacedBadges(page)).toEqual([]);
        expect(await rowMisalignment(page)).toEqual([]);
      });
    }
  }
});
