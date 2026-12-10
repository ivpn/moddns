"""TOTP (2FA) flows against the real API: compute codes, enable, disable and read the state."""

import base64
import hashlib
import hmac
import struct
import time

from moddns import ApiClient, Configuration
from moddns.api.account_api import AccountApi
from moddns.exceptions import ApiException
from moddns.models.requests_totp_disable_req import RequestsTotpDisableReq
from moddns.models.requests_totp_enable_req import RequestsTotpEnableReq
from moddns.models.requests_totp_req import RequestsTotpReq

from libs.accounts import password_reauth_token
from libs.settings import get_settings


def totp_code(secret: str, at: float | None = None) -> str:
    """RFC 6238 TOTP (SHA-1, 30 s step, 6 digits), as authenticator apps compute it."""
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    counter = int((at if at is not None else time.time()) // 30)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{value % 1_000_000:06d}"


def _api(cookie: str) -> ApiClient:
    api_client = ApiClient(Configuration(host=get_settings().DNS_API_ADDR))
    api_client.default_headers["Cookie"] = cookie
    return api_client


def _token(cookie: str, password: str | None, reauth_token: str | None, purpose: str) -> str | None:
    """The reauth token a TOTP change carries: ``reauth_token``, or one issued for ``password``.
    Raises ApiException when the password is refused."""
    if password is None:
        return reauth_token
    return password_reauth_token(cookie, password, purpose)


def enable_totp(cookie: str, password: str | None = None, reauth_token: str | None = None) -> tuple[str, list[str]]:
    """Turns 2FA on and confirms it; returns the secret and the backup codes."""
    with _api(cookie) as api_client:
        acc_api = AccountApi(api_client)
        new = acc_api.api_v1_accounts_mfa_totp_enable_post(
            RequestsTotpEnableReq(reauth_token=_token(cookie, password, reauth_token, "totp_enable"))
        )
        backup = acc_api.api_v1_accounts_mfa_totp_enable_confirm_post(
            RequestsTotpReq(otp=totp_code(new.secret))
        )
    return new.secret, backup.backup_codes


def disable_totp(cookie: str, otp: str, password: str | None = None,
                 reauth_token: str | None = None) -> int:
    """Turns 2FA off; returns the HTTP status."""
    with _api(cookie) as api_client:
        try:
            token = _token(cookie, password, reauth_token, "totp_disable")
            return AccountApi(api_client).api_v1_accounts_mfa_totp_disable_post_with_http_info(
                RequestsTotpDisableReq(otp=otp, reauth_token=token)
            ).status_code
        except ApiException as e:
            return e.status


def totp_status(cookie: str):
    """The account's 2FA state as the app sees it (E14)."""
    with _api(cookie) as api_client:
        return AccountApi(api_client).api_v1_accounts_current_get().mfa.totp


def cleanup_code(cookie: str, secret: str | None) -> str | None:
    """The 2FA code a teardown deletion needs: one while 2FA is still on, else None.
    Best effort: a failed lookup gives None, like the rest of test cleanup."""
    if not secret:
        return None
    try:
        return totp_code(secret) if totp_status(cookie).enabled else None
    except ApiException:
        return None
