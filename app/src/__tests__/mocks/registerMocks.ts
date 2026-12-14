import { type Page, type Route } from '@playwright/test';
import { createMockAccount, createMockProfiles, createMockBlocklists } from './apiMocks';
import type { ModelAccount, ModelProfile } from '@/api/client/api';
import { AUTH_KEY } from '@/lib/consts';

type DeepPartial<T> = T extends (infer U)[] ? DeepPartial<U>[] : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

export interface RegisterMocksOptions {
  authenticated?: boolean;
  profilesCount?: number;
  enableBlocklists?: string[];
  customProfiles?: DeepPartial<ModelProfile>[]; // allow tests to pass partial override objects
  accountOverride?: Partial<ReturnType<typeof createMockAccount>>;
  extraRoutes?: (page: Page) => Promise<void> | void;
  ensureActiveProfile?: boolean; // new option
}

/**
 * Unified test mock registration.
 * - Seeds auth localStorage when authenticated
 * - Stubs core API endpoints (account, profiles, blocklists, custom rules, logs)
 * - Provides catch-all to avoid network leakage during deterministic tests
 */
export async function registerMocks(page: Page, opts: RegisterMocksOptions = {}) {
  const {
    authenticated = true,
    profilesCount = 2,
    enableBlocklists = ['bl-basic'],
    customProfiles,
    accountOverride,
    extraRoutes,
    ensureActiveProfile = true
  } = opts;

  const baseAccount: ModelAccount = createMockAccount();
  const account: ModelAccount = { ...baseAccount, ...accountOverride };
  const profiles = (customProfiles as ModelProfile[] | undefined) || createMockProfiles(profilesCount, {}, enableBlocklists);
  const blocklists = createMockBlocklists();

  if (authenticated) {
    await page.addInitScript((key) => { localStorage.setItem(key as string, 'true'); }, AUTH_KEY);
  } else {
    await page.addInitScript((key) => { localStorage.removeItem(key as string); }, AUTH_KEY);
  }

  // Core endpoints
  // Logout endpoint should be available regardless of authenticated state so user can always attempt logout
  await page.route(/http?:\/\/[^\s]+\/api\/v1\/accounts\/logout(\/|\?|$)|\/api\/v1\/accounts\/logout(\/|\?|$)/i, (r: Route) => {
    const method = r.request().method();
    // Debug log for visibility during test runs (non-fatal)
    console.log('[MOCK] intercept logout', method, r.request().url());
    if (method === 'OPTIONS') {
      return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }, body: '' });
    }
    if (method === 'POST') {
      return r.fulfill({ status: 200, contentType: 'application/json'});
    }
    return r.continue();
  });
  await page.route(/\/api\/v1\/accounts\/current(\/?|\?.*)$/i, (r: Route) => r.fulfill({
    status: authenticated ? 200 : 401,
    contentType: 'application/json',
    body: authenticated ? JSON.stringify(account) : '{}'
  }));

  await page.route(/\/api\/v1\/profiles(\/?|\?.*)$/i, (r: Route) => r.fulfill({
    status: authenticated ? 200 : 401,
    contentType: 'application/json',
    body: authenticated ? JSON.stringify(profiles) : '[]'
  }));

  if (authenticated) {
    await page.route(/\/api\/v1\/blocklists(\/?|\?.*)$/i, (r: Route) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(blocklists) }));
    await page.route(/\/api\/v1\/custom-rules/i, (r: Route) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    await page.route(/\/api\/v1\/logs/i, (r: Route) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], next: null }) }));
  }

  // Ensure active profile is set in store if applicable
  if (ensureActiveProfile && authenticated) {
    await page.addInitScript((p) => {
      try {
        const parsed = JSON.parse(p as string);
        // Zustand store exposed? If not, try window.__APP_STORE__ pattern guard
        // @ts-expect-error - accessing test instrumentation on window
        const store = window.__APP_STORE__ || undefined;
        if (store?.setActiveProfile) {
          store.setActiveProfile(parsed[0] || null);
        } else {
          // Fallback: stash for app bootstrap to consume if instrumentation added later
          localStorage.setItem('__test_active_profile__', parsed[0]?.profile_id || '');
        }
      } catch { /* ignore */ }
    }, JSON.stringify(profiles));
  }

  // Benign default for the query-log device list so every consumer gets an empty
  // dropdown seed. Specs needing specific devices register their own route AFTER
  // registerMocks (wins by reverse-registration order). Logs routes in specs must
  // stay anchored (`/logs(\?|$)/`) so they never swallow this endpoint.
  await page.route(/\/api\/v1\/profiles\/[^/]+\/logs\/devices/i, (r: Route) => r.fulfill({
    status: 200, contentType: 'application/json', body: '[]',
  }));

  // Optional additional route registrations from caller
  if (extraRoutes) {
    await extraRoutes(page);
  }

  // Catch-all safety net
  await page.route(/\/api\/v1\//i, (r: Route) => {
    if (r.request().method() === 'GET') {
      if (authenticated) {
        const url = r.request().url();
        if (/\/api\/v1\/accounts\/current(\/?|\?.*)$/i.test(url)) {
          return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) });
        }
        if (/\/api\/v1\/profiles/i.test(url)) {
          return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(profiles) });
        }
        if (/\/api\/v1\/blocklists/i.test(url)) {
          return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(blocklists) });
        }
        return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
      return r.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
    }
    return r.continue();
  });
}

