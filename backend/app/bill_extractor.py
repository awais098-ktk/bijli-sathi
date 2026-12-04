

import base64
import json
import logging
import os
import re
import uuid
from decimal import Decimal, InvalidOperation
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI


BACKEND_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND_DIR / ".env")

logger = logging.getLogger(__name__)

# Upper bound on the model's output for one bill, reasoning tokens included. A dense two-column
# bill's complete answer (every charge line with its box, twelve history rows) is about 2,000-4,000
# tokens of JSON before any reasoning, so the former 4,000 cut such answers off mid-JSON.
# A bound, not a target: only the tokens actually produced are used.
DEFAULT_MAX_OUTPUT_TOKENS = 16_000


STRING_FIELDS = {
    "utility_name": "Electricity distribution company name.",
    "bill_month": "Billing month exactly as printed.",
    "reading_date": "Meter reading date, as printed.",
    "issue_date": "Bill issue date, as printed.",
    "due_date": "Payment due date, as printed.",
    "consumer_category": (
        "Consumer category, excluding personal identifiers: on PITC / IESCO bills the value printed under "
        "TARIFF CATEGORY, exactly as printed."
    ),
    "printed_consumer_status": (
        "The residential consumer status printed on the bill (whether the consumer is protected, un-protected or "
        "life line), exactly as printed in the bill's own words (on PITC / IESCO bills it is printed under "
        "CATEGORY). Not the consumer category (TARIFF CATEGORY), not the STATUS box, and never inferred from the "
        "units or rates. Null when the bill prints no such status."
    ),
    "tariff": "Tariff code or tariff name.",
    "meter_description": (
        "The printed description of the meter type exactly as printed (the words describing the meter itself). "
        "Not the meter number. Null when not printed."
    ),
}

# Customer and connection details printed on the bill, read only from their labelled fields.
# They are shown to the bill's owner only; they are never logged.
CUSTOMER_FIELDS = {
    "customer_name": "The customer's name exactly as printed in the bill's name field. Null when not printed or unreadable.",
    "guardian_name": (
        "The father's or husband's name exactly as printed with the customer's name (for example after S/O, D/O or W/O), "
        "without the S/O, D/O or W/O prefix. Null when not printed or unreadable."
    ),
    "guardian_relation": (
        "How the bill introduces guardian_name, exactly as printed: S/O, D/O or W/O (or the words it uses). "
        "Null when guardian_name is null or no prefix is printed."
    ),
    "reference_number": "The reference number exactly as printed in the field labelled Reference No / Ref No, including spaces. Null when not printed.",
    "consumer_id": "The consumer ID or account number exactly as printed in its labelled field. Null when not printed.",
    "service_address": "The service (connection) address exactly as printed with the customer's name, lines joined with ', '. Null when not printed.",
    "contact_number": "A customer contact or mobile number, only when printed in a field labelled for it. Null otherwise; never a helpline number.",
    "meter_number": "The meter number exactly as printed in the field labelled Meter No. Null when not printed.",
}

# Connection details and bill identifiers printed on the bill (not personal data, but read just as
# strictly: only from their own labelled box, exactly as printed).
CONNECTION_FIELDS = {
    "transformer": "The value printed in the box labelled TRANSFORMER, exactly as printed. Null when blank or not printed.",
    "feeder": "The value printed in the box labelled FEEDER, exactly as printed (it may be cut off; never complete it). Null when blank or not printed.",
    "sub_division": "The value printed in the box labelled SUB DIVISION, exactly as printed. Null when blank or not printed.",
    "connection_status": (
        "The value printed in the consumer-detail box labelled STATUS, exactly as printed. It is a separate box from "
        "CATEGORY and TARIFF CATEGORY: never copy either of them into it. Null when the box is blank or not printed."
    ),
    "bill_number": "The bill number exactly as printed in the field labelled Bill No (keep its commas or spaces). Null when not printed.",
    "page_number": "The value printed after 'Page No' exactly as printed. Null when not printed.",
    "utility_gst_number": (
        "The electricity company's own GST / sales-tax registration number printed in the bill header next to the "
        "company's name, exactly as printed. Never the consumer's NTN or STRN. Null when not printed."
    ),
}

# Numbers printed in their own labelled boxes; null when the box is blank (field_sources says which).
PRINTED_NUMBER_FIELDS = {
    "mdi": (
        "The value printed in the box labelled MDI (maximum demand indicator), as a number exactly as printed. Never the "
        "sanctioned or connected load. Null when the box is blank or not printed."
    ),
    "deferred_amount_pkr": (
        "The amount printed in the field labelled Deferred Amount below the bill history. Null when the field is blank "
        "or not printed; a printed 0 is 0."
    ),
    "outstanding_installments": (
        "The number printed in the field labelled Outstanding Installments below the bill history, exactly as printed "
        "(an amount or a count, as the bill shows it). Null when the field is blank or not printed; a printed 0 is 0."
    ),
}

# The fields whose printed label, printed text and state are recorded in field_sources.
FIELD_SOURCE_FIELDS = (
    "reference_number", "consumer_id", "customer_name", "service_address", "transformer", "feeder", "sub_division",
    "printed_consumer_status", "connection_status", "consumer_category", "tariff", "sanctioned_load_kw",
    "connected_load_kw", "mdi", "contact_number", "multiplication_factor", "meter_number", "meter_description",
    "billed_units_kwh", "deferred_amount_pkr", "outstanding_installments", "bill_number", "page_number",
    "utility_gst_number",
)
FIELD_STATES = ("printed", "blank", "unreadable", "not_present")
BILL_SECTIONS = ("header", "consumer_detail", "meter_information", "bill_charges", "bill_history", "dates",
                 "payment", "notice", "footer", "other")

FIELD_SOURCE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "field": {"type": "string", "enum": list(FIELD_SOURCE_FIELDS), "description": "The schema field this entry describes."},
        "printed_label": {
            "type": ["string", "null"],
            "description": "The label printed for this field, exactly as printed (English part). Null when no label is printed.",
        },
        "printed_text": {
            "type": ["string", "null"],
            "description": "The value exactly as printed, keeping its digits, decimals and spacing, e.g. '7.50' (not '7.5'). Null when blank, unreadable or not present.",
        },
        "section": {"type": "string", "enum": list(BILL_SECTIONS), "description": "Where on the bill the field is printed."},
        "state": {
            "type": "string",
            "enum": list(FIELD_STATES),
            "description": (
                "'printed' when a value is printed and read; 'blank' when the labelled box is printed with no value; "
                "'unreadable' when a value may be printed but cannot be read with certainty; 'not_present' when this "
                "bill has no such field."
            ),
        },
    },
    "required": ["field", "printed_label", "printed_text", "section", "state"],
}

FIELD_SOURCES_SCHEMA = {
    "type": "array",
    "items": FIELD_SOURCE_SCHEMA,
    "description": (
        "One entry for each field in this list, whether or not the bill prints it: " + ", ".join(FIELD_SOURCE_FIELDS)
        + ". Records the printed label, the value exactly as printed and the field's state."
    ),
}

