"""Resolve old IESCO reference numbers to the current ones.

IESCO renumbered every consumer: bills printed before the change carry a
14-digit reference the bill portal no longer accepts ("Your reference number
may have been changed"). The IESCO website publishes the official mapping at
https://iesco.com.pk/search-reference-number — a session + CSRF-token POST that
translates old↔new numbers and returns the consumer name, which doubles as a
sanity check.

This module only translates; the portal lookup still validates the result.
Failures (site down, odd payload) fall back to the number the customer gave —
the portal's own "not found" then stays the honest answer.
"""
from __future__ import annotations

import re
import threading
import time

import httpx

PAGE_URL = "https://iesco.com.pk/search-reference-number"
SEARCH_URL = "https://iesco.com.pk/search-reference"
USER_AGENT = "BijliSathi/1.0 (customer-requested bill lookup)"
_TIMEOUT = httpx.Timeout(15.0, connect=10.0)
_TOKEN_RE = re.compile(r"_token: '([A-Za-z0-9]+)'")
_CACHE_TTL_S = 24 * 3600

_cache: dict[str, tuple[str, float]] = {}
_cache_lock = threading.Lock()


def resolve_reference(reference: str) -> str:
    """Return the current reference number for `reference` (14 digits).

    The input may be an old-format number; if the IESCO mapping knows it, the
    new number comes back. Unknown or unreachable mappings return the input.
    """
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(reference)
        if hit and now - hit[1] < _CACHE_TTL_S:
            return hit[0]

    resolved = reference
    try:
        resolved = _lookup_mapping(reference)
    except Exception:
        pass  # mapping is best-effort; the portal's not-found stays truthful

    with _cache_lock:
        _cache[reference] = (resolved, now)
    return resolved


def _lookup_mapping(reference: str) -> str:
    with httpx.Client(
        headers={"User-Agent": USER_AGENT, "X-Requested-With": "XMLHttpRequest"},
        timeout=_TIMEOUT,
        follow_redirects=True,
    ) as client:
        page = client.get(PAGE_URL)
        page.raise_for_status()
        token = _TOKEN_RE.search(page.text)
        if token is None:
            return reference
        for kind in ("old", "new"):
            resp = client.post(
                SEARCH_URL,
                data={"_token": token.group(1), "type": kind, "query": reference},
                headers={"Referer": PAGE_URL},
            )
            if resp.status_code != 200:
                continue
            data = (resp.json() or {}).get("data") or {}
            new_ref = data.get("new_ref_no")
            if isinstance(new_ref, str) and new_ref.isdigit() and len(new_ref) == 14:
                return new_ref
    return reference


def _clear_cache() -> None:  # test hook
    with _cache_lock:
        _cache.clear()
