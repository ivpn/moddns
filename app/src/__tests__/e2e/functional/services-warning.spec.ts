import { test, expect } from '@playwright/test';
import { registerMocks } from '../../mocks/registerMocks';
import { createMockProfiles } from '../../mocks/apiMocks';

const SERVICES_ENDPOINT = /\/api\/v1\/services(\/?|\?.*)$/i;
const PROFILE_SERVICES_ENDPOINT = /\/api\/v1\/profiles\/p1\/services(\/?|\?.*)$/i;

const WARNING =
  "Blocks Cloudflare's whole network, including the many websites it serves. A large part of the web will stop loading.";

const SERVICES = [
  { id: 'google', name: 'Google', logo_key: 'google', asns: [15169] },
  { id: 'cloudflare', name: 'Cloudflare', logo_key: 'cloudflare', asns: [13335, 14789], warning: WARNING },
];

test.describe('services catalog warning', () => {
  test.beforeEach(async ({ page }) => {
    await registerMocks(page, { authenticated: true, customProfiles: createMockProfiles(1, {}, ['bl-basic']) });
    await page.route(SERVICES_ENDPOINT, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ services: SERVICES }) }),
    );
    await page.goto('/blocklists');
    await page.getByRole('tab', { name: 'Services' }).click();
  });

  test('only the service with a warning shows the icon, and its tooltip carries the text', async ({ page, isMobile }) => {
    const cards = page.getByTestId('service-card');
    const cloudflare = cards.filter({ hasText: 'Cloudflare' });
    const google = cards.filter({ hasText: 'Google' });

    await expect(cloudflare.getByRole('img', { name: 'Cloudflare logo' })).toBeVisible();
    await expect(google.getByTestId('service-warning')).toHaveCount(0);

    const icon = cloudflare.getByRole('button', { name: `Cloudflare warning: ${WARNING}` });
    await expect(icon).toBeVisible();

    if (isMobile) {
      await icon.tap();
    } else {
      await icon.hover();
    }
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toHaveText(WARNING);

    const box = await tooltip.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  });

  test('activating the warning icon does not toggle the service; the switch does', async ({ page, isMobile }) => {
    const posts: string[][] = [];
    await page.route(PROFILE_SERVICES_ENDPOINT, (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts.push(route.request().postDataJSON().service_ids);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    const cloudflare = page.getByTestId('service-card').filter({ hasText: 'Cloudflare' });
    const icon = cloudflare.getByTestId('service-warning');
    if (isMobile) {
      await icon.tap();
    } else {
      await icon.click();
    }
    const toggle = cloudflare.getByRole('switch');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(posts).toHaveLength(0);

    await toggle.click();
    await expect.poll(() => posts).toEqual([['cloudflare']]);
  });
});