OTHER_PRINTED_FIELDS_SCHEMA = {
    "type": "array",
    "description": (
        "Any other labelled value printed in the consumer detail, meter information or bill header that no other field "
        "holds, with its label and value exactly as printed. Empty when there is none. Never notices or charge lines."
    ),
    "items": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "section": {"type": "string", "enum": list(BILL_SECTIONS), "description": "Where it is printed."},
            "printed_label": {"type": ["string", "null"], "description": "The label exactly as printed."},
            "printed_text": {"type": ["string", "null"], "description": "The value exactly as printed; null when blank or unreadable."},
            "state": {"type": "string", "enum": list(FIELD_STATES[:3]), "description": "printed, blank or unreadable."},
        },
        "required": ["section", "printed_label", "printed_text", "state"],
    },
}

PERCENTAGE_SHARES_SCHEMA = {
    "type": "array",
    "description": (
        "Percentage figures printed on the bill (for example small numbers printed beside charge lines), one entry per "
        "figure, exactly as printed. Empty when there are none. Never calculate one."
    ),
    "items": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "printed_text": {"type": "string", "description": "The figure exactly as printed, e.g. '12.34' or '56.78%'."},
            "percent": {"type": ["number", "null"], "description": "The same figure as a number; null when unreadable."},
            "printed_label": {
                "type": ["string", "null"],
                "description": "A label or symbol printed with the figure itself, exactly as printed. Null when it has none.",
            },
            "beside_label": {
                "type": ["string", "null"],
                "description": "The label of the charge line or field the figure is printed next to, exactly as printed. Null when not clear.",
            },
            "section": {"type": "string", "enum": list(BILL_SECTIONS), "description": "Where it is printed."},
        },
        "required": ["printed_text", "percent", "printed_label", "beside_label", "section"],
    },
}

NOTICE_READABILITY = ("readable", "partly_readable", "unreadable")

NOTICE_VALUES_SCHEMA = {
    "type": "array",
    "description": "Each number printed in the notice, in printed order, with the words printed next to it.",
    "items": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "printed_text": {"type": "string", "description": "The number exactly as printed, e.g. '1.2345' or '98765'."},
            "value": {"type": ["number", "null"], "description": "The same number; null when unreadable."},
            "context": {
                "type": ["string", "null"],
                "description": "The words printed next to the number, transcribed or translated literally; null when unclear. Never an interpretation.",
            },
        },
        "required": ["printed_text", "value", "context"],
    },
}

FPA_NOTICE_SCHEMA = {
    "type": ["object", "null"],
    "additionalProperties": False,
    "description": (
        "The printed fuel price adjustment (FPA) notice, a short message box about the FPA charge, kept separate from "
        "the Total FPA charge line. Null when the bill prints no such notice."
    ),
    "properties": {
        "raw_text": {"type": ["string", "null"], "description": "The notice's text as printed (any language), as far as it is readable."},
        "reference_month_text": {"type": ["string", "null"], "description": "The month the notice names, exactly as printed (often in the form MON-YY). Null when not printed or unreadable."},
        "reference_units_kwh": {"type": ["number", "null"], "description": "The units the notice prints; null when not printed or unreadable."},
        "rate_pkr_per_kwh": {"type": ["number", "null"], "description": "The per-unit FPA rate the notice prints; null when not printed or unreadable."},
        "amount_pkr": {"type": ["number", "null"], "description": "The amount the notice prints; null when not printed or unreadable."},
        "values": NOTICE_VALUES_SCHEMA,
        "readability": {"type": "string", "enum": list(NOTICE_READABILITY), "description": "How much of the notice could be read."},
    },
    "required": ["raw_text", "reference_month_text", "reference_units_kwh", "rate_pkr_per_kwh", "amount_pkr", "values", "readability"],
}

SUBSIDY_NOTICE_SCHEMA = {
    "type": ["object", "null"],
    "additionalProperties": False,
    "description": (
        "The printed government subsidy notice (a message box about the subsidy or the cost of electricity), "
        "transcribed only. Null when the bill prints no such notice."
    ),
    "properties": {
        "raw_text": {"type": ["string", "null"], "description": "The notice's text as printed (any language), as far as it is readable."},
        "values": NOTICE_VALUES_SCHEMA,
        "section": {"type": "string", "enum": list(BILL_SECTIONS), "description": "Where it is printed."},
        "readability": {"type": "string", "enum": list(NOTICE_READABILITY), "description": "How much of the notice could be read."},
    },
    "required": ["raw_text", "values", "section", "readability"],
}

NUMBER_FIELDS = {
    "sanctioned_load_kw": "Sanctioned load in kW, from the field labelled Sanctioned Load (S/Load). Never the connected load.",
    "connected_load_kw": (
        "Connected load in kW exactly as printed in a field labelled Connected Load (C/Load). Never the sanctioned load. "
        "Null when not printed."
    ),
    "multiplication_factor": (
        "The meter multiplication factor exactly as printed in a field labelled M.F, MF or Multiplying Factor. "
        "Null when not printed."
    ),
    "total_electricity_charges_pkr": "Total electricity charges in PKR.",
    "subsidies_pkr": "Subsidies in PKR.",
    "net_electricity_charges_pkr": "Net electricity charges in PKR.",
    "taxes_pkr": "Total taxes in PKR.",
    "adjustments_pkr": "Adjustments in PKR.",
    "installment_pkr": "Installment amount in PKR.",
    "fpa_pkr": (
        "The FPA amount printed as a bill part: the Total FPA line when the bill prints one (it may include the "
        "taxes on the FPA), otherwise the single FPA amount printed with the bill totals. The FPA charge printed "
        "among the electricity charges is its own charge line."
    ),
    "current_bill_pkr": "Current bill amount before outstanding arrears, if shown separately.",
    "arrears_pkr": "Outstanding arrears in PKR.",
    "grand_total_pkr": "Grand total payable, including arrears if shown.",
    "payable_by_due_date_pkr": "Amount payable by the due date.",
    "payable_after_due_date_pkr": "Amount payable after the due date.",
    "dg_capacity_kw": "DG/solar capacity in kW shown in the net-metering section.",
    "export_off_peak_kwh": "Electricity exported during off-peak hours, in kWh.",
    "export_peak_kwh": "Electricity exported during peak hours, in kWh.",
    "import_off_peak_kwh": "Electricity imported during off-peak hours, in kWh.",
    "import_peak_kwh": "Electricity imported during peak hours, in kWh.",
    "net_off_peak_kwh": "Net units shown for off-peak hours, in kWh.",
    "net_peak_kwh": "Net units shown for peak hours, in kWh.",
    "billed_units_kwh": (
        "Total units billed for this billing period, exactly as printed in a "
        "field labelled Units, Units Billed, Billed Units or Units Consumed. "
        "Never take this from import, export or net register readings or "
        "meter-reading rows. Null when no such billed-units figure is printed."
    ),
}

