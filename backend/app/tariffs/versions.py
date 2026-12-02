"""Rules shared by every tariff reference file: choosing a version by billing month, and checking sources."""
from __future__ import annotations

from datetime import date
from typing import Any


class ReferenceError(ValueError):
    """A reference file is malformed (a programming error, caught by the tests)."""


def check_sources(sources: Any, where: str) -> None:
    """Every source needs a title, role, https URL and a publication date, or a note saying none is recorded.

    A date is never made up, and a publication date is never taken to be the date a document took effect.
    """
    if not isinstance(sources, list) or not sources:
        raise ReferenceError(f"{where}: sources are required")
    for source in sources:
        if not (source.get("url", "").startswith("https://") and source.get("title") and source.get("role")
                and (source.get("document_date") or source.get("date_note"))):
            raise ReferenceError(f"{where}: every source needs a title, role, "
                                 "https URL and a date (or a note saying none is recorded)")
        if source.get("document_date"):
            date.fromisoformat(source["document_date"])


def version_for(versions: list[dict[str, Any]], month: date) -> dict[str, Any] | None:
    """The version that covers a bill of `month` (its first day), or None.

    Only whole months on or after `applies_from` are covered: a version that starts mid-month does not
    cover that month, so a bill is never matched to a version that may not have applied to all of it.
    """
    for version in sorted(versions, key=lambda item: item["applies_from"], reverse=True):
        starts = date.fromisoformat(version["applies_from"])
        ends = date.fromisoformat(version["applies_until"]) if version.get("applies_until") else None
        if starts <= month and (ends is None or month < ends):
            return version
    return None
