"""Turns an IESCO online bill page into plain billing text for the existing bill extractor.

Allowlist only: the sanitizer reads a few named billing sections inside the bill
container and nothing else. Customer identity (name, address, reference number,
consumer ID, meter numbers), QR codes, the barcode, the payment slip, the tax
certificate, hidden form fields and scripts are never read, so they cannot reach
the text. A final check stops the lookup if anything identifying would still
appear. When the page does not have the expected layout, it stops too
(BillPageUnreadable): the customer then adds the bill as a PDF or photo.
"""
from __future__ import annotations

import logging
import re
from html.parser import HTMLParser

from app.charge_layout import SOURCE_PAGE, interpret_charge_lines, label_role

from .iesco_portal import UnexpectedPage

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "rect", "path"}
# Never read, wherever they appear.
NEVER_READ = {"script", "style", "textarea", "svg", "canvas", "noscript", "iframe", "template", "select", "option"}
# Urdu labels repeat the English ones.
LABEL_TRANSLATIONS = {"ur-lbl", "charges-bd-ur"}

HEADER = ("{company} online bill. Text taken from the official {company} bill page; the customer's address, "
          "reference number, consumer ID and meter numbers were removed. Sections are in [brackets]; "
          "table columns are separated by |.")

# Consumer-card fields that describe the connection, not the person. Every other field in that card
# (reference, consumer ID, name, address, transformer, feeder, sub division) is left out.
CONNECTION_FIELDS = {"CATEGORY": "Consumer category", "TARIFF CATEGORY": "Tariff category", "TARIFF": "Tariff",
                     "SAN LOAD": "Sanctioned load (kW)", "CURR MDI": "Current MDI", "STATUS": "Connection status"}
METER_COLUMNS = ("MF", "PREVIOUS READING", "PRESENT READING", "UNITS")
MAX_REGISTERS = 8
MAX_VALUE_CHARS = 60


logger = logging.getLogger(__name__)


class BillPageUnreadable(UnexpectedPage):
    """The page is not laid out as expected, or the result failed the identity check."""


class _Node:
    __slots__ = ("tag", "attrs", "parent", "children")

    def __init__(self, tag: str, attrs: dict, parent: _Node | None):
        self.tag, self.attrs, self.parent, self.children = tag, attrs, parent, []

    @property
    def classes(self) -> list[str]:
        return (self.attrs.get("class") or "").split()

    @property
    def unread(self) -> bool:
        """Never read: scripts, form controls and anything not shown to the customer."""
        style = re.sub(r"\s+", "", self.attrs.get("style", "")).lower()
        return (self.tag in NEVER_READ or "hidden" in self.attrs or "gbn-is-hidden" in self.classes
                or "display:none" in style or "visibility:hidden" in style)

    def elements(self):
        for child in self.children:
            if isinstance(child, _Node):
                yield child

    def find_all(self, cls: str | None = None, tag: str | None = None, *, element_id: str | None = None):
        for child in self.elements():
            if child.unread:
                continue
            if (cls is None or cls in child.classes) and (tag is None or child.tag == tag) \
                    and (element_id is None or child.attrs.get("id") == element_id):
                yield child
            yield from child.find_all(cls, tag, element_id=element_id)

    def find(self, cls: str | None = None, tag: str | None = None, *, element_id: str | None = None) -> _Node | None:
        return next(self.find_all(cls, tag, element_id=element_id), None)

    def text(self) -> str:
        parts = []
        for child in self.children:
            if isinstance(child, str):
                parts.append(child)
            elif child.tag == "br":
                parts.append("\n")
            elif not child.unread and not set(child.classes) & LABEL_TRANSLATIONS:
                parts.append(child.text())
        return "".join(parts)


class _Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _Node("#root", {}, None)
        self.current = self.root

    def handle_starttag(self, tag, attrs):
        node = _Node(tag, {k: (v or "") for k, v in attrs}, self.current)
        self.current.children.append(node)
        if tag not in VOID:
            self.current = node

    def handle_startendtag(self, tag, attrs):
        self.current.children.append(_Node(tag, {k: (v or "") for k, v in attrs}, self.current))

    def handle_endtag(self, tag):
        node = self.current
        while node is not None and node.tag != tag:
            node = node.parent
        if node is not None and node.parent is not None:
            self.current = node.parent

    def handle_data(self, data):
        self.current.children.append(data)