# Measurement basis of billed_units_kwh, as the bill states it.
UNITS_BASIS_VALUES = ("consumed", "net_metered", "not_stated")
UNITS_BASIS_SCHEMA = {
    "type": ["string", "null"],
    "enum": [*UNITS_BASIS_VALUES, None],
    "description": (
        "What billed_units_kwh measures, as stated on the bill: 'consumed' for "
        "units consumed/billed on a conventional meter; 'net_metered' when the "
        "bill states the billed units are net-metered units (imports minus "
        "exports); 'not_stated' when units are printed without a clear basis. "
        "Null when billed_units_kwh is null."
    ),
}


# The bill's charges breakdown as printed lines, each with where it is printed.
# The AI only transcribes the lines and their positions; the server decides where
# each charge sits from the labels and positions (app.charge_layout), never from
# whether amounts add up and never from the order of the list (a breakdown may be
# printed in two columns). These lines are still AI-extracted evidence, not
# independent proof of the bill.
CHARGE_LINE_BOX_SCHEMA = {
    "type": ["object", "null"],
    "additionalProperties": False,
    "description": (
        "Where the line (label and amount) is printed, as fractions of the page's width and height "
        "from its top-left corner (0 to 1). Null when it cannot be given."
    ),
    "properties": {
        "x_min": {"type": ["number", "null"], "description": "Left edge, 0 to 1."},
        "y_min": {"type": ["number", "null"], "description": "Top edge, 0 to 1."},
        "x_max": {"type": ["number", "null"], "description": "Right edge, 0 to 1."},
        "y_max": {"type": ["number", "null"], "description": "Bottom edge, 0 to 1."},
    },
    "required": ["x_min", "y_min", "x_max", "y_max"],
}

CHARGE_LINE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "label": {
            "type": ["string", "null"],
            "description": (
                "The line's label exactly as printed, letter for letter: keep the bill's own spelling, capitals and "
                "abbreviations even when a word looks misspelt, and never correct, translate or standardise it. "
                "Null when unreadable."
            ),
        },
        "amount_pkr": {
            "type": ["number", "null"],
            "description": "The amount printed on this line, as printed (keep the sign). Null when blank or unreadable.",
        },
        "printed_text": {
            "type": ["string", "null"],
            "description": "The amount exactly as printed, keeping its digits and decimals, e.g. '123.45' or '9876'. Null when blank or unreadable.",
        },
        "amount_state": {
            "type": ["string", "null"],
            "enum": ["readable", "blank", "unreadable", None],
            "description": (
                "'readable' when an amount is printed and read; 'blank' only when the line is clearly "
                "printed with no amount at all; 'unreadable' when an amount may be printed but cannot be read."
            ),
        },
        "page": {
            "type": ["integer", "null"],
            "description": "Page number the line is printed on, from 1. Null when not known.",
        },
        "column": {
            "type": ["integer", "null"],
            "description": (
                "Which column of the charges breakdown the line is printed in, counting from the left "
                "from 1. A breakdown printed as one column is column 1. Null when not clear."
            ),
        },
        "row": {
            "type": ["integer", "null"],
            "description": (
                "Which visual row of the charges breakdown the line is printed on, counting from the top "
                "from 1. Lines printed side by side in different columns share the same row number. "
                "Null when not clear."
            ),
        },
        "box": CHARGE_LINE_BOX_SCHEMA,
    },
    "required": ["label", "amount_pkr", "printed_text", "amount_state", "page", "column", "row", "box"],
}

CHARGE_LINES_SCHEMA = {
    "type": "array",
    "items": CHARGE_LINE_SCHEMA,
    "description": (
        "Every line of the bill's charges breakdown with where it is printed (column and row), "
        "from the first charge line through the Current Bill and Grand Total lines. Include the "
        "Current Bill and Grand Total lines themselves, lines printed as zero, and lines printed blank."
    ),
}

CHARGE_LINES_ORDER_SCHEMA = {
    "type": ["boolean", "null"],
    "description": (
        "True when the layout of charge_lines (which column and row each line is printed in) is "
        "clear on the bill; false or null when it is not (for example a cropped or unclear layout)."
    ),
}


def nullable(field_type: str, description: str) -> dict:
    """Allow a field to contain a value or null when unreadable."""
    return {
        "type": [field_type, "null"],
        "description": description,
    }


meter_row_schema = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "register_label": nullable(
            "string",
            "Register or tariff-period label, not a meter serial number.",
        ),
        "previous_reading": nullable(
            "number", "Previous meter reading."
        ),
        "present_reading": nullable(
            "number", "Present meter reading."
        ),
        "units_kwh": nullable(
            "number", "Units recorded for this row."
        ),
    },
    "required": [
        "register_label",
        "previous_reading",
        "present_reading",
        "units_kwh",
    ],
}

unit_rate_row_schema = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "rate_description": nullable(
            "string", "Visible line or rate description exactly as printed."
        ),
        "rate_type": nullable(
            "string", "Period/slab/category such as peak, off-peak, slab, or export credit."
        ),
        "rate_pkr_per_kwh": nullable(
            "number", "Per-kWh rate explicitly printed on the bill; do not derive it."
        ),
        "units_kwh": nullable(
            "number", "Units associated with this rate row, if shown."
        ),
        "amount_pkr": nullable(
            "number", "Charge or credit amount associated with this rate row, if shown."
        ),
    },
    "required": [
        "rate_description",
        "rate_type",
        "rate_pkr_per_kwh",
        "units_kwh",
        "amount_pkr",
    ],
}


history_row_schema = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "month": nullable("string", "Month shown in bill history."),
        "status": nullable(
            "string",
            "This row's own Status column value exactly as printed (often a short code of letters). Null when this row's status cell is "
            "blank or unreadable (status_state says which); never copied from another row.",
        ),
        "status_state": {
            "type": ["string", "null"],
            "enum": ["printed", "blank", "unreadable", "not_present", None],
            "description": (
                "'printed' when this row's status is printed and read; 'blank' when its status cell is empty; "
                "'unreadable' when it cannot be read; 'not_present' when the history table has no Status column."
            ),
        },
        "units_kwh": nullable(
            "number", "Historical units; preserve negative values."
        ),
        "bill_amount_pkr": nullable(
            "number", "Historical bill amount in PKR."
        ),
        "payment_pkr": nullable(
            "number", "Historical payment in PKR."
        ),
    },
    "required": [
        "month",
        "status",
        "status_state",
        "units_kwh",
        "bill_amount_pkr",
        "payment_pkr",
    ],
}

