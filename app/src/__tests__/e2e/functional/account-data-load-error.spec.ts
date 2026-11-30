import { test, expect, type Page } from '@playwright/test';
import { registerMocks } from '../../mocks/registerMocks';

// specRef: api-endpoint-behaviour G28
// A failed account or profile load is reported with a Retry, not shown as an account without profiles.

const PROFILES_LIST = /\/api\/v1\/profiles(\?.*)?$/i;
const ACCOUNT = /\/api\/v1\/accounts\/current(\?.*)?$/i;

// Registered after registerMocks so it takes precedence over its routes (Playwright matches the latest first).
async function failProfilesList(page: Page) {
  let calls = 0;
  await page.route(PROFILES_LIST, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    calls += 1;
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' });
  });
  return () => calls;
}

test.describe('Account data load failure', () => {
  test('setup page reports the failure instead of an empty profile list', async ({ page }) => {
    await registerMocks(page);
    const calls = await failProfilesList(page);

    await page.goto('/setup');

    const banner = page.getByTestId('account-data-load-error');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("We couldn't load your profiles.");
    await expect(banner.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(page.getByText('Profiles unavailable')).toBeVisible();
    await expect(page.getByText('Select profile')).toHaveCount(0);
    // One automatic retry before the failure is shown.
    expect(calls()).toBe(2);
  });

  test('Retry loads the profiles', async ({ page }) => {
    await registerMocks(page);
    await failProfilesList(page);

    await page.goto('/setup');
    const banner = page.getByTestId('account-data-load-error');
    await expect(banner).toBeVisible();

    await page.unroute(PROFILES_LIST);
    await banner.getByRole('button', { name: 'Retry' }).click();

    await expect(banner).toHaveCount(0);
    await expect(page.getByText('Profile 1').first()).toBeVisible();
    await expect(page.getByText('Profiles unavailable')).toHaveCount(0);
  });

  test('a failed account load keeps the profiles and reports the failure', async ({ page }) => {
    await registerMocks(page);
    let calls = 0;
    await page.route(ACCOUNT, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      calls += 1;
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' });
    });

    await page.goto('/setup');

    const banner = page.getByTestId('account-data-load-error');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("We couldn't load your account details.");
    await expect(page.getByText('Profile 1').first()).toBeVisible();
    expect(calls).toBe(2);

    await page.unroute(ACCOUNT);
    await banner.getByRole('button', { name: 'Retry' }).click();
    await expect(banner).toHaveCount(0);
  });

  test('home reports a failed account load', async ({ page }) => {
    await registerMocks(page);
    await page.route(ACCOUNT, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
        : route.fallback());

    await page.goto('/home');

    await expect(page.getByTestId('account-data-load-error')).toBeVisible();
    await expect(page.getByTestId('account-data-load-error').getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  test('a passing failure is retried without showing the banner', async ({ page }) => {
    await registerMocks(page);
    let calls = 0;
    await page.route(PROFILES_LIST, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      calls += 1;
      return calls === 1
        ? route.fulfill({ status: 502, contentType: 'application/json', body: '{}' })
        : route.fallback();
    });

    await page.goto('/setup');

    await expect(page.getByText('Profile 1').first()).toBeVisible();
    await expect(page.getByTestId('account-data-load-error')).toHaveCount(0);
    expect(calls).toBe(2);
  });
});