def _clean(text: str | None) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _lines(node: _Node | None) -> list[str]:
    return [_clean(part) for part in (node.text() if node else "").split("\n") if _clean(part)]


def _required(node: _Node | None, what: str) -> _Node:
    if node is None:
        raise BillPageUnreadable()
    return node


def _value(text: str) -> str:
    """A billing value: short, and never a long identifier-like number."""
    text = _clean(text)
    if len(text) > MAX_VALUE_CHARS or re.search(r"\d{9,}", text):
        raise BillPageUnreadable()
    return text


def _number(text: str) -> float | None:
    cleaned = text.replace(",", "").strip()
    return float(cleaned) if re.fullmatch(r"-?\d+(?:\.\d+)?", cleaned) else None


def _next_value(label_row: _Node) -> _Node | None:
    siblings = list(label_row.parent.elements()) if label_row.parent else []
    after = siblings[siblings.index(label_row) + 1:] if label_row in siblings else []
    for node in after:
        if "label-row" in node.classes:
            return None
        if any(c.startswith("val-space") for c in node.classes):
            return node
    return None


def _dates(page: _Node) -> list[str]:
    box = _required(page.find("right-panel-box"), "dates")
    out = ["[Bill month and dates]", "Bill month: " + _value(_required(box.find("right-main-val"), "month").text())]
    for cell in box.find_all("right-grid-cell"):
        label = _clean(_required(cell.find("right-panel-en"), "date label").text()).capitalize()
        out.append(f"{_value(label)}: {_value(_required(cell.find('right-panel-date-val'), 'date').text())}")
    due = _required(box.find("right-section-cell--due"), "due date")
    out.append("Due date: " + _value(_required(due.find("right-main-val"), "due").text()))
    return out


def _name_prefix(text: str) -> str:
    """Words up to the first digit-carrying word in a merged name+address
    blob, dropping trailing abbreviations like "H.NO" or a dangling "S/O"."""
    words = []
    for w in re.split(r"\s+", text):
        if re.search(r"\d", w):
            break
        words.append(w)
    while words and ("." in words[-1] or len(words[-1]) <= 1
                     or words[-1].upper() in ("S/O", "W/O", "D/O", "C/O", "S\\O")):
        words.pop()
    return " ".join(words)


def _consumer_name(page: _Node) -> tuple[list[str], str | None]:
    """The printed customer name — the one identity the customer wants echoed
    back (the photo path sends it to the model anyway)."""
    card = _required(page.find("consumer-detail-card--gbn"), "consumer card")

    def name_from(node: _Node, label: str) -> str:
        """The consumer-name line inside a value element — never the address."""
        lines = _lines(node)
        if len(lines) <= 1:
            parts = [p for p in (_clean(c.text()) for c in node.elements()) if p]
            if len(parts) > 1:
                lines = parts
        if not lines:
            return ""
        # A NAME & ADDRESS field carries several lines; the consumer name is
        # the first line without digits — address lines carry house numbers.
        line = next((l for l in lines if not re.search(r"\d", l)),
                    lines[0] if label == "NAME" else "")
        if not line:
            line = _name_prefix(lines[0])
        name = _clean(re.split(r"[,;|]", line)[0])
        try:
            return _value(name)
        except BillPageUnreadable:
            return ""

    def scan(container: _Node) -> tuple[list[str], str | None] | None:
        seq = list(container.find_all())
        labels = [_clean(n.text()).upper() for n in seq if "en-lbl" in n.classes]
        for i, node in enumerate(seq):
            if "en-lbl" not in node.classes:
                continue
            # The field prints as "NAME", "NAME:" or "NAME & ADDRESS".
            label = _clean(node.text()).upper().rstrip(":").strip()
            if not label.startswith("NAME"):
                continue
            # The value is whatever comes after the label until the next
            # labelled section — its own class varies between page layouts.
            for nxt in seq[i + 1:]:
                if "en-lbl" in nxt.classes or nxt.find("en-lbl") is not None:
                    break
                if set(nxt.classes) & LABEL_TRANSLATIONS or "label-row" in nxt.classes:
                    continue
                name = name_from(nxt, label)
                if name:
                    logger.warning("consumer name found: %s (.%s)", name, ".".join(nxt.classes[:3]))
                    return ["[Consumer]", "Customer name: " + name], name
            # Last resort: the value may be plain text sharing the label's row.
            row = node.parent
            if row is not None:
                tail = _clean(row.text())
                label_raw = _clean(node.text())
                if tail.upper().startswith(label_raw.upper()) and len(tail) > len(label_raw):
                    name = name_from_text(tail[len(label_raw):].lstrip(" :—-"))
                    if name:
                        logger.warning("consumer name found in label row: %s", name)
                        return ["[Consumer]", "Customer name: " + name], name
            logger.warning("NAME label present but no value follows; labels=%s", labels)
            return [], None
        logger.warning("no NAME label; labels=%s", labels)
        return None

    def name_from_text(text: str) -> str:
        try:
            return _value(_clean(re.split(r"[,;|]", _name_prefix(text) or text)[0]))
        except BillPageUnreadable:
            return ""

    found = scan(card)
    if found is None:
        found = scan(page) or ([], None)
    return found or ([], None)