BILL_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        **{
            name: nullable("string", description)
            for name, description in STRING_FIELDS.items()
        },
        **{
            name: nullable("number", description)
            for name, description in NUMBER_FIELDS.items()
        },
        **{
            name: nullable("string", description)
            for name, description in CUSTOMER_FIELDS.items()
        },
        **{name: nullable("string", description) for name, description in CONNECTION_FIELDS.items()},
        **{name: nullable("number", description) for name, description in PRINTED_NUMBER_FIELDS.items()},
        "field_sources": FIELD_SOURCES_SCHEMA,
        "other_printed_fields": OTHER_PRINTED_FIELDS_SCHEMA,
        "percentage_shares": PERCENTAGE_SHARES_SCHEMA,
        "fpa_notice": FPA_NOTICE_SCHEMA,
        "subsidy_notice": SUBSIDY_NOTICE_SCHEMA,
        "units_basis": UNITS_BASIS_SCHEMA,
        "charge_lines": CHARGE_LINES_SCHEMA,
        "charge_lines_order_clear": CHARGE_LINES_ORDER_SCHEMA,
        "meter_reading_rows": {
            "type": "array",
            "items": meter_row_schema,
            "description": "Meter-reading rows visible on the bill.",
        },
        "unit_rate_rows": {
    "type": "array",
    "description": (
        "Per-kWh tariff/slab/time-of-use/export-credit rates explicitly printed "
        "on the bill. Return an empty array when no explicit rate is visible. "
        "Never infer rates from total charges, units, memory, or generic tariffs."
    ),
    "items": unit_rate_row_schema,
},

        "bill_history_rows": {
            "type": "array",
            "items": history_row_schema,
            "description": "Historical rows visible on the bill.",
        },
        "unreadable_fields": {
            "type": "array",
            "items": {"type": "string"},
            "description": (
                "Field names that are unclear, unreadable, or ambiguous."
            ),
        },
        
"late_payment_terms": {
    "type": "array",
    "description": (
        "All late-payment stages shown on the bill, "
        "including cutoff dates, surcharge amounts, "
        "and amounts payable."
    ),
    "items": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "period_description": nullable(
                "string",
                "This stage's label exactly as printed, including its wording and date, "
                "in the form 'Till DD-MON-YY' or 'After DD-MON-YY'. Read the date digit by digit from this stage's "
                "own line.",
            ),
            "late_payment_surcharge_pkr": nullable(
                "number",
                "Late-payment surcharge for this period in PKR.",
            ),
            "amount_payable_pkr": nullable(
                "number",
                "Total amount payable for this period in PKR.",
            ),
            "cutoff_date_text": nullable(
                "string",
                "This stage's own date exactly as printed for this stage, in the form DD-MON-YY. "
                "Null when the stage prints no date or its date cannot be read.",
            ),
        },
        "required": [
            "period_description",
            "late_payment_surcharge_pkr",
            "amount_payable_pkr",
            "cutoff_date_text",
        ],
    },
},

    },
    "required": [
        *STRING_FIELDS.keys(),
        *NUMBER_FIELDS.keys(),
        *CUSTOMER_FIELDS.keys(),
        *CONNECTION_FIELDS.keys(),
        *PRINTED_NUMBER_FIELDS.keys(),
        "field_sources",
        "other_printed_fields",
        "percentage_shares",
        "fpa_notice",
        "subsidy_notice",
        "units_basis",
        "charge_lines",
        "charge_lines_order_clear",
        "meter_reading_rows",
        "bill_history_rows",
        "unreadable_fields",
        "late_payment_terms",
        "unit_rate_rows",
    ],
}


