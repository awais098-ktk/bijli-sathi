"""Notified peak and off-peak (TOU) variable energy charges, chosen by utility and billing month.

The reference files (app/tariffs/reference/<utility>_tou_rates.json) hold one or
more rate versions, each with its notification, the date it applies from, its
rows and its sources. They are kept apart from the peak-hour timings.

A rate is a published variable energy charge, not a customer's cost per unit:
fixed charges, the Fuel Price Adjustment, quarterly adjustments and taxes are
separate, and a row holds nothing but its peak and off-peak charge. Nothing
here calculates a bill or splits units into peak and off-peak.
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

REFERENCE_DIR = Path(__file__).resolve().parent / "reference"

FAMILIES = {"A1", "A2", "B1", "B2", "B3", "B4", "C1", "C2", "C3", "D1", "D2", "AJK"}
ROW_KEYS = {"id", "group", "code", "family", "description", "min_load_kw", "min_inclusive", "max_load_kw", "peak", "off_peak",
            "other_codes", "code_note"}
_RATE = re.compile(r"^\d{1,3}(\.\d{1,2})?$")

# Match outcomes.
APPLIES = "applies"              # a TOU bill whose tariff row and eligibility are confirmed
SINGLE_RATE = "single_rate"      # the bill is single-rate: no TOU rate applies to it
NOT_CONFIRMED = "not_confirmed"  # the rates are general reference information for this bill


def _is_rate(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 and bool(_RATE.match(str(value)))


def _check(reference: dict[str, Any], name: str) -> dict[str, Any]:
    if not isinstance(reference.get("utility"), str) or not reference.get("versions"):
        raise ReferenceError(f"{name}: utility and versions are required")
    for version in reference["versions"]:
        where = f"{name} {version.get('rate_version')}"
        for key in ("rate_version", "notification", "notification_date", "effective_from", "applies_from",
                    "unit", "rows", "not_included", "sources"):
            if not version.get(key):
                raise ReferenceError(f"{where}: {key} is required")
        for key in ("notification_date", "effective_from", "applies_from"):
            date.fromisoformat(version[key])
        if version.get("applies_until"):
            date.fromisoformat(version["applies_until"])
        if version["unit"] != "PKR/kWh":
            raise ReferenceError(f"{where}: rates must be in PKR/kWh")
        ids = [row.get("id") for row in version["rows"]]
        if len(set(ids)) != len(ids):
            raise ReferenceError(f"{where}: row ids must be unique")
        for row in version["rows"]:
            # Only a peak and an off-peak variable charge: nothing else (fixed charges, FCA, taxes) may be added to a row.
            if set(row) != ROW_KEYS:
                raise ReferenceError(f"{where} {row.get('id')}: a row has exactly the fields {sorted(ROW_KEYS)}")
            if row["family"] not in FAMILIES:
                raise ReferenceError(f"{where} {row['id']}: unknown tariff family {row['family']!r}")
            # A code another source uses for this row is kept only with a note saying which source uses it.
            if not isinstance(row["other_codes"], list) or (row["other_codes"] and not row["code_note"]):
                raise ReferenceError(f"{where} {row['id']}: other codes need a code_note naming their source")
            if not (_is_rate(row["peak"]) and _is_rate(row["off_peak"])):
                raise ReferenceError(f"{where} {row['id']}: peak and off-peak must be positive rates with at most 2 decimals")
        check_sources(version["sources"], where)
    return reference


@lru_cache
def load_tou_rates() -> dict[str, dict[str, Any]]:
    """Every TOU rate reference file, checked, by utility code."""
    references = {}
    for path in sorted(REFERENCE_DIR.glob("*_tou_rates.json")):
        reference = _check(json.loads(path.read_text(encoding="utf-8")), path.name)
        references[reference["utility"]] = reference
    return references


def rates_for(utility_name: Any, month: date | None) -> tuple[dict[str, Any] | None, str | None]:
    """The rate version for a bill of `month` (first day), or None with the reason.

    Reasons: "utility_not_covered", "month_not_read", "no_rates_for_month" (no
    verified version covers that billing month; a later version is never used
    for an earlier bill).
    """
    code = utility_code(utility_name)
    reference = load_tou_rates().get(code) if code else None
    if reference is None:
        return None, "utility_not_covered"
    if month is None:
        return None, "month_not_read"
    version = version_for(reference["versions"], month)
    if version:
        return {"utility": reference["utility"], **version}, None
    return None, "no_rates_for_month"


_CODE = re.compile(r"^\s*([A-DK])\s*-?\s*(\d)?", re.IGNORECASE)
# The sub-letter after the class digit: "A-1a(01)" -> "a", "B1(b)" -> "b", "C-1(c)" -> "c".
_SUB_LETTER = re.compile(r"^\s*[A-DK]\s*-?\s*\d\s*\(?\s*([A-Z])(?![A-Z])", re.IGNORECASE)
# Rows whose catalogue code has no sub-letter, but whose TOU tariff has one in S.R.O. 279(I)/2026,
# Annex-A-1: A-1 (b) "sanctioned load 5 kW & above, Time of Use"; A-2 (c) "Time of Use".
_TOU_SUB_LETTER = {"A1": "b", "A2": "c"}
_CATEGORY_WORDS = (
    (("ajk", "azad"), "AJK"),
    (("scarp",), "D1"),
    (("domestic", "residential"), "A1"),
    (("commercial",), "A2"),
    (("agri", "tube"), "D2"),
    (("industrial",), "B"),
    (("single point", "single-point", "bulk"), "C"),
)


def code_family(tariff: Any) -> str | None:
    """"A1", "B2", "C2", ... from the printed tariff code ("A-1a(01)"); None when the code is missing or unclear.

    The class digit is required: it also fixes the supply voltage (B3 and C-2 are
    11/33 kV, B4 and C-3 are 66 kV and above), which a bill rarely prints.
    """
    if not isinstance(tariff, str):
        return None
    if re.search(r"\b(ajk|azad)\b", tariff, re.IGNORECASE):
        return "AJK"
    match = _CODE.match(tariff)
    family = (match.group(1).upper() + (match.group(2) or "")) if match else None
    return family if family in FAMILIES else None


def sub_letter(code: Any) -> str | None:
    """The lower-case sub-letter of a tariff code ("A-1a(01)" -> "a"), or None when it has none."""
    match = _SUB_LETTER.match(code) if isinstance(code, str) else None
    return match.group(1).lower() if match else None


def _tou_sub_letter(row: dict[str, Any]) -> str | None:
    """The sub-letter a printed code needs for this TOU row; None for rows that have none (B3, B4, AJK)."""
    return sub_letter(row["code"]) or _TOU_SUB_LETTER.get(row["family"])


def bill_group(rows: list[dict[str, Any]], tariff: Any, category: Any) -> str | None:
    """The catalogue group of the bill's own tariff ("Residential" for A-1a(01)), for labelling only."""
    family = code_family(tariff) or category_family(category)
    return next((row["group"] for row in rows if family and row["family"].startswith(family)), None)


