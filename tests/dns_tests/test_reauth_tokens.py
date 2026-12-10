"""Reauth tokens do not outlive the credentials and sessions they were issued against.

A password change or reset, turning 2FA on, removing a passkey, signing out the other
sessions (A3, or at sign-in) and logout each remove every outstanding reauth token of the
account; a token issued afterwards works.

specRef: api-endpoint-behaviour #A1 #A2 #A3 #A5 #B3a #C2 #E2 #F8 #B15.
"""

import requests
from bson import ObjectId
from libs import passkeys
from libs.accounts import create_account, delete_account, generate_complex_password, password_reauth_token
from libs.export_import_helpers import export_request_body, raw_export
from libs.settings import get_settings
from libs.totp import cleanup_code, enable_totp, totp_code
from moddns import ApiClient, Configuration
from moddns.api.account_api import AccountApi
from moddns.api.authentication_api import AuthenticationApi
from moddns.api.verification_api import VerificationApi
from moddns.models.requests_confirm_reset_password_body import RequestsConfirmResetPasswordBody
from moddns.models.requests_login_body import RequestsLoginBody
from moddns.models.requests_reset_password_body import RequestsResetPasswordBody

API = f"{get_settings().DNS_API_ADDR}/api/v1"


def _export(cookie: str, token: str) -> requests.Response:
    return raw_export(cookie, export_request_body(reauth_token=token))


def _assert_removed(cookie: str, token: str) -> None:
    resp = _export(cookie, token)
    assert resp.status_code == 400 and "invalid reauth token" in resp.text, f"{resp.status_code} {resp.text}"


def _login(email: str, password: str, otp: str | None = None, *, remove_sessions: bool = False) -> str:
    with ApiClient(Configuration(host=get_settings().DNS_API_ADDR)) as api_client:
        headers = {"x-sessions-remove": "true"} if remove_sessions else None
        resp = AuthenticationApi(api_client).api_v1_login_post_with_http_info(
            RequestsLoginBody(email=email, password=password, otp=otp), _headers=headers
        )
        return resp.headers.get("Set-Cookie")


def test_password_change_removes_outstanding_tokens():
    """specRef: api-endpoint-behaviour #B3a"""
    account, cookie, password, _ = create_account()
    try:
        outstanding = password_reauth_token(cookie, password, "profile_export")
        new_password = generate_complex_password()
        updates = [
            {"operation": "test", "path": "/password",
             "value": {"reauth_token": password_reauth_token(cookie, password, "password_set")}},
            {"operation": "replace", "path": "/password", "value": new_password},
        ]
        resp = requests.patch(f"{API}/accounts", json={"updates": updates}, headers={"Cookie": cookie}, timeout=15)
        assert resp.status_code == 204, resp.text
        password = new_password

        _assert_removed(cookie, outstanding)
        assert _export(cookie, password_reauth_token(cookie, password, "profile_export")).status_code == 200
    finally:
        delete_account(cookie, password, account_id=account.id)


def test_turning_2fa_on_removes_outstanding_tokens():
    """specRef: api-endpoint-behaviour #E2"""
    account, cookie, password, _ = create_account()
    secret = None
    try:
        outstanding = password_reauth_token(cookie, password, "profile_export")
        secret, _ = enable_totp(cookie, password)

        _assert_removed(cookie, outstanding)
        fresh = password_reauth_token(cookie, password, "profile_export", totp_code(secret))
        assert _export(cookie, fresh).status_code == 200
    finally:
        delete_account(cookie, password, account_id=account.id, otp=cleanup_code(cookie, secret))


def test_signing_out_other_sessions_removes_outstanding_tokens():
    """specRef: api-endpoint-behaviour #A3"""
    account, cookie, password, _ = create_account()
    try:
        outstanding = password_reauth_token(cookie, password, "profile_export")
        resp = requests.delete(f"{API}/sessions", headers={"Cookie": cookie}, timeout=15,
                               json={"reauth_token": password_reauth_token(cookie, password, "sessions_delete")})
        assert resp.status_code == 204, resp.text

        _assert_removed(cookie, outstanding)
        assert _export(cookie, password_reauth_token(cookie, password, "profile_export")).status_code == 200
    finally:
        delete_account(cookie, password, account_id=account.id)


