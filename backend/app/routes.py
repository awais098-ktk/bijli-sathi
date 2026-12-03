"""Bill lookup by spoken reference number — two phases because the IESCO portal
shows a captcha:

  1. POST /api/bill/lookup {reference_number, ru_code}
       → opens a portal session and returns {code: "captcha_required",
         session_id, captcha_image} (a data-URL image) — or the bill directly
         when no captcha is shown.
  2. POST /api/bill/lookup {reference_number, ru_code, session_id, captcha_answer}
       → submits the customer-typed (or spoken) answer and returns the bill.

The customer reads the captcha themselves — the app never solves or bypasses
it; this is the same act as typing it on the IESCO website.

Sessions live in memory only (≤5 minutes, capped). Rate-limited per client IP.
Nothing about the customer is logged: portal code redacts references and pages.
"""
from __future__ import annotations

import base64
import logging
import os
import re
import threading
import time
import uuid
from typing import Literal

import httpx
from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import JSONResponse
from openai import OpenAI
from pydantic import BaseModel, ConfigDict, Field

from . import iesco_portal, iesco_refresolve, iesco_sanitize
from .bill_extractor import BillExtractionError, extract_bill_text

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["bill"])

LOOKUP_DISABLED_MESSAGE = "Online bill lookup is not available right now."
INVALID_REFERENCE_MESSAGE = "Enter the 14-digit reference number printed on your bill."
LOOKUP_LIMIT = 30            # attempts per client IP per window
LOOKUP_WINDOW_S = 24 * 3600  # one day
FETCH_LIMIT = 15             # successful fetches per IP per window — extraction costs money
SESSION_TTL_S = 300
SESSION_MAX = 200
CAPTCHA_ANSWER = re.compile(r"^[A-Za-z0-9]{4,8}$")


class _RateLimit:
    """A tiny in-memory window counter; enough for a single-instance stateless service."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._attempts: dict[str, list[float]] = {}
        self._fetches: dict[str, list[float]] = {}

    def _hit(self, table: dict[str, list[float]], key: str, limit: int) -> float | None:
        now = time.monotonic()
        with self._lock:
            hits = [t for t in table.get(key, []) if now - t < LOOKUP_WINDOW_S]
            if len(hits) >= limit:
                return LOOKUP_WINDOW_S - (now - hits[0])
            hits.append(now)
            table[key] = hits
            return None

    def attempt(self, ip: str) -> float | None:
        return self._hit(self._attempts, ip, LOOKUP_LIMIT)

    def fetch(self, ip: str) -> float | None:
        return self._hit(self._fetches, ip, FETCH_LIMIT)


class _Sessions:
    """Parked portal sessions awaiting the customer's captcha answer."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, tuple[iesco_portal.LookupStart, float]] = {}

    def _sweep(self, now: float) -> None:
        stale = [sid for sid, (_, at) in self._items.items() if now - at > SESSION_TTL_S]
        for sid in stale:
            start, _ = self._items.pop(sid)
            start.session.close()
        if len(self._items) > SESSION_MAX:
            for sid, _ in sorted(self._items.items(), key=lambda kv: kv[1][1])[: len(self._items) - SESSION_MAX]:
                start, _ = self._items.pop(sid)
                start.session.close()

    def put(self, start: iesco_portal.LookupStart) -> str:
        with self._lock:
            self._sweep(time.monotonic())
            sid = uuid.uuid4().hex
            self._items[sid] = (start, time.monotonic())
            return sid

    def get(self, sid: str) -> iesco_portal.LookupStart | None:
        with self._lock:
            self._sweep(time.monotonic())
            item = self._items.get(sid)
            return item[0] if item else None

    def pop(self, sid: str) -> iesco_portal.LookupStart | None:
        with self._lock:
            item = self._items.pop(sid, None)
            return item[0] if item else None


_ratelimit = _RateLimit()
_sessions = _Sessions()


class LookupBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reference_number: str = Field(min_length=1, max_length=40)
    ru_code: Literal["U", "R"] = "U"
    session_id: str | None = Field(default=None, max_length=64)
    captcha_answer: str | None = Field(default=None, max_length=12)


def _refusal(status_code: int, code: str, message: str, headers: dict | None = None) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"detail": message, "code": code}, headers=headers)


def get_portal_transport() -> httpx.BaseTransport | None:
    """The real network. Tests replace it with a mock."""
    return None


def _captcha_payload(sid: str, image: bytes, retry: bool = False) -> dict:
    return {
        "code": "captcha_retry" if retry else "captcha_required",
        "session_id": sid,
        "captcha_image": "data:image/jpeg;base64," + base64.b64encode(image).decode("ascii"),
    }


