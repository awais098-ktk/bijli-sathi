"""Where a bill's optional charges sit, decided by fixed rules from its printed charge lines.

A bill's charges breakdown has two total lines: "Current Bill" sums the lines
printed above it, and "Grand Total" adds further lines (arrears, installment,
adjustments, FPA, credits) to it. This module finds those two anchor lines by
their labels and places FPA, adjustments and installment by where their lines
are printed relative to the anchors. It never looks at whether amounts add up.

The lines come from one of two sources, and the result says which:

  iesco_online_bill  rows read by the server from the IESCO bill page itself
                     (source-confirmed: independent of the AI). The page prints
                     the breakdown as one table, so its row order is its layout.
  ai_charge_lines    lines the AI transcribed from an uploaded bill, each with
                     its printed position: column, row and, where available, a
                     box in page coordinates. A paper bill can print the
                     breakdown in two (or more) columns, so the lines are never
                     treated as one reading-order list: a total sums the lines
                     printed above it in its own column (see _spatial_zones).
                     IESCO paper bills print both totals under the left
                     column; for IESCO bills with exactly that shape, the
                     IESCO profile places them (see PROFILE_IESCO_PAPER).
                     These are still AI-extracted evidence, made by the same
                     model that read the amounts, so a layout built from them is
                     not independent proof that the paper bill is what was read.

A layout is "confirmed" only when both anchors appear exactly once, in order,
every optional charge appears at most once in a place the rules assign, and
(for AI lines) every line has a position, positions do not clash or contradict
their boxes, and the AI said the layout was clear. Otherwise it is
"unconfirmed" with a reason, and the totals are not checked against it.

Each line keeps whether its amount was readable, printed blank, or unreadable
("amount_state"). Only a line the extraction explicitly marks blank counts as
blank; a missing amount is otherwise unreadable. Nothing here changes an
extracted value.
"""
from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any

from app.tariffs.utilities import IESCO, utility_code

SOURCE_PAGE = "iesco_online_bill"
SOURCE_AI_LINES = "ai_charge_lines"
SOURCES = (SOURCE_PAGE, SOURCE_AI_LINES)

CONFIRMED = "confirmed"
UNCONFIRMED = "unconfirmed"

OPTIONAL_BILL_PARTS = ("fpa_pkr", "adjustments_pkr", "installment_pkr")

# Where an optional charge sits on the bill.
IN_CURRENT_BILL = "in_current_bill"        # printed above the Current Bill line
AFTER_CURRENT_BILL = "after_current_bill"  # printed between Current Bill and Grand Total
NOT_PRINTED = "not_printed"                # no line with its label

# Why a layout is unconfirmed.
REASONS = (
    "no_charge_lines",            # no charge lines were read
    "order_unclear",              # the AI said the printed order was not clear
    "current_bill_anchor_missing",
    "grand_total_anchor_missing",
    "duplicate_anchor",           # "Current Bill" or "Grand Total" appears more than once
    "anchors_out_of_order",       # "Grand Total" is printed before "Current Bill"
    "duplicate_charge_row",       # an optional charge appears more than once
    "charge_outside_totals",      # an optional charge is printed after the grand total
    "page_structure_not_found",   # the IESCO page does not show both totals in order
    # AI lines only (format 5):
    "positions_missing",          # a line has no column or row, so its place is unknown
    "positions_ambiguous",        # two lines claim the same column and row
    "positions_inconsistent",     # the boxes contradict the stated columns and rows (or a box is invalid)
    "lines_on_several_pages",     # the breakdown's lines are on more than one page
    "charge_position_unclear",    # a charge, or arrears, is printed where no rule places it
    "line_position_unclear",      # another amount is printed where no rule places it
    "amount_state_conflict",      # a line has an amount but is marked blank or unreadable
    # IESCO paper-bill profile only:
    "iesco_layout_not_recognised",  # the lines do not have the IESCO two-column shape
    "iesco_unknown_row",            # a line the IESCO layout does not have (e.g. "Deferred Amount")
    "iesco_conflicting_row",        # a known line printed where the IESCO layout does not print it
    "credit_sign_unclear",          # a credit printed as a positive amount: whether it adds or deducts is not known
)

