import { describe, it, expect, vi, beforeEach } from 'vitest';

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
                apiV1WebauthnPasskeyAddBeginPost: vi.fn(),
                apiV1WebauthnPasskeyReauthBeginPost: vi.fn(),
                apiV1WebauthnLoginBeginPost: vi.fn(),
                apiV1WebauthnRegisterBeginPost: vi.fn(),
            },
        },
    },
}));

import api from '@/api/api';
import { addPasskeyToAccount, authenticateWithPasskey, beginPasskeyAddReauth, registerPasskey } from '@/lib/webauthn';
import { CODE_USED_MESSAGE, REAUTH_AGAIN_MESSAGE, REAUTH_TOO_MANY_ATTEMPTS_MESSAGE } from '@/lib/authToasts';
import { isReauthTokenRefusal, ReauthCodeUsedError } from '@/lib/reauth';

const refusal = (status: number, error: string) =>
    Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status, data: { error } } });

const GENERIC_429 = 'Too many requests. Please try again in a moment.';

// specRef: api-endpoint-behaviour B15, F3, F5
describe('webauthn - refused identity checks', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('adding a passkey names the reauth lock of the password exchange', async () => {
        await expect(addPasskeyToAccount(() => Promise.reject(refusal(429, 'reauth rate limited'))))
            .rejects.toThrow(REAUTH_TOO_MANY_ATTEMPTS_MESSAGE);
        expect(api.Client.authApi.apiV1WebauthnPasskeyAddBeginPost).not.toHaveBeenCalled();
    });

    it('adding a passkey keeps the generic text for another 429', async () => {
        vi.mocked(api.Client.authApi.apiV1WebauthnPasskeyAddBeginPost).mockRejectedValueOnce(refusal(429, 'rate limit exceeded'));
        await expect(addPasskeyToAccount(() => Promise.resolve('token'))).rejects.toThrow(GENERIC_429);
    });

    it('adding a passkey with a lapsed token asks to confirm again, still recognisable as a token refusal', async () => {
        vi.mocked(api.Client.authApi.apiV1WebauthnPasskeyAddBeginPost).mockRejectedValueOnce(refusal(400, 'invalid reauth token'));
        const err = await addPasskeyToAccount(() => Promise.resolve('token')).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe(REAUTH_AGAIN_MESSAGE);
        expect(isReauthTokenRefusal(err)).toBe(true);
    });

    it('adding a passkey with a used 2FA code asks for a new one', async () => {
        await expect(addPasskeyToAccount(() => Promise.reject(new ReauthCodeUsedError()))).rejects.toThrow(CODE_USED_MESSAGE);
    });

    it('a passkey reauth refused by the lock is named', async () => {
        vi.mocked(api.Client.authApi.apiV1WebauthnPasskeyReauthBeginPost).mockRejectedValueOnce(refusal(429, 'reauth rate limited'));
        await expect(beginPasskeyAddReauth()).rejects.toThrow(REAUTH_TOO_MANY_ATTEMPTS_MESSAGE);
    });

    it('signing up keeps the generic text for a 429', async () => {
        vi.mocked(api.Client.authApi.apiV1WebauthnRegisterBeginPost).mockRejectedValueOnce(refusal(429, 'rate limit exceeded'));
        await expect(registerPasskey('user@example.com', 'sub')).rejects.toThrow(GENERIC_429);
    });

    it('signing in keeps the session-limit case and the generic text for other 429s', async () => {
        const onSessionLimitReached = vi.fn();
        vi.mocked(api.Client.authApi.apiV1WebauthnLoginBeginPost)
            .mockRejectedValueOnce(refusal(429, 'maximum number of active sessions reached'))
            .mockRejectedValueOnce(refusal(429, 'rate limit exceeded'));
        await expect(authenticateWithPasskey('user@example.com', onSessionLimitReached)).resolves.toBeUndefined();
        expect(onSessionLimitReached).toHaveBeenCalledOnce();
        await expect(authenticateWithPasskey('user@example.com', onSessionLimitReached)).rejects.toThrow(GENERIC_429);
    });
});
