import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PasskeySettings from '@/pages/account_preferences/PasskeySettings';
import { useAppStore } from '@/store/general';
import type { ModelAccount } from '@/api/client/api';
import { CODE_USED_MESSAGE, REAUTH_AGAIN_MESSAGE, REAUTH_TOO_MANY_ATTEMPTS_MESSAGE } from '@/lib/authToasts';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('@simplewebauthn/browser', () => ({
    browserSupportsWebAuthn: () => true,
    platformAuthenticatorIsAvailable: vi.fn(),
    startRegistration: vi.fn(),
    startAuthentication: vi.fn(),
}));

vi.mock('@/api/api', () => ({
    default: {
        Client: {
            authApi: {
                apiV1WebauthnPasskeysGet: vi.fn(),
                apiV1WebauthnPasskeyIdDelete: vi.fn(),
            },
            accountsApi: { apiV1AccountsReauthPost: vi.fn() },
        },
    },
}));

vi.mock('@/lib/webauthn', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/webauthn')>()),
    beginPasskeyDeleteReauth: vi.fn(),
}));

import api from '@/api/api';
import { toast } from 'sonner';
import { beginPasskeyDeleteReauth } from '@/lib/webauthn';

const passkeysGet = vi.mocked(api.Client.authApi.apiV1WebauthnPasskeysGet);
const passkeyDelete = vi.mocked(api.Client.authApi.apiV1WebauthnPasskeyIdDelete);
const reauthPost = vi.mocked(api.Client.accountsApi.apiV1AccountsReauthPost);

const refusal = (status: number, error: string) =>
    Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status, data: { error } } });
const issued = (token: string) =>
    ({ data: { reauth_token: token, expires_at: new Date(Date.now() + 300_000).toISOString() } }) as never;

async function openDeleteDialog(totp: boolean) {
    useAppStore.setState({
        account: { account_id: 'a', auth_methods: ['password', 'passkey'], mfa: { totp: { enabled: totp } } } as unknown as ModelAccount,
        passkeys: [],
    });
    const user = userEvent.setup();
    render(<PasskeySettings />);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete passkey' });
    return { user, dialog };
}

// specRef: api-endpoint-behaviour B15, F8
describe('Delete passkey - refused identity checks', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        passkeysGet.mockResolvedValue({ data: [{ id: 'p1', created_at: '2026-01-01T00:00:00Z', user_verified: true }] } as never);
    });

    it('names the reauth lock and stays open', async () => {
        reauthPost.mockRejectedValue(refusal(429, 'reauth rate limited'));
        const { user, dialog } = await openDeleteDialog(false);
        await user.click(within(dialog).getByRole('button', { name: 'Password' }));
        await user.type(within(dialog).getByLabelText('Current password'), 'pw');
        await user.click(within(dialog).getByRole('button', { name: 'Delete passkey' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(REAUTH_TOO_MANY_ATTEMPTS_MESSAGE));
        expect(passkeyDelete).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog', { name: 'Delete passkey' })).toBeInTheDocument();
    });

    it('stays open after a refused deletion and asks for the passkey again', async () => {
        vi.mocked(beginPasskeyDeleteReauth).mockResolvedValue('passkey-token');
        passkeyDelete.mockRejectedValueOnce(refusal(400, 'invalid reauth token'));
        const { user, dialog } = await openDeleteDialog(false);
        await user.click(within(dialog).getByRole('button', { name: 'Passkey' }));
        await user.click(within(dialog).getByRole('button', { name: 'Verify with passkey' }));
        await within(dialog).findByRole('button', { name: 'Passkey verified' });
        await user.click(within(dialog).getByRole('button', { name: 'Delete passkey' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(REAUTH_AGAIN_MESSAGE));
        expect(screen.getByRole('dialog', { name: 'Delete passkey' })).toBeInTheDocument();
        expect(await within(dialog).findByRole('button', { name: 'Verify with passkey' })).toBeEnabled();
    });

    it('clears a used 2FA code after a failure and does not send it again', async () => {
        reauthPost.mockResolvedValue(issued('password-token'));
        passkeyDelete.mockRejectedValueOnce(refusal(500, 'internal error'));
        const { user, dialog } = await openDeleteDialog(true);
        await user.click(within(dialog).getByRole('button', { name: 'Password' }));
        await user.type(within(dialog).getByLabelText('Current password'), 'pw');
        await user.type(within(dialog).getByLabelText('2FA code'), '123456');
        await user.click(within(dialog).getByRole('button', { name: 'Delete passkey' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('internal error'));
        expect(screen.getByRole('dialog', { name: 'Delete passkey' })).toBeInTheDocument();
        await waitFor(() => expect(within(dialog).getByLabelText('2FA code')).toHaveValue(''));
        expect(within(dialog).getByLabelText('Current password')).toHaveValue('pw');
        expect(within(dialog).getByRole('button', { name: 'Delete passkey' })).toBeDisabled();

        await user.type(within(dialog).getByLabelText('2FA code'), '123456');
        await user.click(within(dialog).getByRole('button', { name: 'Delete passkey' }));
        await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith(CODE_USED_MESSAGE));
        expect(screen.getByRole('dialog', { name: 'Delete passkey' })).toBeInTheDocument();
        await waitFor(() => expect(within(dialog).getByLabelText('2FA code')).toHaveValue(''));

        await user.type(within(dialog).getByLabelText('2FA code'), '654321');
        passkeyDelete.mockResolvedValueOnce({} as never);
        await user.click(within(dialog).getByRole('button', { name: 'Delete passkey' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete passkey' })).not.toBeInTheDocument());
        expect(reauthPost.mock.calls.map(([body]) => body.otp)).toEqual(['123456', '654321']);
    });
});