# The IESCO paper bill's "Bill Charges Breakdown" (PROFILE_IESCO_PAPER): two columns side by side,
#   left:  Total Electricity Charges, Subsidies, Net Electricity Charges, Taxes
#   right: Arrears, Installment, Adjustments, credits (W.E Credit, Lock Open Credit), Total FPA
# with "Current Bill" and then "Grand Total" printed below the left column. The left column makes up
# the Current Bill (net electricity charges + taxes); everything in the right column is added to it to
# give the Grand Total, each line once. This is the same structure the IESCO bill page prints as one
# table (Current Bill, then Arrears ... Total FPA, then Grand Total). It is used only for IESCO bills
# whose lines have exactly this shape; any other line, or a known line in the other column, makes the
# layout unconfirmed. Amounts are never used to recognise it.
PROFILE_IESCO_PAPER = "iesco_paper_two_column"
_IESCO_LEFT = {"totalelectricitycharges", "electricitycharges", "subsidies", "subsidy", "netelectricitycharges", "taxes", "tax"}
_IESCO_LEFT_REQUIRED = ({"netelectricitycharges"}, {"taxes", "tax"})
_IESCO_CREDITS = {"wecredit", "lockopencredit"}

# Where a printed line sits relative to the two totals.
ZONE_ANCHOR = "anchor"                          # the Current Bill or Grand Total line itself
ZONE_CURRENT_BILL = "current_bill"              # summed into the Current Bill
ZONE_AFTER_CURRENT_BILL = "after_current_bill"  # added to the Current Bill to give the Grand Total
ZONE_BELOW_GRAND_TOTAL = "below_grand_total"    # printed after the Grand Total
ZONE_UNPLACED = "unplaced"                      # no rule places it (e.g. another column)

# Whether a line's amount was read.
AMOUNT_READABLE = "readable"
AMOUNT_BLANK = "blank"            # the line is printed with no amount
AMOUNT_UNREADABLE = "unreadable"
AMOUNT_STATES = (AMOUNT_READABLE, AMOUNT_BLANK, AMOUNT_UNREADABLE)
BOX_KEYS = ("x_min", "y_min", "x_max", "y_max")

# Roles a printed line can have, recognised by its label only.
ROLE_CURRENT_BILL = "current_bill_pkr"
ROLE_GRAND_TOTAL = "grand_total_pkr"
ROLE_ARREARS = "arrears_pkr"

_LABELS: dict[str, set[str]] = {
    ROLE_CURRENT_BILL: {"currentbill"},
    ROLE_GRAND_TOTAL: {"grandtotal"},
    ROLE_ARREARS: {"arrears", "arrear"},
    "fpa_pkr": {"fpa", "totalfpa", "fuelpriceadjustment", "totalfuelpriceadjustment"},
    # "Installement" is how IESCO paper bills print it.
    "installment_pkr": {"installment", "installments", "instalment", "instalments", "installement", "installements"},
    "adjustments_pkr": {"adjustment", "adjustments"},
}

_FPA_TOTAL_LABELS = {"totalfpa", "totalfuelpriceadjustment"}

MONEY_TOLERANCE_PKR = Decimal("0.02")


def _compact(label: Any) -> str | None:
    """A label without case, punctuation, spacing or a trailing bracket: "Taxes (15.26 %)" -> "taxes"."""
    if not isinstance(label, str):
        return None
    return re.sub(r"[^a-z0-9]+", "", re.sub(r"\([^)]*\)\s*$", "", label.lower()))


def label_role(label: Any) -> str | None:
    """The role of a printed label ("Total FPA" -> "fpa_pkr"); None when it is not one of the recognised labels.

    Matching ignores case, punctuation, spacing and a trailing bracket such as
    "(15.26 %)", so "F.P.A" and "Total FPA" match but "FPA on arrears" does not.
    """
    compact = _compact(label)
    if compact is None:
        return None
    for role, names in _LABELS.items():
        if compact in names:
            return role
    return None


def _number(value: Any) -> Decimal | None:
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        return None
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return result if result.is_finite() else None


def _json(value: Decimal | None) -> int | float | None:
    if value is None:
        return None
    return int(value) if value == value.to_integral_value() else float(round(value, 2))


