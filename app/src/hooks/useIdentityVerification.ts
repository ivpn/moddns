import { useCallback, useEffect, useRef, useState } from 'react';
import type { IdentityVerification } from '@/components/dialogs/VerifyIdentityFields';
import {
    exchangedCode, exchangeRefusedCode, issueReauthToken, isReauthTokenRefusal, normalizeCode, ReauthCodeUsedError,
    type IssuedReauthToken, type ReauthPurpose,
} from '@/lib/reauth';

/** A token is not reused this close to its expiry, so it cannot lapse in flight. */
const EXPIRY_MARGIN_MS = 15_000;

type KeyedToken = IssuedReauthToken & { key: string; purpose: ReauthPurpose };

/** Operations that use the token up only in the write that completes them, so a request they
 *  refuse (a wrong deletion code, an address already in use, a too-simple password) leaves it
 *  unused. The others use it up first, so after any failure their retry needs a new token. */
const TOKEN_KEPT_ON_REFUSAL: ReadonlySet<ReauthPurpose> = new Set<ReauthPurpose>(['email_change', 'account_deletion', 'password_set']);

/**
 * State for VerifyIdentityFields, and the reauth token each privileged request carries.
 *
 * `reauthToken(purpose)` returns the passkey's token, or exchanges the password (and 2FA code)
 * for one; `from` replaces the fields' verification for a dialog with its own password field.
 *
 * Call `requestFailed(err)` when a request that carried the token fails: the fields ask for the
 * passkey again. A password-issued token whose request was refused by an operation that leaves it
 * unused (TOKEN_KEPT_ON_REFUSAL) is reused by the retry with the same input while it is valid, so
 * the retry sends no second 2FA code; any other token is dropped.
 *
 * A 2FA code is sent in at most one exchange that checks it, while the dialog is open: one that
 * issued a token, or one that refused the code as wrong. When such an exchange leaves no token to
 * reuse, `codeResetKey` changes so the fields clear the code, and an exchange that would send the
 * same code again throws ReauthCodeUsedError instead. Any other failure (a wrong password, a lock,
 * a rate limit, a server error, no answer) keeps the code. Passwords may be sent again. `open` is
 * the dialog's state: closing it forgets the codes and any token.
 */
export function useIdentityVerification(open: boolean) {
    const [verification, setVerification] = useState<IdentityVerification | null>(null);
    const [passkeyResetKey, setPasskeyResetKey] = useState(0);
    const [codeResetKey, setCodeResetKey] = useState(0);
    // The last token handed out, while the outcome of its request is unknown.
    const handedOut = useRef<KeyedToken | null>(null);
    // A token whose request failed without using it.
    const reusable = useRef<KeyedToken | null>(null);
    // Normalised codes already checked by an exchange, and the one the current request's exchange sends.
    const spentCodes = useRef(new Set<string>());
    const requestCode = useRef<string | undefined>(undefined);

    const onChange = useCallback((v: IdentityVerification | null) => {
        if (!v) handedOut.current = reusable.current = null;
        setVerification(v);
    }, []);

    useEffect(() => {
        if (open) return;
        spentCodes.current.clear();
        requestCode.current = undefined;
        handedOut.current = reusable.current = null;
    }, [open]);

    const exchange = useCallback(async (v: IdentityVerification, purpose: ReauthPurpose, key: string): Promise<KeyedToken> => {
        const sent = exchangedCode(v, purpose);
        const code = sent && normalizeCode(sent);
        if (code && spentCodes.current.has(code)) {
            setCodeResetKey(k => k + 1);
            throw new ReauthCodeUsedError();
        }
        try {
            const token = await issueReauthToken(v, purpose);
            if (code) spentCodes.current.add(code);
            return { ...token, key, purpose };
        } catch (err) {
            if (code && exchangeRefusedCode(err)) spentCodes.current.add(code);
            throw err;
        }
    }, []);

    const reauthToken = useCallback(async (purpose: ReauthPurpose, from?: IdentityVerification): Promise<string> => {
        const v = from ?? verification;
        if (!v) throw new Error('Verify your identity first.');
        requestCode.current = undefined;
        if (v.reauthToken) return v.reauthToken;
        const sent = exchangedCode(v, purpose);
        requestCode.current = sent && normalizeCode(sent);
        const key = JSON.stringify([purpose, v.currentPassword, v.otp]);
        const retry = reusable.current;
        reusable.current = handedOut.current = null;
        const token = retry?.key === key && retry.expiresAt - EXPIRY_MARGIN_MS > Date.now()
            ? retry
            : await exchange(v, purpose, key);
        handedOut.current = token;
        return token.token;
    }, [verification, exchange]);

    const requestFailed = useCallback((err?: unknown) => {
        const token = handedOut.current;
        reusable.current = token && TOKEN_KEPT_ON_REFUSAL.has(token.purpose) && !isReauthTokenRefusal(err) ? token : null;
        handedOut.current = null;
        setPasskeyResetKey(k => k + 1);
        const code = requestCode.current;
        if (!reusable.current && code && spentCodes.current.has(code)) setCodeResetKey(k => k + 1);
    }, []);

    return { verification, onChange, passkeyResetKey, codeResetKey, requestFailed, reauthToken };
}
