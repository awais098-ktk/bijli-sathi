"""Which electricity company a bill is from, as far as SmartBijli has company-specific rules for it."""
from __future__ import annotations

import re
from typing import Any

IESCO = "IESCO"

_NAMES = {
    IESCO: {"iesco", "islamabadelectricsupplycompany", "islamabadelectricsupplycompanylimited",
            "islamabadelectricsupplycompanyltd", "islamabadelectricsupplyco"},
}


def utility_code(name: Any) -> str | None:
    """"IESCO" for "IESCO" or "Islamabad Electric Supply Company"; None for any other or unreadable name.

    Matching ignores case, spaces and punctuation, and only accepts a whole
    name: "IESCO-like" or a different company is never treated as IESCO.
    """
    if not isinstance(name, str):
        return None
    # "Islamabad Electric Supply Company (IESCO)": accepted only when the name and the bracketed
    # code each identify the same company on their own.
    bracketed = re.fullmatch(r"\s*([^()]+?)\s*\(\s*([^()]+?)\s*\)\s*", name)
    if bracketed:
        outer, inner = (_code_of(part) for part in bracketed.groups())
        return outer if outer is not None and outer == inner else None
    return _code_of(name)


def _code_of(name: str) -> str | None:
    compact = re.sub(r"[^a-z0-9]+", "", name.lower())
    return next((code for code, names in _NAMES.items() if compact in names), None)
