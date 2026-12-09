"""The subscription guard in restricted states (Limited Access, Inactive, Pending Delete).

Grouped like the API endpoint access matrix in subscription-lifecycle-enforcement: always
allowed, allowed in Limited Access only, and blocked in every restricted state.

specRef: subscription-lifecycle-enforcement (API endpoint access matrix);
api-endpoint-behaviour #G27 #J3 #J52 #J6 #J12 #B15 #F5 #F6.
"""

from datetime import datetime, timezone

import pytest
import requests
from bson import ObjectId
from libs.accounts import RESTRICTED_STATES, create_account, delete_account, move_subscription_to
from libs.export_import_helpers import do_export
from libs.passkeys import delete_passkey_account, reauth_token, signup
from libs.session import ProfileSession
from libs.settings import get_settings
from libs.statistics_helpers import STATS_COLLECTIONS
from libs.totp import disable_totp, enable_totp, totp_code, totp_status
from pymongo import MongoClient

API = f"{get_settings().DNS_API_ADDR}/api/v1"


@pytest.fixture(scope="module")
def mongo_db():
    c = MongoClient(get_settings().MONGO_URI, serverSelectionTimeoutMS=5000)
    yield c[get_settings().MONGO_DB]
    c.close()


def _move_to(db, account_id: str, cookie: str, state: str) -> None:
    move_subscription_to(db, account_id, state)
    assert requests.get(f"{API}/sub", headers={"Cookie": cookie}, timeout=15).json()["status"] == state


def _exists(db, account_id: str) -> bool:
    return db.accounts.find_one({"_id": ObjectId(account_id)}) is not None


# ----------------------------------------------------------------------
# Reauth, deletion and 2FA
# ----------------------------------------------------------------------
def _reauth(cookie: str, password: str, purpose: str) -> requests.Response:
    return requests.post(f"{API}/accounts/reauth", headers={"Cookie": cookie}, timeout=15,
                         json={"purpose": purpose, "current_password": password})


def _delete(cookie: str, token: str) -> requests.Response:
    headers = {"Cookie": cookie}
    code = requests.post(f"{API}/accounts/current/deletion-code", headers=headers, timeout=15).json()["code"]
    return requests.delete(f"{API}/accounts/current", headers=headers, timeout=15,
                           json={"deletion_code": code, "reauth_token": token})


def _cleanup_2fa_account(db, account_id: str, cookie: str, password: str, secret: str | None) -> None:
    """Deletion needs a second factor while 2FA is on, and 2FA changes need Limited Access or better."""
    if secret and totp_status(cookie).enabled:
        _move_to(db, account_id, cookie, "limited_access")
        disable_totp(cookie, totp_code(secret), password)
    delete_account(cookie, password, account_id=account_id)


@pytest.fixture(params=list(RESTRICTED_STATES))
def restricted_account(request, mongo_db):
    account, cookie, password, _ = create_account()
    _move_to(mongo_db, account.id, cookie, request.param)
    yield account, cookie, password, request.param
    if _exists(mongo_db, account.id):
        delete_account(cookie, password, account_id=account.id)


# ----------------------------------------------------------------------
# Data collection
# ----------------------------------------------------------------------
def _patch(user, pid, updates):
    return requests.patch(f"{API}/profiles/{pid}", json={"updates": updates}, headers={"Cookie": user.cookie}, timeout=15)


def _replace(path, value):
    return {"operation": "replace", "path": path, "value": value}


def _seed_data(db, pid, retention):
    now = datetime.now(timezone.utc)
    counters = {"total": 3, "blocked": 1, "dnssec": 0}
    for coll in ("statistics_15min", "statistics_1d_30d"):
        db[coll].insert_one({"bucket_start": now.replace(minute=0, second=0, microsecond=0),
                             "meta": {"profile_id": pid, "device_id": ""}, **counters})
    db[f"query_logs_{retention}"].insert_one({
        "timestamp": now, "profile_id": pid, "device_id": "", "status": "processed", "reasons": [],
        "outcome": "resolved", "protocol": "doh",
        "dns_request": {"domain": "seeded.moddns-test.com", "query_type": "A", "response_code": "NOERROR", "dnssec": False},
    })


