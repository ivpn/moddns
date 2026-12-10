import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useIdentityVerification } from '@/hooks/useIdentityVerification';
import { CODE_USED_MESSAGE } from '@/lib/authToasts';
import { reauthErrorMessage, ReauthCodeUsedError } from '@/lib/reauth';

vi.mock('@/api/api', () => ({
    default: { Client: { accountsApi: { apiV1AccountsReauthPost: vi.fn() } } },
}));

import api from '@/api/api';

const reauthPost = vi.mocked(api.Client.accountsApi.apiV1AccountsReauthPost);

const refusal = (status: number, error: string) =>
    Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status, data: { error } } });

function setup(verification: { currentPassword?: string; otp?: string; reauthToken?: string }) {
    const hook = renderHook(({ open }) => useIdentityVerification(open), { initialProps: { open: true } });
    act(() => hook.result.current.onChange(verification));
    return hook;
}

// specRef: api-endpoint-behaviour B15
describe('useIdentityVerification - reauth token', () => {
    beforeEach(() => {
        let issued = 0;
        reauthPost.mockReset().mockImplementation(() =>
            Promise.resolve({ data: { reauth_token: `issued-${++issued}`, expires_at: new Date(Date.now() + 300_000).toISOString() } } as never));
    });

    it('passes a passkey token through without a password exchange', async () => {
        const { result } = setup({ reauthToken: 'passkey-token', otp: '123456' });
        await expect(result.current.reauthToken('totp_disable')).resolves.toBe('passkey-token');
        expect(reauthPost).not.toHaveBeenCalled();
    });

    it('exchanges the password and code, and sends no code for an operation that checks it itself', async () => {
        const { result } = setup({ currentPassword: 'pw', otp: '123456' });
        await expect(result.current.reauthToken('email_change')).resolves.toBe('issued-1');
        await expect(result.current.reauthToken('totp_disable')).resolves.toBe('issued-2');
        expect(reauthPost.mock.calls).toEqual([
            [{ purpose: 'email_change', current_password: 'pw', otp: '123456' }],
            [{ purpose: 'totp_disable', current_password: 'pw' }],
        ]);
    });

    it('a new request after a success gets a new token', async () => {
        const { result } = setup({ currentPassword: 'pw' });
        await result.current.reauthToken('account_deletion');
        await expect(result.current.reauthToken('account_deletion')).resolves.toBe('issued-2');
    });

    it('a retry after a failure that left the token unused reuses it once', async () => {
        const { result } = setup({ currentPassword: 'pw', otp: '123456' });
        await result.current.reauthToken('account_deletion');
        act(() => result.current.requestFailed(refusal(400, 'invalid deletion code')));
        await expect(result.current.reauthToken('account_deletion')).resolves.toBe('issued-1');
        // A further token needs another exchange, and the code has been sent already.
        await expect(result.current.reauthToken('account_deletion')).rejects.toBeInstanceOf(ReauthCodeUsedError);
        expect(reauthPost).toHaveBeenCalledTimes(1);
    });

    it('a token of an operation that uses it up first is not reused after a failure', async () => {
        const { result } = setup({ currentPassword: 'pw' });
        await result.current.reauthToken('passkey_add');
        act(() => result.current.requestFailed(new Error('Passkey addition was cancelled or timed out.')));
        await expect(result.current.reauthToken('passkey_add')).resolves.toBe('issued-2');
    });

    it('a token the server refused is not reused', async () => {
        const { result } = setup({ currentPassword: 'pw' });
        await result.current.reauthToken('account_deletion');
        act(() => result.current.requestFailed(refusal(400, 'invalid reauth token')));
        await expect(result.current.reauthToken('account_deletion')).resolves.toBe('issued-2');
    });

    it('a token is not reused for another purpose, password or code', async () => {
        const hook = setup({ currentPassword: 'pw', otp: '123456' });
        await hook.result.current.reauthToken('email_change');
        act(() => hook.result.current.requestFailed(refusal(400, 'new email address is the same as the current one')));
        act(() => hook.result.current.onChange({ currentPassword: 'pw', otp: '654321' }));
        await expect(hook.result.current.reauthToken('email_change')).resolves.toBe('issued-2');
    });

    it('a refused password exchange leaves nothing to reuse', async () => {
        const { result } = setup({ currentPassword: 'pw' });
        await result.current.reauthToken('sessions_delete');
        reauthPost.mockRejectedValueOnce(refusal(400, 'invalid current password'));
        await expect(result.current.reauthToken('sessions_delete')).rejects.toThrow();
        act(() => result.current.requestFailed(refusal(400, 'invalid current password')));
        await expect(result.current.reauthToken('sessions_delete')).resolves.toBe('issued-2');
    });

    it('closing the fields drops a reusable token', async () => {
        const hook = setup({ currentPassword: 'pw' });
        await hook.result.current.reauthToken('password_set');
        act(() => hook.result.current.requestFailed(new Error('Network Error')));
        act(() => hook.result.current.onChange(null));
        act(() => hook.result.current.onChange({ currentPassword: 'pw' }));
        await expect(hook.result.current.reauthToken('password_set')).resolves.toBe('issued-2');
    });

    it('refuses without a verification', async () => {
        const { result } = renderHook(() => useIdentityVerification(true));
        await expect(result.current.reauthToken('profile_export')).rejects.toThrow('Verify your identity first.');
    });
});

