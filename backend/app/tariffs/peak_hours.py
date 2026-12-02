"""Seasonal peak hours from the versioned reference files, chosen by utility and billing month.

The reference files (app/tariffs/reference/<utility>_peak_hours.json) hold one
or more schedule versions, each with the date it applies from, its seasons and
its sources. A file is checked when it is loaded: every month must fall in
exactly one season, and every window must be a valid time range. Nothing here
holds or applies a tariff rate.
"""
from __future__ import annotations

import json
import re
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any

from .utilities import utility_code
from .versions import ReferenceError, check_sources, version_for

__all__ = ["ReferenceError", "load_peak_hours", "schedule_for", "season_for"]

REFERENCE_DIR = Path(__file__).resolve().parent / "reference"
_TIME = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _minutes(text: str) -> int:
    match = _TIME.match(text)
    if not match:
        raise ReferenceError(f"Invalid time {text!r}")
    return int(match.group(1)) * 60 + int(match.group(2))


def _check(reference: dict[str, Any], name: str) -> dict[str, Any]:
    if not isinstance(reference.get("utility"), str) or not reference.get("versions"):
        raise ReferenceError(f"{name}: utility and versions are required")
    for version in reference["versions"]:
        for key in ("schedule_version", "applies_from", "seasons", "off_peak", "sources"):
            if not version.get(key):
                raise ReferenceError(f"{name}: {key} is required")
        date.fromisoformat(version["applies_from"])
        if version.get("applies_until"):
            date.fromisoformat(version["applies_until"])
        months = [month for season in version["seasons"] for month in season["months"]]
        if sorted(months) != list(range(1, 13)):
            raise ReferenceError(f"{name} {version['schedule_version']}: every month must be in exactly one season")
        for season in version["seasons"]:
            for window in season["peak"]:
                if _minutes(window["start"]) >= _minutes(window["end"]):
                    raise ReferenceError(f"{name} {version['schedule_version']}: a peak window must end after it starts")
        check_sources(version["sources"], f"{name} {version['schedule_version']}")
    return reference


@lru_cache
def load_peak_hours() -> dict[str, dict[str, Any]]:
    """Every peak-hour reference file, checked, by utility code."""
    references = {}
    for path in sorted(REFERENCE_DIR.glob("*_peak_hours.json")):
        reference = _check(json.loads(path.read_text(encoding="utf-8")), path.name)
        references[reference["utility"]] = reference
    return references


def schedule_for(utility_name: Any, month: date | None) -> tuple[dict[str, Any] | None, str | None]:
    """The schedule version that applies to a bill of `month` (first day), or None with the reason.

    Reasons: "utility_not_covered" (no reference file for this company, or the
    company could not be read), "month_not_read", "no_schedule_for_month" (the
    bill is from before the first version, or after the last one ends).
    """
    code = utility_code(utility_name)
    reference = load_peak_hours().get(code) if code else None
    if reference is None:
        return None, "utility_not_covered"
    if month is None:
        return None, "month_not_read"
    version = version_for(reference["versions"], month)
    if version:
        return {"utility": reference["utility"], **version}, None
    return None, "no_schedule_for_month"


def season_for(version: dict[str, Any], month: date) -> dict[str, Any]:
    """The season of a schedule version that `month` falls in (every month is in exactly one)."""
    return next(season for season in version["seasons"] if month.month in season["months"])
