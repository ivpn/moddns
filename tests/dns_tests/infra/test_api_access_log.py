"""API access-log smoke test.

Checks the access log as deployed: the API container's stdout, read through
the Docker API. The skip rule itself is covered by the Go tests in
``api/api/access_log_test.go``; this test only proves the built image still
writes access lines to stdout and still leaves out successful polled requests.

Spec: ``docs/specs/logging-behaviour.md`` Section E.
"""

import re
import time
import uuid

import docker
import requests

from libs.settings import get_settings

API_CONTAINER = "dnsapi"
LOG_TIMEOUT_S = 15.0
POLL_INTERVAL_S = 0.5
# Fiber logger default format: "<time> | <status> | <latency> | <ip> | <method> | <path> | <error>"
ACCESS_LINE = re.compile(r"\|\s*(?P<status>\d{3})\s*\|[^|]*\|[^|]*\|\s*(?P<method>[A-Z]+)\s*\|\s*(?P<path>\S+)\s*\|")


def access_lines(since: int) -> list[tuple[int, str, str]]:
    client = docker.from_env()
    try:
        raw = client.containers.get(API_CONTAINER).logs(stdout=True, stderr=False, since=since)
    finally:
        client.close()
    lines = []
    for line in raw.decode("utf-8", errors="replace").splitlines():
        if m := ACCESS_LINE.search(line):
            lines.append((int(m["status"]), m["method"], m["path"]))
    return lines


def get(path: str) -> int:
    base = get_settings().DNS_API_ADDR
    return requests.get(base + path, headers={"Accept": "application/json"}, timeout=10).status_code


def test_access_log_skips_successful_polled_requests():
    """specRef: logging-behaviour.md E1, E3

    Successful announcements and health requests leave no access line; a 401
    sent afterwards does. Stdout keeps write order, so once the 401 line is
    visible every earlier request has been logged or skipped.
    """
    since = int(time.time()) - 1
    marker = f"/api/v1/access-log-smoke-{uuid.uuid4().hex}"

    assert get("/api/v1/announcements") == 200
    assert get("/health/live") == 200
    assert get("/health/ready") == 200
    assert get(marker) == 401

    deadline = time.monotonic() + LOG_TIMEOUT_S
    lines = access_lines(since)
    while (401, "GET", marker) not in lines:
        assert time.monotonic() < deadline, f"no access line for {marker} within {LOG_TIMEOUT_S}s"
        time.sleep(POLL_INTERVAL_S)
        lines = access_lines(since)

    quiet = {"/api/v1/announcements", "/health/live", "/health/ready"}
    leaked = [line for line in lines if line[2] in quiet and 200 <= line[0] < 300]
    assert not leaked, f"successful polled requests were access-logged: {leaked}"