def _stats_count(db, pid):
    return sum(db[n].count_documents({"meta.profile_id": pid}) for n in STATS_COLLECTIONS)


def _logs_count(db, pid):
    return sum(db[f"query_logs_{r}"].count_documents({"profile_id": pid}) for r in ("1h", "6h", "1d", "1w", "1m"))


@pytest.fixture(params=list(RESTRICTED_STATES))
def collecting_user(request, mongo_db):
    """A fresh account whose profile collects statistics and logs, then moved into the state."""
    user = ProfileSession.create()
    pid = user.default_profile_id
    user.patch_setting(pid, "/settings/statistics/enabled", True)
    user.patch_setting(pid, "/settings/logs/enabled", True)
    _seed_data(mongo_db, pid, user.get_profile(pid).settings.logs.retention.value)
    _move_to(mongo_db, user.account.id, user.cookie, request.param)
    yield user, pid, request.param
    user.cleanup()


class TestAlwaysAllowed:
    """specRef: subscription-lifecycle-enforcement (always allowed)."""

    def test_account_deletion(self, restricted_account, mongo_db):
        """specRef: api-endpoint-behaviour #B15 - deletion takes a password reauth token."""
        account, cookie, password, state = restricted_account
        resp = _reauth(cookie, password, "account_deletion")
        assert resp.status_code == 201, f"{state}: {resp.status_code} {resp.text}"
        resp = _delete(cookie, resp.json()["reauth_token"])
        assert resp.status_code in (200, 204), f"{state}: {resp.status_code} {resp.text}"
        assert not _exists(mongo_db, account.id)

    @pytest.mark.parametrize("state", list(RESTRICTED_STATES))
    def test_passkey_account_deletion(self, state, mongo_db):
        """specRef: api-endpoint-behaviour #F5 #F6 - a passkey-only account deletes itself
        with a passkey reauth token."""
        user = signup()
        try:
            _move_to(mongo_db, user.account_id, user.session_cookie, state)
            resp = _delete(user.session_cookie, reauth_token(user, "account_deletion"))
            assert resp.status_code in (200, 204), f"{state}: {resp.status_code} {resp.text}"
            assert not _exists(mongo_db, user.account_id)
        finally:
            if _exists(mongo_db, user.account_id):
                delete_passkey_account(user)

    def test_profile_export(self, restricted_account):
        """specRef: api-endpoint-behaviour #B15 - export takes a reauth token."""
        _, cookie, password, state = restricted_account
        resp = do_export(cookie, password)
        assert resp.status_code == 200, f"{state}: {resp.status_code} {resp.text}"

    def test_turning_data_collection_off_purges(self, collecting_user, mongo_db):
        """specRef: api-endpoint-behaviour #G27 #J6 #J12 - a turn-off-only PATCH
        passes the subscription guard and purges what it turns off."""
        user, pid, state = collecting_user
        assert _stats_count(mongo_db, pid) > 0 and _logs_count(mongo_db, pid) > 0

        resp = _patch(user, pid, [_replace("/settings/statistics/enabled", False)])
        assert resp.status_code == 200, f"{state}: {resp.text}"
        assert _stats_count(mongo_db, pid) == 0
        assert _logs_count(mongo_db, pid) > 0, "turning statistics off leaves the logs"

        # The generated Python client wraps values as {"value": x}; the guard unwraps them too.
        resp = _patch(user, pid, [_replace("/settings/logs/enabled", {"value": False})])
        assert resp.status_code == 200, f"{state}: {resp.text}"
        assert _logs_count(mongo_db, pid) == 0
        doc = mongo_db.profiles.find_one({"profile_id": pid})["settings"]
        assert doc["statistics"]["enabled"] is False and doc["logs"]["enabled"] is False

    def test_deleting_stored_data(self, collecting_user, mongo_db):
        """specRef: api-endpoint-behaviour #J3 #J52 - both deletes and the profile list are allowed."""
        user, pid, state = collecting_user
        headers = {"Cookie": user.cookie}
        assert requests.get(f"{API}/profiles", headers=headers, timeout=15).status_code == 200
        assert requests.delete(f"{API}/profiles/{pid}/statistics", headers=headers, timeout=15).status_code == 204
        assert _stats_count(mongo_db, pid) == 0
        assert requests.delete(f"{API}/profiles/{pid}/logs", headers=headers, timeout=15).status_code == 204
        assert _logs_count(mongo_db, pid) == 0


