"""A meter configuration (five independent characteristics), what the bill shows of it, and its rates.

A meter is not one "type": it has a supply phase, a billing method, an energy
direction, a technology and a payment arrangement at the same time. Three
questions are kept apart:

  valid       every value is one of the known values. Any combination of known
              values is accepted: none is rejected because SmartBijli lacks data.
  supported   whether SmartBijli's versioned reference data has rates for it
              (residential single-rate slabs, notified TOU rates, the peak-hour
              schedule). Prepaid conditions and solar export rates are not held,
              so they are reported as unavailable, never invented.
  applicable  whether the rates are confirmed for the actual bill: only when the
              configuration agrees with what the bill shows and the bill's own
              tariff code, category and load confirm one rate. A different
              (manually chosen) configuration gives a hypothetical reference,
              labelled as such; it never changes the bill.

Detection (`detect`) uses only the bill: "confirmed" when printed on it,
"inferred" when derived from it (with its confidence and evidence), "unknown"
otherwise. The physical phase and technology are never derived from a tariff
code or a sanctioned load.
"""
from __future__ import annotations

from typing import Any

from .peak_hours import schedule_for, season_for
from .residential_rates import residential_context
from .tou_rates import category_family, code_family, match_row, rates_for, sub_letter

DIMENSIONS: dict[str, dict[str, Any]] = {
    "phase": {"label": "Supply phase", "values": {"single_phase": "Single-phase", "three_phase": "Three-phase"}},
    "billing": {"label": "Billing method", "values": {"single_rate": "Single-rate / Non-TOU", "tou": "Time-of-use (TOU)"}},
    "direction": {"label": "Energy direction", "values": {"unidirectional": "Unidirectional", "bidirectional": "Bidirectional (solar)"}},
    "technology": {"label": "Meter technology", "values": {"conventional": "Conventional digital", "ami": "AMI smart"}},
    "payment": {"label": "Payment arrangement", "values": {"postpaid": "Postpaid", "prepaid": "Prepaid"}},
}
ORDER = tuple(DIMENSIONS)

# Common named combinations (illustrative, not a complete list; custom combinations are also accepted).
PROFILES = (
    {"id": "1p_single_rate", "values": {"phase": "single_phase", "billing": "single_rate", "direction": "unidirectional",
                                        "technology": "conventional", "payment": "postpaid"}},
    {"id": "1p_tou_ami", "values": {"phase": "single_phase", "billing": "tou", "direction": "unidirectional",
                                    "technology": "ami", "payment": "postpaid"}},
    {"id": "3p_single_rate", "values": {"phase": "three_phase", "billing": "single_rate", "direction": "unidirectional",
                                        "technology": "conventional", "payment": "postpaid"}},
    {"id": "3p_tou_ami", "values": {"phase": "three_phase", "billing": "tou", "direction": "unidirectional",
                                    "technology": "ami", "payment": "postpaid"}},
    {"id": "3p_tou_solar_ami", "values": {"phase": "three_phase", "billing": "tou", "direction": "bidirectional",
                                          "technology": "ami", "payment": "postpaid"}},
    {"id": "1p_single_rate_solar", "values": {"phase": "single_phase", "billing": "single_rate", "direction": "bidirectional",
                                              "technology": "conventional", "payment": "postpaid"}},
)

CONFIRMED, INFERRED, UNKNOWN = "confirmed", "inferred", "unknown"


