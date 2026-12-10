"""Passkey (WebAuthn) ceremonies against the running API, MongoDB and Redis.

Every browser response is produced by a software authenticator
(``libs/webauthn_authenticator.py``) and verified by the API's go-webauthn relying
party; no credential or token is written to the database. MongoDB and Redis are
only read, to check what the API stored.

tableRef: api-endpoint-behaviour #A4, #A5, #B3a, #F1-#F15
"""

import base64
import json
import re
import time
from datetime import datetime, timedelta, timezone

import pytest

from libs.accounts import create_account, create_temp_subscription, delete_account, generate_complex_password, random_email
from libs.passkeys import (
    AUTH_COOKIE,
    CEREMONY_KEY_PREFIX,
    PA_SESSION_COOKIE,
    REAUTH_PURPOSES,
    TEMP_COOKIE,
    PasskeyUser,
    add_passkey,
    add_passkey_begin,
    add_passkey_finish,
    cookie_header,
    cookie_value,
    delete_passkey,
    delete_passkey_account,
    export_profiles,
    list_passkeys,
    login,
    login_begin,
    login_finish,
    mongo,
    new_authenticator,
    raw_request,
    reauth,
    reauth_begin,
    reauth_finish,
    reauth_token,
    register_begin,
    register_finish,
    set_first_password,
    signup,
    stored_credential,
)
from libs.webauthn_authenticator import InvalidStateError
from moddns import RequestsLoginBody
import moddns.api as api
import moddns.api_client as client
import moddns.configuration as api_config
from libs.settings import get_settings


@pytest.fixture
def passkey_user():
    """A passkey-only account, signed in; deleted through a passkey reauth on teardown."""
    user = signup()
    yield user
    delete_passkey_account(user)


@pytest.fixture
def second_passkey_user():
    user = signup()
    yield user
    delete_passkey_account(user)


def parse_rfc3339(value: str) -> datetime:
    """Parse Go's RFC 3339 timestamps, whose nanosecond fractions Python 3.10 rejects."""
    value = re.sub(r"\.(\d+)", lambda m: "." + (m.group(1) + "000000")[:6], value.replace("Z", "+00:00"))
    return datetime.fromisoformat(value)


def ceremony_keys(redis_client) -> set[bytes]:
    return set(redis_client.scan_iter(match=f"{CEREMONY_KEY_PREFIX}*"))


def with_changed_challenge(response: dict) -> dict:
    """The browser response with one character of the challenge in its clientDataJSON
    changed, still valid base64url and JSON."""
    encoded = response["response"]["clientDataJSON"]
    client_data = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    challenge = client_data["challenge"]
    client_data["challenge"] = ("B" if challenge[0] == "A" else "A") + challenge[1:]
    changed = base64.urlsafe_b64encode(json.dumps(client_data).encode()).rstrip(b"=").decode()
    return {**response, "response": {**response["response"], "clientDataJSON": changed}}


def current_account(session_cookie: str):
    conf = api_config.Configuration(host=get_settings().DNS_API_ADDR)
    with client.ApiClient(conf) as api_client:
        acc = api.AccountApi(api_client)
        acc.api_client.default_headers["Cookie"] = session_cookie
        return acc.api_v1_accounts_current_get_with_http_info()


# ----------------------------------------------------------------------
# Signup and login
# ----------------------------------------------------------------------
def test_passkey_signup_stores_the_credential(passkey_user: PasskeyUser):
    """Signup verifies the attestation and stores one credential for the account.

    tableRef: api-endpoint-behaviour #F1, #F2
    """
    stored = stored_credential(passkey_user.credential_id)
    assert stored is not None
    assert stored["flags"]["user_present"] is True
    assert stored["flags"]["user_verified"] is True
    assert mongo().credentials.count_documents({"account_id": stored["account_id"]}) == 1


def test_passkey_signup_opens_no_session():
    """The signup finish call answers 201 without a login session; sign-in is a separate ceremony.

    tableRef: api-endpoint-behaviour #F2
    """

    authenticator = new_authenticator()
    email = random_email("passkey")
    sub_id, pa_set_cookie = create_temp_subscription()
    pa_cookie = cookie_value(pa_set_cookie, PA_SESSION_COOKIE)
    begin = register_begin(email, sub_id, pa_cookie)
    assert begin.status == 200
    assert begin.cookie(TEMP_COOKIE)
    credential_id, credential = authenticator.create(begin.body)

    finish = register_finish(begin.cookie(TEMP_COOKIE), pa_cookie, credential)
    assert finish.status == 201, finish.body
    assert finish.cookie(AUTH_COOKIE) is None

    user = PasskeyUser(email=email, authenticator=authenticator, credential_ids=[credential_id])
    try:
        account_id = stored_credential(credential_id)["account_id"]
        assert mongo().sessions.count_documents({"account_id": str(account_id)}) == 0
    finally:
        delete_passkey_account(user)