def _connection(page: _Node) -> list[str]:
    card = _required(page.find("consumer-detail-card--gbn"), "consumer card")
    out = ["[Connection]"]
    for row in card.find_all("label-row"):
        label = _clean(_required(row.find("en-lbl"), "label").text()).upper()
        if label in CONNECTION_FIELDS:
            value = _value(_next_value(row).text()) if _next_value(row) else ""
            if value:
                out.append(f"{CONNECTION_FIELDS[label]}: {value}")
    return out


def _net_metering(page: _Node) -> tuple[list[str], dict[str, list[float | None]]]:
    card = page.find("net-metering-card")
    if card is None:
        return [], {}
    out, rows = ["[Net metering]"], {}
    capacity = card.find("net-metering-capacity")
    if capacity is not None:
        out.append(_value(capacity.text()))
    for table in card.find_all("net-metering-table"):
        for tr in table.find_all(tag="tr"):
            cells = [_value(td.text()) for td in tr.elements() if td.tag in ("td", "th")]
            if any(cells):
                out.append(" | ".join(cells))
                if cells and cells[0] in ("Export (kWh)", "Import (kWh)", "Net (kWh)"):
                    rows[cells[0]] = [_number(c) for c in cells[1:]]
    return out, rows


def _registers(page: _Node, net_rows: dict[str, list[float | None]]) -> list[str]:
    card = _required(page.find("meter-info-card--gbn"), "meter card")
    columns: dict[str, list[str]] = {}
    for cell in card.find_all("meter-info-cell"):
        label = _clean(_required(cell.find("en-lbl"), "meter label").text()).upper()
        columns[label] = _lines(cell.find("val-space"))
    if "METER NO" not in columns or any(name not in columns for name in METER_COLUMNS):
        raise BillPageUnreadable()
    count = len(columns["UNITS"])
    if not 1 <= count <= MAX_REGISTERS or any(len(columns[name]) != count for name in METER_COLUMNS) \
            or len(columns["METER NO"]) != count:
        raise BillPageUnreadable()
    # The METER NO cell prints each register's I/E code next to the meter number: keep only the code.
    codes = [m.group(1) if (m := re.search(r"(?:^|\s)([IE])\s+\S+$", line)) else None for line in columns.pop("METER NO")]
    units = [_number(u) for u in columns["UNITS"]]

    labels = [f"{'Import' if c == 'I' else 'Export' if c == 'E' else 'Meter'} register {i + 1}" for i, c in enumerate(codes)]
    # Peak/off-peak is printed only in the net-metering table; name the registers only when they match it.
    imports, exports = net_rows.get("Import (kWh)"), net_rows.get("Export (kWh)")
    if codes == ["I", "I", "E", "E"] and imports and exports and len(imports) >= 2 and len(exports) >= 2 \
            and units == [imports[0], imports[1], exports[0], exports[1]]:
        labels = ["Import off-peak", "Import peak", "Export off-peak", "Export peak"]

    out = ["[Meter readings, in printed order]", "Register | MF | Previous reading | Present reading | Units"]
    for i, label in enumerate(labels):
        out.append(" | ".join([label] + [_value(columns[name][i]) for name in METER_COLUMNS]))
    return out