def category_family(category: Any) -> str | None:
    """A broad family from the printed consumer category ("DOMESTIC" -> "A1"); used only to check the code."""
    if isinstance(category, str):
        text = category.lower()
        for words, family in _CATEGORY_WORDS:
            if any(word in text for word in words):
                return family
    return None


def _agrees(code: str, category: str | None) -> bool:
    """Whether a printed category is consistent with the tariff code (no category printed: nothing to contradict)."""
    if category is None:
        return True
    if "AJK" in (code, category) or code[0] == "A" or category[0] == "A":
        return code == category
    return code[0] == category[0]   # B, C and D: the category does not say which class


def _compact(code: Any) -> str:
    return re.sub(r"[^A-Z0-9]+", "", code.upper()) if isinstance(code, str) else ""


def _in_band(row: dict[str, Any], load: float) -> bool:
    low, high = row["min_load_kw"], row["max_load_kw"]
    above = low is None or (load >= low if row["min_inclusive"] else load > low)
    return above and (high is None or load <= high)


def match_row(rows: list[dict[str, Any]], tariff: Any, category: Any, load_kw: Any, billing_kind: str) -> dict[str, Any]:
    """Which rate row applies to this bill, only when that is certain.

    A row applies only to a bill that shows it is time-of-use (printed peak and
    off-peak figures), whose printed tariff code points to exactly one row (a
    category name alone never does), whose printed category does not contradict
    that code, whose sub-letter is the TOU one (A-1b, not A-1a), and whose
    sanctioned load is within the row's load range (a row
    with a range needs the load to be read). The utility and billing period are
    settled before this, by choosing the rate version. A printed
    code that another source uses for a different row (e.g. C-1(b): 400 V in the
    notification, 11/33 kV TOU in the IESCO guide) is ambiguous. Anything else
    leaves the table as general reference information.
    """
    if billing_kind == "single_rate":
        return {"status": SINGLE_RATE, "row_id": None, "reason": "single_rate_bill"}
    if billing_kind != "time_of_use":
        return {"status": NOT_CONFIRMED, "row_id": None, "reason": "tou_not_confirmed"}
    if not isinstance(tariff, str) or not tariff.strip():
        return {"status": NOT_CONFIRMED, "row_id": None, "reason": "tariff_code_not_read"}
    family = code_family(tariff)
    candidates = [row for row in rows if row["family"] == family]
    if not candidates:
        return {"status": NOT_CONFIRMED, "row_id": None, "reason": "category_not_matched"}
    if not _agrees(family, category_family(category)):
        return {"status": NOT_CONFIRMED, "row_id": None, "reason": "category_conflict"}
    # Sub-letters are kept: A-1a (under 5 kW) is not the A-1 TOU tariff (A-1b), whatever the load says.
    printed_letter = sub_letter(tariff)
    candidates = [row for row in candidates if _tou_sub_letter(row) in (None, printed_letter)]
    if not candidates:
        return {"status": NOT_CONFIRMED, "row_id": None,
                "reason": "sub_category_not_read" if printed_letter is None else "sub_category_mismatch"}
    load = load_kw if isinstance(load_kw, (int, float)) and not isinstance(load_kw, bool) and load_kw > 0 else None
    if load is None:
        candidates = [row for row in candidates if row["min_load_kw"] is None and row["max_load_kw"] is None]
    else:
        candidates = [row for row in candidates if _in_band(row, load)]
    if len(candidates) != 1:
        return {"status": NOT_CONFIRMED, "row_id": None,
                "reason": "load_not_read" if load is None else "eligibility_not_confirmed"}
    printed = _compact(tariff)
    elsewhere = [row for row in rows if printed and any(printed.startswith(_compact(code)) for code in row["other_codes"])]
    if elsewhere and candidates[0] not in elsewhere:
        return {"status": NOT_CONFIRMED, "row_id": None, "reason": "code_ambiguous"}
    return {"status": APPLIES, "row_id": candidates[0]["id"], "reason": None}
