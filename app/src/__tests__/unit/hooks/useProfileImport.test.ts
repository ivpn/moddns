import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useProfileImport } from '@/hooks/useProfileImport';
import type { ModelExportEnvelope } from '@/api/client/api';

vi.mock('@/api/api', () => ({
    default: {
        Client: {
            profilesApi: {
                apiV1ProfilesImportPost: vi.fn(),
            },
        },
    },
}));

vi.mock('sonner', () => ({
    toast: { error: vi.fn(), success: vi.fn() },
}));

import API from '@/api/api';
import { toast } from 'sonner';
import { CODE_USED_MESSAGE, REAUTH_TOO_MANY_ATTEMPTS_MESSAGE } from '@/lib/authToasts';
import { ReauthCodeUsedError } from '@/lib/reauth';

const mockPost = vi.mocked(API.Client.profilesApi.apiV1ProfilesImportPost);
const payload = { schemaVersion: 1, kind: 'moddns-export', profiles: [] } as unknown as ModelExportEnvelope;

// The request carries only the reauth token; the password and the 2FA code are
// exchanged for it first. specRef: api-endpoint-behaviour E6
describe('useProfileImport - reauth token', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPost.mockResolvedValue({ data: { createdProfileIds: [], createdProfileNames: [], warnings: [] } } as never);
    });

    it('sends the reauth token in the body', async () => {
        const { result } = renderHook(() => useProfileImport());
        await act(async () => {
            await result.current.importProfiles({ payload, reauthToken: () => Promise.resolve('reauth-token') });
        });
        expect(mockPost.mock.calls[0]).toEqual(['confirm', { mode: 'create_new', payload, reauth_token: 'reauth-token' }]);
    });

    it('toasts a refused password and sends no import request', async () => {
        const refused = Object.assign(new Error('Request failed'), { response: { status: 400, data: { error: 'invalid current password' } } });
        const { result } = renderHook(() => useProfileImport());
        await act(async () => {
            await expect(result.current.importProfiles({ payload, reauthToken: () => Promise.reject(refused) })).rejects.toBe(refused);
        });
        expect(mockPost).not.toHaveBeenCalled();
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith('invalid current password');
    });

    // specRef: api-endpoint-behaviour B15
    it('names the reauth lock when the password exchange is refused with 429', async () => {
        const locked = Object.assign(new Error('Request failed'), { response: { status: 429, data: { error: 'reauth rate limited' } } });
        const { result } = renderHook(() => useProfileImport());
        await act(async () => {
            await expect(result.current.importProfiles({ payload, reauthToken: () => Promise.reject(locked) })).rejects.toBe(locked);
        });
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(REAUTH_TOO_MANY_ATTEMPTS_MESSAGE);
    });

    // specRef: api-endpoint-behaviour B15
    it('asks for a new code when the used one would be sent again', async () => {
        const used = new ReauthCodeUsedError();
        const { result } = renderHook(() => useProfileImport());
        await act(async () => {
            await expect(result.current.importProfiles({ payload, reauthToken: () => Promise.reject(used) })).rejects.toBe(used);
        });
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(CODE_USED_MESSAGE);
    });
});