@router.post("/bill/lookup")
def lookup_bill(body: LookupBody, request: Request):
    """Ref number (+ captcha answer on the second call) → the customer's bill."""
    if not iesco_portal.lookup_enabled():
        return _refusal(503, "lookup_disabled", LOOKUP_DISABLED_MESSAGE)

    ip = request.client.host if request.client else "unknown"
    try:
        reference = iesco_portal.normalize_reference(body.reference_number)
    except ValueError:
        return _refusal(422, "invalid_reference", INVALID_REFERENCE_MESSAGE)

    if (retry := _ratelimit.attempt(ip)) is not None:
        return _refusal(429, "lookup_limit", "Too many tries. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    # IESCO renumbered consumers: a number read from an old bill maps to the
    # current one. Sessions and the portal lookup use the resolved number.
    resolved = iesco_refresolve.resolve_reference(reference)

    start = _find_session(body, resolved)
    if isinstance(start, JSONResponse):
        return start

    try:
        # Phase 1: no parked session yet — open the portal session and show the captcha.
        if start is None:
            start = iesco_portal.start_lookup(resolved, body.ru_code, transport=get_portal_transport())
            if start.captcha_path is not None:
                try:
                    image = iesco_portal.captcha_image(start)
                except iesco_portal.LookupError as exc:
                    start.session.close()
                    return _refusal(exc.status_code, exc.code, exc.message)
                sid = _sessions.put(start)
                payload = _captcha_payload(sid, image)
                if resolved != reference:
                    payload["resolved_reference"] = resolved
                return payload

        answer = body.captcha_answer
        if start.captcha_path is not None:
            if not answer or not CAPTCHA_ANSWER.fullmatch(answer.strip()):
                start.session.close()
                return _refusal(422, "captcha_invalid", "Enter the 4–8 letter code shown in the picture.")

        page = iesco_portal.finish_lookup(start, answer)
        text, charge_layout = iesco_sanitize.sanitize_bill(page, reference=resolved)
    except iesco_portal.CaptchaFailed:
        # Fresh session + fresh image so the customer can try the new code.
        try:
            start = iesco_portal.start_lookup(resolved, body.ru_code, transport=get_portal_transport())
            image = iesco_portal.captcha_image(start)
            sid = _sessions.put(start)
            payload = _captcha_payload(sid, image, retry=True)
            if resolved != reference:
                payload["resolved_reference"] = resolved
            return payload
        except iesco_portal.LookupError as exc:
            return _refusal(exc.status_code, exc.code, exc.message)
    except iesco_portal.LookupError as exc:
        return _refusal(exc.status_code, exc.code, exc.message)
    finally:
        page = None  # the raw page is not kept beyond this point

    if (retry := _ratelimit.fetch(ip)) is not None:
        return _refusal(429, "fetch_limit", "Too many bill fetches. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    try:
        result = extract_bill_text(text)
    except BillExtractionError as exc:
        return _refusal(502, "extraction_failed", str(exc))
    except Exception:
        logger.exception("Bill extraction failed unexpectedly")
        return _refusal(502, "extraction_failed", "The bill could not be read. Please try again.")

    data = result.get("data") or {}
    bill = {
        "month": data.get("bill_month"),
        "amount_due_pkr": data.get("payable_by_due_date_pkr"),
        "due_date": data.get("due_date"),
        "units_kwh": data.get("billed_units_kwh"),
        "payable_after_due_pkr": data.get("payable_after_due_date_pkr"),
        "reading_date": data.get("reading_date"),
        "issue_date": data.get("issue_date"),
    }
    return {"bill": bill, "data": data, "charge_layout": charge_layout, "model": result.get("model"),
            "reference_number": resolved, "resolved_reference": resolved if resolved != reference else None}


def _find_session(body: LookupBody, reference: str):
    """The parked session for a captcha answer — or a refusal."""
    if body.session_id is None:
        return None
    start = _sessions.pop(body.session_id)
    if start is None or start.reference != reference:
        if start is not None:
            start.session.close()
        return _refusal(410, "session_expired", "This try has expired. Please start again.")
    return start


MAX_AUDIO_BYTES = 8 * 1024 * 1024


@router.post("/voice/transcribe")
def transcribe_voice(request: Request, audio: UploadFile = File(...), hint: str = Form(default="")):
    """One short clip → text. Device speech-recognition is weak on Urdu and
    spelled letters, so the app records and we transcribe server-side.
    The clip is piped to OpenAI and discarded — nothing is stored or logged."""
    ip = request.client.host if request.client else "unknown"
    if (retry := _ratelimit.attempt(ip)) is not None:
        return _refusal(429, "lookup_limit", "Too many tries. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    blob = audio.file.read(MAX_AUDIO_BYTES + 1)
    if not blob:
        return _refusal(422, "audio_empty", "No audio received.")
    if len(blob) > MAX_AUDIO_BYTES:
        return _refusal(422, "audio_large", "The recording is too long — keep it under a minute.")

    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        return _refusal(503, "transcribe_disabled", "Voice is not available right now.")

    try:
        client = OpenAI(api_key=api_key)
        result = client.audio.transcriptions.create(
            model=os.getenv("OPENAI_TRANSCRIBE_MODEL", "gpt-4o-mini-transcribe"),
            file=(audio.filename or "clip.webm", blob,
                  audio.content_type or "application/octet-stream"),
            prompt=(hint or "")[:400] or None,
        )
        return {"text": (result.text or "").strip()}
    except Exception as exc:  # noqa: BLE001 - API errors carry request details; return a generic refusal
        logger.warning("transcribe failed: %s", type(exc).__name__)
        return _refusal(502, "transcribe_failed", "Voice could not be understood. Please try typing.")
