import { test, expect, type Locator, type Page } from '@playwright/test';
import { registerMocks } from '../../mocks/registerMocks';
import { createMockBlocklists } from '../../mocks/apiMocks';

const BLOCKLISTS_ENDPOINT = /\/api\/v1\/blocklists(\/?|\?.*)$/i;
const NOW = new Date().toISOString();
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const STALE_SINCE = '2026-07-18T12:00:00Z';
const TOOLTIP = "No updates from the list's maintainer since Jul 18, 2026. The list is still active and keeps blocking.";
const LONG_DESC = 'Blocks ads, trackers and telemetry across many sites and apps. This description is long enough to fill every line the card offers, so clamping shows.';

function list(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    blocklist_id: id,
    name,
    description: LONG_DESC,
    entries: 1000,
    last_modified: NOW,
    homepage: 'https://example.com',
    kind: 'general',
    tags: ['hagezi'],
    ...extra,
  };
}

const staleGeneral = list('bl-stale', 'Stale Ad List', { stale: true, content_changed_at: STALE_SINCE, stale_after_days: 30 });
// Content changed 3 days ago but fetched just now: the card dates it by the content change.
const freshHashed = list('bl-fresh', 'Fresh Hashed List', { stale: false, content_changed_at: daysAgo(3), stale_after_days: 30 });

const allStaleNative = ['apple', 'samsung'].map((v) =>
  list(`hagezi_native_${v}`, v, { tags: ['hagezi', 'native'], stale: true, content_changed_at: STALE_SINCE }));
const mixedNative = [
  allStaleNative[0],
  list('hagezi_native_roku', 'roku', { tags: ['hagezi', 'native'], stale: false, content_changed_at: daysAgo(1) }),
];

const categoryLists = [
  list('cat-gambling-stale', 'Gambling List', { kind: 'category', category: 'gambling', tags: [], stale: true, content_changed_at: STALE_SINCE }),
  list('cat-dating-stale', 'Dating A', { kind: 'category', category: 'dating', tags: [], stale: true, content_changed_at: STALE_SINCE }),
  list('cat-dating-fresh', 'Dating B', { kind: 'category', category: 'dating', tags: [], stale: false, content_changed_at: daysAgo(2) }),
];
const securityStale = list('sec-stale', 'Threat List', { kind: 'security', tags: [], stale: true, content_changed_at: STALE_SINCE });

function catalog(native = allStaleNative) {
  return [...createMockBlocklists(), staleGeneral, freshHashed, ...native, ...categoryLists, securityStale];
}

async function setup(page: Page, blocklists: Record<string, unknown>[] = catalog()) {
  await registerMocks(page, { authenticated: true });
  await page.route(BLOCKLISTS_ENDPOINT, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(blocklists) }));
  await page.goto('/blocklists');
  await expect(page.getByTestId('blocklist-card').first()).toBeVisible();
}

const card = (page: Page, name: string) => page.getByTestId('blocklist-card').filter({ hasText: name });
const groupCard = (page: Page, name: string) => page.getByTestId('category-card').filter({ hasText: name });
const banner = (page: Page) => page.getByTestId('stale-blocklists-banner');