EXTRACTION_INSTRUCTIONS = """
You extract data from Pakistani electricity bills, particularly IESCO
net-metering bills.

Read the supplied electricity bill document and return ONLY the fields
required by the JSON schema.

Rules:
1. Extract only values actually visible in the document.
2. Do not calculate, estimate, or invent missing values.
3. Use null for a missing, unreadable, or ambiguous scalar field.
4. List uncertain field names in unreadable_fields.
5. Return numeric values as JSON numbers without currency symbols or commas.
6. Preserve negative meter units, readings, bills, and payments exactly.
7. Keep peak and off-peak readings separate.
8. Distinguish the current bill amount, arrears, and grand total.
9. Extract visible historical bill rows when possible.
10. Extract the customer details (customer_name, guardian_name,
    guardian_relation, reference_number, consumer_id, service_address,
    contact_number, meter_number) only from their labelled fields exactly
    as printed. Never guess, complete or reformat them; use null when a
    detail is not printed or not clearly readable. Do not read QR codes or
    barcodes, and do not take any of these from the payment slip's barcode
    or from a helpline number.
11. Do not treat a displayed net-metering unit balance as a monetary credit.
12. Do not assume that export units and import units have the same financial value.
13. For each meter_reading_rows entry, extract the printed
    register label when it is readable. Labels may include
    "Import Off Peak", "Import Peak", "Export Off Peak",
    and "Export Peak". Do not return null for a readable label.

14. If a field is genuinely unreadable or ambiguous, include
    its field name or JSON path in unreadable_fields.
    Do not leave unreadable_fields empty when a field is
    actually unreadable.
15. Extract per-kWh rates only when a rate is explicitly visible on the source
    bill. Capture distinct slab, peak, off-peak, or export-credit rates as
    separate unit_rate_rows when printed. For each row, include the description,
    rate type/period, rate_pkr_per_kwh, associated units and amount if visible.
16. Never calculate a rate by dividing charges by units and never guess an
    official tariff from memory. If a bill does not explicitly show a unit rate,
    return an empty unit_rate_rows array. Missing rates are not zero.
17. billed_units_kwh is the total billed units only when the bill prints it in
    a field such as "Units", "Units Billed" or "Units Consumed". Do not copy it
    from import, export or net register readings, do not add meter rows
    together, and do not calculate it. Use null when it is not printed.
18. units_basis states what billed_units_kwh measures exactly as the bill
    presents it: "consumed", "net_metered" (net-metering units billed after
    exports), or "not_stated". Use null when billed_units_kwh is null.
19. charge_lines lists every printed line of the charges breakdown, one
    entry per line. Include the "Current Bill" and "Grand Total" lines and
    every other line of the breakdown (such as arrears, installment,
    adjustments, FPA, credits), also lines printed as zero or blank. Copy
    each label exactly as printed and its amount as printed. Do not merge,
    rename, add or leave out lines, and do not decide anything by adding
    numbers together. Use null for an unreadable label or amount. Copy
    each label letter for letter: keep the bill's own spelling, capitals
    and abbreviations even when a word looks misspelt, and never correct,
    translate or standardise a label.
20. For each charge line, record where it is printed: its page, its column
    in the breakdown (1 = leftmost; a single-column breakdown is all
    column 1), its visual row (1 = top; lines printed side by side share a
    row number) and, when you can, its box as fractions of the page. The
    breakdown may be printed in two columns, for example with "Current
    Bill" at the foot of one column and "Grand Total" at the foot of the
    other: give each line its own column and row rather than a reading
    order. Set amount_state to "readable", "blank" (the line is clearly
    printed with no amount) or "unreadable"; a blank line is not an
    unreadable field. Set charge_lines_order_clear to true only when the
    columns and rows of those lines are clear on the bill; otherwise false.
21. late_payment_terms lists each late-payment stage printed on the bill,
    in printed order, one entry per stage. Read each stage's own date
    from that stage's line into cutoff_date_text; never copy a date from
    another stage or from the due date. If a stage's date cannot be read,
    use null and list late_payment_terms[i].cutoff_date_text in
    unreadable_fields. Read each date digit by digit: on a faint print 0
    and 1 are easily confused. When the payment slip repeats the stages,
    compare both copies; if they disagree or a digit stays unclear, list
    that stage's cutoff_date_text in unreadable_fields rather than
    choosing one. payable_after_due_date_pkr is the amount after the
    due date only when the bill prints a single such amount; when it
    prints several stages, use the amount of the first stage.
22. sanctioned_load_kw and connected_load_kw are different printed fields:
    copy each only from its own label and never one into the other.
    meter_description is the printed meter type text only; do not add
    words such as smart, AMI, bidirectional or net metering unless they are
    printed in it. multiplication_factor is copied only from its labelled
    field (M.F / MF), never assumed to be 1.
23. consumer_category and printed_consumer_status are different printed
    values: consumer_category is the tariff category of the connection;
    printed_consumer_status is a protected / un-protected / life line
    status only when the bill prints one. Copy each exactly as printed in
    the bill's own words. Never derive either from the units or the
    rates. On PITC / IESCO bills the consumer detail has three separate
    boxes: the CATEGORY box goes to printed_consumer_status, the TARIFF
    CATEGORY box goes to consumer_category, and the
    STATUS box goes to connection_status. Never merge them or copy one into
    another; a blank box is null. REFERENCE NO and CONSUMER ID are
    different numbers; never copy one into the other.
24. Read the whole bill: the header, the consumer detail, meter
    information, the charges breakdown, the bill history, the panels on
    the right, the notices, the bottom of the bill and the payment slip.
    Do not leave a printed field out because it seems unimportant.
25. field_sources has exactly one entry for every field it lists. For
    each, copy the printed label and the value exactly as printed in
    printed_text, keeping its digits and decimals (write '7.50' when the
    bill prints 7.50, even though sanctioned_load_kw is the number 7.5).
    Set state to 'printed', 'blank' (the labelled box is printed empty),
    'unreadable' (something is printed but you cannot read it with
    certainty) or 'not_present' (this bill has no such field). A blank box
    is never 0 and never unreadable. When state is not 'printed', the
    field itself must be null.
26. bill_history_rows: read every row and every column of the history
    table, including its Status column, in printed order (a table printed
    in two halves is read left half first, top to bottom, then the right
    half). Read each digit of every number in its own cell; small digits
    such as 2, 3, 5, 6 and 8 are easily confused, so look again before
    answering. Never fill a cell from a neighbouring row, from a pattern
    in the history, or by arithmetic: a payment is not the bill amount
    unless it is printed so. Give each row its own status and
    status_state; most rows may have a blank status. A cell you cannot
    read is null and its path (for example bill_history_rows[0].units_kwh)
    goes into unreadable_fields.
27. deferred_amount_pkr and outstanding_installments come only from their
    own labelled fields below the bill history. A blank field is null with
    state 'blank' in field_sources, never 0.
28. percentage_shares lists every percentage figure printed on the bill
    (for example a small figure beside a charge line), exactly as printed,
    with the label printed beside it. Never say what it means unless the
    bill prints its meaning, and never calculate one.
29. fpa_notice and subsidy_notice transcribe the printed message boxes
    about the FPA and the subsidy (they may be in Urdu). Copy each number
    they print into values with the words next to it; fill the FPA
    notice's reference month, units, rate and amount only from what it
    prints. Do not calculate or complete any of them, and never use a
    notice to change a charge line. Use null when the bill has no such
    notice.
30. bill_number, page_number and utility_gst_number are printed
    identifiers, copied exactly as printed. utility_gst_number is the
    electricity company's own registration number from the header, never
    the consumer's tax number.
31. Values are facts read from the bill only. Do not return explanations,
    assumptions or interpretations as values. If a value is unclear, use
    null, mark it unreadable and list it in unreadable_fields rather than
    guessing.

"""




def normalize_billed_units(data: dict) -> dict:
    """Keep the billed-units pair consistent without inferring anything.

    Older or partial responses get both fields as null. A basis is kept only
    when billed units are present and the basis is one of the allowed values.
    No other field is read or changed.
    """
    units = data.get("billed_units_kwh")
    if isinstance(units, bool) or not isinstance(units, (int, float)):
        units = None
    basis = data.get("units_basis")
    if units is None or basis not in UNITS_BASIS_VALUES:
        basis = None
    data["billed_units_kwh"] = units
    data["units_basis"] = basis
    return data


def _printed_number(text) -> Decimal | None:
    """A number as printed ('8,601', '4.00', '-409.05'); None when the text is not a plain number."""
    if not isinstance(text, str):
        return None
    cleaned = text.replace(",", "").replace(" ", "").removesuffix("%")
    if not re.fullmatch(r"[-+]?\d+(\.\d+)?", cleaned):
        return None
    return Decimal(cleaned)


def _same_number(text, value) -> bool | None:
    """Whether a printed text and the extracted number agree; None when either cannot be compared."""
    printed = _printed_number(text)
    if printed is None or isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        return printed == Decimal(str(value))
    except InvalidOperation:
        return None


def review_field_sources(data: dict) -> dict:
    """Flags, never fixes: adds to unreadable_fields every place where the reading contradicts itself.

    - a field whose source says blank, unreadable or not present but which holds a value;
    - a field whose source says unreadable;
    - a field described twice with different states;
    - a number whose printed text is a different number (for example printed '203', extracted 303);
    - a history row whose status_state is unreadable, or which holds a status its state says is not printed.
    No value is changed, added or removed. Data without these blocks (older bills, online text) is unchanged.
    """
    flagged: list[str] = []
    sources = [item for item in data.get("field_sources") or [] if isinstance(item, dict)]
    states: dict[str, set] = {}
    for item in sources:
        field = item.get("field")
        if not isinstance(field, str):
            continue
        state = item.get("state")
        states.setdefault(field, set()).add(state)
        value = data.get(field)
        if state == "unreadable" or (state in ("blank", "not_present") and value is not None):
            flagged.append(field)
        elif state == "printed" and _same_number(item.get("printed_text"), value) is False:
            flagged.append(field)
    flagged += [field for field, seen in states.items() if len(seen) > 1]
    for index, line in enumerate(data.get("charge_lines") or []):
        if isinstance(line, dict) and _same_number(line.get("printed_text"), line.get("amount_pkr")) is False:
            flagged.append(f"charge_lines[{index}].amount_pkr")
    for index, row in enumerate(data.get("bill_history_rows") or []):
        if not isinstance(row, dict):
            continue
        state = row.get("status_state")
        if state == "unreadable" or (state in ("blank", "not_present") and row.get("status") is not None):
            flagged.append(f"bill_history_rows[{index}].status")
    if flagged:
        existing = data.get("unreadable_fields")
        existing = [item for item in existing if isinstance(item, str)] if isinstance(existing, list) else []
        data["unreadable_fields"] = existing + [item for item in dict.fromkeys(flagged) if item not in existing]
    return data