def _position(value: Any) -> int | None:
    """A printed position (page, column or row): a whole number from 1, else None."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return int(value) if value == int(value) and value >= 1 else None


def _amount_state(stated: Any, amount: Decimal | None, printed: str | None) -> str:
    """Whether a line's amount was read: readable, blank or unreadable ("conflicting" when the evidence disagrees).

    A line is blank only when the extraction says so explicitly (the AI's
    amount_state, or an empty cell on the IESCO page); a missing amount is
    otherwise unreadable, never assumed to be blank.
    """
    if amount is not None:
        return AMOUNT_READABLE if stated in (None, AMOUNT_READABLE) else "conflicting"
    if stated == AMOUNT_READABLE:
        return "conflicting"
    if stated == AMOUNT_BLANK or (printed is not None and not printed.strip()):
        return AMOUNT_BLANK
    return AMOUNT_UNREADABLE


def _box(value: Any) -> dict[str, Any] | None:
    """The line's box as given (four numbers from 0 to 1), kept for the position checks; None when absent."""
    if not isinstance(value, dict):
        return None
    box = {key: value.get(key) for key in BOX_KEYS}
    return None if all(item is None for item in box.values()) else box


def _boxes_agree(rows: list[dict[str, Any]]) -> bool:
    """False when a box is invalid, or the boxes contradict the stated columns and rows.

    Columns are numbered from the left and rows from the top, so a line in a
    later column must be further right and a line in a later row further down.
    Lines without a complete box are not compared.
    """
    placed = []
    for row in rows:
        box = row.get("box")
        if box is None:
            continue
        given = [box.get(key) for key in BOX_KEYS]
        values = [_number(value) for value in given]
        if any(value is not None and number is None for value, number in zip(given, values)):
            return False  # a coordinate that is not a number
        if any(number is None for number in values):
            continue  # an incomplete box is not compared
        x_min, y_min, x_max, y_max = values
        if not all(0 <= value <= 1 for value in values) or x_min > x_max or y_min > y_max:
            return False
        placed.append((row["column"], row["row"], (x_min + x_max) / 2, (y_min + y_max) / 2))
    for column_a, row_a, x_a, y_a in placed:
        for column_b, row_b, x_b, y_b in placed:
            if column_a < column_b and not x_a < x_b:
                return False
            if row_a < row_b and not y_a < y_b:
                return False
    return True


def _page_zones(rows: list[dict[str, Any]], current_at: int, grand_at: int) -> list[str] | str:
    """Zones of the IESCO page's rows: the page prints the breakdown as one table, top to bottom."""
    if current_at > grand_at:
        return "anchors_out_of_order"
    zones = []
    for index in range(len(rows)):
        if index in (current_at, grand_at):
            zones.append(ZONE_ANCHOR)
        elif index < current_at:
            zones.append(ZONE_CURRENT_BILL)
        elif index < grand_at:
            zones.append(ZONE_AFTER_CURRENT_BILL)
        else:
            zones.append(ZONE_BELOW_GRAND_TOTAL)
    return zones


def _position_problem(rows: list[dict[str, Any]]) -> str | None:
    """Why the AI's line positions cannot be used, or None when every line has a clear, distinct place."""
    if any(row["column"] is None or row["row"] is None for row in rows):
        return "positions_missing"
    if len({row["page"] for row in rows if row["page"] is not None}) > 1:
        return "lines_on_several_pages"
    if len({(row["column"], row["row"]) for row in rows}) < len(rows):
        return "positions_ambiguous"
    if not _boxes_agree(rows):
        return "positions_inconsistent"
    return None


def _spatial_zones(rows: list[dict[str, Any]], current_at: int, grand_at: int) -> list[str] | str:
    """Zones of the AI's lines from their printed positions; a reason string when the positions do not establish them.

    Rule: a total sums the lines printed above it in its own column.
      Single column (both totals in one column): lines above Current Bill are
      in it; lines between the totals are added to give the Grand Total.
      Two columns (each total at the foot of its column): lines above Current
      Bill in its column are in it; lines above Grand Total in its column are
      added. Lines below Current Bill in its column, and lines in any other
      column, are not placed by any rule.
    Lines below the Grand Total in its column are after it. The list's own
    order is never used. The positions have been checked (_position_problem).
    """
    current, grand = rows[current_at], rows[grand_at]
    if grand["row"] < current["row"]:
        return "anchors_out_of_order"
    same_column = current["column"] == grand["column"]

    zones = []
    for index, row in enumerate(rows):
        column, position = row["column"], row["row"]
        if index in (current_at, grand_at):
            zones.append(ZONE_ANCHOR)
        elif column == current["column"] and position < current["row"]:
            zones.append(ZONE_CURRENT_BILL)
        elif column == grand["column"] and position < grand["row"] and (not same_column or position > current["row"]):
            zones.append(ZONE_AFTER_CURRENT_BILL)
        elif column == grand["column"] and position > grand["row"]:
            zones.append(ZONE_BELOW_GRAND_TOTAL)
        else:
            zones.append(ZONE_UNPLACED)
    return zones


