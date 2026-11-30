import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, beforeEach, afterEach, beforeAll, vi } from 'vitest';
import { createMemoryRouter, MemoryRouter, RouterProvider, useNavigate } from 'react-router-dom';
import type { ModelProfile } from '@/api/client/api';
import { rootLoader, accountOptionalLoader, AccountCutoffGuard } from '@/App';
import api from '@/api/api';
import { useAppStore } from '@/store/general';
import { AUTH_KEY } from '@/lib/consts';
import { RETRY_DELAY_MS } from '@/lib/apiRetry';
import { toast } from 'sonner';
import AccountDataLoadErrorBanner from '@/components/errors/AccountDataLoadErrorBanner';
import ProfileDropdown from '@/pages/header/ProfileDropdown';

const PROFILE = { id: 'mongo-1', profile_id: 'dnscred1', name: 'Home' } as ModelProfile;
const ACCOUNT = { id: 'acc-1' };
const serverError = { response: { status: 500 } };
const networkError = { message: 'Network Error', code: 'ERR_NETWORK' };

function signedIn() {
    localStorage.clear();
    useAppStore.getState().resetAccountState();
    vi.restoreAllMocks();
    localStorage.setItem(AUTH_KEY, 'true');
}

// Runs a loader across the retry delay without waiting for real time.
async function runLoader<T>(loader: () => Promise<T>): Promise<T> {
    const result = loader();
    // Mark a rejection as handled now; the caller still receives it.
    result.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    return result;
}

function mockAccount() {
    return vi.spyOn(api.Client.accountsApi, 'apiV1AccountsCurrentGet').mockResolvedValue({ data: ACCOUNT } as never);
}

