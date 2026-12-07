"""Fetches an IESCO bill page from the official PITC bill website.

The sequence is the one a browser follows:
  1. GET  https://bill.pitc.com.pk/iescobill           (search form, cookies, ASP.NET tokens)
  2. POST https://bill.pitc.com.pk/iescobill           (reference number and U/R option)
  3. GET  https://bill.pitc.com.pk/iescobill/general   (the bill page, via the site's redirect)

Safety rules:
- The host and paths are fixed here; nothing from the customer becomes part of a URL
  except the reference number in the search form.
- Each lookup has its own client and cookie jar, so sessions are never shared.
- Redirects are followed by hand and only to the two known paths on the same host;
  a bill redirect must be for the reference number that was searched.
- Time and size are limited; failures become one of the LookupError types.
- A CAPTCHA or any unknown form field stops the lookup: it is never solved or bypassed.
- Reference numbers, URLs and page contents are never logged or put in error messages.
"""
from __future__ import annotations

import logging
import os
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from html.parser import HTMLParser
from urllib.parse import parse_qs, urljoin, urlsplit

import httpx

logger = logging.getLogger(__name__)

# httpx logs every request URL (which would include ?refno=) at INFO level.
for _name in ("httpx", "httpcore"):
    logging.getLogger(_name).setLevel(logging.WARNING)

HOST = "bill.pitc.com.pk"
BASE_URL = f"https://{HOST}"

# Every government distribution company runs the same PITC portal; only the
# path slug differs. Whitelist — a request never picks the path itself.
# (Karachi's K-Electric is a private utility on its own site — not here.)
DISCO_PATHS = {
    "iesco": "/iescobill", "lesco": "/lescobill", "gepco": "/gepcobill",
    "fesco": "/fescobill", "mepco": "/mepcobill", "pesco": "/pescobill",
    "hesco": "/hescobill", "hazeco": "/hazecobill", "sepco": "/sepcobill",
    "qesco": "/qescobill", "tesco": "/tescobill",
}
DEFAULT_DISCO = "iesco"


def search_path(disco: str) -> str:
    """The company's search-form path; raises ValueError for an unknown name."""
    try:
        return DISCO_PATHS[disco]
    except KeyError:
        raise ValueError("unknown company") from None

TIMEOUT = httpx.Timeout(connect=5.0, read=15.0, write=10.0, pool=5.0)
TOTAL_SECONDS = 30.0
# A lookup paused for the customer to read the captcha gets longer than a one-shot request.
INTERACTIVE_SECONDS = 240.0
MAX_RESPONSE_BYTES = 2_000_000
MAX_CAPTCHA_BYTES = 500_000
MAX_REDIRECTS = 3
USER_AGENT = "BijliSathi/1.0 (customer-requested bill lookup)"

REFERENCE_DIGITS = 14
RU_CODES = {"U": "", "R": "R"}

# Form fields a browser sends for a reference-number search. Hidden ASP.NET fields are copied as served.
KNOWN_VISIBLE_FIELDS = {"rbSearchByList", "searchTextBox", "ruCodeTextBox", "btnSearch", "captchaInput"}
CAPTCHA_FIELD = "captchaInput"


def lookup_enabled() -> bool:
    """IESCO_LOOKUP_ENABLED: off unless explicitly switched on (provider permission is required first)."""
    return os.environ.get("IESCO_LOOKUP_ENABLED", "").strip().lower() in ("1", "true", "yes", "on")


class LookupError(Exception):  # noqa: A001 - a lookup failure, not the builtin
    """A lookup that did not produce a bill page. `message` is safe to show the customer."""

    code = "lookup_failed"
    status_code = 502
    message = "Your bill could not be fetched from the IESCO website. Please add it as a PDF or photo instead."


class ReferenceNotFound(LookupError):
    code = "reference_not_found"
    status_code = 404
    message = ("IESCO did not find a bill for this reference number. Check the 14 digits and the U/R option "
               "printed on your paper bill and try again.")


class VerificationRequired(LookupError):
    code = "verification_required"
    status_code = 503
    message = ("The IESCO website is asking for an extra verification check, which SmartBijli does not complete for you. "
               "Please download your bill from the IESCO website, or take a photo of your paper bill, and add it here.")


class CaptchaFailed(LookupError):
    """The customer-typed captcha was not accepted; a fresh image is fetched for another try."""
    code = "captcha_failed"
    status_code = 409
    message = "The code was not accepted. A new code is shown — please read it again."


class PortalUnavailable(LookupError):
    code = "portal_unavailable"
    status_code = 503
    message = "The IESCO website is not responding right now. Please try again later, or add your bill as a PDF or photo."