def _charges(page: _Node) -> tuple[list[str], dict]:
    card = _required(page.find("charges-breakdown-card"), "charges")
    rows: list[tuple[str, str]] = []
    for row in card.find_all("charges-bd-row"):
        label_node, value_node = row.find("charges-bd-en"), row.find("charges-bd-val")
        if label_node is None and value_node is None:
            continue
        label = _value(label_node.text()) if label_node else ""
        pct = row.find("charges-bd-pct")
        if pct is not None:
            label += f" ({_value(pct.text())})"
        rows.append((label, _value(value_node.text()) if value_node else ""))
    if not rows:
        raise BillPageUnreadable()

    values = dict(rows)
    current, grand = _number(values.get("Current Bill", "")), _number(values.get("Grand Total", ""))
    # The other amounts printed between Current Bill and Grand Total (installment, adjustments, credits, FPA)
    # are part of the grand total too, so the arrears confirmation counts them once each.
    labels = [label for label, _ in rows]
    between = rows[labels.index("Current Bill") + 1:labels.index("Grand Total")] \
        if "Current Bill" in labels and "Grand Total" in labels and labels.index("Current Bill") < labels.index("Grand Total") else []
    others = sum(_number(value) or 0 for label, value in between if label != "Arrears")
    out = ["[Bill charges (Rs.)]"]
    for label, value in rows:
        printed = re.fullmatch(r"(-?[\d,]+(?:\.\d+)?)\s*/\s*(\d{1,3})", value) if label == "Arrears" else None
        # "Arrears" is printed as amount/count; name the amount only when the bill's own total confirms it.
        if printed and current is not None and grand is not None \
                and abs(current + _number(printed.group(1)) + others - grand) < 1:
            out.append(f"Arrears: {printed.group(1)} (printed as {value})")
        else:
            out.append(f"{label}: {value}")
    return out, _layout(rows)


def _page_amount(label: str, value: str) -> float | None:
    """The amount printed on a charges-card row. Arrears are printed as amount/months (e.g. "1250/2")."""
    if label_role(label) == "arrears_pkr":
        printed = re.fullmatch(r"(-?[\d,]+(?:\.\d+)?)\s*/\s*\d{1,3}", value)
        if printed:
            return _number(printed.group(1))
    return _number(value)


def _layout(rows: list[tuple[str, str]]) -> dict:
    """Where FPA, adjustments and installment sit on this bill, from the page's own row order.

    Read by the server from the IESCO page, never from the AI, so it is the
    source-confirmed layout (see app.charge_layout). Hidden rows were never
    read, so they count as not printed. When the page does not show "Current
    Bill" and "Grand Total" in that order, the layout is returned unconfirmed
    (reason "page_structure_not_found") and the AI's lines are not used instead.
    """
    lines = [{"label": label, "amount_pkr": _page_amount(label, value), "printed": value} for label, value in rows]
    return interpret_charge_lines(lines, source=SOURCE_PAGE)


def _payable(page: _Node) -> list[str]:
    out = ["[Payable]"]
    amount = page.find("payable-card-amount")
    if amount is not None:
        out.append("Payable within due date: " + _value(amount.text()))
    for col in page.find_all("lp-surcharge-data-col"):
        top, period, bottom = col.find("lp-surcharge-top-val"), col.find("lp-surcharge-period"), col.find("lp-surcharge-bottom-val")
        if top and period and bottom:
            out.append(f"L.P. surcharge: {_value(top.text())}; payable {_value(period.text())}: {_value(bottom.text())}")
    return out