def test_logout_removes_tokens_of_every_session():
    """specRef: api-endpoint-behaviour #A2 - tokens are not bound to a session, so a token
    issued in another session of the account goes too."""
    account, cookie, password, email = create_account()
    other = _login(email, password)
    try:
        outstanding = password_reauth_token(other, password, "profile_export")
        resp = requests.post(f"{API}/accounts/logout", headers={"Cookie": cookie}, timeout=15)
        assert resp.status_code == 200, resp.text

        _assert_removed(other, outstanding)
        assert _export(other, password_reauth_token(other, password, "profile_export")).status_code == 200
    finally:
        delete_account(other, password, account_id=account.id)


def test_password_reset_removes_outstanding_tokens():
    """specRef: api-endpoint-behaviour #C2"""
    account, cookie, password, email = create_account()
    db = passkeys.mongo()
    # Reset emails go only to verified addresses; the token is read where the email would carry it.
    db.accounts.update_one({"_id": ObjectId(account.id)}, {"$set": {"email_verified": True}})
    try:
        outstanding = password_reauth_token(cookie, password, "profile_export")
        with ApiClient(Configuration(host=get_settings().DNS_API_ADDR)) as api_client:
            AccountApi(api_client).api_v1_accounts_reset_password_post(RequestsResetPasswordBody(email=email))
            tokens = db.accounts.find_one({"_id": ObjectId(account.id)})["tokens"]
            reset = next(t["value"] for t in tokens if t["type"] == "password_reset")
            password = generate_complex_password()
            VerificationApi(api_client).api_v1_verify_reset_password_post(
                RequestsConfirmResetPasswordBody(token=reset, new_password=password)
            )
        cookie = _login(email, password)

        _assert_removed(cookie, outstanding)
        assert _export(cookie, password_reauth_token(cookie, password, "profile_export")).status_code == 200
    finally:
        delete_account(cookie, password, account_id=account.id)


def test_signing_in_with_sessions_removal_removes_outstanding_tokens():
    """specRef: api-endpoint-behaviour #A1"""
    account, cookie, password, email = create_account()
    try:
        outstanding = password_reauth_token(cookie, password, "profile_export")
        cookie = _login(email, password, remove_sessions=True)

        _assert_removed(cookie, outstanding)
        assert _export(cookie, password_reauth_token(cookie, password, "profile_export")).status_code == 200
    finally:
        delete_account(cookie, password, account_id=account.id)


def test_passkey_sign_in_with_sessions_removal_removes_outstanding_tokens():
    """specRef: api-endpoint-behaviour #A5"""
    user = passkeys.signup()
    try:
        outstanding = passkeys.reauth_token(user, "profile_export")
        assert passkeys.login(user, remove_sessions=True).status == 201

        refused = passkeys.export_profiles(user.session_cookie, reauth_token=outstanding)
        assert refused.status == 400 and "invalid reauth token" in str(refused.body), refused.body
        fresh = passkeys.reauth_token(user, "profile_export")
        assert passkeys.export_profiles(user.session_cookie, reauth_token=fresh).status == 200
    finally:
        passkeys.delete_passkey_account(user)


def test_removing_a_passkey_removes_outstanding_tokens():
    """specRef: api-endpoint-behaviour #F8 - a token the removed passkey issued goes with it."""
    user = passkeys.signup()
    try:
        first = user.credential_id
        begin = passkeys.add_passkey_begin(user.session_cookie, reauth_token=passkeys.reauth_token(user, "passkey_add"))
        assert begin.status == 200, begin.body
        # A second authenticator: the first one refuses to hold two credentials of the account.
        other = passkeys.new_authenticator()
        second, credential = other.create(begin.body)
        finish = passkeys.add_passkey_finish(user.session_cookie, begin.cookie(passkeys.TEMP_COOKIE), credential)
        assert finish.status == 201, finish.body
        user.authenticator.credentials.update(other.credentials)
        user.credential_ids.append(second)
        outstanding = passkeys.reauth_token(user, "profile_export")  # signed with the first passkey
        resp = passkeys.delete_passkey(user.session_cookie, first,
                                       reauth_token=passkeys.reauth(user, "passkey_delete", second).body["reauth_token"])
        assert resp.status == 204, resp.body
        user.credential_ids.remove(first)

        refused = passkeys.export_profiles(user.session_cookie, reauth_token=outstanding)
        assert refused.status == 400 and "invalid reauth token" in str(refused.body), refused.body
        fresh = passkeys.reauth_token(user, "profile_export")
        assert passkeys.export_profiles(user.session_cookie, reauth_token=fresh).status == 200
    finally:
        passkeys.delete_passkey_account(user)
