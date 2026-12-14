// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PasskeySettings from '@/pages/account_preferences/PasskeySettings';
import api from '@/api/api';
import { useAppStore } from '@/store/general';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/webauthn', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/webauthn')>()),
    isWebAuthnSupported: () => true,
}));
vi.mock('@/api/api', () => ({
    default: { Client: { authApi: { apiV1WebauthnPasskeysGet: vi.fn() } } },
}));

const getMock = api.Client.authApi.apiV1WebauthnPasskeysGet as unknown as ReturnType<typeof vi.fn>;
const PASSKEY = { id: 'pk-1', created_at: '2026-01-01T00:00:00Z', user_verified: true };
const notFound = { response: { status: 404 } };

// specRef: api-endpoint-behaviour G28
describe('PasskeySettings load', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        cleanup();
        useAppStore.getState().resetAccountState();
    });

    it('reports a failed load instead of an empty list and blocks adding a passkey', async () => {
        getMock.mockRejectedValue(notFound);
        render(<PasskeySettings />);

        expect(await screen.findByTestId('passkeys-load-error')).toHaveTextContent("We couldn't load your passkeys.");
        expect(screen.queryByText('No passkeys registered yet')).toBeNull();
        expect(screen.getByRole('button', { name: 'Add Passkey' })).toBeDisabled();
    });

    it('does not say there are no passkeys before the first load finishes', () => {
        getMock.mockReturnValue(new Promise(() => undefined));
        render(<PasskeySettings />);
        expect(screen.queryByText('No passkeys registered yet')).toBeNull();
        expect(screen.getByRole('button', { name: 'Add Passkey' })).toBeDisabled();
    });

    it('keeps the passkeys already held when the load fails', async () => {
        useAppStore.getState().setPasskeys([PASSKEY]);
        getMock.mockRejectedValue(notFound);
        render(<PasskeySettings />);
        await screen.findByTestId('passkeys-load-error');
        expect(useAppStore.getState().passkeys).toEqual([PASSKEY]);
    });

    it('loads the list on its Retry', async () => {
        getMock.mockRejectedValueOnce(notFound).mockResolvedValueOnce({ data: [PASSKEY] });
        render(<PasskeySettings />);
        await screen.findByTestId('passkeys-load-error');

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

        expect(await screen.findByTestId('passkey-item-pk-1')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add Passkey' })).toBeEnabled();
    });

    it('loads the list again when the page Retry is pressed after a failure', async () => {
        getMock.mockRejectedValueOnce(notFound).mockResolvedValueOnce({ data: [PASSKEY] });
        render(<PasskeySettings />);
        await screen.findByTestId('passkeys-load-error');

        act(() => { useAppStore.getState().requestRetry(); });

        expect(await screen.findByTestId('passkey-item-pk-1')).toBeInTheDocument();
    });

    it('drops a list that arrives after logout', async () => {
        let answer: (value: unknown) => void = () => undefined;
        getMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
        render(<PasskeySettings />);

        act(() => { useAppStore.getState().resetAccountState(); });
        await act(async () => { answer({ data: [PASSKEY] }); });

        await waitFor(() => expect(useAppStore.getState().passkeys).toEqual([]));
    });
});