def test_passkey_login_opens_a_session_and_updates_the_counter(passkey_user: PasskeyUser):
    """Login verifies the assertion, issues an auth cookie and stores the new sign count.

    tableRef: api-endpoint-behaviour #A4, #A5
    """
    begin = login_begin(passkey_user.email)
    assert begin.status == 200
    allowed = begin.body["publicKey"]["allowCredentials"]
    assert len(allowed) == 1

    assertion = passkey_user.authenticator.get(begin.body, passkey_user.credential_id, sign_count=41)
    finish = login_finish(begin.cookie(TEMP_COOKIE), assertion)
    assert finish.status == 201, finish.body
    session = finish.cookie(AUTH_COOKIE)
    assert session

    me = current_account(cookie_header(**{AUTH_COOKIE: session}))
    assert me.status_code == 200
    assert me.data.email == passkey_user.email
    assert stored_credential(passkey_user.credential_id)["authenticator"]["sign_count"] == 41


def test_passkey_login_with_a_credential_the_account_does_not_hold(passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #A5"""
    known = passkey_user.authenticator.credentials[passkey_user.credential_id]
    other = new_authenticator()
    other_cred_id = other.add_credential(known.rp_id, known.user_handle)
    begin = login_begin(passkey_user.email)
    assertion = other.get(begin.body, other_cred_id)

    finish = login_finish(begin.cookie(TEMP_COOKIE), assertion)
    assert finish.status >= 400
    assert finish.cookie(AUTH_COOKIE) is None


def test_passkey_login_begin_for_an_account_without_passkeys():
    """tableRef: api-endpoint-behaviour #A4"""
    account, cookie, password, email = create_account()
    try:
        begin = login_begin(email)
        assert begin.status == 400
        assert begin.cookie(TEMP_COOKIE) is None
    finally:
        delete_account(cookie, password, account_id=account.id)


def test_passkey_login_refuses_a_sign_count_that_does_not_increase(passkey_user: PasskeyUser):
    """A counter at or below the stored one fails sign-in and leaves the stored count as it was.

    W3C WebAuthn L3 §6.1.1. tableRef: api-endpoint-behaviour #A5, #F13
    """
    assert login(passkey_user, sign_count=10).status == 201
    resp = login(passkey_user, sign_count=3)
    assert resp.status == 400
    assert resp.cookie(AUTH_COOKIE) is None
    assert stored_credential(passkey_user.credential_id)["authenticator"]["sign_count"] == 10
    passkey_user.authenticator.credentials[passkey_user.credential_id].sign_count = 10


def test_passkey_login_with_a_changed_challenge_is_refused_with_400(passkey_user: PasskeyUser, redis_client):
    """tableRef: api-endpoint-behaviour #F12"""
    begin = login_begin(passkey_user.email)
    temp = begin.cookie(TEMP_COOKIE)
    assertion = passkey_user.authenticator.get(begin.body, passkey_user.credential_id)

    finish = login_finish(temp, with_changed_challenge(assertion))
    assert finish.status == 400
    assert finish.body["error"] == "Unable to complete login. Please try again."
    assert finish.cookie(AUTH_COOKIE) is None
    assert not redis_client.exists(f"{CEREMONY_KEY_PREFIX}{temp}")


def test_passkey_signup_with_a_changed_challenge_is_refused_with_400():
    """tableRef: api-endpoint-behaviour #F12"""
    authenticator = new_authenticator()
    sub_id, pa_set_cookie = create_temp_subscription()
    pa_cookie = cookie_value(pa_set_cookie, PA_SESSION_COOKIE)
    begin = register_begin(random_email("passkey"), sub_id, pa_cookie)
    assert begin.status == 200
    credential_id, credential = authenticator.create(begin.body)

    finish = register_finish(begin.cookie(TEMP_COOKIE), pa_cookie, with_changed_challenge(credential))
    assert finish.status == 400
    assert finish.body["error"] == "Unable to complete registration. Please try again."
    assert finish.cookie(AUTH_COOKIE) is None
    assert stored_credential(credential_id) is None


# ----------------------------------------------------------------------
# Ceremony state
# ----------------------------------------------------------------------
def test_ceremony_state_is_kept_in_redis_only(passkey_user: PasskeyUser, redis_client):
    """tableRef: api-endpoint-behaviour #F9"""
    sessions_before = mongo().sessions.count_documents({})
    begin = login_begin(passkey_user.email)
    key = f"{CEREMONY_KEY_PREFIX}{begin.cookie(TEMP_COOKIE)}"

    assert redis_client.exists(key)
    assert 0 < redis_client.ttl(key) <= 300
    assert mongo().sessions.count_documents({}) == sessions_before


def test_ceremony_state_is_single_use(passkey_user: PasskeyUser, redis_client):
    """tableRef: api-endpoint-behaviour #F9"""
    begin = login_begin(passkey_user.email)
    temp = begin.cookie(TEMP_COOKIE)
    assertion = passkey_user.authenticator.get(begin.body, passkey_user.credential_id)

    assert login_finish(temp, assertion).status == 201
    assert not redis_client.exists(f"{CEREMONY_KEY_PREFIX}{temp}")
    replay = login_finish(temp, assertion)
    assert replay.status >= 400
    assert replay.cookie(AUTH_COOKIE) is None


def test_reauth_state_is_refused_by_login_finish(passkey_user: PasskeyUser, redis_client):
    """State begun by another ceremony type is refused, and consumed.

    tableRef: api-endpoint-behaviour #F10
    """
    begin = reauth_begin(passkey_user.session_cookie, "email_change")
    temp = begin.cookie(TEMP_COOKIE)
    assertion = passkey_user.authenticator.get(begin.body, passkey_user.credential_id)

    finish = login_finish(temp, assertion)
    assert finish.status == 400
    assert finish.cookie(AUTH_COOKIE) is None
    assert not redis_client.exists(f"{CEREMONY_KEY_PREFIX}{temp}")


def test_reauth_state_is_refused_for_another_account(passkey_user: PasskeyUser, second_passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #F10"""
    begin = reauth_begin(passkey_user.session_cookie, "email_change")
    assertion = passkey_user.authenticator.get(begin.body, passkey_user.credential_id)

    finish = reauth_finish(second_passkey_user.session_cookie, begin.cookie(TEMP_COOKIE), assertion)
    assert finish.status == 400
    assert not (finish.body or {}).get("reauth_token")


def test_expired_ceremony_state_is_refused_with_400(passkey_user: PasskeyUser, redis_client):
    """tableRef: api-endpoint-behaviour #F11"""
    begin = login_begin(passkey_user.email)
    temp = begin.cookie(TEMP_COOKIE)
    assertion = passkey_user.authenticator.get(begin.body, passkey_user.credential_id)
    redis_client.pexpire(f"{CEREMONY_KEY_PREFIX}{temp}", 1)
    time.sleep(0.05)

    assert login_finish(temp, assertion).status == 400


def test_reauth_finish_without_the_ceremony_cookie_keeps_the_session(passkey_user: PasskeyUser):
    """A missing ceremony cookie is refused with 400, not 401, so the session stays valid.

    tableRef: api-endpoint-behaviour #F11
    """
    begin = reauth_begin(passkey_user.session_cookie, "email_change")
    assertion = passkey_user.authenticator.get(begin.body, passkey_user.credential_id)

    finish = reauth_finish(passkey_user.session_cookie, None, assertion)
    assert finish.status == 400
    assert finish.body["error"] == "Unable to complete reauthentication. Please try again."
    assert current_account(passkey_user.session_cookie).status_code == 200


# ----------------------------------------------------------------------
# Reauth
# ----------------------------------------------------------------------
@pytest.mark.parametrize("purpose", REAUTH_PURPOSES)
def test_passkey_reauth_issues_a_token_for_each_purpose(passkey_user: PasskeyUser, purpose: str):
    """tableRef: api-endpoint-behaviour #F5, #F6"""
    resp = reauth(passkey_user, purpose)
    assert resp.status == 201, resp.body
    assert resp.body["reauth_token"]
    expires_at = parse_rfc3339(resp.body["expires_at"])
    assert abs(expires_at - (datetime.now(timezone.utc) + timedelta(minutes=5))) < timedelta(seconds=30)


def test_successful_reauths_are_not_limited_and_unfinished_begins_are(passkey_user: PasskeyUser):
    """The begin limit (ID_LIMITER_MAX, 5 in this stack) counts unfinished ceremonies per session
    and purpose: a successful finish clears the count, and a new session starts from zero.
    tableRef: api-endpoint-behaviour #F5, #F6"""
    for i in range(7):
        resp = reauth(passkey_user, "passkey_add")
        assert resp.status == 201, f"reauth {i + 1}: {resp.status} {resp.body}"

    for i in range(5):
        assert reauth_begin(passkey_user.session_cookie, "profile_export").status == 200, f"begin {i + 1}"
    refused = reauth_begin(passkey_user.session_cookie, "profile_export")
    assert refused.status == 429, refused.body

    first = passkey_user.session
    assert login(passkey_user).status == 201
    try:
        assert reauth_begin(passkey_user.session_cookie, "profile_export").status == 200, "another session is not limited"
    finally:
        passkey_user.session = first


def test_reauth_with_a_sign_count_that_does_not_increase_is_refused_with_400(passkey_user: PasskeyUser):
    """W3C WebAuthn L3 §6.1.1. tableRef: api-endpoint-behaviour #F13"""
    assert login(passkey_user, sign_count=10).status == 201
    begin = reauth_begin(passkey_user.session_cookie, "profile_export")
    assert begin.status == 200
    assertion = passkey_user.authenticator.get(begin.body, passkey_user.credential_id, sign_count=3)

    finish = reauth_finish(passkey_user.session_cookie, begin.cookie(TEMP_COOKIE), assertion)
    assert finish.status == 400
    assert finish.body["error"] == "Unable to complete reauthentication. Please try again."
    assert not finish.body.get("reauth_token")
    assert stored_credential(passkey_user.credential_id)["authenticator"]["sign_count"] == 10
    passkey_user.authenticator.credentials[passkey_user.credential_id].sign_count = 10


def test_reauth_token_is_accepted_once_by_its_operation(passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #F6; account-export-import-behaviour #E3, #M4"""
    token = reauth_token(passkey_user, "profile_export")

    assert export_profiles(passkey_user.session_cookie, reauth_token=token).status == 200
    assert export_profiles(passkey_user.session_cookie, reauth_token=token).status >= 400


def test_reauth_token_of_another_purpose_is_refused(passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #F6; account-export-import-behaviour #M4"""
    token = reauth_token(passkey_user, "email_change")

    assert export_profiles(passkey_user.session_cookie, reauth_token=token).status >= 400


def test_reauth_begin_refuses_an_unknown_purpose(passkey_user: PasskeyUser, redis_client):
    """The server refuses a purpose outside the list (the generated client checks it too, so this is sent raw).

    tableRef: api-endpoint-behaviour #F5
    """
    before = ceremony_keys(redis_client)
    resp = raw_request("POST", "/api/v1/webauthn/passkey/reauth/begin", passkey_user.session_cookie,
                       {"purpose": "unknown_purpose"})

    assert resp.status == 400
    assert ceremony_keys(redis_client) == before


# ----------------------------------------------------------------------
# Adding and deleting passkeys
# ----------------------------------------------------------------------
def test_add_passkey_needs_verification(passkey_user: PasskeyUser, redis_client):
    """tableRef: api-endpoint-behaviour #F3"""
    before = ceremony_keys(redis_client)
    resp = add_passkey_begin(passkey_user.session_cookie)

    assert resp.status == 400
    assert ceremony_keys(redis_client) == before


def test_add_passkey_with_a_reauth_token(passkey_user: PasskeyUser):
    """The options exclude the account's credentials; a new one is added and signs in.

    tableRef: api-endpoint-behaviour #F3, #F3b, #F4
    """
    token = reauth_token(passkey_user, "passkey_add")
    begin = add_passkey_begin(passkey_user.session_cookie, reauth_token=token)
    assert begin.status == 200, begin.body
    assert len(begin.body["publicKey"]["excludeCredentials"]) == 1
    with pytest.raises(InvalidStateError):
        passkey_user.authenticator.create(begin.body)

    second = new_authenticator()
    second_id, credential = second.create(begin.body)
    finish = add_passkey_finish(passkey_user.session_cookie, begin.cookie(TEMP_COOKIE), credential)
    assert finish.status == 201, finish.body

    passkey_user.authenticator.credentials.update(second.credentials)
    passkey_user.credential_ids.append(second_id)
    assert login(passkey_user, second_id).status == 201
    assert add_passkey_begin(passkey_user.session_cookie, reauth_token=token).status == 400, "the token is single-use"


def test_add_passkey_with_the_current_password():
    """tableRef: api-endpoint-behaviour #F3, #F4"""
    account, cookie, password, email = create_account()
    try:
        user = PasskeyUser(email=email, authenticator=new_authenticator(), session=cookie_value(cookie, AUTH_COOKIE))
        credential_id = add_passkey(user, current_password=password)

        assert stored_credential(credential_id)["account_id"] is not None
        assert login(user, credential_id).status == 201
    finally:
        delete_account(cookie, password, account_id=account.id)


def test_passkey_issues_no_password_set_token_to_an_account_with_a_password():
    """Changing an existing password takes the current password and its 2FA code, not a passkey.
    tableRef: api-endpoint-behaviour #B3a #F5 #F6"""
    account, cookie, password, email = create_account()
    try:
        user = PasskeyUser(email=email, authenticator=new_authenticator(), session=cookie_value(cookie, AUTH_COOKIE))
        add_passkey(user, current_password=password)
        begin = reauth_begin(user.session_cookie, "password_set")
        assert begin.status == 400, begin.body
        assert begin.body["error"] == "confirm a password change with the current password"
        assert reauth(user, "email_change").status == 201, "other purposes are unaffected"
    finally:
        delete_account(cookie, password, account_id=account.id)


def test_delete_passkey_with_a_reauth_token(passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #F8"""
    first = passkey_user.credential_id
    second = add_passkey_on_new_authenticator(passkey_user)

    token = reauth_token(passkey_user, "passkey_delete")
    resp = delete_passkey(passkey_user.session_cookie, first, reauth_token=token)
    assert resp.status == 204, resp.body
    assert stored_credential(first) is None

    begin = login_begin(passkey_user.email)
    assert len(begin.body["publicKey"]["allowCredentials"]) == 1
    passkey_user.credential_ids.remove(first)
    assert login(passkey_user, second).status == 201


def add_passkey_on_new_authenticator(user: PasskeyUser) -> bytes:
    token = reauth_token(user, "passkey_add")
    begin = add_passkey_begin(user.session_cookie, reauth_token=token)
    other = new_authenticator()
    credential_id, credential = other.create(begin.body)
    assert add_passkey_finish(user.session_cookie, begin.cookie(TEMP_COOKIE), credential).status == 201
    user.authenticator.credentials.update(other.credentials)
    user.credential_ids.append(credential_id)
    return credential_id


def test_the_last_passkey_of_an_account_without_password_cannot_be_deleted(passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #F8a"""
    token = reauth_token(passkey_user, "passkey_delete")

    resp = delete_passkey(passkey_user.session_cookie, passkey_user.credential_id, reauth_token=token)
    assert resp.status == 400
    assert "only way to sign in" in resp.body["error"]
    assert stored_credential(passkey_user.credential_id) is not None
    second = add_passkey_on_new_authenticator(passkey_user)
    assert delete_passkey(passkey_user.session_cookie, second, reauth_token=token).status == 204, (
        "the refused deletion must not consume the token"
    )


def test_another_accounts_passkey_cannot_be_deleted(passkey_user: PasskeyUser, second_passkey_user: PasskeyUser):
    """Another account's passkey is refused exactly like one that does not exist, and is kept.

    tableRef: api-endpoint-behaviour #F8
    """
    add_passkey_on_new_authenticator(passkey_user)
    add_passkey_on_new_authenticator(second_passkey_user)
    token = reauth_token(second_passkey_user, "passkey_delete")

    foreign = delete_passkey(second_passkey_user.session_cookie, passkey_user.credential_id, reauth_token=token)
    missing = delete_passkey(second_passkey_user.session_cookie, b"no-such-credential", reauth_token=token)

    assert foreign.status >= 400
    assert (foreign.status, foreign.body) == (missing.status, missing.body)
    assert stored_credential(passkey_user.credential_id) is not None


# ----------------------------------------------------------------------
# First password on a passkey-only account
# ----------------------------------------------------------------------
def test_passkey_only_account_sets_a_first_password(passkey_user: PasskeyUser):
    """A session alone cannot set a password; a password_set reauth token can.

    tableRef: api-endpoint-behaviour #B3a
    """
    password = generate_complex_password()
    assert set_first_password(passkey_user.session_cookie, password, reauth_token=None).status >= 400

    token = reauth_token(passkey_user, "password_set")
    resp = set_first_password(passkey_user.session_cookie, password, reauth_token=token)
    assert resp.status in (200, 204), resp.body

    conf = api_config.Configuration(host=get_settings().DNS_API_ADDR)
    with client.ApiClient(conf) as api_client:
        login_resp = api.AuthenticationApi(api_client).api_v1_login_post_with_http_info(
            body=RequestsLoginBody(email=passkey_user.email, password=password)
        )
        assert login_resp.status_code == 200


# ----------------------------------------------------------------------
# User verification: required to create a passkey; sign-in still accepts UV=0
# until the announced date and stores it
# ----------------------------------------------------------------------
def test_signup_requires_user_verification():
    """Registration options require UV and a credential created without it is refused
    (W3C WebAuthn L3 §5.8.6, §7.1 step 16).

    tableRef: api-endpoint-behaviour #F1, #F2, #F14
    """
    authenticator = new_authenticator(user_verified=False)
    sub_id, pa_set_cookie = create_temp_subscription()
    pa_cookie = cookie_value(pa_set_cookie, PA_SESSION_COOKIE)
    begin = register_begin(random_email("passkey"), sub_id, pa_cookie)
    assert begin.status == 200
    assert begin.body["publicKey"]["authenticatorSelection"]["userVerification"] == "required"

    credential_id, credential = authenticator.create(begin.body)
    finish = register_finish(begin.cookie(TEMP_COOKIE), pa_cookie, credential)
    assert finish.status == 400, finish.body
    assert finish.body["error"] == "Unable to complete registration. Please try again."
    assert finish.cookie(AUTH_COOKIE) is None
    assert stored_credential(credential_id) is None


def test_add_passkey_requires_user_verification(passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #F3, #F4, #F14"""
    begin = add_passkey_begin(passkey_user.session_cookie, reauth_token=reauth_token(passkey_user, "passkey_add"))
    assert begin.status == 200, begin.body
    assert begin.body["publicKey"]["authenticatorSelection"]["userVerification"] == "required"

    credential_id, credential = new_authenticator(user_verified=False).create(begin.body)
    finish = add_passkey_finish(passkey_user.session_cookie, begin.cookie(TEMP_COOKIE), credential)
    assert finish.status == 400, finish.body
    assert finish.body["error"] == "Unable to add passkey. Please try again."
    assert stored_credential(credential_id) is None


def test_login_stores_user_verification(passkey_user: PasskeyUser):
    """Login keeps accepting an assertion without UV and stores the flag of the latest
    assertion, which the passkey list reports.

    tableRef: api-endpoint-behaviour #A4, #A5, #F7, #F15
    """
    begin = login_begin(passkey_user.email)
    assert "userVerification" not in begin.body["publicKey"]

    passkey_user.authenticator.user_verified = False
    try:
        resp = login(passkey_user)
        assert resp.status == 201, resp.body
        assert stored_credential(passkey_user.credential_id)["flags"]["user_verified"] is False
        assert list_passkeys(passkey_user.session_cookie).body[0]["user_verified"] is False
    finally:
        passkey_user.authenticator.user_verified = True

    resp = login(passkey_user)
    assert resp.status == 201, resp.body
    assert stored_credential(passkey_user.credential_id)["flags"]["user_verified"] is True
    assert list_passkeys(passkey_user.session_cookie).body[0]["user_verified"] is True


def test_reauth_stores_user_verification(passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #F5, #F6, #F7, #F14, #F15"""
    begin = reauth_begin(passkey_user.session_cookie, "email_change")
    assert begin.status == 200, begin.body
    assert "userVerification" not in begin.body["publicKey"]

    passkey_user.authenticator.user_verified = False
    try:
        resp = reauth(passkey_user, "email_change")
    finally:
        passkey_user.authenticator.user_verified = True
    assert resp.status == 201, resp.body
    assert stored_credential(passkey_user.credential_id)["flags"]["user_verified"] is False
    assert list_passkeys(passkey_user.session_cookie).body[0]["user_verified"] is False


def test_passkey_list_shows_no_key_material(passkey_user: PasskeyUser):
    """tableRef: api-endpoint-behaviour #F7"""
    resp = list_passkeys(passkey_user.session_cookie)
    assert resp.status == 200
    assert len(resp.body) == 1
    assert set(resp.body[0]) == {"id", "created_at", "user_verified"}
    assert resp.body[0]["id"] == str(stored_credential(passkey_user.credential_id)["_id"])
    assert resp.body[0]["user_verified"] is True
