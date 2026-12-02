"""Notified residential single-rate (Non-TOU, A-1(a)) slab rates, and which of them a bill's consumer is on.

The reference files (app/tariffs/reference/<utility>_residential_rates.json)
hold one or more versions, each with its notification, the date it applies
from, its slab rows (a variable charge in PKR/kWh and a fixed charge in
PKR/kW/month), the protected and lifeline definitions and their sources.

Three things are kept apart:

  family    whether the bill is on the residential single-rate tariff: an
            IESCO single-rate bill whose printed code is A-1a, whose category
            does not contradict it, and whose sanctioned load is below 5 kW.
  consumer  whether the consumer is lifeline, protected or unprotected. That is
            never decided from the current month alone. It comes from a status
            printed on the bill (cross-checked against the printed history), or
            from the bill's printed history of the 6 months before it. Missing,
            unreadable or conflicting months leave it undetermined.
  match     the one slab row for this month's units, only when the family and
            the consumer's status are both confirmed, with the published
            slab-benefit rule for that status (only protected consumers get the
            benefit of one previous slab), so the slab's rate is never presented
            as the rate of every unit.

Pro-rata (NEPRA Consumer Service Manual, revised 26 November 2025, clause
6.1.1.1): when a billing cycle is longer than the month, the units are scaled to
the month's days (208 units in 33 days is 189 for a 30-day month, rounded to the
nearest unit); the excess is carried forward and protected or lifeline status
stays intact. That is applied only when the bill gives the billing period in days
(`billing_days` on the bill or on a history row). Bills read today do not, so a
month above a limit whose period is not shown is "uncertain", never "above".

Effective date: a version applies to whole billing months on or after its
`applies_from`. The billing month in which its notification took effect
(February 2026 for S.R.O. 279(I)/2026, effective 12 February 2026) is neither
matched nor excluded: the rates are returned marked "uncertain", because whether
they applied depends on the bill's meter-reading period.

Nothing here calculates a bill or applies a rate.
"""
from __future__ import annotations

import calendar
import json
import math
import re
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.bills.months import billing_month, printed_date

from .tou_rates import category_family, code_family, sub_letter
from .utilities import utility_code
from .versions import ReferenceError, check_sources, version_for

REFERENCE_DIR = Path(__file__).resolve().parent / "reference"

STATUSES = ("lifeline", "protected", "unprotected")
ROW_KEYS = {"id", "sr", "status", "slab", "min_units", "max_units", "variable", "fixed", "label_note"}
_RATE = re.compile(r"^\d{1,3}(\.\d{1,2})?$")

# Outcomes.
IDENTIFIED = "identified"            # family: the bill is on the residential single-rate tariff
NOT_IDENTIFIED = "not_identified"    # family: it might be, but the bill does not confirm it
NOT_APPLICABLE = "not_applicable"    # family or match: the bill is on another tariff
UNDETERMINED = "undetermined"        # consumer: lifeline/protected/unprotected cannot be confirmed
APPLIES = "applies"                  # match: one slab row is confirmed for this bill
NOT_CONFIRMED = "not_confirmed"      # match: no row is confirmed (the reason says why)

# Pro-rata outcomes for one month's units (see the module docstring).
PRO_RATA_APPLIED = "applied"                  # the cycle was longer than the month: units scaled to the month
PRO_RATA_NOT_NEEDED = "not_needed"            # the cycle was not longer than the month
PERIOD_NOT_SHOWN = "period_not_shown"         # the bill does not give the billing period in days

# Whether a version covers the bill's month.
COVERED = "covered"
NOTIFICATION_MONTH = "notification_month"     # the notification took effect during this billing month


def _number(value: Any) -> float | int | None:
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _is_rate(value: Any) -> bool:
    return _number(value) is not None and value > 0 and bool(_RATE.match(str(value)))