/** The token mockPasswordReauth issues. */
export const PASSWORD_REAUTH_TOKEN = 'password-token';

export interface PasswordReauthMock {
  /** Bodies of the POST /accounts/reauth requests, in order. */
  sent: { purpose: string; current_password: string; otp?: string }[];
}

/**
 * Answers POST /accounts/reauth (the password + 2FA code exchange for a reauth token) with
 * PASSWORD_REAUTH_TOKEN, or with `refusal` when given. Call AFTER registerMocks.
 */
export async function mockPasswordReauth(page: Page, refusal?: { status: number; error: string }): Promise<PasswordReauthMock> {
  const mock: PasswordReauthMock = { sent: [] };
  await page.route(/\/api\/v1\/accounts\/reauth(\/?|\?.*)$/i, (r: Route) => {
    if (r.request().method() !== 'POST') return r.fallback();
    mock.sent.push(r.request().postDataJSON());
    if (refusal) {
      return r.fulfill({ status: refusal.status, contentType: 'application/json', body: JSON.stringify({ error: refusal.error }) });
    }
    return r.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ reauth_token: PASSWORD_REAUTH_TOKEN, expires_at: new Date(Date.now() + 300_000).toISOString() }),
    });
  });
  return mock;
}

export interface StatisticsMockOptions {
  /** Response for GET /profiles/{id}/statistics; omit for a statistics-off answer. */
  statistics?: unknown;
  top?: { blocked?: unknown; resolved?: unknown };
  clients?: unknown;
  blocklists?: unknown;
  devices?: unknown;
}

/**
 * Routes for the Statistics page. Call AFTER registerMocks so they win over its catch-all
 * (later registrations take precedence in Playwright).
 */
export async function registerStatisticsMocks(page: Page, opts: StatisticsMockOptions = {}) {
  const json = (r: Route, body: unknown) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/api\/v1\/profiles\/[^/]+\/statistics/i, (r: Route) =>
    json(r, opts.statistics ?? { enabled: false, series: [], devices: [] }));
  await page.route(/\/api\/v1\/profiles\/[^/]+\/logs\/top\/domains/i, (r: Route) => {
    const kind = new URL(r.request().url()).searchParams.get('kind');
    return json(r, (kind === 'blocked' ? opts.top?.blocked : opts.top?.resolved) ?? { enabled: true, items: [] });
  });
  await page.route(/\/api\/v1\/profiles\/[^/]+\/logs\/top\/clients/i, (r: Route) =>
    json(r, opts.clients ?? { enabled: true, items: [] }));
  await page.route(/\/api\/v1\/profiles\/[^/]+\/logs\/top\/blocklists/i, (r: Route) =>
    json(r, opts.blocklists ?? { enabled: true, items: [] }));
  if (opts.devices) {
    await page.route(/\/api\/v1\/profiles\/[^/]+\/logs\/devices/i, (r: Route) => json(r, opts.devices));
  }
}
