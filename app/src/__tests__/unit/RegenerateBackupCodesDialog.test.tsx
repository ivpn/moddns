import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import RegenerateBackupCodesDialog from '@/pages/account_preferences/RegenerateBackupCodes';
import { useAppStore } from '@/store/general';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const regenerateMock = vi.fn();
const reauthMock = vi.fn();
vi.mock('@/api/api', () => ({
    default: {
        Client: {
            accountsApi: {
                apiV1AccountsMfaTotpBackupCodesRegeneratePost: (...args: unknown[]) => regenerateMock(...args),
                apiV1AccountsReauthPost: (...args: unknown[]) => reauthMock(...args),
                apiV1AccountsCurrentGet: () => Promise.reject(new Error('not needed')),
            },
        },
    },
}));

// Records every render of the new codes, including one a reopened dialog would paint before its effects run.
const codesViewRenders = vi.fn();
vi.mock('@/components/dialogs/BackupCodesView', () => ({
    default: ({ codes }: { codes: string[] }) => {
        codesViewRenders(codes);
        return <div data-testid="codes-view">{codes.join(' ')}</div>;
    },
}));

const NEW_CODES = ['aaaa-bbbb', 'cccc-dddd'];

/** Lets Radix finish unmounting the closed dialog content. */
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 10)));

// specRef: api-endpoint-behaviour E13
describe('RegenerateBackupCodesDialog', () => {
    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => { });
        codesViewRenders.mockReset();
        regenerateMock.mockReset().mockResolvedValue({ data: { backup_codes: NEW_CODES } });
        reauthMock.mockReset().mockResolvedValue({ data: { reauth_token: 'token', expires_at: new Date(Date.now() + 300_000).toISOString() } });
        useAppStore.getState().setAccount({ id: 'a1', mfa: { totp: { enabled: true } } } as never);
    });

    it('stays open while the new codes are created', async () => {
        regenerateMock.mockReturnValue(new Promise(() => { }));
        const onOpenChange = vi.fn();
        render(<RegenerateBackupCodesDialog open={true} onOpenChange={onOpenChange} />);
        fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'pw' } });
        fireEvent.change(screen.getByLabelText('2FA code'), { target: { value: '123456' } });
        fireEvent.click(screen.getByTestId('regenerate-backup-codes-submit'));
        await waitFor(() => expect(regenerateMock).toHaveBeenCalled());

        fireEvent.keyDown(screen.getByTestId('regenerate-backup-codes-dialog'), { key: 'Escape' });
        expect(onOpenChange).not.toHaveBeenCalledWith(false);
    });

    it('drops the new codes once the dialog has closed', async () => {
        const { rerender } = render(<RegenerateBackupCodesDialog open={true} onOpenChange={() => { }} />);
        fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'pw' } });
        fireEvent.change(screen.getByLabelText('2FA code'), { target: { value: '123456' } });
        fireEvent.click(screen.getByTestId('regenerate-backup-codes-submit'));
        await waitFor(() => expect(screen.getByTestId('codes-view')).toHaveTextContent('aaaa-bbbb'));

        rerender(<RegenerateBackupCodesDialog open={false} onOpenChange={() => { }} />);
        await settle();
        codesViewRenders.mockClear();
        rerender(<RegenerateBackupCodesDialog open={true} onOpenChange={() => { }} />);

        expect(codesViewRenders).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Current password')).toHaveValue('');
    });
});
