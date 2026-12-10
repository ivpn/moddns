import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import TwoFactorAuthDialog from '@/pages/account_preferences/Enable2FA';
import { useAppStore } from '@/store/general';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const enableMock = vi.fn();
const reauthMock = vi.fn();
vi.mock('@/api/api', () => ({
    default: {
        Client: {
            accountsApi: {
                apiV1AccountsMfaTotpEnablePost: (...args: unknown[]) => enableMock(...args),
                apiV1AccountsReauthPost: (...args: unknown[]) => reauthMock(...args),
                apiV1AccountsCurrentGet: () => Promise.reject(new Error('not needed')),
            },
        },
    },
}));

// Records every render of the setup URI, including one a reopened dialog would paint before its effects run.
const qrRenders = vi.fn();
vi.mock('react-qr-code', () => ({
    default: ({ value }: { value: string }) => {
        qrRenders(value);
        return <div data-testid="qr">{value}</div>;
    },
}));

const SETUP = { secret: 'SECRETSECRET', uri: 'otpauth://totp/x?secret=SECRETSECRET' };

/** Lets Radix finish unmounting the closed dialog content. */
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 10)));

// specRef: api-endpoint-behaviour E1
describe('Enable 2FA dialog', () => {
    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => { });
        qrRenders.mockReset();
        enableMock.mockReset();
        reauthMock.mockReset().mockResolvedValue({ data: { reauth_token: 'token', expires_at: new Date(Date.now() + 300_000).toISOString() } });
        useAppStore.getState().setAccount({ id: 'a1', auth_methods: ['password'], mfa: { totp: { enabled: false } } } as never);
    });

    it('keeps no setup secret from a response that arrives after the dialog closed', async () => {
        let respond: (value: unknown) => void = () => { };
        enableMock.mockReturnValue(new Promise(resolve => { respond = resolve; }));

        const { rerender } = render(<TwoFactorAuthDialog open={true} onOpenChange={() => { }} />);
        fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'pw' } });
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(enableMock).toHaveBeenCalled());

        rerender(<TwoFactorAuthDialog open={false} onOpenChange={() => { }} />);
        await act(async () => respond({ data: SETUP }));
        await settle();
        rerender(<TwoFactorAuthDialog open={true} onOpenChange={() => { }} />);

        expect(qrRenders).not.toHaveBeenCalled();
        expect(screen.queryByText(SETUP.secret)).not.toBeInTheDocument();
    });

    it('keeps no setup secret from an earlier opening once the dialog is open again', async () => {
        let respond: (value: unknown) => void = () => { };
        enableMock.mockReturnValue(new Promise(resolve => { respond = resolve; }));

        const { rerender } = render(<TwoFactorAuthDialog open={true} onOpenChange={() => { }} />);
        fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'pw' } });
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(enableMock).toHaveBeenCalled());

        rerender(<TwoFactorAuthDialog open={false} onOpenChange={() => { }} />);
        await settle();
        rerender(<TwoFactorAuthDialog open={true} onOpenChange={() => { }} />);
        await act(async () => respond({ data: SETUP }));

        expect(qrRenders).not.toHaveBeenCalled();
        expect(screen.queryByText(SETUP.secret)).not.toBeInTheDocument();
    });
});