def _iesco_shape(rows: list[dict[str, Any]], current_at: int, grand_at: int) -> bool:
    """True when the totals are stacked in one column and other lines are printed in another column.

    That is the shape of the IESCO paper breakdown, and the one shape the
    general column rule cannot place (it leaves the other column unplaced).
    """
    current, grand = rows[current_at], rows[grand_at]
    return current["column"] == grand["column"] and any(row["column"] != current["column"] for row in rows)


def _iesco_paper_zones(rows: list[dict[str, Any]], current_at: int, grand_at: int) -> list[str] | str:
    """Zones of an IESCO paper bill's lines (see PROFILE_IESCO_PAPER); a reason string when they do not fit it."""
    current, grand = rows[current_at], rows[grand_at]
    left = current["column"]
    if grand["row"] <= current["row"]:
        return "anchors_out_of_order"
    columns = sorted({row["column"] for row in rows})
    if len(columns) != 2 or columns[0] != left:
        return "iesco_layout_not_recognised"   # IESCO prints exactly two columns, the totals under the left one

    left_labels = {_compact(row["label"]) for index, row in enumerate(rows)
                   if row["column"] == left and index not in (current_at, grand_at)}
    if not all(names & left_labels for names in _IESCO_LEFT_REQUIRED):
        return "iesco_layout_not_recognised"   # the Current Bill's own parts are not both printed

    zones = []
    for index, row in enumerate(rows):
        label = _compact(row["label"])
        added = row["role"] in (ROLE_ARREARS, *OPTIONAL_BILL_PARTS) or label in _IESCO_CREDITS
        if index in (current_at, grand_at):
            zones.append(ZONE_ANCHOR)
        elif row["column"] == left:
            if row["row"] > grand["row"]:
                zones.append(ZONE_BELOW_GRAND_TOTAL)
            elif added or row["row"] > current["row"]:
                return "iesco_conflicting_row"   # e.g. FPA above, or any line between, the totals in the left column
            elif label in _IESCO_LEFT:
                zones.append(ZONE_CURRENT_BILL)
            else:
                return "iesco_unknown_row"
        elif row["row"] >= current["row"]:
            return "iesco_conflicting_row"       # the right column is printed beside the current bill's parts
        elif added:
            zones.append(ZONE_AFTER_CURRENT_BILL)
        elif label in _IESCO_LEFT or row["role"] is not None:
            return "iesco_conflicting_row"
        else:
            return "iesco_unknown_row"
    return zones


