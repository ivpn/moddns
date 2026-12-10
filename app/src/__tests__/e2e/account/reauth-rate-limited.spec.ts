import { test, expect, type Page } from '@playwright/test';
import { mockPasswordReauth, registerMocks, type PasswordReauthMock } from '../../mocks/registerMocks';
import { installWebAuthnCreateStub } from '../utils/webauthn';

const REAUTH_TOO_MANY_ATTEMPTS = "Too many attempts to confirm it's you. Please try again later.";

const account = {
  account_id: 'abc',
  email: 'user@example.com',
  email_verified: true,
  auth_methods: ['password', 'passkey'],
  mfa: { totp: { enabled: false } },
};

/** The account page with the password exchange locked (POST /accounts/reauth answers 429). */
async function setup(page: Page): Promise<PasswordReauthMock> {
  await installWebAuthnCreateStub(page);
  await registerMocks(page, { authenticated: true });
  // Registered after registerMocks: its /api/v1/ catch-all would otherwise answer first.
  const reauth = await mockPasswordReauth(page, { status: 429, error: 'reauth rate limited' });
  await page.route(/\/api\/v1\/accounts\/current(\/?|\?.*)$/i, route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) }));
  await page.route('**/api/v1/sub', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'active', plan: 'plus', active_until: '2027-01-01T00:00:00Z' }) }));
  await page.route('**/api/v1/webauthn/passkeys', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 'p1', created_at: '2026-01-01T00:00:00Z', user_verified: true }]) }));
  await page.goto('/account-preferences');
  return reauth;
}

async function confirmWithPassword(page: Page, dialogName: string | RegExp, submit: string | RegExp) {
  const dialog = page.getByRole('dialog', { name: dialogName });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Password', exact: true }).click();
  await dialog.getByLabel('Current password').fill('CurrentPass123!');
  await dialog.getByRole('button', { name: submit }).click();
  return dialog;
}

// The navigator.credentials stubs only take effect in Chromium; dialog flows are engine-agnostic.
// specRef: api-endpoint-behaviour B15
test.describe('Identity dialogs - password reauth locked', { tag: '@desktop' }, () => {
  // specRef: api-endpoint-behaviour B15, F8
  test('Delete passkey names the lock and stays open', async ({ page }) => {
    const reauth = await setup(page);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = await confirmWithPassword(page, 'Delete passkey', 'Delete passkey');

    await expect(page.locator('[data-sonner-toast]')).toContainText(REAUTH_TOO_MANY_ATTEMPTS);
    await expect(dialog).toBeVisible();
    expect(reauth.sent).toEqual([{ purpose: 'passkey_delete', current_password: 'CurrentPass123!' }]);
  });

  // specRef: api-endpoint-behaviour B15, F3
  test('Add passkey names the lock and stays open', async ({ page }) => {
    const reauth = await setup(page);
    await page.getByRole('button', { name: /Add Passkey/i }).click();
    const dialog = await confirmWithPassword(page, 'Add passkey', 'Continue');

    await expect(page.locator('[data-sonner-toast]')).toContainText(REAUTH_TOO_MANY_ATTEMPTS);
    await expect(dialog).toBeVisible();
    expect(reauth.sent).toEqual([{ purpose: 'passkey_add', current_password: 'CurrentPass123!' }]);
  });

  // specRef: api-endpoint-behaviour B15
  test('Export names the lock and stays open', async ({ page }) => {
    const reauth = await setup(page);
    await page.getByTestId('btn-export-profiles').click();
    const dialog = page.getByTestId('export-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Password', exact: true }).click();
    await dialog.getByLabel('Current password').fill('CurrentPass123!');
    await page.getByTestId('export-submit-btn').click();

    await expect(page.locator('[data-sonner-toast]')).toContainText(REAUTH_TOO_MANY_ATTEMPTS);
    await expect(dialog).toBeVisible();
    expect(reauth.sent).toEqual([{ purpose: 'profile_export', current_password: 'CurrentPass123!' }]);
  });

  // specRef: api-endpoint-behaviour B15
  test('Import names the lock and stays open', async ({ page }) => {
    const reauth = await setup(page);
    await page.getByTestId('btn-import-profiles').click();
    const dialog = page.getByTestId('import-dialog');
    await expect(dialog).toBeVisible();
    await page.locator('[data-testid="import-dropzone"] input[type="file"]').setInputFiles({
      name: 'test-export.moddns.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        schemaVersion: 1,
        kind: 'moddns-export',
        exportedAt: '2026-05-13T00:00:00Z',
        profiles: [{ profile_id: 'exported-1', name: 'Home', settings: { profile_id: 'exported-1', advanced: {}, logs: { enabled: false }, privacy: { default_rule: 'allow', blocklists_subdomains_rule: 'allow', blocklists: [] }, security: {}, statistics: { enabled: false }, custom_rules: [] } }],
      })),
    });
    await expect(page.getByTestId('import-submit-btn')).toBeVisible();
    await dialog.getByRole('button', { name: 'Password', exact: true }).click();
    await dialog.getByLabel('Current password').fill('CurrentPass123!');
    await page.getByTestId('import-submit-btn').click();

    await expect(page.locator('[data-sonner-toast]')).toContainText(REAUTH_TOO_MANY_ATTEMPTS);
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('reauth-error')).toBeHidden();
    expect(reauth.sent).toEqual([{ purpose: 'profile_import', current_password: 'CurrentPass123!' }]);
  });
});
