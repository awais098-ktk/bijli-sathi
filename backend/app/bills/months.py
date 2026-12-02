"""Billing months and printed dates, read the same way the React app reads them.

`billing_month` follows parseBillMonth in frontend/src/bill/metrics.ts: a
month name followed by a 2- or 4-digit year ("OCT 25", "October 2025",
"Oct-2025"). The browser's loose Date.parse fallback depends on the
computer's time zone, so the server only adds unambiguous forms
("2025-10", "2025-10-15", "10/2025"). Anything else is NULL, never a guess.
"""
from __future__ import annotations

import re
from datetime import date

_MONTHS = {
    "january": 1, "jan": 1, "february": 2, "feb": 2, "march": 3, "mar": 3, "april": 4, "apr": 4, "may": 5,
    "june": 6, "jun": 6, "july": 7, "jul": 7, "august": 8, "aug": 8, "september": 9, "sept": 9, "sep": 9,
    "october": 10, "oct": 10, "november": 11, "nov": 11, "december": 12, "dec": 12,
}
_NAME = "january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec"
_MONTH_NAME_YEAR = re.compile(rf"\b({_NAME})\s*[-/, ]*\s*['’]?(\d{{2,4}})\b", re.IGNORECASE)
_ISO_MONTH = re.compile(r"^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$")
_MONTH_SLASH_YEAR = re.compile(r"^(\d{1,2})[/-](\d{4})$")
_DAY_NAME_YEAR = re.compile(rf"^(\d{{1,2}})\s*[- /]?\s*({_NAME})\s*[- /,]?\s*['’]?(\d{{2,4}})$", re.IGNORECASE)
_DAY_MONTH_YEAR = re.compile(r"^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$")


def _year(text: str) -> int:
    year = int(text)
    if year < 100:
        year += 1900 if year >= 70 else 2000
    return year


def _safe_date(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def billing_month(value: object) -> date | None:
    """The first day of the billing month, or None when it cannot be read."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = re.sub(r"[.,]", " ", value.strip())
    match = _MONTH_NAME_YEAR.search(text)
    if match:
        year = _year(match.group(2))
        return _safe_date(year, _MONTHS[match.group(1).lower()], 1) if 1 <= year <= 9999 else None
    text = text.strip()
    if match := _ISO_MONTH.match(text):
        return _safe_date(int(match.group(1)), int(match.group(2)), 1)
    if match := _MONTH_SLASH_YEAR.match(text):
        return _safe_date(int(match.group(2)), int(match.group(1)), 1)
    return None


def printed_date(value: object) -> date | None:
    """A printed date such as "15 OCT 25", "15-Oct-2025", "2025-10-15" or "15/10/2025" (day first), else None."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().replace(",", " ").replace(".", " ").strip()
    text = re.sub(r"\s+", " ", text)
    if match := _DAY_NAME_YEAR.match(text):
        return _safe_date(_year(match.group(3)), _MONTHS[match.group(2).lower()], int(match.group(1)))
    if (match := _ISO_MONTH.match(text)) and match.group(3):
        return _safe_date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    if match := _DAY_MONTH_YEAR.match(value.strip()):
        return _safe_date(int(match.group(3)), int(match.group(2)), int(match.group(1)))
    return None