def _history(page: _Node) -> list[str]:
    wrapper = page.find("history-data-wrapper")
    if wrapper is None:
        return []
    rows = []
    for row in wrapper.find_all("history-row"):
        cells = [n for n in row.elements() if "history-cell" in n.classes]
        if len(cells) != 5:
            raise BillPageUnreadable()
        rows.append([_value(cells[0].text())] + [_value(c.text()) for c in cells[2:]])
    out = ["[Bill history]", "Month | Units | Bill (Rs.) | Payment (Rs.)"] + [" | ".join(r) for r in rows]
    for cell in page.find_all("history-footer-cell"):
        text = _value(cell.text())
        if text:
            out.append(text)
    return out


def _identifiers(page: _Node) -> tuple[set[str], set[str]]:
    """Identity values on this page (never output), used only for the final leak check."""
    digit_groups, phrases = set(), set()
    card = page.find("consumer-detail-card--gbn")
    meter = page.find("meter-info-card--gbn")
    for container in (card, meter):
        for row in container.find_all("label-row") if container else []:
            label = _clean(row.find("en-lbl").text() if row.find("en-lbl") else "").upper()
            value = _next_value(row) or (row.parent.find("val-space") if label == "METER NO" else None)
            if value is None or label in CONNECTION_FIELDS or label in METER_COLUMNS or \
                    label in ("NAME", "PREVIOUS READING", "PRESENT READING"):
                continue
            text = _clean(value.text())
            digit_groups.update(re.findall(r"\d{5,}", text))
            if label != "METER NO":
                # The whole value and each part of it (a name, a street, a town) separately.
                for part in [text, *re.split(r"[,/;|]", text)]:
                    part = _clean(part)
                    if re.search(r"[A-Za-z]{3,}", part) and len(part) >= 6:
                        phrases.add(part.lower())
    return digit_groups, phrases


def sanitize(html: str, *, reference: str, company: str = "IESCO") -> str:
    """Billing text from the bill page. Raises BillPageUnreadable when it cannot be done safely."""
    return sanitize_bill(html, reference=reference, company=company)[0]


def sanitize_bill(html: str, *, reference: str, company: str = "IESCO") -> tuple[str, dict, str | None]:
    """The billing text, the charges layout read from the page (see _layout),
    and the printed customer name when the page carries it.

    The layout comes from the page's own row order, not from the AI, so the bill
    checks can tell which amounts the current bill and the grand total include.
    It is always returned, unconfirmed when the page's totals cannot be found.
    The name is parsed from the page itself — callers store it directly instead
    of trusting the model's transcription of the sanitized text.
    """
    if not isinstance(html, str) or not html:
        raise BillPageUnreadable()
    tree = _Tree()
    try:
        tree.feed(html)
        tree.close()
        page = _required(tree.root.find(element_id="maincontent-1"), "bill container")
        net_lines, net_rows = _net_metering(page)
        charges, layout = _charges(page)
        consumer_lines, consumer_name = _consumer_name(page)
        sections = [consumer_lines, _dates(page), _connection(page), _registers(page, net_rows),
                    net_lines, charges, _payable(page), _history(page)]
        digit_groups, phrases = _identifiers(page)
        if consumer_name:
            # Parts of the NAME & ADDRESS value are collected as identity
            # phrases; the piece we intentionally emit is not a leak.
            name_lower = consumer_name.lower()
            phrases = {p for p in phrases if p not in name_lower}
    except BillPageUnreadable:
        raise
    except Exception:  # noqa: BLE001 - any parsing surprise means the layout changed
        raise BillPageUnreadable() from None

    text = "\n\n".join([HEADER.format(company=company)]
                       + ["\n".join(section) for section in sections if section])

    # Final identity check, independent of how the text was built.
    digits_only = re.sub(r"\D", "", text)
    if reference in digits_only or re.search(r"\d{9,}", text):
        raise BillPageUnreadable()
    if any(re.search(rf"(?<!\d){group}(?!\d)", text) for group in digit_groups):
        raise BillPageUnreadable()
    lowered = text.lower()
    if any(phrase in lowered for phrase in phrases):
        raise BillPageUnreadable()
    return text, layout, consumer_name