def _check(reference: dict[str, Any], name: str) -> dict[str, Any]:
    if not isinstance(reference.get("utility"), str) or not reference.get("versions"):
        raise ReferenceError(f"{name}: utility and versions are required")
    for version in reference["versions"]:
        where = f"{name} {version.get('rate_version')}"
        for key in ("rate_version", "notification", "notification_date", "effective_from", "applies_from", "variable_unit",
                    "fixed_unit", "max_load_kw_exclusive", "rows", "not_included", "eligibility", "sources"):
            if not version.get(key):
                raise ReferenceError(f"{where}: {key} is required")
        for key in ("notification_date", "effective_from", "applies_from"):
            date.fromisoformat(version[key])
        if version.get("applies_until"):
            date.fromisoformat(version["applies_until"])
        if (version["variable_unit"], version["fixed_unit"]) != ("PKR/kWh", "PKR/kW/month"):
            raise ReferenceError(f"{where}: variable charges must be in PKR/kWh and fixed charges in PKR/kW/month")
        ids = [row.get("id") for row in version["rows"]]
        if len(set(ids)) != len(ids):
            raise ReferenceError(f"{where}: row ids must be unique")
        for row in version["rows"]:
            if set(row) != ROW_KEYS:
                raise ReferenceError(f"{where} {row.get('id')}: a row has exactly the fields {sorted(ROW_KEYS)}")
            if row["status"] not in STATUSES:
                raise ReferenceError(f"{where} {row['id']}: unknown consumer status {row['status']!r}")
            if not _is_rate(row["variable"]) or not (row["fixed"] is None or _is_rate(row["fixed"])):
                raise ReferenceError(f"{where} {row['id']}: charges must be positive with at most 2 decimals")
        # Within each status the slabs follow each other with no gap or overlap, and only the last is open-ended.
        for status in STATUSES:
            slabs = [row for row in version["rows"] if row["status"] == status]
            for before, after in zip(slabs, slabs[1:]):
                if before["max_units"] is None or after["min_units"] != before["max_units"] + 1:
                    raise ReferenceError(f"{where} {after['id']}: slabs must follow each other without gaps")
        rules = version["eligibility"]
        for status in ("protected", "lifeline"):
            if not (_number(rules.get(status, {}).get("max_units")) and _number(rules[status].get("months")) and rules[status].get("text")):
                raise ReferenceError(f"{where}: the {status} rule needs max_units, months and its text")
        pro_rata = rules.get("pro_rata")
        if not (isinstance(pro_rata, dict) and pro_rata.get("normal_period") == "calendar_month_days"
                and pro_rata.get("rounding") == "nearest" and pro_rata.get("text") and pro_rata.get("example")):
            raise ReferenceError(f"{where}: the pro_rata rule needs normal_period, rounding, text and example")
        span = rules.get("cycle_span")
        if span is not None:
            if span.get("applies_to") != "lifeline" or not isinstance(span.get("anchor_months_before"), int) \
                    or span["anchor_months_before"] < 1 or not span.get("text") or not span.get("assumption"):
                raise ReferenceError(f"{where}: the cycle_span rule needs applies_to lifeline, anchor_months_before >= 1, "
                                     "its text and its assumption")
            if span.get("status") != "engineering_assumption" or span.get("verified") is not False:
                raise ReferenceError(f"{where}: the cycle_span anchor is an engineering assumption and is never verified")
            check_sources(span.get("sources"), f"{where} cycle_span")
        check_sources(rules.get("sources"), f"{where} eligibility")
        check_sources(version["sources"], where)
    return reference


@lru_cache
def load_residential_rates() -> dict[str, dict[str, Any]]:
    """Every residential single-rate reference file, checked, by utility code."""
    references = {}
    for path in sorted(REFERENCE_DIR.glob("*_residential_rates.json")):
        reference = _check(json.loads(path.read_text(encoding="utf-8")), path.name)
        references[reference["utility"]] = reference
    return references