class InvalidConfiguration(ValueError):
    def __init__(self, problems: list[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


def _number(value: Any) -> float | int | None:
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def label(selection: dict[str, Any]) -> str:
    """"Single-phase · Single-rate / Non-TOU · ..." with "... not confirmed" for an open characteristic."""
    return " · ".join(DIMENSIONS[key]["values"].get(selection.get(key), f"{DIMENSIONS[key]['label']} not confirmed")
                      for key in ORDER)


def catalogue() -> dict[str, Any]:
    """The dimensions and named profiles, for the app's selector."""
    return {
        "dimensions": [{"key": key, "label": spec["label"], "values": [{"value": value, "label": text}
                                                                        for value, text in spec["values"].items()]}
                       for key, spec in DIMENSIONS.items()],
        "profiles": [{"id": profile["id"], "values": profile["values"], "label": label(profile["values"])} for profile in PROFILES],
    }


def validate(selection: dict[str, Any]) -> dict[str, str | None]:
    """Every dimension present (None = not confirmed). Only unknown values are refused, never a combination."""
    clean: dict[str, str | None] = {}
    problems = []
    for key, spec in DIMENSIONS.items():
        value = selection.get(key)
        if value in (None, "", "unknown"):
            clean[key] = None
        elif value in spec["values"]:
            clean[key] = value
        else:
            problems.append(f"{spec['label']}: unknown value {value!r}.")
    unexpected = sorted(set(selection) - set(DIMENSIONS))
    if unexpected:
        problems.append(f"Unknown characteristics: {', '.join(unexpected)}.")
    if problems:
        raise InvalidConfiguration(problems)
    return clean


def _exports(data: dict[str, Any]) -> bool:
    rows = data.get("meter_reading_rows") if isinstance(data.get("meter_reading_rows"), list) else []
    return (any(_number(data.get(key)) is not None for key in ("export_off_peak_kwh", "export_peak_kwh"))
            or _number(data.get("dg_capacity_kw")) is not None
            or any(isinstance(row, dict) and "export" in str(row.get("register_label") or "").lower() for row in rows))


def detect(data: dict[str, Any], billing: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """What the bill shows of each characteristic, with status, confidence and evidence."""
    def item(value: str | None, status: str, confidence: str | None, evidence: list[str], basis: str) -> dict[str, Any]:
        return {"value": value, "status": status, "confidence": confidence, "evidence": evidence, "basis": basis}

    kind = billing.get("kind")
    tariff = data.get("tariff") if isinstance(data.get("tariff"), str) else None
    a1a = code_family(tariff) == "A1" and sub_letter(tariff) == "a"
    if kind == "time_of_use":
        billing_item = item("tou", CONFIRMED, "high", ["peak/off-peak readings printed"],
                            "The bill prints separate peak and off-peak readings, units or rates.")
    elif kind == "single_rate":
        evidence = ["one units figure, no peak or off-peak readings"] + ([f"tariff code {tariff} (A-1a, single-rate)"] if a1a else [])
        billing_item = item("single_rate", INFERRED, "high" if a1a else "medium", evidence,
                            f"Derived from the printed tariff code ({tariff}) and the bill’s readings: one units figure and no peak or off-peak readings."
                            if a1a else "Derived from the bill’s readings: one units figure and no peak or off-peak readings.")
    else:
        billing_item = item(None, UNKNOWN, None, [], "The bill does not show whether it is single-rate or time-of-use.")
    exports = _exports(data)
    postpaid = bool(data.get("due_date")) or _number(data.get("payable_by_due_date_pkr")) is not None
    return {
        "phase": item(None, UNKNOWN, None, [], "Bills do not state the supply phase; it is not guessed from the tariff code or sanctioned load."),
        "billing": billing_item,
        "direction": (item("bidirectional", INFERRED, "high", ["export readings or solar capacity printed"],
                           "Derived from the bill: it prints units sent to the grid, an export register or a solar capacity.")
                      if exports else item(None, UNKNOWN, None, [], "No export readings are printed; that alone does not prove a one-way meter.")),
        "technology": item(None, UNKNOWN, None, [], "Bills do not say whether the meter is conventional digital or AMI smart."),
        "payment": (item("postpaid", INFERRED, "medium", ["monthly bill", "due date and amount payable printed"],
                         "Derived from the bill: a monthly bill with an amount to pay by a due date.")
                    if postpaid else item(None, UNKNOWN, None, [], "Neither a due date nor an amount to pay was read.")),
    }


def _differences(selection: dict[str, Any], detected: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Where a chosen characteristic differs from what the bill shows (only where the bill shows something)."""
    out = []
    for key in ORDER:
        shown, chosen = detected[key]["value"], selection.get(key)
        if shown and chosen and shown != chosen:
            out.append({"dimension": key, "label": DIMENSIONS[key]["label"], "bill": DIMENSIONS[key]["values"][shown],
                        "selected": DIMENSIONS[key]["values"][chosen]})
    return out


def _single_rate(data: dict[str, Any], month: Any, selection: dict[str, Any], matches_bill: bool) -> dict[str, Any]:
    units = _number(data.get("billed_units_kwh")) if data.get("units_basis") == "consumed" else None
    block = residential_context(data, month, {"kind": "single_rate", "units_kwh": units})
    notes = []
    if selection.get("phase") == "three_phase":
        notes.append("Lifeline status is only for single-phase connections, so the lifeline slabs do not apply to a three-phase connection.")
    family = code_family(data.get("tariff")) or category_family(data.get("consumer_category"))
    if block.get("status") != "available":
        status, reason = "unavailable", "no_residential_rates"
    elif family not in (None, "A1"):
        status, reason = "unavailable", "not_residential_category"
        notes.append("SmartBijli holds single-rate slabs only for residential (A-1) consumers, so no rate is shown for this bill’s tariff category.")
    elif block.get("match", {}).get("status") == "applies" and matches_bill:
        status, reason = "applies_to_bill", None
    else:
        status, reason = "reference", block.get("match", {}).get("reason")
    if status == "unavailable" and block.get("status") == "available":
        block = {**block, "rows": [], "match": {"status": "not_confirmed", "row_id": None, "reason": reason}}
    return {"kind": "single_rate", "status": status, "reason": reason, "residential": block, "notes": notes}


def _tou(data: dict[str, Any], month: Any, bill_kind: str, matches_bill: bool) -> dict[str, Any]:
    version, reason = rates_for(data.get("utility_name"), month)
    schedule, schedule_reason = schedule_for(data.get("utility_name"), month)
    peak = None
    if schedule:
        season = season_for(schedule, month)
        peak = {"utility": schedule["utility"], "schedule_version": schedule["schedule_version"], "applies_from": schedule["applies_from"],
                "seasons": schedule["seasons"], "off_peak": schedule["off_peak"], "bill_season": season["name"],
                "sources": schedule["sources"][:1]}
    out: dict[str, Any] = {"kind": "tou", "peak_hours": peak, "peak_hours_reason": None if schedule else schedule_reason,
                           "row": None, "eligibility_note": None}
    if not version:
        return {**out, "status": "unavailable", "reason": reason}
    tariff, category, load = data.get("tariff"), data.get("consumer_category"), _number(data.get("sanctioned_load_kw"))
    out.update({"rate_version": version["rate_version"], "notification": version["notification"], "effective_from": version["effective_from"],
                "effective_note": version.get("effective_note"), "not_included": version.get("not_included"), "sources": version["sources"]})
    # 1. The actual bill: a TOU bill whose own code, category and load confirm exactly one row.
    if bill_kind == "time_of_use":
        applied = match_row(version["rows"], tariff, category, load, "time_of_use")
        if applied["status"] == "applies":
            row = next(item for item in version["rows"] if item["id"] == applied["row_id"])
            return {**out, "status": "applies_to_bill" if matches_bill else "reference", "reason": None, "row": row}
    # 2. A hypothetical TOU configuration: only the bill's own category, and only when its load is within the row's range.
    family = code_family(tariff) or category_family(category)
    rows = [row for row in version["rows"] if family and row["family"] == family]
    if not rows:
        return {**out, "status": "unavailable", "reason": "tariff_category_not_read" if not family else "no_tou_rate_for_category"}
    if load is None:
        return {**out, "status": "requires_verification", "reason": "load_not_read"}
    eligible = [row for row in rows if (row["min_load_kw"] is None or (load >= row["min_load_kw"] if row["min_inclusive"] else load > row["min_load_kw"]))
                and (row["max_load_kw"] is None or load <= row["max_load_kw"])]
    if len(eligible) != 1:
        lowest = min((row["min_load_kw"] for row in rows if row["min_load_kw"] is not None), default=None)
        note = (f"The notified TOU rate for this tariff category is for a sanctioned load of {lowest:g} kW and above; this bill’s load is {load:g} kW. "
                "SmartBijli has no verified TOU rate for a lower load, so none is shown. Ask IESCO which TOU tariff and rate would apply."
                if lowest is not None and load < lowest else "The bill’s category and load do not confirm one TOU rate.")
        return {**out, "status": "requires_verification", "reason": "eligibility_not_confirmed", "eligibility_note": note}
    return {**out, "status": "reference", "reason": None, "row": eligible[0]}


def _direction(data: dict[str, Any], selection: dict[str, Any]) -> dict[str, Any]:
    if selection.get("direction") != "bidirectional":
        return {"kind": selection.get("direction")}
    fields = (("import_off_peak_kwh", "Off-peak units from the grid (import)"), ("import_peak_kwh", "Peak units from the grid (import)"),
              ("export_off_peak_kwh", "Off-peak units sent to the grid (export)"), ("export_peak_kwh", "Peak units sent to the grid (export)"),
              ("net_off_peak_kwh", "Net off-peak units, as printed"), ("net_peak_kwh", "Net peak units, as printed"))
    readings = [{"field": key, "label": text, "kwh": data[key]} for key, text in fields if _number(data.get(key)) is not None]
    # SmartBijli holds no verified export rate; it depends on the customer's own approved agreement.
    return {"kind": "bidirectional", "readings": readings, "dg_capacity_kw": _number(data.get("dg_capacity_kw")),
            "export_rate": {"status": "unavailable", "reason": "agreement_not_known"}}


def _support(selection: dict[str, Any], rates: dict[str, Any]) -> list[dict[str, str]]:
    """What SmartBijli's reference data can and cannot say for this configuration."""
    items = []
    if selection.get("billing") is None:
        items.append({"topic": "billing", "status": "unavailable", "text": "Choose a billing method to see its rates."})
    elif rates.get("status") in ("unavailable", "requires_verification"):
        items.append({"topic": "billing", "status": rates["status"], "text": "Rates for this billing method are not available for this bill, or need verification."})
    if selection.get("direction") == "bidirectional":
        items.append({"topic": "export", "status": "unavailable", "text": "Solar export rates depend on your approved net-metering agreement; SmartBijli holds none."})
    if selection.get("payment") == "prepaid":
        items.append({"topic": "payment", "status": "requires_verification",
                      "text": "SmartBijli holds no prepaid tariff conditions. Prepaid changes when you pay, not your tariff category; check prepaid terms with IESCO."})
    items.append({"topic": "technology", "status": "no_effect",
                  "text": "Meter technology (conventional digital or AMI smart) describes how readings are taken; it does not change the energy rate."})
    return items


def resolve(data: dict[str, Any], month: Any, billing: dict[str, Any], selection: dict[str, Any]) -> dict[str, Any]:
    """The tariff and rate information for `selection` and this bill (see the module docstring)."""
    selection = validate(selection)
    detected = detect(data, billing)
    differences = _differences(selection, detected)
    matches_bill = not differences
    method = selection.get("billing")
    if method == "single_rate":
        rates = _single_rate(data, month, selection, matches_bill)
    elif method == "tou":
        rates = _tou(data, month, billing.get("kind"), matches_bill)
    else:
        rates = {"kind": None, "status": "unavailable", "reason": "billing_method_not_chosen"}
    return {"selection": selection, "label": label(selection), "matches_bill": matches_bill, "differences": differences,
            "billing": rates, "direction": _direction(data, selection), "support": _support(selection, rates)}


def meter_configuration(data: dict[str, Any], month: Any, billing: dict[str, Any]) -> dict[str, Any]:
    """The tariff-context block: catalogue, what the bill shows, and the rates for that detected configuration."""
    detected = detect(data, billing)
    selection = {key: item["value"] for key, item in detected.items()}
    return {**catalogue(), "detected": detected, "detected_rates": resolve(data, month, billing, selection)}