class TestLimitedAccessOnly:
    """specRef: subscription-lifecycle-enforcement (allowed during Limited Access only)."""

    def test_enable_and_disable_2fa(self, mongo_db):
        """specRef: subscription-lifecycle-enforcement (POST /accounts/mfa/totp/*)."""
        account, cookie, password, _ = create_account()
        secret = None
        try:
            _move_to(mongo_db, account.id, cookie, "limited_access")
            secret, _ = enable_totp(cookie, password)
            assert totp_status(cookie).enabled is True
            assert disable_totp(cookie, totp_code(secret), password) == 200
            assert totp_status(cookie).enabled is False
        finally:
            _cleanup_2fa_account(mongo_db, account.id, cookie, password, secret)

    def test_token_does_not_unlock_a_blocked_operation(self, mongo_db):
        """specRef: api-endpoint-behaviour #B15 - an Inactive account gets the token, but the
        guard still refuses the 2FA change it is for."""
        account, cookie, password, _ = create_account()
        secret = None
        try:
            secret, _ = enable_totp(cookie, password)
            _move_to(mongo_db, account.id, cookie, "inactive")
            resp = _reauth(cookie, password, "totp_disable")
            assert resp.status_code == 201, resp.text
            resp = requests.post(f"{API}/accounts/mfa/totp/disable", headers={"Cookie": cookie}, timeout=15,
                                 json={"otp": totp_code(secret), "reauth_token": resp.json()["reauth_token"]})
            assert resp.status_code == 403 and resp.json()["status"] == "inactive", resp.text
            assert totp_status(cookie).enabled is True
        finally:
            _cleanup_2fa_account(mongo_db, account.id, cookie, password, secret)


class TestBlockedWhenRestricted:
    """specRef: subscription-lifecycle-enforcement (blocked during Limited Access, Inactive and Pending Delete)."""

    def test_turning_data_collection_on_and_other_changes(self, collecting_user, mongo_db):
        """specRef: api-endpoint-behaviour #G27 - anything but a turn-off is the guard's 403."""
        user, pid, state = collecting_user
        blocked = [
            [_replace("/settings/statistics/retention", "1y")],
            [_replace("/settings/logs/log_domains", False)],
            [_replace("/settings/statistics/enabled", False), _replace("/name", "renamed")],
            [_replace("/settings/statistics/enabled", False), _replace("/settings/logs/enabled", True)],
        ]
        for updates in blocked:
            resp = _patch(user, pid, updates)
            assert resp.status_code == 403, f"{state} {updates}: {resp.status_code}"
            assert resp.json()["status"] == state
        assert requests.delete(f"{API}/profiles/{pid}", headers={"Cookie": user.cookie}, timeout=15).status_code == 403
        # Nothing was applied: both sources are still on and the data is still there.
        doc = mongo_db.profiles.find_one({"profile_id": pid})
        assert doc["settings"]["statistics"]["enabled"] is True and doc["name"] != "renamed"
        assert _stats_count(mongo_db, pid) > 0

        # Off, then on again: turning on stays blocked.
        assert _patch(user, pid, [_replace("/settings/statistics/enabled", False)]).status_code == 200
        assert _patch(user, pid, [_replace("/settings/statistics/enabled", True)]).status_code == 403