def residential_rates_for(utility_name: Any, month: date | None,
                          references: dict[str, dict[str, Any]] | None = None) -> tuple[dict[str, Any] | None, str | None]:
    """The version for a bill of `month` (first day), or None with the reason (as for the TOU rates).

    A version whose notification took effect during `month` (after its first day) is returned
    with `effective_period` "notification_month": it neither applies nor is ruled out.
    `references` (by utility code) replaces the reference files; tests use it for other versions.
    """
    code = utility_code(utility_name)
    reference = (load_residential_rates() if references is None else references).get(code) if code else None
    if reference is None:
        return None, "utility_not_covered"
    if month is None:
        return None, "month_not_read"
    version = version_for(reference["versions"], month)
    if version:
        return {"utility": reference["utility"], **version, "effective_period": COVERED}, None
    for version in reference["versions"]:
        effective = date.fromisoformat(version["effective_from"])
        if (effective.year, effective.month) == (month.year, month.month) and effective.day > 1:
            return {"utility": reference["utility"], **version, "effective_period": NOTIFICATION_MONTH}, None
    return None, "no_rates_for_month"


def _billing_days(value: Any) -> int | None:
    """A billing period in whole days, when one is given and plausible (1 to 120 days); otherwise None."""
    number = _number(value)
    if number is None or number != int(number) or not 1 <= number <= 120:
        return None
    return int(number)


def pro_rata(units: Any, billing_days: Any, month: date) -> dict[str, Any]:
    """`units` scaled to the days of `month` when the billing cycle was longer (CSM 2025, clause 6.1.1.1).

    208 units in 33 days, for a 30-day month: 208 / 33 x 30 = 189.09, rounded to 189; 19 units carried forward.
    """
    month_days = calendar.monthrange(month.year, month.month)[1]
    days = _billing_days(billing_days)
    units = _number(units)
    base = {"billing_days": days, "month_days": month_days, "printed_units": units}
    if units is None or days is None:
        return {**base, "status": PERIOD_NOT_SHOWN, "units": None, "carried_forward": None}
    if days <= month_days:
        return {**base, "status": PRO_RATA_NOT_NEEDED, "units": units, "carried_forward": 0}
    scaled = math.floor(units * month_days / days + 0.5)
    return {**base, "status": PRO_RATA_APPLIED, "units": scaled, "carried_forward": round(units - scaled, 2)}


def assess_month(units: Any, billing_days: Any, month: date, limit: float) -> tuple[str, dict[str, Any] | None]:
    """"within", "above" or "uncertain" against `limit`, with the pro-rata working when it was needed.

    Units at or below the limit are within. Above it, the month is above only when the bill gives
    its billing period and the units are still above the limit after pro-rata; with no period it is
    uncertain, because a longer cycle could bring it within the limit.
    """
    if _number(units) is not None and units <= limit:
        return "within", None
    working = pro_rata(units, billing_days, month)
    if working["status"] == PERIOD_NOT_SHOWN:
        return "uncertain", working
    return ("within" if working["units"] <= limit else "above"), working


def identify_family(tariff: Any, category: Any, load_kw: Any, billing_kind: str, max_load_kw: float) -> dict[str, Any]:
    """Whether the bill is on the residential single-rate tariff (A-1a), from its printed code, category, load and type."""
    def result(status: str, reason: str | None) -> dict[str, Any]:
        return {"status": status, "reason": reason}

    if billing_kind == "time_of_use":
        return result(NOT_APPLICABLE, "time_of_use_bill")
    if not isinstance(tariff, str) or not tariff.strip():
        return result(NOT_IDENTIFIED, "tariff_code_not_read")
    family = code_family(tariff)
    if family is None:
        return result(NOT_IDENTIFIED, "tariff_code_unclear")
    if family != "A1":
        return result(NOT_APPLICABLE, "not_residential_tariff")
    if category_family(category) not in (None, "A1"):
        return result(NOT_IDENTIFIED, "category_conflict")
    letter = sub_letter(tariff)
    if letter is None:
        return result(NOT_IDENTIFIED, "sub_category_not_read")
    if letter != "a":
        return result(NOT_APPLICABLE, "not_a1a_tariff")
    if billing_kind != "single_rate":
        return result(NOT_IDENTIFIED, "single_rate_not_confirmed")
    load = _number(load_kw)
    if load is None or load <= 0:
        return result(NOT_IDENTIFIED, "load_not_read")
    if load >= max_load_kw:
        return result(NOT_IDENTIFIED, "load_conflict")
    return result(IDENTIFIED, None)