def interpret_charge_lines(lines: Any, *, source: str, order_clear: bool | None = True,
                           profile: str | None = None) -> dict[str, Any]:
    """The layout of a bill from its printed charge lines.

    `lines` is a list of {"label", "amount_pkr"}; AI lines also carry
    "amount_state", "page", "column", "row" and "box" (see the module
    docstring). Page rows are in the page's printed order. Returns a layout
    dict; `rows` keeps every line with its recognised role and zone, for the
    checks and for diagnostics.
    """
    spatial = source == SOURCE_AI_LINES
    rows: list[dict[str, Any]] = []
    for line in lines if isinstance(lines, list) else []:
        if not isinstance(line, dict):
            continue
        label = line.get("label") if isinstance(line.get("label"), str) else None
        amount = _number(line.get("amount_pkr"))
        printed = line.get("printed") if isinstance(line.get("printed"), str) else None
        row: dict[str, Any] = {"label": label, "amount_pkr": _json(amount), "role": label_role(label)}
        if printed is not None:
            row["printed"] = printed
        row["amount_state"] = _amount_state(line.get("amount_state"), amount, printed)
        if spatial:
            row.update(page=_position(line.get("page")), column=_position(line.get("column")),
                       row=_position(line.get("row")), box=_box(line.get("box")))
        rows.append(row)
    # A bill that prints its FPA block as "Total FPA" also prints the FPA charge itself among its electricity
    # charges (as the October 2026 IESCO bill does): only the Total FPA line is then the FPA bill part.
    if any(_compact(row["label"]) in _FPA_TOTAL_LABELS for row in rows):
        for row in rows:
            if row["role"] == "fpa_pkr" and _compact(row["label"]) not in _FPA_TOTAL_LABELS:
                row["role"] = None

    layout: dict[str, Any] = {"source": source, "status": UNCONFIRMED, "reason": None, "rows": rows,
                              "placement": "printed_position" if spatial else "page_order"}

    def unconfirmed(reason: str) -> dict[str, Any]:
        layout["reason"] = reason
        return layout

    if not rows:
        return unconfirmed("no_charge_lines")
    if spatial and order_clear is not True:
        return unconfirmed("order_unclear")
    if any(row["amount_state"] == "conflicting" for row in rows):
        return unconfirmed("amount_state_conflict")

    positions = {role: [i for i, row in enumerate(rows) if row["role"] == role]
                 for role in (ROLE_CURRENT_BILL, ROLE_GRAND_TOTAL, ROLE_ARREARS, *OPTIONAL_BILL_PARTS)}
    current, grand = positions[ROLE_CURRENT_BILL], positions[ROLE_GRAND_TOTAL]
    if (not current or not grand) and not spatial:
        return unconfirmed("page_structure_not_found")
    if not current:
        return unconfirmed("current_bill_anchor_missing")
    if not grand:
        return unconfirmed("grand_total_anchor_missing")
    if len(current) > 1 or len(grand) > 1:
        return unconfirmed("duplicate_anchor")

    if not spatial:
        zones = _page_zones(rows, current[0], grand[0])
    elif (problem := _position_problem(rows)) is not None:
        return unconfirmed(problem)
    elif profile == PROFILE_IESCO_PAPER and _iesco_shape(rows, current[0], grand[0]):
        layout["profile"] = PROFILE_IESCO_PAPER
        zones = _iesco_paper_zones(rows, current[0], grand[0])
    else:
        zones = _spatial_zones(rows, current[0], grand[0])
    if isinstance(zones, str):
        return unconfirmed(zones)
    for row, zone in zip(rows, zones):
        row["zone"] = zone

    blank_fields = []
    for field in OPTIONAL_BILL_PARTS:
        found = positions[field]
        if len(found) > 1:
            return unconfirmed("duplicate_charge_row")
        if not found:
            layout[field] = NOT_PRINTED
            continue
        zone = zones[found[0]]
        if zone == ZONE_CURRENT_BILL:
            layout[field] = IN_CURRENT_BILL
        elif zone == ZONE_AFTER_CURRENT_BILL:
            layout[field] = AFTER_CURRENT_BILL
        elif zone == ZONE_BELOW_GRAND_TOTAL:
            return unconfirmed("charge_outside_totals")
        else:
            return unconfirmed("charge_position_unclear")
        if rows[found[0]]["amount_state"] == AMOUNT_BLANK:
            blank_fields.append(field)

    if spatial:
        # Arrears are added to the Current Bill; printed anywhere else, the rules cannot tell what the totals include.
        if any(zones[index] != ZONE_AFTER_CURRENT_BILL for index in positions[ROLE_ARREARS]):
            return unconfirmed("charge_position_unclear")
        # Another amount printed where no rule places it might belong to either total.
        if any(zone == ZONE_UNPLACED and row["role"] is None and row["amount_pkr"] != 0
               and row["amount_state"] != AMOUNT_BLANK for row, zone in zip(rows, zones)):
            return unconfirmed("line_position_unclear")

    # Other lines added after the Current Bill (besides arrears), e.g. "W.E Credit", or a line whose
    # label was not read. A zero or blank amount adds nothing; any other or unreadable amount may
    # change the total.
    added = [row for row, zone in zip(rows, zones) if zone == ZONE_AFTER_CURRENT_BILL and row["role"] is None]
    if layout.get("profile") == PROFILE_IESCO_PAPER:
        # The IESCO layout's credits are added to the grand total as printed. A credit printed as a
        # negative amount (or zero) reduces it; one printed positive might be a deduction or an addition,
        # and the amounts are never used to decide, so the layout is then unconfirmed.
        credits = [row for row in added if _compact(row["label"]) in _IESCO_CREDITS]
        if any(row["amount_pkr"] is not None and row["amount_pkr"] > 0 for row in credits):
            return unconfirmed("credit_sign_unclear")
        layout["credits"] = [{"label": row["label"], "amount_pkr": row["amount_pkr"], "amount_state": row["amount_state"]}
                             for row in credits]
        added = [row for row in added if row not in credits]
    layout["other_items"] = [
        {"label": row["label"] if row["label"] is not None else "an unlabelled line", "amount_pkr": row["amount_pkr"]}
        for row in added
    ]
    layout["other_amounts_after_current_bill"] = (
        "present" if any(row["amount_pkr"] != 0 and row["amount_state"] != AMOUNT_BLANK for row in added) else "none")
    if blank_fields:
        # Printed with no amount: absent from the totals, unless the amount is also flagged as unreadable.
        layout["blank_fields"] = blank_fields
    layout["status"] = CONFIRMED
    return layout


