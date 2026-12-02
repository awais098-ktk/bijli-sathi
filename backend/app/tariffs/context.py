"""What a bill shows about its tariff, and the general peak hours for its company and month.

`tariff_context(data)` is worked out from the saved bill values each time a bill
is sent to the app; nothing is stored, and the bill is never changed. It keeps
two things apart:

  billing     what the bill itself shows: its tariff and category as printed,
              and whether it is charged at peak and off-peak rates. That is
              decided only from the bill: peak/off-peak readings, registers or
              rate rows printed on it ("time_of_use"); one units figure and none
              of those ("single_rate"); otherwise "unknown". Units are never
              split into peak and off-peak, and no rate is applied.
  peak_hours  the general seasonal schedule from the reference data, with its
              version and sources, for information only. It says when peak
              hours are, not that this bill was charged by them.
  tou_rates   the notified peak and off-peak variable energy charges for the
              bill's company and billing month, with their version and sources,
              and which row applies only when the bill shows it is time-of-use
              and its tariff and load point to exactly one row. They are not a
              cost per unit: fixed charges, FCA, adjustments and taxes are apart.
  residential_rates
              the notified residential single-rate (Non-TOU, A-1a) slabs for the
              bill's company and month: variable charges (PKR/kWh) and fixed
              charges (PKR/kW/month), with their version and sources; whether
              the bill is on that tariff; whether the consumer is lifeline,
              protected or unprotected (never from the current month alone);
              and the one slab row that applies only when both are confirmed.
"""
from __future__ import annotations

from typing import Any

from app.bills.months import billing_month

from .peak_hours import schedule_for, season_for
from .meter_config import meter_configuration
from .residential_rates import residential_context
from .tou_rates import bill_group, match_row, rates_for

CONTEXT_VERSION = 5

TIME_OF_USE = "time_of_use"
SINGLE_RATE = "single_rate"
UNKNOWN = "unknown"

# Peak and off-peak figures a bill may print, with how the app names them.
PEAK_FIELDS = (
    ("import_peak_kwh", "Peak units from the grid"),
    ("import_off_peak_kwh", "Off-peak units from the grid"),
    ("export_peak_kwh", "Peak units sent to the grid"),
    ("export_off_peak_kwh", "Off-peak units sent to the grid"),
    ("net_peak_kwh", "Net peak units"),
    ("net_off_peak_kwh", "Net off-peak units"),
)


def _number(value: Any) -> float | int | None:
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _mentions_peak(*texts: Any) -> bool:
    return any(isinstance(text, str) and "peak" in text.lower() for text in texts)


def billing_evidence(data: dict[str, Any]) -> dict[str, Any]:
    """How the bill shows it was charged, from its own printed values only."""
    printed = [{"field": field, "label": label, "kwh": _number(data.get(field))}
               for field, label in PEAK_FIELDS if _number(data.get(field)) is not None]
    rows = data.get("meter_reading_rows") if isinstance(data.get("meter_reading_rows"), list) else []
    rates = data.get("unit_rate_rows") if isinstance(data.get("unit_rate_rows"), list) else []
    evidence = []
    if printed:
        evidence.append("peak_units_printed")
    if any(isinstance(row, dict) and _mentions_peak(row.get("register_label")) for row in rows):
        evidence.append("peak_registers_printed")
    peak_rates = [row for row in rates if isinstance(row, dict) and _mentions_peak(row.get("rate_type"), row.get("rate_description"))]
    if peak_rates:
        evidence.append("peak_rates_printed")

    units = _number(data.get("billed_units_kwh"))
    if evidence:
        kind = TIME_OF_USE
    elif units is not None and data.get("units_basis") == "consumed":
        kind = SINGLE_RATE
        evidence = ["one_units_figure", "no_peak_units", "no_peak_rates"]
    else:
        kind = UNKNOWN
    return {"kind": kind, "evidence": evidence, "units_kwh": units if kind == SINGLE_RATE else None,
            "peak_values": printed, "peak_rate_rows": len(peak_rates)}


def tariff_context(data: Any) -> dict[str, Any]:
    """The tariff block for one bill (see the module docstring). Never raises for malformed data."""
    data = data if isinstance(data, dict) else {}
    month = billing_month(data.get("bill_month"))
    version, reason = schedule_for(data.get("utility_name"), month)
    peak_hours: dict[str, Any] = {"status": "available" if version else "not_available", "reason": reason}
    if version:
        season = season_for(version, month)
        peak_hours.update(
            utility=version["utility"], schedule_version=version["schedule_version"],
            applies_from=version["applies_from"], applies_from_note=version.get("applies_from_note"),
            recorded_from=version.get("recorded_from"), seasons=version["seasons"], off_peak=version["off_peak"],
            sources=version["sources"], bill_month=month.strftime("%Y-%m"), bill_season=season["name"],
        )
    tariff = data.get("tariff") if isinstance(data.get("tariff"), str) else None
    category = data.get("consumer_category") if isinstance(data.get("consumer_category"), str) else None
    load = _number(data.get("sanctioned_load_kw"))
    billing = billing_evidence(data)
    return {
        "context_version": CONTEXT_VERSION,
        "tariff": tariff,
        "consumer_category": category,
        "sanctioned_load_kw": load,
        "billing": billing,
        "peak_hours": peak_hours,
        "tou_rates": _tou_rates(data, month, tariff, category, load, billing["kind"]),
        "residential_rates": residential_context(data, month, billing),
        # The five meter characteristics the bill shows, and the rates for that configuration (meter_config).
        "meter_configuration": meter_configuration(data, month, billing),
    }


def _tou_rates(data: dict[str, Any], month: Any, tariff: Any, category: Any, load: Any, kind: str) -> dict[str, Any]:
    version, reason = rates_for(data.get("utility_name"), month)
    if not version:
        return {"status": "not_available", "reason": reason}
    keys = ("utility", "rate_version", "notification", "notification_date", "effective_from", "effective_note",
            "applies_from", "unit", "rate_basis", "not_included", "recorded_from", "rows", "sources")
    return {"status": "available", "reason": None, **{key: version.get(key) for key in keys},
            "bill_month": month.strftime("%Y-%m"), "match": match_row(version["rows"], tariff, category, load, kind),
            # The catalogue group of the bill's own tariff, to label it ("Residential" for A-1a(01)); not a match.
            "bill_group": bill_group(version["rows"], tariff, category)}