# "Un-protected" on bills; "Non-protected" in S.R.O. 279(I)/2026.
_UNPROTECTED = re.compile(r"\b(un|non)\s*-?\s*protected\b", re.IGNORECASE)
_PROTECTED = re.compile(r"\bprotected\b", re.IGNORECASE)
_LIFELINE = re.compile(r"\blife\s*-?\s*line\b", re.IGNORECASE)


def printed_statuses(data: dict[str, Any]) -> list[str]:
    """The consumer statuses the bill prints (in rate-row labels, its category or its tariff), sorted; never guessed."""
    texts = [data.get("printed_consumer_status"), data.get("consumer_category"), data.get("tariff")]
    for row in data.get("unit_rate_rows") if isinstance(data.get("unit_rate_rows"), list) else []:
        if isinstance(row, dict):
            texts += [row.get("rate_description"), row.get("rate_type")]
    found = set()
    for text in texts:
        if not isinstance(text, str):
            continue
        if _UNPROTECTED.search(text):
            found.add("unprotected")
        if _PROTECTED.search(_UNPROTECTED.sub(" ", text)):
            found.add("protected")
        if _LIFELINE.search(text):
            found.add("lifeline")
    return sorted(found)


def _shift(month: date, months: int) -> date:
    """The first day of the month `months` calendar months before `month`."""
    index = month.year * 12 + month.month - 1 - months
    return date(index // 12, index % 12 + 1, 1)


def shortest_cycle_within(units: Any, month: date, limit: float) -> int | None:
    """The fewest billing days for which `units` in `month` are within `limit` after pro-rata (clause 6.1.1.1).

    One day when the units are already within it (a cycle has at least one day); None when the units are not a
    number. Pro-rata scales only a cycle longer than the month, with the same rounding as `pro_rata`.
    """
    units = _number(units)
    if units is None:
        return None
    if units <= limit:
        return 1
    month_days = calendar.monthrange(month.year, month.month)[1]
    days = month_days + 1
    while math.floor(units * month_days / days + 0.5) > limit:
        days += 1
    return days


EXCLUDED_UNDER_ASSUMPTION = "excluded_under_assumption"   # only if the engineering assumption holds; never decisive
NOT_EXCLUDED = "not_excluded"
NOT_ASSESSED = "not_assessed"


def lifeline_cycle_span(data: dict[str, Any], month: date, units: Any, rules: dict[str, Any]) -> dict[str, Any]:
    """Whether the bill's own consumption history can be within the lifeline limit after any pro-rata.

    A month above the limit is within it after pro-rata only if its billing cycle was long enough
    (`shortest_cycle_within`). Consecutive cycles do not overlap, so this month's cycle and those of the k
    printed months before it last at most from the earliest possible reading before the oldest of them to this
    bill's meter reading. The earliest possible reading of a bill month is the first day of the calendar month
    `anchor_months_before` before it (rules: eligibility.cycle_span). When the shortest cycles needed add up to
    more days than that span for some k, lifeline status is excluded *under that assumption*. The anchor is an
    engineering assumption, not an official rule, so the result never decides the status or an exemption.
    Uses only units, months and dates printed on the bill: never the billed tariff or carried-forward units.
    """
    span_rule, lifeline = rules.get("cycle_span"), rules["lifeline"]
    out: dict[str, Any] = {"method": "cycle_span", "basis": "engineering_assumption", "assumption": (span_rule or {}).get("assumption"),
                           "unit_limit": lifeline["max_units"], "result": NOT_ASSESSED, "reason": None,
                           "end_date": None, "end_basis": None,
                           "anchor_months_before": (span_rule or {}).get("anchor_months_before"),
                           "cycles": [], "decisive": None}
    if not span_rule:
        return out | {"reason": "rule_not_recorded"}
    end, basis = printed_date(data.get("reading_date")), "reading_date"
    if end is None:   # a meter is never read after its bill is issued
        end, basis = printed_date(data.get("issue_date")), "issue_date"
    if end is None:
        return out | {"reason": "reading_date_not_read"}
    out.update(end_date=end.isoformat(), end_basis=basis)
    limit = lifeline["max_units"]
    current = shortest_cycle_within(units, month, limit)
    if current is None:
        return out | {"reason": "units_not_read"}
    cycles = [{"month": month.strftime("%Y-%m"), "units_kwh": _number(units), "state": "read", "shortest_cycle_days": current}]
    for item in history_window(data.get("bill_history_rows"), month, lifeline["months"]):
        needed = (shortest_cycle_within(item["units_kwh"], date.fromisoformat(f"{item['month']}-01"), limit)
                  if item["state"] == "read" else 0)
        cycles.append({"month": item["month"], "units_kwh": item["units_kwh"], "state": item["state"],
                       "shortest_cycle_days": needed})
    out["cycles"] = cycles
    anchor = int(span_rule["anchor_months_before"])
    best = None
    for count in range(1, len(cycles)):
        oldest = date.fromisoformat(f"{cycles[count]['month']}-01")
        # The oldest cycle starts at the reading of the bill month before it, taken on or after this date.
        earliest_start = _shift(oldest, 1 + anchor)
        window = {"months": [cycle["month"] for cycle in cycles[:count + 1]],
                  "days_needed": sum(cycle["shortest_cycle_days"] for cycle in cycles[:count + 1]),
                  "earliest_start": earliest_start.isoformat(), "days_available": (end - earliest_start).days}
        if best is None or window["days_needed"] - window["days_available"] > best["days_needed"] - best["days_available"]:
            best = window
    out["decisive"] = best
    if best is None:
        return out | {"result": NOT_EXCLUDED, "reason": "history_not_printed"}
    if best["days_needed"] > best["days_available"]:
        return out | {"result": EXCLUDED_UNDER_ASSUMPTION, "reason": "cycles_too_long_for_span"}
    return out | {"result": NOT_EXCLUDED, "reason": "span_allows_pro_rata"}


def _months_before(month: date, count: int) -> list[date]:
    months, year, number = [], month.year, month.month
    for _ in range(count):
        year, number = (year - 1, 12) if number == 1 else (year, number - 1)
        months.append(date(year, number, 1))
    return months


def history_window(rows: Any, month: date, count: int) -> list[dict[str, Any]]:
    """The `count` billing months before `month`, newest first, as printed in the bill's history.

    Each month is "read" (exactly one usable figure, or the same figure printed
    twice), "missing" (not printed, or its month could not be read),
    "unreadable" (printed without a usable units figure: blank or negative) or
    "conflict" (printed more than once with different figures).
    """
    printed: dict[date, list[Any]] = {}
    days: dict[date, set[int | None]] = {}
    for row in rows if isinstance(rows, list) else []:
        if isinstance(row, dict) and (row_month := billing_month(row.get("month"))):
            printed.setdefault(row_month, []).append(row.get("units_kwh"))
            days.setdefault(row_month, set()).add(_billing_days(row.get("billing_days")))
    window = []
    for wanted in _months_before(month, count):
        values = printed.get(wanted)
        good = [_number(value) is not None and value >= 0 for value in values or []]
        usable = {value for value, ok in zip(values or [], good) if ok}
        if not values:
            state, units = "missing", None
        elif len(usable) > 1:
            state, units = "conflict", None
        elif not usable:
            state, units = "unreadable", None
        elif all(good):
            state, units = "read", next(iter(usable))
        else:   # one usable figure next to a blank or negative one for the same month
            state, units = "conflict", None
        # A billing period is used only when every row for the month gives the same one.
        period = days.get(wanted, {None})
        window.append({"month": wanted.strftime("%Y-%m"), "units_kwh": units, "state": state,
                       "billing_days": next(iter(period)) if len(period) == 1 else None})
    return window


def _history_verdict(window: list[dict[str, Any]], limit: float, record: bool = False) -> str:
    """"conflict", "missing" (no month printed), "incomplete", "within" (every month <= limit), "above"
    (a month above the limit even after pro-rata) or "period_not_shown" (a month above the limit whose
    billing period is not shown, so pro-rata cannot be ruled out). With `record`, each month keeps its
    assessment and pro-rata working.
    """
    states = {item["state"] for item in window}
    if "conflict" in states:
        return "conflict"
    if states == {"missing"}:
        return "missing"
    if states != {"read"}:
        return "incomplete"
    results = []
    for item in window:
        result, working = assess_month(item["units_kwh"], item.get("billing_days"), date.fromisoformat(f"{item['month']}-01"), limit)
        results.append(result)
        if record:
            item["assessment"], item["pro_rata"] = result, working
    if "above" in results:
        return "above"
    return "period_not_shown" if "uncertain" in results else "within"


def printed_capture(data: dict) -> str:
    """Whether the saved extraction captured the consumer status printed on the bill.

      read                     a printed status was read
      not_found                the bill was read for it and none was found (not printed, or not readable)
      not_in_saved_extraction  the bill was read before SmartBijli read this label: it says nothing about the paper bill
    """
    if "printed_consumer_status" not in data:
        return "not_in_saved_extraction"
    value = data.get("printed_consumer_status")
    return "read" if isinstance(value, str) and value.strip() else "not_found"


def consumer_status(data: dict[str, Any], month: date, units: Any, load_kw: Any, rules: dict[str, Any]) -> dict[str, Any]:
    """Lifeline, protected or unprotected, only when the bill establishes it; otherwise undetermined with the reason."""
    protected, lifeline = rules["protected"], rules["lifeline"]
    window = history_window(data.get("bill_history_rows"), month, protected["months"])
    lifeline_window = history_window(data.get("bill_history_rows"), month, lifeline["months"])
    history = _history_verdict(window, protected["max_units"], record=True)
    printed = printed_statuses(data)
    units = _number(units)
    load = _number(load_kw)

    # This bill's own month (NEPRA CSM 2025, clause 6.1.1.1(b)): protected status stays intact in the current month
    # only when the month's units, after pro-rata, are within the protected limit. Without the billing period a
    # longer cycle cannot be ruled out, so a month above the limit is "uncertain", never assumed either way.
    protected_limit = protected["max_units"]
    if units is not None:
        current_assessment, current_working = assess_month(units, data.get("billing_days"), month, protected_limit)
    else:
        current_assessment, current_working = None, None
    current_month = {"units_kwh": units, "unit_limit": protected_limit, "assessment": current_assessment,
                     "pro_rata": current_working,
                     "shortest_cycle_days_within": shortest_cycle_within(units, month, protected_limit) if units is not None else None}

    def result(status: str, basis: str | None, reason: str | None, history_check: str | None = None) -> dict[str, Any]:
        return {"status": status, "basis": basis, "reason": reason, "printed": printed,
                "printed_text": data.get("printed_consumer_status"), "printed_capture": printed_capture(data),
                "history_check": history_check,
                "history": {"months_required": protected["months"], "unit_limit": protected["max_units"], "months": window,
                            "verdict": history},
                "current_month": current_month,
                "lifeline": lifeline_check}

    # Lifeline is never possible above its load limit, or when this month or a past month is above its
    # units limit even after pro-rata (a month above it whose billing period is not shown does not rule it out).
    lifeline_limit = lifeline["max_units"]
    lifeline_reasons = []
    if load is not None and load > lifeline["max_load_kw"]:
        lifeline_reasons.append("load_above_lifeline_limit")
    if units is not None and assess_month(units, data.get("billing_days"), month, lifeline_limit)[0] == "above":
        lifeline_reasons.append("units_above_lifeline_limit")
    if any(item["state"] == "read" and assess_month(item["units_kwh"], item.get("billing_days"),
                                                    date.fromisoformat(f"{item['month']}-01"), lifeline_limit)[0] == "above"
           for item in lifeline_window):
        lifeline_reasons.append("history_above_lifeline_limit")
    # The cycle-span finding rests on an engineering assumption: it is reported, never used to rule lifeline out.
    cycle_span = lifeline_cycle_span(data, month, units, rules)
    lifeline_ruled_out = bool(lifeline_reasons)
    lifeline_check = {"ruled_out": lifeline_ruled_out, "reasons": lifeline_reasons, "cycle_span": cycle_span,
                      "assumption_findings": (["billing_cycles_too_short_for_pro_rata"]
                                              if cycle_span["result"] == EXCLUDED_UNDER_ASSUMPTION else [])}

    if len(printed) > 1:
        return result(UNDETERMINED, None, "printed_status_conflict")
    if printed == ["lifeline"]:
        if lifeline_ruled_out:
            return result(UNDETERMINED, None, "printed_status_conflicts_history")
        lifeline_history = _history_verdict(lifeline_window, lifeline_limit)
        if load is None or units is None or lifeline_history not in ("within", "period_not_shown"):
            return result(UNDETERMINED, None, "lifeline_history_incomplete")
        # A month above 100 units whose billing period is not shown may be within it after pro-rata.
        if lifeline_history == "period_not_shown" or assess_month(units, data.get("billing_days"), month, lifeline_limit)[0] != "within":
            return result(UNDETERMINED, None, "billing_period_not_shown")
        return result("lifeline", "printed_on_bill", None, "agrees")
    # A month above the limit whose billing period is not shown neither confirms nor contradicts a printed status.
    if printed == ["protected"]:
        if history in ("above", "conflict"):
            return result(UNDETERMINED, None, "printed_status_conflicts_history")
        if current_assessment == "above":     # this month is above the limit even after pro-rata
            return result(UNDETERMINED, None, "printed_status_conflicts_current_month")
        return result("protected", "printed_on_bill", None, "agrees" if history == "within" else "not_checked")
    if printed == ["unprotected"]:
        if history == "conflict":
            return result(UNDETERMINED, None, "printed_status_conflicts_history")
        if history == "within":
            # Six protected months but this month above the limit: the printed status agrees with the current-month
            # rule. With this month within the limit as well, the printed status contradicts the history.
            if current_assessment in ("above", "uncertain"):
                return result("unprotected", "printed_on_bill", None, "agrees_current_month")
            return result(UNDETERMINED, None, "printed_status_conflicts_history")
        return result("unprotected", "printed_on_bill", None, "agrees" if history == "above" else "not_checked")

    if history == "conflict":
        return result(UNDETERMINED, None, "history_conflict")
    if history == "missing":
        return result(UNDETERMINED, None, "history_missing")
    if history == "incomplete":
        return result(UNDETERMINED, None, "history_incomplete")
    if history == "period_not_shown":
        return result(UNDETERMINED, None, "billing_period_not_shown")
    if history == "above":
        return result("unprotected", "bill_history", None)
    # Six protected months: this month decides whether the protected rates can apply to this bill.
    if current_assessment == "above":
        return result("unprotected", "current_month", None, "above_limit_this_month")
    if current_assessment == "uncertain":
        return result(UNDETERMINED, None, "current_month_above_protected_limit")
    if not lifeline_ruled_out:
        return result(UNDETERMINED, None, "lifeline_not_ruled_out")
    return result("protected", "bill_history", None)


def slab_benefit(rows: list[dict[str, Any]], status: str, row: dict[str, Any] | None, notes: list[dict[str, Any]] | None) -> dict[str, Any]:
    """The published slab-benefit rule for `status`, and the previous slab when it applies.

    Only protected consumers get the benefit of one previous slab; lifeline consumers get no slab
    benefit. The rule is reported, never applied: SmartBijli does not split a bill's units by slab.
    """
    ids = {note.get("id") for note in notes or []}
    if status == "protected" and "previous_slab_protected" in ids:
        previous = next((item for item in rows if row and item["status"] == status and item["max_units"] == row["min_units"] - 1), None)
        return {"rule": "previous_slab", "note_id": "previous_slab_protected", "previous_row_id": previous["id"] if previous else None}
    if status == "lifeline" and "lifeline_no_slab_benefit" in ids:
        return {"rule": "none", "note_id": "lifeline_no_slab_benefit", "previous_row_id": None}
    if status == "unprotected" and "previous_slab_protected" in ids:
        return {"rule": "none", "note_id": "previous_slab_protected", "previous_row_id": None}
    return {"rule": "not_stated", "note_id": None, "previous_row_id": None}


def match_slab(rows: list[dict[str, Any]], status: str, units: Any, billing_days: Any = None, month: date | None = None,
               notes: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """The slab row of `status` for this month's units, or why there is none.

    When the bill gives its billing period and the cycle was longer than the month, the slab is
    chosen for the pro-rata units (the rest is carried forward). Without a period the printed units
    are used, and `pro_rata` says the period was not shown.
    """
    units = _number(units)
    working = pro_rata(units, billing_days, month) if month else None
    extra = {"pro_rata": working, "slab_units": None, "slab_benefit": None}
    if units is None:
        return {"status": NOT_CONFIRMED, "row_id": None, "reason": "units_not_read", **extra}
    slab_units = working["units"] if working and working["status"] == PRO_RATA_APPLIED else units
    extra["slab_units"] = slab_units
    for row in rows:
        high = row["max_units"]
        if row["status"] == status and slab_units > row["min_units"] - 1 and (high is None or slab_units <= high):
            return {"status": APPLIES, "row_id": row["id"], "reason": None, **extra, "slab_benefit": slab_benefit(rows, status, row, notes)}
    above = [row for row in rows if row["status"] == status and row["max_units"] is not None and slab_units > row["max_units"]]
    return {"status": NOT_CONFIRMED, "row_id": None, "reason": f"units_above_{status}_slabs" if above else "units_outside_slabs", **extra}


def residential_context(data: dict[str, Any], month: date | None, billing: dict[str, Any]) -> dict[str, Any]:
    """The residential single-rate block of the tariff context (see the module docstring)."""
    version, reason = residential_rates_for(data.get("utility_name"), month)
    if not version:
        return {"status": "not_available", "reason": reason}
    effective = ({"status": "covered", "reason": None, "effective_from": version["effective_from"]}
                 if version["effective_period"] == COVERED
                 else {"status": "uncertain", "reason": "notification_within_billing_month", "effective_from": version["effective_from"],
                       "reading_date": data.get("reading_date") if isinstance(data.get("reading_date"), str) else None})
    keys = ("utility", "rate_version", "tariff", "tariff_title", "tariff_title_note", "notification", "notification_date",
            "effective_from", "effective_note", "applies_from", "variable_unit", "fixed_unit", "rate_basis", "not_included",
            "notes", "recorded_from", "rows", "eligibility", "sources")
    family = identify_family(data.get("tariff"), data.get("consumer_category"), data.get("sanctioned_load_kw"),
                             billing["kind"], version["max_load_kw_exclusive"])
    consumer = None
    if family["status"] == NOT_APPLICABLE:
        match = {"status": NOT_APPLICABLE, "row_id": None, "reason": family["reason"]}
    elif family["status"] != IDENTIFIED:
        match = {"status": NOT_CONFIRMED, "row_id": None, "reason": family["reason"]}
    else:
        consumer = consumer_status(data, month, billing["units_kwh"], data.get("sanctioned_load_kw"), version["eligibility"])
        if effective["status"] != "covered":
            # The rates are shown, but not matched to a bill they may not have applied to.
            match = {"status": NOT_CONFIRMED, "row_id": None, "reason": "effective_date_uncertain"}
        elif consumer["status"] == UNDETERMINED:
            match = {"status": NOT_CONFIRMED, "row_id": None, "reason": consumer["reason"]}
        else:
            match = match_slab(version["rows"], consumer["status"], billing["units_kwh"], data.get("billing_days"), month, version.get("notes"))
    return {"status": "available", "reason": None, **{key: version.get(key) for key in keys},
            "bill_month": month.strftime("%Y-%m"), "units_kwh": billing["units_kwh"], "effective": effective, "family": family,
            "consumer": consumer, "match": match}