test.describe('@functional blocklists stale state', () => {
  // tableRef: api-endpoint-behaviour #H10
  test('marks only stale lists with a focusable badge that explains itself', async ({ page }) => {
    await setup(page);

    await expect(card(page, 'Stale Ad List').getByTestId('stale-badge')).toHaveText('Stale');
    await expect(card(page, 'Fresh Hashed List').getByTestId('stale-badge')).toHaveCount(0);
    await expect(card(page, 'Basic Protection').getByTestId('stale-badge')).toHaveCount(0);

    await card(page, 'Stale Ad List').getByTestId('stale-badge').focus();
    await expect(page.getByRole('tooltip')).toHaveText(TOOLTIP);
  });

  // tableRef: api-endpoint-behaviour #H10
  test('a group badge speaks for the whole category or group', async ({ page }) => {
    await setup(page);
    const nativeBadge = groupCard(page, 'Hagezi Native Trackers').getByTestId('stale-badge');
    await expect(nativeBadge).toBeVisible();
    await nativeBadge.focus();
    await expect(page.getByRole('tooltip')).toHaveText(
      'No list in this group has been updated since Jul 18, 2026. The group is still active and keeps blocking the domains it already contains.');

    await page.getByRole('tab', { name: 'Categories' }).click();
    await groupCard(page, 'Gambling').getByTestId('stale-badge').focus();
    await expect(page.getByRole('tooltip')).toHaveText(
      'No list in this category has been updated since Jul 18, 2026. The category is still active and keeps blocking the domains it already contains.');
  });

  // tableRef: api-endpoint-behaviour #H9
  test('dates Updated by the content change and sorts by it', async ({ page }) => {
    await setup(page);

    await expect(card(page, 'Fresh Hashed List').getByText('Updated 3 days ago').filter({ visible: true })).toBeVisible();
    const names = await page.getByTestId('blocklist-card')
      .evaluateAll((els) => els.map((el) => el.querySelector('.font-semibold')?.textContent?.trim()));
    // Lists with a known content change come first, newest first; lists not hashed yet follow.
    expect(names.slice(0, 2)).toEqual(['Fresh Hashed List', 'Stale Ad List']);
  });

  // tableRef: api-endpoint-behaviour #H10
  test('marks a group only when every member is stale', async ({ page }) => {
    await setup(page);
    await expect(groupCard(page, 'Hagezi Native Trackers').getByTestId('stale-badge')).toBeVisible();

    await page.getByRole('tab', { name: 'Categories' }).click();
    await expect(groupCard(page, 'Gambling').getByTestId('stale-badge')).toBeVisible();
    await expect(groupCard(page, 'Dating').getByTestId('stale-badge')).toHaveCount(0);
    await groupCard(page, 'Dating').getByRole('button', { name: /2 lists/ }).click();
    await expect(card(page, 'Dating A').getByTestId('stale-badge')).toBeVisible();
    await expect(card(page, 'Dating B').getByTestId('stale-badge')).toHaveCount(0);

    await page.getByRole('tab', { name: 'Security' }).click();
    await expect(card(page, 'Threat List').getByTestId('stale-badge')).toBeVisible();
  });

  // tableRef: api-endpoint-behaviour #H10
  test('a native group with one fresh vendor is not marked', async ({ page }) => {
    await setup(page, catalog(mixedNative));
    await expect(groupCard(page, 'Hagezi Native Trackers')).toBeVisible();
    await expect(groupCard(page, 'Hagezi Native Trackers').getByTestId('stale-badge')).toHaveCount(0);
  });

  // tableRef: api-endpoint-behaviour #H11
  test('banner shows on every tab and its dismissal survives a reload', async ({ page }) => {
    await setup(page);

    await expect(banner(page)).toContainText('About blocklist updates');
    for (const tab of ['Security', 'Categories', 'Services', 'Lists']) {
      await page.getByRole('tab', { name: tab }).click();
      await expect(banner(page)).toBeVisible();
    }

    await banner(page).getByRole('button', { name: 'Close' }).click();
    await expect(banner(page)).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('blocklist-card').first()).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    expect(await page.evaluate(() =>
      JSON.parse(localStorage.getItem('moddns-storage') ?? '{}')?.state?.staleBlocklistsBannerDismissed)).toBe(true);
  });

  // tableRef: api-endpoint-behaviour #H11
  test('no banner while every list is fresh', async ({ page }) => {
    await setup(page, [...createMockBlocklists(), freshHashed]);
    await expect(page.getByRole('tab', { name: 'Lists' })).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByTestId('stale-badge')).toHaveCount(0);
  });

  // tableRef: api-endpoint-behaviour #H11
  test('Learn more opens the FAQ item through its anchor', async ({ page }) => {
    await setup(page);
    await banner(page).getByRole('link', { name: 'Learn more' }).click();
    await expect(page).toHaveURL(/\/faq#stale-blocklists$/);
    const entry = page.locator('#stale-blocklists');
    await expect(entry).toBeInViewport();
    await expect(entry).toContainText('Is a Stale blocklist still protecting me?');
    await expect(entry.getByTestId('faq-answer')).toContainText('A Stale list keeps working.');
  });
});

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  expect(b).not.toBeNull();
  return b!;
}

// Desktop, tablet and phone widths; run once per engine (Chromium desktop + WebKit iPhone).
const VIEWPORTS = [
  { width: 390, height: 844, label: 'phone' },
  { width: 768, height: 1024, label: 'tablet-portrait' },
  { width: 1024, height: 768, label: 'tablet-landscape' },
  { width: 1280, height: 900, label: 'laptop' },
  { width: 1600, height: 1000, label: 'desktop' },
];

for (const vp of VIEWPORTS) {
  test.describe(`@layout stale badge line (${vp.label})`, { tag: ['@desktop', '@ios'] }, () => {
    // tableRef: api-endpoint-behaviour #H10
    test('stale cards keep the grid height and the badge sits in the bottom-left corner', async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setup(page);

      const stale = card(page, 'Stale Ad List');
      const fresh = card(page, 'Fresh Hashed List');
      const staleBox = await box(stale);
      const freshBox = await box(fresh);
      expect(staleBox.height).toBe(freshBox.height);

      const badge = await box(stale.getByTestId('stale-badge'));
      const footer = (c: Locator) => c.getByText(/^Updated /).filter({ visible: true });
      const updated = await box(footer(stale));
      const entries = await box(stale.getByText(/entries$/).filter({ visible: true }));
      expect(badge.x).toBeGreaterThanOrEqual(staleBox.x);
      if (vp.width < 1024) {
        // Two-row footer (below lg): the badge leads the entries row, above the homepage button and Updated.
        expect(badge.y + badge.height).toBeLessThanOrEqual(updated.y);
        expect(Math.abs(badge.y + badge.height / 2 - (entries.y + entries.height / 2))).toBeLessThanOrEqual(2);
        expect(badge.x + badge.width).toBeLessThan(entries.x);
      } else {
        // One-row footer: the badge gets its own line above it.
        expect(badge.y + badge.height).toBeLessThanOrEqual(Math.min(updated.y, entries.y));
      }
      // The footer sits exactly where it does on a fresh card.
      const freshUpdated = await box(footer(fresh));
      expect(Math.abs((updated.y - staleBox.y) - (freshUpdated.y - freshBox.y))).toBeLessThan(0.5);

      const overflow = (c: Locator) => c.evaluate((el) => {
        const content = el.firstElementChild as HTMLElement;
        return content.scrollHeight - content.clientHeight;
      });
      expect(await overflow(stale)).toBeLessThanOrEqual(await overflow(fresh));
      expect(await overflow(groupCard(page, 'Hagezi Native Trackers'))).toBeLessThanOrEqual(await overflow(fresh));
      const groupBox = await box(groupCard(page, 'Hagezi Native Trackers'));
      expect(groupBox.height).toBe(freshBox.height);

      if (vp.width < 1024) {
        // The homepage button's touch target reaches up to the badge row; a tap on the
        // badge's bottom edge must still land on the badge.
        const hit = await stale.getByTestId('stale-badge').evaluate((el) => {
          // elementFromPoint only sees the viewport.
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 1));
        });
        expect(hit).toBe(true);
      }
    });
  });
}