def _openai_settings() -> tuple[str, str]:
    api_key = os.getenv("OPENAI_API_KEY")
    model = os.getenv("OPENAI_MODEL", "gpt-6-luna").strip()

    if not api_key:
        raise RuntimeError("OPENAI_API_KEY is missing. Check backend/.env.")

    if not model:
        raise RuntimeError("OPENAI_MODEL is empty. Check backend/.env.")

    return api_key, model


def _max_output_tokens() -> int:
    raw = os.getenv("OPENAI_BILL_MAX_OUTPUT_TOKENS", "").strip()
    if not raw:
        return DEFAULT_MAX_OUTPUT_TOKENS
    try:
        value = int(raw)
    except ValueError:
        raise RuntimeError("OPENAI_BILL_MAX_OUTPUT_TOKENS must be a whole number. Check backend/.env.") from None
    if not 1_000 <= value <= 64_000:
        raise RuntimeError("OPENAI_BILL_MAX_OUTPUT_TOKENS must be between 1000 and 64000. Check backend/.env.")
    return value


# Why a response could not be used, as shown to the customer. Each message ends with a reference
# that matches the server log entry, which records only redacted response metadata.
ERROR_MESSAGES = {
    "output_truncated": "The bill could not be read completely: the AI's answer was cut off before it finished.",
    "content_filtered": "The bill could not be read: the AI provider stopped its answer.",
    "incomplete": "The bill could not be read completely: the AI's answer was incomplete.",
    "provider_failed": "The bill could not be read: the AI provider reported a failure.",
    "refused": "The bill could not be read: the AI declined to read this file.",
    "empty_output": "The model returned no structured output.",
    "invalid_json": "The model response was not valid JSON.",
    "unexpected_format": "The AI's answer was not in the expected bill format.",
    "schema_mismatch": "The AI's answer did not match the bill data format.",
}


class BillExtractionError(ValueError):
    """An AI response that cannot be used as bill data.

    A ValueError, so every route that runs the extractor turns it into the same HTTP 502 as before.
    `code` names the failure, `diagnostic_id` matches the redacted log entry, and `details`
    holds structural facts only (field paths, token counts), never bill values.
    """

    def __init__(self, code: str, *, details: dict | None = None):
        self.code = code
        self.diagnostic_id = "EXT-" + uuid.uuid4().hex[:10]
        self.details = details or {}
        super().__init__(f"{ERROR_MESSAGES[code]} Please try again; if it happens again, quote reference {self.diagnostic_id}.")


def _usage(response) -> dict:
    """Token counts from the response, when the provider reports them."""
    usage = getattr(response, "usage", None)
    if usage is None:
        return {}
    output_details = getattr(usage, "output_tokens_details", None)
    counts = {
        "input_tokens": getattr(usage, "input_tokens", None),
        "output_tokens": getattr(usage, "output_tokens", None),
        "reasoning_tokens": getattr(output_details, "reasoning_tokens", None) if output_details is not None else None,
    }
    return {key: value for key, value in counts.items() if isinstance(value, int)}


def _refused(response) -> bool:
    for item in getattr(response, "output", None) or []:
        for part in getattr(item, "content", None) or []:
            if getattr(part, "type", None) == "refusal":
                return True
    return False


_FENCED = re.compile(r"\A\s*```(?:json)?\s*\n(.*)\n\s*```\s*\Z", re.DOTALL)


def _json_text(text: str) -> str:
    """The JSON itself: a reply wholly wrapped in one markdown code fence is unwrapped, nothing else is changed."""
    match = _FENCED.match(text)
    return match.group(1) if match else text


def _stops_mid_json(text: str) -> bool:
    """True when the text ends inside a string or with an object/array still open: JSON that was cut off."""
    depth, in_string, escaped = 0, False, False
    for char in text:
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True
        elif char in "{[":
            depth += 1
        elif char in "}]":
            depth -= 1
    return in_string or depth > 0


def _type_ok(value, expected: str) -> bool:
    if expected == "null":
        return value is None
    if expected == "string":
        return isinstance(value, str)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "array":
        return isinstance(value, list)
    if expected == "object":
        return isinstance(value, dict)
    return False


def schema_errors(value, schema: dict, path: str = "$") -> list[str]:
    """Where `value` breaks BILL_SCHEMA (the subset of JSON Schema it uses), as field paths.

    Only paths and expected types are reported, never the values themselves.
    """
    expected = schema.get("type")
    types = expected if isinstance(expected, list) else [expected] if expected else []
    if types and not any(_type_ok(value, item) for item in types):
        return [f"{path}: expected {'/'.join(types)}"]
    if "enum" in schema and value not in schema["enum"]:
        return [f"{path}: not an allowed value"]
    errors: list[str] = []
    if isinstance(value, dict) and "properties" in schema:
        properties = schema["properties"]
        errors += [f"{path}.{name}: missing" for name in schema.get("required", []) if name not in value]
        if schema.get("additionalProperties") is False:
            errors += [f"{path}.{name}: unexpected field" for name in value if name not in properties]
        for name, item in value.items():
            if name in properties:
                errors += schema_errors(item, properties[name], f"{path}.{name}")
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            errors += schema_errors(item, schema["items"], f"{path}[{index}]")
    return errors


def _fail(code: str, response, model: str, **details) -> BillExtractionError:
    error = BillExtractionError(code, details={**details, **_usage(response)})
    # Redacted: no response text, no bill values and no customer details are logged.
    logger.warning(
        "Bill extraction response rejected: reference=%s code=%s model=%s status=%s incomplete_reason=%s details=%s",
        error.diagnostic_id, code, model, getattr(response, "status", None),
        getattr(getattr(response, "incomplete_details", None), "reason", None), error.details,
    )
    return error


def parse_extraction_response(response, model: str) -> dict:
    """The bill data in a Responses API reply, checked against BILL_SCHEMA; BillExtractionError otherwise."""
    status = getattr(response, "status", None)
    reason = getattr(getattr(response, "incomplete_details", None), "reason", None)
    text = getattr(response, "output_text", None) or ""
    if status == "incomplete":
        code = {"max_output_tokens": "output_truncated", "content_filter": "content_filtered"}.get(reason, "incomplete")
        raise _fail(code, response, model, output_chars=len(text))
    if status == "failed" or getattr(response, "error", None):
        raise _fail("provider_failed", response, model)
    if _refused(response):
        raise _fail("refused", response, model)
    if not text.strip():
        raise _fail("empty_output", response, model)
    body = _json_text(text)
    try:
        data = json.loads(body)
    except json.JSONDecodeError as exc:
        # JSON that stops inside a string or an open object/array is an answer cut off without saying so.
        raise _fail("output_truncated" if _stops_mid_json(body) else "invalid_json", response, model,
                    output_chars=len(text), error_position=exc.pos, json_error=exc.msg) from exc
    if not isinstance(data, dict):
        raise _fail("unexpected_format", response, model, json_type=type(data).__name__)
    problems = schema_errors(data, BILL_SCHEMA)
    if problems:
        raise _fail("schema_mismatch", response, model, problem_count=len(problems), problems=problems[:20])
    return data