class UnexpectedPage(LookupError):
    code = "unexpected_page"
    status_code = 502
    message = ("The IESCO website returned a page SmartBijli could not read safely. "
               "Please add your bill as a PDF or photo instead.")


def normalize_reference(raw: str) -> str:
    """The 14-digit reference number, with spaces and dashes removed. Raises ValueError otherwise."""
    if not isinstance(raw, str) or len(raw) > 40:
        raise ValueError("invalid reference")
    digits = re.sub(r"[ \t\-]", "", raw.strip())
    # ASCII digits only: \d would also accept other scripts' digits.
    if not re.fullmatch(rf"[0-9]{{{REFERENCE_DIGITS}}}", digits):
        raise ValueError("invalid reference")
    return digits


def ru_form_value(raw: str) -> str:
    """The search form's value for the U/R option: "" for U (urban), "R" for R (rural)."""
    if raw not in RU_CODES:
        raise ValueError("invalid U/R option")
    return RU_CODES[raw]


# -- page reading ---------------------------------------------------------------------------------------------


class _FormPage(HTMLParser):
    """Reads the search form: its fields, the error message box and any sign of a CAPTCHA."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hidden: dict[str, str] = {}
        self.visible: set[str] = set()
        self.captcha = False
        self.in_form = False
        self.in_ua = 0
        self.ua_text: list[str] = []
        self.has_search_box = False
        self._skip = 0  # inside <style> or <script> text

    def handle_starttag(self, tag, attrs):
        a = {k: (v or "") for k, v in attrs}
        if tag in ("style", "script"):
            self._skip += 1
        joined = " ".join(f"{k}={v}" for k, v in a.items()).lower()
        if any(word in joined for word in ("captcha", "recaptcha", "hcaptcha", "turnstile", "challenges.cloudflare.com")):
            self.captcha = True
        if tag == "form":
            self.in_form = True
        if tag == "div" and a.get("id") == "ua":
            self.in_ua = 1
        elif self.in_ua and tag not in ("br", "img", "input"):
            self.in_ua += 1
        if tag in ("input", "select", "textarea", "button") and self.in_form:
            name = a.get("name", "")
            kind = a.get("type", "").lower()
            if tag == "input" and kind == "hidden":
                if name:
                    self.hidden[name] = a.get("value", "")
            elif name:
                self.visible.add(name)
                if name == "searchTextBox":
                    self.has_search_box = True
            elif tag in ("input", "textarea", "select"):
                self.visible.add("<unnamed>")

    def handle_endtag(self, tag):
        if tag in ("style", "script"):
            self._skip = max(0, self._skip - 1)
        if tag == "form":
            self.in_form = False
        if self.in_ua:
            self.in_ua -= 1

    def handle_data(self, data):
        if self.in_ua and not self._skip:
            self.ua_text.append(data)

    @property
    def message(self) -> str:
        return re.sub(r"\s+", " ", "".join(self.ua_text)).strip()


def read_form(html: str) -> _FormPage:
    page = _FormPage()
    page.feed(html)
    page.close()
    return page


def is_bill_page(html: str) -> bool:
    return 'id="maincontent-1"' in html and "bill-header" in html


# -- HTTP ----------------------------------------------------------------------------------------------------------


@dataclass
class _Reply:
    status: int
    path: str
    query: str
    location: str | None
    text: str


class _Session:
    """One lookup's client: fixed host, own cookies, deadline and size cap."""

    def __init__(self, transport: httpx.BaseTransport | None, clock: Callable[[], float],
                 seconds: float = TOTAL_SECONDS, search: str = "/iescobill"):
        self.clock = clock
        self.deadline = clock() + seconds
        self.search_path = search
        self.bill_path = f"{search}/general"
        self.client = httpx.Client(
            base_url=BASE_URL, transport=transport, follow_redirects=False, timeout=TIMEOUT, trust_env=False,
            headers={"User-Agent": USER_AGENT, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en"},
        )

    def close(self):
        self.client.close()

    def send(self, method: str, url: str, **kwargs) -> _Reply:
        if self.clock() > self.deadline:
            raise PortalUnavailable()
        with self.client.stream(method, url, **kwargs) as response:
            body = bytearray()
            for chunk in response.iter_bytes():
                body.extend(chunk)
                if len(body) > MAX_RESPONSE_BYTES:
                    raise UnexpectedPage()
                if self.clock() > self.deadline:
                    raise PortalUnavailable()
            request_url = response.request.url
            if request_url.host != HOST or request_url.scheme != "https":
                raise UnexpectedPage()
            content_type = response.headers.get("content-type", "")
            if response.status_code < 300 and "html" not in content_type.lower():
                raise UnexpectedPage()
            encoding = response.encoding or "utf-8"
            return _Reply(status=response.status_code, path=request_url.path, query=request_url.query.decode("ascii", "replace"),
                          location=response.headers.get("location"),
                          text=bytes(body).decode(encoding, errors="replace"))

    def send_binary(self, method: str, url: str, **kwargs) -> bytes:
        """A captcha image — not HTML, but fetched with this session's cookies on the same host."""
        if self.clock() > self.deadline:
            raise PortalUnavailable()
        with self.client.stream(method, url, **kwargs) as response:
            body = bytearray()
            for chunk in response.iter_bytes():
                body.extend(chunk)
                if len(body) > MAX_CAPTCHA_BYTES:
                    raise UnexpectedPage()
            request_url = response.request.url
            if request_url.host != HOST or request_url.scheme != "https":
                raise UnexpectedPage()
            if response.status_code != 200 or not response.headers.get("content-type", "").lower().startswith("image/"):
                raise UnexpectedPage()
            return bytes(body)


def _redirect_target(current: str, location: str | None, reference: str, session: "_Session") -> str:
    """Where a redirect may go: only the search form or this reference's bill, on the same host."""
    if not location:
        raise UnexpectedPage()
    target = urlsplit(urljoin(current, location))
    if target.scheme != "https" or target.hostname != HOST or target.port not in (None, 443) or target.username or target.password:
        raise UnexpectedPage()
    path = target.path.rstrip("/") or "/"
    if path.lower() == session.search_path and not target.query:
        return session.search_path
    if path.lower() == session.bill_path:
        query = parse_qs(target.query, keep_blank_values=True)
        # Only the reference that was searched: never a different customer's bill.
        if set(query) == {"refno"} and query["refno"] == [reference]:
            return f"{session.bill_path}?refno={reference}"
    raise UnexpectedPage()


def _status_check(reply: _Reply) -> None:
    if reply.status in (403, 429) or reply.status >= 500:
        raise PortalUnavailable()
    if reply.status >= 400:
        raise UnexpectedPage()


def _follow(session: _Session, reply: _Reply, reference: str) -> _Reply:
    for _ in range(MAX_REDIRECTS):
        _status_check(reply)
        if not 300 <= reply.status < 400:
            return reply
        current = f"{BASE_URL}{reply.path}" + (f"?{reply.query}" if reply.query else "")
        reply = session.send("GET", _redirect_target(current, reply.location, reference, session))
    raise UnexpectedPage()


def _captcha_url(html: str) -> str | None:
    """The captcha image path, when the known image captcha is on the form."""
    match = re.search(r'src="([^"]*CaptchaImageHandler[^"]*)"', html)
    return match.group(1) if match else None


def _check_form(form: _FormPage, html: str) -> str | None:
    """Validate the search form; return the captcha image path when one must be answered by the customer."""
    unknown = form.visible - KNOWN_VISIBLE_FIELDS
    if unknown:
        # A new field may be a verification check: never guess what to send.
        raise VerificationRequired()
    if not form.has_search_box or "__VIEWSTATE" not in form.hidden or "__EVENTVALIDATION" not in form.hidden:
        raise UnexpectedPage()
    if not form.captcha:
        return None
    url = _captcha_url(html)
    if url is None:
        # A captcha-like element we cannot show the customer.
        raise VerificationRequired()
    return url


def fetch_bill_page(reference: str, ru_code: str, disco: str = DEFAULT_DISCO,
                    *, transport: httpx.BaseTransport | None = None,
                    clock: Callable[[], float] = time.monotonic) -> str:
    """The bill page HTML for a valid reference, or a LookupError. Never logs the reference or the page."""
    reference = normalize_reference(reference)
    ru_value = ru_form_value(ru_code)
    session = _Session(transport, clock, search=search_path(disco))
    step = "form"
    try:
        form_reply = _follow(session, session.send("GET", session.search_path), reference)
        if form_reply.path.rstrip("/").lower() != session.search_path:
            raise UnexpectedPage()
        form = read_form(form_reply.text)
        if _check_form(form, form_reply.text) is not None:
            # One-shot lookups never carry a captcha answer — the interactive flow below does.
            raise VerificationRequired()

        step = "search"
        fields = dict(form.hidden)
        fields.update(rbSearchByList="refno", searchTextBox=reference, ruCodeTextBox=ru_value, btnSearch="Search")
        reply = session.send("POST", session.search_path, data=fields,
                             headers={"Referer": f"{BASE_URL}{session.search_path}", "Origin": BASE_URL})
        reply = _follow(session, reply, reference)

        step = "bill"
        if is_bill_page(reply.text):
            return reply.text
        answer = read_form(reply.text)
        if answer.captcha or (answer.visible - KNOWN_VISIBLE_FIELDS):
            raise VerificationRequired()
        if answer.has_search_box and answer.message:
            # The site's own "not found / not IESCO" message; its text is not passed on.
            raise ReferenceNotFound()
        raise UnexpectedPage()
    except LookupError as exc:
        logger.info("IESCO lookup stopped at %s: %s", step, exc.code)
        raise
    # `from None`: httpx messages contain the URL, so they are not chained into tracebacks.
    except httpx.TimeoutException:
        logger.warning("IESCO lookup timed out at %s", step)
        raise PortalUnavailable() from None
    except httpx.HTTPError as exc:
        logger.warning("IESCO lookup failed at %s: %s", step, type(exc).__name__)
        raise PortalUnavailable() from None
    except Exception as exc:  # noqa: BLE001 - never let a message with a URL or page text escape
        logger.warning("IESCO lookup failed at %s: %s", step, type(exc).__name__)
        raise UnexpectedPage() from None
    finally:
        session.close()


# -- interactive lookup (customer answers the captcha) ---------------------------------------------------------------


@dataclass
class LookupStart:
    """A portal session parked between "show the captcha" and "submit the answer".

    The captcha belongs to this session's cookies, so the same client must both
    fetch the image and submit the search. Held in memory only — never stored.
    """
    session: "_Session"
    hidden: dict[str, str]
    reference: str
    ru_value: str
    captcha_path: str | None


def start_lookup(reference: str, ru_code: str, disco: str = DEFAULT_DISCO,
                 *, transport: httpx.BaseTransport | None = None,
                 clock: Callable[[], float] = time.monotonic) -> LookupStart:
    """Open a session and load the search form. The caller keeps the returned session
    until finish_lookup — it must not live past INTERACTIVE_SECONDS."""
    reference = normalize_reference(reference)
    ru_value = ru_form_value(ru_code)
    session = _Session(transport, clock, INTERACTIVE_SECONDS, search=search_path(disco))
    try:
        form_reply = _follow(session, session.send("GET", session.search_path), reference)
        if form_reply.path.rstrip("/").lower() != session.search_path:
            raise UnexpectedPage()
        form = read_form(form_reply.text)
        captcha_path = _check_form(form, form_reply.text)
        return LookupStart(session, dict(form.hidden), reference, ru_value, captcha_path)
    except Exception:
        session.close()
        raise


def captcha_image(start: LookupStart) -> bytes:
    """The captcha image for this session. Fetching again returns the current challenge."""
    if start.captcha_path is None:
        raise VerificationRequired()
    return start.session.send_binary("GET", start.captcha_path)


def finish_lookup(start: LookupStart, captcha_answer: str | None) -> str:
    """Submit the search (with the customer's captcha answer) and return the bill page HTML."""
    session = start.session
    step = "search"
    try:
        fields = dict(start.hidden)
        fields.update(rbSearchByList="refno", searchTextBox=start.reference,
                      ruCodeTextBox=start.ru_value, btnSearch="Search")
        if start.captcha_path is not None:
            if not captcha_answer or not captcha_answer.strip():
                raise CaptchaFailed()
            fields[CAPTCHA_FIELD] = captcha_answer.strip()
        reply = session.send("POST", session.search_path, data=fields,
                             headers={"Referer": f"{BASE_URL}{session.search_path}", "Origin": BASE_URL})
        reply = _follow(session, reply, start.reference)

        step = "bill"
        if is_bill_page(reply.text):
            return reply.text
        # The portal's own "no such reference" page (post-renumbering design).
        if "bill-not-found" in reply.text:
            raise ReferenceNotFound()
        answer = read_form(reply.text)
        if answer.has_search_box and answer.message:
            # The site's own message: a captcha error asks for another try; anything else is a not-found.
            if "captcha" in answer.message.lower():
                raise CaptchaFailed()
            raise ReferenceNotFound()
        if answer.captcha or (answer.visible - KNOWN_VISIBLE_FIELDS):
            if start.captcha_path is not None:
                raise CaptchaFailed()
            raise VerificationRequired()
        raise UnexpectedPage()
    except LookupError as exc:
        logger.info("IESCO lookup stopped at %s: %s", step, exc.code)
        raise
    except httpx.TimeoutException:
        logger.warning("IESCO lookup timed out at %s", step)
        raise PortalUnavailable() from None
    except httpx.HTTPError as exc:
        logger.warning("IESCO lookup failed at %s: %s", step, type(exc).__name__)
        raise PortalUnavailable() from None
    except Exception as exc:  # noqa: BLE001 - never let a message with a URL or page text escape
        logger.warning("IESCO lookup failed at %s: %s", step, type(exc).__name__)
        raise UnexpectedPage() from None
    finally:
        session.close()