/** The message a dialog shows for the error. */
const shown = (err: unknown) => reauthErrorMessage(err, 'fallback');

// specRef: api-endpoint-behaviour B15
describe('useIdentityVerification - a 2FA code is sent in one exchange only', () => {
    beforeEach(() => {
        let issued = 0;
        reauthPost.mockReset().mockImplementation(() =>
            Promise.resolve({ data: { reauth_token: `issued-${++issued}`, expires_at: new Date(Date.now() + 300_000).toISOString() } } as never));
    });

    it('a retry after a token was used up asks for a new code instead of sending the used one', async () => {
        const { result } = setup({ currentPassword: 'pw', otp: '123456' });
        await result.current.reauthToken('profile_export');
        const resetBefore = result.current.codeResetKey;
        act(() => result.current.requestFailed(refusal(500, 'internal error')));
        expect(result.current.codeResetKey).toBeGreaterThan(resetBefore);

        const err = await result.current.reauthToken('profile_export').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ReauthCodeUsedError);
        expect(shown(err)).toBe(CODE_USED_MESSAGE);
        expect(reauthPost).toHaveBeenCalledTimes(1);
    });

    it('a kept token past its reuse window is not replaced by exchanging the same code again', async () => {
        reauthPost.mockResolvedValueOnce({ data: { reauth_token: 'short', expires_at: new Date(Date.now() + 10_000).toISOString() } } as never);
        const { result } = setup({ currentPassword: 'pw', otp: '123456' });
        await result.current.reauthToken('email_change');
        act(() => result.current.requestFailed(refusal(400, 'email address already in use')));
        const resetBefore = result.current.codeResetKey;

        let err: unknown;
        await act(async () => { err = await result.current.reauthToken('email_change').catch((e: unknown) => e); });
        expect(shown(err)).toBe(CODE_USED_MESSAGE);
        expect(result.current.codeResetKey).toBeGreaterThan(resetBefore);
        expect(reauthPost).toHaveBeenCalledTimes(1);
    });

    it('a kept token still in its window is reused with the same code and the code stays', async () => {
        const { result } = setup({ currentPassword: 'pw', otp: '123456' });
        await result.current.reauthToken('email_change');
        const resetBefore = result.current.codeResetKey;
        act(() => result.current.requestFailed(refusal(400, 'email address already in use')));
        expect(result.current.codeResetKey).toBe(resetBefore);
        await expect(result.current.reauthToken('email_change')).resolves.toBe('issued-1');
        expect(reauthPost).toHaveBeenCalledTimes(1);
    });

    it('a code refused as wrong is cleared, and retyping it is refused without a request', async () => {
        reauthPost.mockRejectedValueOnce(refusal(400, 'invalid 2FA code'));
        const hook = setup({ currentPassword: 'pw', otp: '123456' });
        const first = await hook.result.current.reauthToken('passkey_delete').catch((e: unknown) => e);
        const resetBefore = hook.result.current.codeResetKey;
        act(() => hook.result.current.requestFailed(first));
        expect(hook.result.current.codeResetKey).toBeGreaterThan(resetBefore);
        act(() => hook.result.current.onChange({ currentPassword: 'pw', otp: '123 456' }));
        const err = await hook.result.current.reauthToken('passkey_delete').catch((e: unknown) => e);
        expect(shown(err)).toBe(CODE_USED_MESSAGE);
        expect(reauthPost).toHaveBeenCalledTimes(1);
    });

    it('codes are compared without group separators or case', async () => {
        const hook = setup({ currentPassword: 'pw', otp: 'abcde-fghjk' });
        await hook.result.current.reauthToken('profile_export');
        act(() => hook.result.current.requestFailed(refusal(500, 'internal error')));
        act(() => hook.result.current.onChange({ currentPassword: 'pw', otp: 'ABCDE FGHJK' }));
        await expect(hook.result.current.reauthToken('profile_export')).rejects.toBeInstanceOf(ReauthCodeUsedError);
        expect(reauthPost).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['a wrong password', refusal(400, 'invalid current password')],
        ['the reauth lock', refusal(429, 'reauth rate limited')],
        ['the 2FA lockout', refusal(429, 'too many failed 2FA attempts, try again later')],
        ['the route rate limit', refusal(429, 'rate limit exceeded')],
        ['a server error', refusal(500, 'internal error')],
        ['a proxy error', Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status: 502, data: '<html>Bad Gateway</html>' } })],
        ['an expired session', refusal(401, 'unauthorized')],
        ['a lost connection', Object.assign(new Error('Network Error'), { isAxiosError: true })],
    ])('the code survives %s, an answer that does not show the code was checked', async (_, refused) => {
        reauthPost.mockRejectedValueOnce(refused);
        const hook = setup({ currentPassword: 'wrong', otp: '123456' });
        const first = await hook.result.current.reauthToken('profile_import').catch((e: unknown) => e);
        const resetBefore = hook.result.current.codeResetKey;
        act(() => hook.result.current.requestFailed(first));
        expect(hook.result.current.codeResetKey).toBe(resetBefore);

        act(() => hook.result.current.onChange({ currentPassword: 'pw', otp: '123456' }));
        await expect(hook.result.current.reauthToken('profile_import')).resolves.toBe('issued-1');
        expect(reauthPost.mock.calls[1]).toEqual([{ purpose: 'profile_import', current_password: 'pw', otp: '123456' }]);
    });

    it('a fresh code after the reset is exchanged', async () => {
        const hook = setup({ currentPassword: 'pw', otp: '123456' });
        await hook.result.current.reauthToken('profile_export');
        act(() => hook.result.current.requestFailed(refusal(500, 'internal error')));
        act(() => hook.result.current.onChange({ currentPassword: 'pw', otp: '654321' }));
        await expect(hook.result.current.reauthToken('profile_export')).resolves.toBe('issued-2');
    });

    it('closing the dialog forgets the codes it sent', async () => {
        const hook = setup({ currentPassword: 'pw', otp: '123456' });
        await hook.result.current.reauthToken('profile_export');
        act(() => hook.result.current.requestFailed(refusal(500, 'internal error')));
        hook.rerender({ open: false });
        hook.rerender({ open: true });
        act(() => hook.result.current.onChange({ currentPassword: 'pw', otp: '123456' }));
        await expect(hook.result.current.reauthToken('profile_export')).resolves.toBe('issued-2');
    });

    it('an operation that checks the code itself does not spend it at the exchange', async () => {
        const { result } = setup({ currentPassword: 'pw', otp: '123456' });
        await result.current.reauthToken('totp_disable');
        const resetBefore = result.current.codeResetKey;
        act(() => result.current.requestFailed(refusal(400, 'invalid 2FA code')));
        expect(result.current.codeResetKey).toBe(resetBefore);
        await expect(result.current.reauthToken('totp_disable')).resolves.toBe('issued-2');
    });
});