def derive_charge_layout(data: dict[str, Any], page_layout: dict[str, Any] | None = None) -> dict[str, Any]:
    """Set data["charge_layout"] from evidence only; never from an AI conclusion about placement.

    `page_layout` is the layout the server read from the IESCO bill page. When
    given (online lookups always give one, confirmed or not) it is used as it is,
    and the AI's lines are not used for the layout. Otherwise the layout is
    interpreted from the printed positions of the AI's `charge_lines`. A `charge_layout` sent by
    the AI itself is always discarded. When there is no evidence at all (older
    responses without charge lines) the key is left out and the totals are not
    checked against any layout. The IESCO paper-bill profile is offered only for
    bills whose company reads as IESCO.
    """
    data.pop("charge_layout", None)
    if isinstance(page_layout, dict):
        data["charge_layout"] = page_layout
    elif "charge_lines" in data:
        profile = PROFILE_IESCO_PAPER if utility_code(data.get("utility_name")) == IESCO else None
        data["charge_layout"] = interpret_charge_lines(
            data.get("charge_lines"), source=SOURCE_AI_LINES, order_clear=data.get("charge_lines_order_clear"),
            profile=profile)
    return data


def confirmed_layout(data: dict[str, Any]) -> dict[str, Any] | None:
    """The bill's layout when it is confirmed and was made by the server from evidence; otherwise None."""
    layout = data.get("charge_layout")
    if isinstance(layout, dict) and layout.get("status") == CONFIRMED and layout.get("source") in SOURCES:
        return layout
    return None


def layout_basis(data: dict[str, Any]) -> str:
    """How the bill's structure is known, for the checks and the page:

    source_confirmed  read from the IESCO bill page by the server;
    ai_extracted      interpreted from the charge lines the AI read;
    incomplete        evidence exists but does not establish the structure;
    none              no layout evidence (older records and responses).
    """
    layout = data.get("charge_layout")
    if not isinstance(layout, dict) or layout.get("source") not in SOURCES or "status" not in layout:
        return "none"
    if layout.get("status") != CONFIRMED:
        return "incomplete"
    return "source_confirmed" if layout["source"] == SOURCE_PAGE else "ai_extracted"


COMPARED_FIELDS = (ROLE_CURRENT_BILL, ROLE_ARREARS, "fpa_pkr", "installment_pkr", "adjustments_pkr", ROLE_GRAND_TOTAL)


def compare_amounts(data: dict[str, Any]) -> list[dict[str, Any]]:
    """Each extracted amount next to the amount on its printed line, with the outcome.

    Outcomes: agree, conflict, unreadable (the line's amount could not be read),
    blank (the line is explicitly printed with no amount and none, or zero, was
    extracted), not_read (the field was not extracted), ambiguous (the label
    appears more than once), not_printed_but_read (a non-zero amount was
    extracted but no line has its label). Fields with neither a line nor an extracted amount are left
    out. Both values are kept for diagnostics; neither is changed.
    """
    layout = data.get("charge_layout")
    rows = layout.get("rows") if isinstance(layout, dict) else None
    if not isinstance(rows, list) or not rows:
        return []

    comparisons = []
    for field in COMPARED_FIELDS:
        matches = [row for row in rows if isinstance(row, dict) and row.get("role") == field]
        extracted = _number(data.get(field))
        entry: dict[str, Any] = {"field": field, "extracted": _json(extracted)}
        if not matches:
            if extracted is None or extracted == 0:
                continue
            entry.update(printed=None, outcome="not_printed_but_read")
        elif len(matches) > 1:
            entry.update(printed=None, outcome="ambiguous", label=matches[0].get("label"))
        else:
            row = matches[0]
            printed = _number(row.get("amount_pkr"))
            entry.update(printed=_json(printed), label=row.get("label"))
            if "printed" in row:
                entry["printed_text"] = row["printed"]
            if printed is None and row.get("amount_state") == AMOUNT_BLANK:
                entry["outcome"] = "blank" if extracted is None or extracted == 0 else "conflict"
            elif printed is None:
                entry["outcome"] = "unreadable"
            elif extracted is None:
                entry["outcome"] = "not_read"
            else:
                entry["outcome"] = "agree" if abs(printed - extracted) <= MONEY_TOLERANCE_PKR else "conflict"
        comparisons.append(entry)
    return comparisons