// specRef: api-endpoint-behaviour G28
describe('rootLoader when the profile list fails to load', () => {
    beforeEach(() => { signedIn(); vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('retries a 5xx once and loads the profiles', async () => {
        mockAccount();
        const get = vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet')
            .mockRejectedValueOnce(serverError)
            .mockResolvedValueOnce({ data: [PROFILE] } as never);

        const result = await runLoader(rootLoader);

        expect(get).toHaveBeenCalledTimes(2);
        expect(result).toMatchObject({ profiles: [PROFILE] });
        expect(useAppStore.getState().profiles).toEqual([PROFILE]);
        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });

    it('retries a network error once', async () => {
        mockAccount();
        const get = vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet')
            .mockRejectedValueOnce(networkError)
            .mockResolvedValueOnce({ data: [PROFILE] } as never);

        await runLoader(rootLoader);

        expect(get).toHaveBeenCalledTimes(2);
        expect(useAppStore.getState().profiles).toEqual([PROFILE]);
    });

    it('marks the load as failed when the retry fails too', async () => {
        mockAccount();
        const get = vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue(serverError);

        const result = await runLoader(rootLoader);

        expect(get).toHaveBeenCalledTimes(2);
        expect(result).toMatchObject({ account: ACCOUNT, profiles: [] });
        expect(useAppStore.getState().profilesLoadFailed).toBe(true);
    });

    it('does not retry a 429 and marks the load as failed', async () => {
        mockAccount();
        const get = vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue({ response: { status: 429 } });

        await runLoader(rootLoader);

        expect(get).toHaveBeenCalledTimes(1);
        expect(useAppStore.getState().profilesLoadFailed).toBe(true);
    });

    it('clears the failure once the profiles load', async () => {
        mockAccount();
        useAppStore.getState().setProfilesLoadFailed(true);
        vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockResolvedValue({ data: [PROFILE] } as never);

        await runLoader(rootLoader);

        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });

    it('keeps profiles it already holds and does not report a failure', async () => {
        mockAccount();
        useAppStore.getState().setProfiles([PROFILE]);
        vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue(serverError);

        const result = await runLoader(rootLoader);

        expect(result).toMatchObject({ profiles: [PROFILE] });
        expect(useAppStore.getState().profiles).toEqual([PROFILE]);
        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });

    it('ends the session when the profile list answers 401', async () => {
        mockAccount();
        vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue({ response: { status: 401 } });
        const events: string[] = [];
        const { subscribe } = await import('@/lib/eventBus');
        const unsubscribe = subscribe((ev) => events.push(ev.type));

        await runLoader(rootLoader).catch(() => undefined);
        unsubscribe();

        expect(events).toContain('auth/sessionExpired');
    });

    it('does not retry a request that was cancelled', async () => {
        mockAccount();
        const get = vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue({ code: 'ERR_CANCELED' });

        await runLoader(rootLoader);

        expect(get).toHaveBeenCalledTimes(1);
    });

    it('reports an account that really has no profiles as loaded', async () => {
        mockAccount();
        vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockResolvedValue({ data: [] } as never);

        await runLoader(rootLoader);

        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });
});

// specRef: api-endpoint-behaviour G28
describe('rootLoader when the account fails to load', () => {
    beforeEach(() => { signedIn(); vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    function mockProfiles() {
        return vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockResolvedValue({ data: [PROFILE] } as never);
    }

    it('retries a 5xx once and loads the account', async () => {
        mockProfiles();
        const get = vi.spyOn(api.Client.accountsApi, 'apiV1AccountsCurrentGet')
            .mockRejectedValueOnce(serverError)
            .mockResolvedValueOnce({ data: ACCOUNT } as never);

        const result = await runLoader(rootLoader);

        expect(get).toHaveBeenCalledTimes(2);
        expect(result).toMatchObject({ account: ACCOUNT, profiles: [PROFILE] });
        expect(useAppStore.getState().accountLoadFailed).toBe(false);
    });

    it('keeps the profiles and marks the account as failed when the retry fails too', async () => {
        mockProfiles();
        const get = vi.spyOn(api.Client.accountsApi, 'apiV1AccountsCurrentGet').mockRejectedValue(networkError);

        const result = await runLoader(rootLoader);

        expect(get).toHaveBeenCalledTimes(2);
        expect(result).toMatchObject({ account: null, profiles: [PROFILE] });
        expect(useAppStore.getState().profiles).toEqual([PROFILE]);
        expect(useAppStore.getState().activeProfile).toEqual(PROFILE);
        expect(useAppStore.getState().accountLoadFailed).toBe(true);
        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });

    it('marks both as failed when neither loads', async () => {
        vi.spyOn(api.Client.accountsApi, 'apiV1AccountsCurrentGet').mockRejectedValue(serverError);
        vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue(serverError);

        await runLoader(rootLoader);

        expect(useAppStore.getState().accountLoadFailed).toBe(true);
        expect(useAppStore.getState().profilesLoadFailed).toBe(true);
    });

    it('keeps an account it already holds and does not report a failure', async () => {
        mockProfiles();
        useAppStore.getState().setAccount(ACCOUNT as never);
        vi.spyOn(api.Client.accountsApi, 'apiV1AccountsCurrentGet').mockRejectedValue(serverError);

        const result = await runLoader(rootLoader);

        expect(result).toMatchObject({ account: ACCOUNT });
        expect(useAppStore.getState().accountLoadFailed).toBe(false);
    });

    it('does not retry a 429, marks the account as failed and says requests are limited', async () => {
        mockProfiles();
        const shown = vi.spyOn(toast, 'error').mockImplementation(() => 0 as never);
        const get = vi.spyOn(api.Client.accountsApi, 'apiV1AccountsCurrentGet').mockRejectedValue({ response: { status: 429 } });

        await runLoader(rootLoader);

        expect(get).toHaveBeenCalledTimes(1);
        expect(useAppStore.getState().accountLoadFailed).toBe(true);
        expect(shown).toHaveBeenCalledWith('Too many requests. Some features may be temporarily unavailable.');
    });

    it('ends the session when the account answers 401', async () => {
        mockProfiles();
        vi.spyOn(api.Client.accountsApi, 'apiV1AccountsCurrentGet').mockRejectedValue({ response: { status: 401 } });
        const events: string[] = [];
        const { subscribe } = await import('@/lib/eventBus');
        const unsubscribe = subscribe((ev) => events.push(ev.type));

        await runLoader(rootLoader).catch(() => undefined);
        unsubscribe();

        expect(events).toContain('auth/sessionExpired');
        expect(useAppStore.getState().accountLoadFailed).toBe(false);
    });

    it('writes nothing when the user logs out while the loader runs', async () => {
        mockProfiles();
        vi.spyOn(api.Client.accountsApi, 'apiV1AccountsCurrentGet').mockRejectedValue(serverError);

        const pending = rootLoader();
        useAppStore.getState().resetAccountState();
        await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
        await pending;

        expect(useAppStore.getState().accountLoadFailed).toBe(false);
        expect(useAppStore.getState().profiles).toEqual([]);
    });
});

// specRef: api-endpoint-behaviour G28
describe('accountOptionalLoader when the profile list fails to load', () => {
    beforeEach(() => { signedIn(); vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('retries a 5xx once and loads the profiles', async () => {
        mockAccount();
        const get = vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet')
            .mockRejectedValueOnce(serverError)
            .mockResolvedValueOnce({ data: [PROFILE] } as never);

        const result = await runLoader(accountOptionalLoader);

        expect(get).toHaveBeenCalledTimes(2);
        expect(result).toMatchObject({ profiles: [PROFILE] });
        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });

    it('marks the load as failed when the retry fails too', async () => {
        mockAccount();
        vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue(serverError);

        const result = await runLoader(accountOptionalLoader);

        expect(result).toMatchObject({ profiles: [] });
        expect(useAppStore.getState().profilesLoadFailed).toBe(true);
    });

    it('does not report a failure that arrives after logout', async () => {
        mockAccount();
        vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue(serverError);

        const loading = accountOptionalLoader();
        localStorage.removeItem(AUTH_KEY);
        useAppStore.getState().resetAccountState();
        await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
        await loading;

        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });

    it('marks a 429 as failed without retrying', async () => {
        const shown = vi.spyOn(toast, 'error').mockImplementation(() => 0 as never);
        mockAccount();
        const get = vi.spyOn(api.Client.profilesApi, 'apiV1ProfilesGet').mockRejectedValue({ response: { status: 429 } });

        await runLoader(accountOptionalLoader);

        expect(get).toHaveBeenCalledTimes(1);
        expect(useAppStore.getState().profilesLoadFailed).toBe(true);
        expect(shown).toHaveBeenCalledWith('Too many requests. Some features may be temporarily unavailable.');
    });
});

// specRef: api-endpoint-behaviour G28
describe('accountLoadFailed lifetime', () => {
    beforeEach(() => signedIn());

    it('is cleared when an account is stored', () => {
        useAppStore.getState().setAccountLoadFailed(true);
        useAppStore.getState().setAccount(ACCOUNT as never);
        expect(useAppStore.getState().accountLoadFailed).toBe(false);
    });

    it('is cleared at logout', () => {
        useAppStore.getState().setAccountLoadFailed(true);
        useAppStore.getState().resetAccountState();
        expect(useAppStore.getState().accountLoadFailed).toBe(false);
    });

    it('is not kept in browser storage', () => {
        useAppStore.getState().setAccountLoadFailed(true);
        expect(localStorage.getItem('moddns-storage') ?? '').not.toContain('accountLoadFailed');
    });
});

describe('profilesLoadFailed lifetime', () => {
    beforeEach(() => signedIn());

    it('is cleared when a profile list is stored', () => {
        useAppStore.getState().setProfilesLoadFailed(true);
        useAppStore.getState().setProfiles([PROFILE]);
        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });

    it('is cleared at logout', () => {
        useAppStore.getState().setProfilesLoadFailed(true);
        useAppStore.getState().resetAccountState();
        expect(useAppStore.getState().profilesLoadFailed).toBe(false);
    });

    it('is not kept in browser storage', () => {
        useAppStore.getState().setProfilesLoadFailed(true);
        expect(localStorage.getItem('moddns-storage') ?? '').not.toContain('profilesLoadFailed');
    });
});

// specRef: api-endpoint-behaviour G28
describe('AccountDataLoadErrorBanner', () => {
    beforeEach(() => signedIn());

    function renderWithLoader(loader: () => unknown) {
        const router = createMemoryRouter(
            [{ path: '/setup', loader, element: <AccountDataLoadErrorBanner /> }],
            { initialEntries: ['/setup'] },
        );
        return render(<RouterProvider router={router} />);
    }

    it('is hidden while the profiles load fine', async () => {
        renderWithLoader(() => null);
        await waitFor(() => expect(screen.queryByTestId('account-data-load-error')).toBeNull());
    });

    it('is hidden when profiles are on screen even if a refresh failed', async () => {
        useAppStore.getState().setProfiles([PROFILE]);
        useAppStore.getState().setProfilesLoadFailed(true);
        renderWithLoader(() => null);
        await waitFor(() => expect(screen.queryByTestId('account-data-load-error')).toBeNull());
    });

    it('reports a missing account when the profiles are fine', async () => {
        useAppStore.getState().setProfiles([PROFILE]);
        useAppStore.getState().setAccountLoadFailed(true);
        renderWithLoader(() => null);
        expect(await screen.findByTestId('account-data-load-error')).toHaveTextContent("We couldn't load your account details.");
    });

    it('names the profiles when both are missing', async () => {
        useAppStore.getState().setAccountLoadFailed(true);
        useAppStore.getState().setProfilesLoadFailed(true);
        renderWithLoader(() => null);
        expect(await screen.findByTestId('account-data-load-error')).toHaveTextContent("We couldn't load your profiles.");
    });

    it('is hidden when an account is held even if a refresh failed', async () => {
        useAppStore.getState().setAccount(ACCOUNT as never);
        useAppStore.getState().setAccountLoadFailed(true);
        renderWithLoader(() => null);
        await waitFor(() => expect(screen.queryByTestId('account-data-load-error')).toBeNull());
    });

    it('shows the error and re-runs the page loader on Retry', async () => {
        useAppStore.getState().setProfilesLoadFailed(true);
        const loader = vi.fn(() => null);
        renderWithLoader(loader);

        const banner = await screen.findByTestId('account-data-load-error');
        expect(banner).toHaveTextContent("We couldn't load your profiles.");
        expect(banner).toHaveAttribute('role', 'alert');
        const callsBefore = loader.mock.calls.length;

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

        await waitFor(() => expect(loader.mock.calls.length).toBe(callsBefore + 1));
    });
});

// specRef: api-endpoint-behaviour G28
describe('ProfileDropdown without profiles', () => {
    beforeAll(() => {
        if (!window.matchMedia) {
            window.matchMedia = ((q: string) => ({
                matches: false, media: q, addEventListener: () => { }, removeEventListener: () => { },
            })) as unknown as typeof window.matchMedia;
        }
    });
    beforeEach(() => signedIn());

    function renderDropdown() {
        const noop = () => { };
        return render(
            <MemoryRouter>
                <ProfileDropdown
                    profiles={[]}
                    currentProfile={null}
                    setActiveProfile={noop as unknown as (profile: ModelProfile | null) => void}
                    setProfiles={noop as unknown as (profiles: ModelProfile[]) => void}
                />
            </MemoryRouter>,
        );
    }

    it('says the profiles are unavailable when loading them failed', () => {
        useAppStore.getState().setProfilesLoadFailed(true);
        renderDropdown();
        expect(screen.getByText('Profiles unavailable')).toBeInTheDocument();
        expect(screen.queryByText('Select profile')).toBeNull();
    });

    it('keeps the usual placeholder otherwise', () => {
        renderDropdown();
        expect(screen.getByText('Select profile')).toBeInTheDocument();
    });
});

// specRef: api-endpoint-behaviour K6
describe('AccountCutoffGuard subscription status', () => {
    beforeEach(() => signedIn());

    function Nav() {
        const navigate = useNavigate();
        return <button onClick={() => navigate('/settings')}>go</button>;
    }

    function renderGuard() {
        return render(
            <MemoryRouter initialEntries={['/setup']}>
                <AccountCutoffGuard />
                <Nav />
            </MemoryRouter>,
        );
    }

    const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

    it('asks again at the next navigation after a 5xx', async () => {
        const get = vi.spyOn(api.Client.subscriptionApi, 'apiV1SubGet')
            .mockRejectedValueOnce(serverError)
            .mockResolvedValueOnce({ data: { status: 'active' } } as never);
        renderGuard();
        await flush();
        expect(get).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByText('go'));
        await flush();

        expect(get).toHaveBeenCalledTimes(2);
        expect(useAppStore.getState().subscriptionStatus).toBe('active');
    });

    it('drops an answer that arrives after logout', async () => {
        let answer: (value: unknown) => void = () => { };
        vi.spyOn(api.Client.subscriptionApi, 'apiV1SubGet')
            .mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
        renderGuard();
        await flush();

        act(() => { useAppStore.getState().resetAccountState(); });
        answer({ data: { status: 'inactive' } });
        await flush();

        expect(useAppStore.getState().subscriptionStatus).toBeNull();
    });

    it('does not ask again after a non-transient failure', async () => {
        const get = vi.spyOn(api.Client.subscriptionApi, 'apiV1SubGet').mockRejectedValue({ response: { status: 404 } });
        renderGuard();
        await flush();

        fireEvent.click(screen.getByText('go'));
        await flush();

        expect(get).toHaveBeenCalledTimes(1);
        expect(useAppStore.getState().subscriptionStatus).toBeNull();
    });
});
