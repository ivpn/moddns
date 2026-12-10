import axios from 'axios';
import api from '@/api/api';
import type { RequestsReauthRequestPurposeEnum } from '@/api/client/api';
import type { IdentityVerification } from '@/components/dialogs/VerifyIdentityFields';
import { CODE_USED_MESSAGE, totpErrorMessage } from '@/lib/authToasts';

export type ReauthPurpose = RequestsReauthRequestPurposeEnum;

export interface IssuedReauthToken {
  token: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

/** Operations that ask for the 2FA code themselves: their token is issued for the password alone. */
const CODE_CHECKED_BY_OPERATION: ReadonlySet<ReauthPurpose> = new Set<ReauthPurpose>(['totp_disable', 'backup_codes_regenerate']);

/** The 2FA code the password exchange for `purpose` sends, if any. */
export function exchangedCode(verification: IdentityVerification, purpose: ReauthPurpose): string | undefined {
  return CODE_CHECKED_BY_OPERATION.has(purpose) ? undefined : verification.otp || undefined;
}

/** Exchanges the current password (plus the 2FA code when 2FA is on) for a single-use reauth token. */
export async function issueReauthToken(verification: IdentityVerification, purpose: ReauthPurpose): Promise<IssuedReauthToken> {
  const otp = exchangedCode(verification, purpose);
  const response = await api.Client.accountsApi.apiV1AccountsReauthPost({
    purpose,
    current_password: verification.currentPassword ?? '',
    ...(otp && { otp }),
  });
  const { reauth_token: token, expires_at: expiresAt } = response.data;
  if (!token) throw new Error('Missing reauth token');
  return { token, expiresAt: expiresAt ? Date.parse(expiresAt) : Date.now() };
}

const TOKEN_REFUSALS = ['missing reauth_token', 'invalid reauth token', 'reauth token expired'];

/** Whether a failed request refused its reauth token (used up, expired or missing). The error is
 *  the API's response, an Error carrying its message, or an Error whose `cause` is one of those. */
export function isReauthTokenRefusal(err: unknown): boolean {
  if (axios.isAxiosError(err)) {
    const message = (err.response?.data as { error?: unknown } | undefined)?.error;
    return err.response?.status === 400 && typeof message === 'string' && TOKEN_REFUSALS.includes(message);
  }
  if (!(err instanceof Error)) return false;
  const cause = (err as { cause?: unknown }).cause;
  return TOKEN_REFUSALS.includes(err.message) || (cause !== undefined && isReauthTokenRefusal(cause));
}

/** A 2FA code without group separators or case, so one code typed two ways compares equal. */
export function normalizeCode(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase();
}

/** Whether a failed password exchange shows that its 2FA code was checked and refused. Any other
 *  failure (a wrong password, a lock, a rate limit, a server or proxy error, no answer) leaves
 *  the code unchecked. */
export function exchangeRefusedCode(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  return (err.response?.data as { error?: unknown } | undefined)?.error === 'invalid 2FA code';
}

/** Thrown instead of a password exchange that would send a 2FA code this dialog already sent in
 *  an exchange that checked it. */
export class ReauthCodeUsedError extends Error {
  constructor() {
    super(CODE_USED_MESSAGE);
    this.name = 'ReauthCodeUsedError';
  }
}

/** The message for a failed identity check or privileged request: a code already used, a refusal
 *  in plain words, otherwise the API's text (`apiErr`, or the error's response) or `fallback`. */
export function reauthErrorMessage(err: unknown, fallback: string, apiErr?: string): string {
  if (err instanceof ReauthCodeUsedError) return err.message;
  const responseErr = (err as { response?: { data?: { error?: unknown } } } | undefined)?.response?.data?.error;
  return totpErrorMessage(apiErr ?? (typeof responseErr === 'string' ? responseErr : undefined), fallback);
}