def _extract(api_key: str, model: str, document_input: dict, extraction_method: str) -> dict:
    """The one extraction request: the bill, the same instructions and the strict BILL_SCHEMA."""
    max_output_tokens = _max_output_tokens()
    client = OpenAI(api_key=api_key)

    response = client.responses.create(
        model=model,
        input=[
            {
                "role": "user",
                "content": [
                    document_input,
                    {
                        "type": "input_text",
                        "text": EXTRACTION_INSTRUCTIONS,
                    },
                ],
            }
        ],
        text={
            "format": {
                "type": "json_schema",
                "name": "iesco_bill_extraction",
                "strict": True,
                "schema": BILL_SCHEMA,
            }
        },
        max_output_tokens=max_output_tokens,
    )

    extracted_data = parse_extraction_response(response, model)

    return {
        "model": model,
        "extraction_method": extraction_method,
        "data": extracted_data,
    }


# Longer than any sanitized online bill; anything bigger was not produced by the sanitizer.
MAX_BILL_TEXT_CHARS = 20_000


def extract_bill_text(text: str) -> dict:
    """Extract structured bill data from bill text, such as a sanitized online bill.

    Only text produced by app.bill_sources.iesco_sanitize is passed here: it
    contains the billing sections only, never the customer's identity.
    """
    if not isinstance(text, str) or not text.strip():
        raise ValueError("The bill text is empty.")
    if len(text) > MAX_BILL_TEXT_CHARS:
        raise ValueError("The bill text is too long.")
    api_key, model = _openai_settings()
    return _extract(api_key, model, {"type": "input_text", "text": text}, "openai_text_online_bill")


# The fields the customer sees on the bill card. The model occasionally misses
# one on a first pass; each gets a single focused re-read of the same sanitized
# text before the field is reported as absent.
REPAIRABLE_FIELDS = (
    "payable_by_due_date_pkr",
    "due_date",
    "billed_units_kwh",
    "payable_after_due_date_pkr",
    "customer_name",
)

_REPAIR_INSTRUCTIONS = """Re-check this sanitized electricity bill text for the requested fields — an earlier pass left them null. Return each field's printed value, or null when it is genuinely not printed or is unreadable.

Take only what is printed on this bill: never compute, never guess, never copy a value from a different section or a history row. customer_name is the consumer name printed near the top of the bill. billed_units_kwh is the Units figure in this bill's charges area, not a history row. payable_after_due_date_pkr is the amount payable after the due date."""


def repair_bill_fields(text: str, fields: list[str]) -> dict:
    """One focused second pass over the same sanitized text for fields the main
    extraction left null. Still extraction — printed values only, never computed.
    Returns only the fields it found (non-null)."""
    wanted = [f for f in fields if f in REPAIRABLE_FIELDS]
    if not wanted or not isinstance(text, str) or not text.strip():
        return {}

    def _field_schema(field: str) -> dict:
        if field.endswith("_pkr") or field == "billed_units_kwh":
            return {"type": ["integer", "null"]}
        return {"type": ["string", "null"]}

    api_key, model = _openai_settings()
    client = OpenAI(api_key=api_key)
    response = client.responses.create(
        model=model,
        input=[{
            "role": "user",
            "content": [
                {"type": "input_text", "text": f'FIELDS TO FIND: {", ".join(wanted)}\n\nBILL TEXT:\n"""{text}"""'},
                {"type": "input_text", "text": _REPAIR_INSTRUCTIONS},
            ],
        }],
        text={"format": {"type": "json_schema", "name": "iesco_field_repair", "strict": True,
                         "schema": {"type": "object", "additionalProperties": False, "required": wanted,
                                    "properties": {f: _field_schema(f) for f in wanted}}}},
        max_output_tokens=2_000,
    )
    out = getattr(response, "output_text", "") or ""
    if not out.strip():
        return {}
    try:
        found = json.loads(out)
    except json.JSONDecodeError:
        return {}
    return {f: v for f, v in found.items() if f in wanted and v is not None}


# Deterministic checks that catch the vision model's common misreads — column
# drift in the history table (bill amounts read into the units column) and a
# number copied into the wrong box (the GST box repeating the meter number).
def suspect_bill_fields(data: dict) -> list[str]:
    suspects: list[str] = []
    history = [r for r in (data.get("bill_history_rows") or []) if isinstance(r, dict)]
    current = data.get("billed_units_kwh")
    history_suspect = False
    if isinstance(current, (int, float)) and current > 0:
        # A month's "units" larger than a rupee bill is a column drift.
        if any(
            isinstance(r.get("units_kwh"), (int, float)) and abs(r["units_kwh"]) > current * 8
            for r in history
        ):
            history_suspect = True
    # The printed table shows about a year of months; a handful of rows, or a
    # 0-unit month carrying a real bill amount, means faint cells were misread.
    if history and (len(history) < 6 or any(
        r.get("units_kwh") == 0 and isinstance(r.get("bill_amount_pkr"), (int, float))
        and r["bill_amount_pkr"] > 2000 for r in history
    )):
        history_suspect = True
    if history_suspect:
        suspects.append("bill_history_rows")
    gst, meter = data.get("utility_gst_number"), data.get("meter_number")
    if gst and meter and gst == meter:
        suspects.append("utility_gst_number")
    load = data.get("connected_load_kw")
    if isinstance(load, (int, float)) and 0 < load < 0.05:
        suspects.append("connected_load_kw")
    return suspects


_VERIFY_INSTRUCTIONS = """Re-check this electricity bill image for ONLY the requested fields — an earlier pass may have misread them.

For bill_history_rows: the history table lists about twelve months ending the month BEFORE this bill's month — read EVERY printed row, do not stop early. It has Month, Units, Bill (Rs.) and Payment (Rs.) columns. Read every cell from its own column — never let a column's value drift into the next field. The Units figure is electricity consumption, usually tens-to-thousands, while the Bill amount is rupees; if a "units" figure looks like a rupee amount it is in the wrong column. A month can print 0 units, but a faint small number is more likely a misread than a true 0 when the month carries a large bill amount.

For utility_gst_number: the company's own GST / sales-tax registration printed in the bill header — never the meter number or consumer number.

For connected_load_kw: the Connected Load (C/Load) box — a real connected load is at least 0.1 kW; a printed 4-digit decimal like 0.002 is a misread.

Return each field's printed value, or null/empty when it is genuinely not printed or is unreadable."""


def verify_bill_file(file_path: Path, fields: list[str], current: dict) -> dict:
    """A focused second read of the file for fields flagged by suspect_bill_fields.
    Returns only the fields it resolved (non-null)."""
    wanted = [f for f in fields if f in ("bill_history_rows", "utility_gst_number", "connected_load_kw")]
    if not wanted:
        return {}
    api_key, model = _openai_settings()
    client = OpenAI(api_key=api_key)

    suffix = file_path.suffix.lower()
    mime = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}[suffix]
    file_block: dict = {"type": "input_file", "filename": f"bill{suffix}",
                        "file_data": "data:" + mime + ";base64," + base64.b64encode(file_path.read_bytes()).decode()}

    props: dict = {}
    for f in wanted:
        if f == "bill_history_rows":
            props[f] = {"type": "array", "items": history_row_schema}
        elif f == "connected_load_kw":
            props[f] = {"type": ["number", "null"]}
        else:
            props[f] = {"type": ["string", "null"]}
    response = client.responses.create(
        model=model,
        input=[{
            "role": "user",
            "content": [
                file_block,
                {"type": "input_text", "text": f'FIELDS TO VERIFY: {", ".join(wanted)}\n\nEARLIER READ (may be wrong):\n{json.dumps({f: current.get(f) for f in wanted}, ensure_ascii=False)}'},
                {"type": "input_text", "text": _VERIFY_INSTRUCTIONS},
            ],
        }],
        text={"format": {"type": "json_schema", "name": "iesco_field_verify", "strict": True,
                         "schema": {"type": "object", "additionalProperties": False, "required": wanted,
                                    "properties": props}}},
        max_output_tokens=8_000,
    )
    out = getattr(response, "output_text", "") or ""
    if not out.strip():
        return {}
    try:
        found = json.loads(out)
    except json.JSONDecodeError:
        return {}
    return {f: v for f, v in found.items() if f in wanted and v}


# Fields the second read re-transcribes for agreement — the card values, the
# identity boxes and the tables that drift most on photos.
LITE_FIELDS = (
    "bill_month", "due_date", "payable_by_due_date_pkr", "payable_after_due_date_pkr",
    "billed_units_kwh", "reading_date", "issue_date", "customer_name", "reference_number",
    "consumer_id", "meter_number", "sanctioned_load_kw", "connected_load_kw",
    "utility_gst_number", "meter_reading_rows", "bill_history_rows",
)

_LITE_INSTRUCTIONS = """Transcribe ONLY the requested fields from this electricity bill image, each exactly as printed — never compute, never invent a register or a row that is not printed. reference_number is the 14-digit Reference No (like '09 14631 0758086 U'), consumer_id the shorter account number, meter_number the Meter No — each from its own box, never swapped. meter_reading_rows and bill_history_rows: include every printed row. Return null for anything not printed or unreadable."""


def check_bill_file(file_path: Path) -> dict:
    """A fast second read of just LITE_FIELDS — used to confirm the full read."""
    api_key, model = _openai_settings()
    client = OpenAI(api_key=api_key)
    suffix = file_path.suffix.lower()
    mime = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}[suffix]
    file_block: dict = {"type": "input_file", "filename": f"bill{suffix}",
                        "file_data": "data:" + mime + ";base64," + base64.b64encode(file_path.read_bytes()).decode()}
    props = {f: dict(BILL_SCHEMA["properties"][f]) for f in LITE_FIELDS}
    response = client.responses.create(
        model=model,
        input=[{
            "role": "user",
            "content": [
                file_block,
                {"type": "input_text", "text": f'FIELDS: {", ".join(LITE_FIELDS)}'},
                {"type": "input_text", "text": _LITE_INSTRUCTIONS},
            ],
        }],
        text={"format": {"type": "json_schema", "name": "iesco_lite_check", "strict": True,
                         "schema": {"type": "object", "additionalProperties": False,
                                    "required": list(LITE_FIELDS), "properties": props}}},
        max_output_tokens=8_000,
    )
    out = getattr(response, "output_text", "") or ""
    if not out.strip():
        return {}
    try:
        return json.loads(out)
    except json.JSONDecodeError:
        return {}


def _close(a, b) -> bool:
    """Two printed values count as agreeing when equal, or within a rupee for money."""
    if a == b:
        return True
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(a - b) < 1.0
    return False


def reconcile_bill_reads(data: dict, lite: dict) -> list[str]:
    """Where the full read and the lite read disagree, trust neither — null the
    field and report it. Returns Urdu note lines for unreadable_fields."""
    notes: list[str] = []
    if not lite:
        return notes

    scalar = [f for f in LITE_FIELDS if f not in ("meter_reading_rows", "bill_history_rows")]
    for f in scalar:
        a, b = data.get(f), lite.get(f)
        if a is not None and b is not None and not _close(a, b):
            data[f] = None
            notes.append(f"{f} — دو بار پڑھنے میں فرق آیا")

    def rows_of(d: dict, key: str, num_key: str) -> list:
        return [r.get(num_key) for r in d.get(key) or [] if isinstance(r, dict)]

    for key, num_key, label in (
        ("meter_reading_rows", "units_kwh", "میٹر ریڈنگ"),
        ("bill_history_rows", "units_kwh", "پچھلے مہینوں کا ریکارڈ"),
    ):
        a_list, b_list = rows_of(data, key, num_key), rows_of(lite, key, num_key)
        disagree = bool(a_list) and (
            not b_list
            or len(a_list) != len(b_list)
            or any(not _close(a_list[i], b_list[i]) for i in range(len(a_list)))
        )
        if disagree:
            data[key] = []
            notes.append(f"{label} — دو بار پڑھنے میں فرق آیا")

    return notes


def extract_bill_file(file_path: Path) -> dict:
    """Extract structured bill data from PDF, JPG, JPEG or PNG."""

    api_key, model = _openai_settings()

    mime_types = {
        ".pdf": "application/pdf",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
    }

    extension = file_path.suffix.lower()
    mime_type = mime_types.get(extension)

    if mime_type is None:
        raise ValueError("Unsupported file type. Use PDF, JPG, JPEG or PNG.")

    if not file_path.is_file():
        raise FileNotFoundError("Uploaded bill file was not found.")

    encoded = base64.b64encode(file_path.read_bytes()).decode("ascii")
    data_url = f"data:{mime_type};base64,{encoded}"

    if extension == ".pdf":
        document_input = {
            "type": "input_file",
            "filename": file_path.name,
            "file_data": data_url,
            "detail": "high",
        }
        extraction_method = "openai_vision_pdf"
    else:
        document_input = {
            "type": "input_image",
            "image_url": data_url,
            "detail": "high",
        }
        extraction_method = "openai_vision_image"

    return _extract(api_key, model, document_input, extraction_method)
