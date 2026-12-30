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
import json
import logging
import os
import re
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Literal

import httpx
from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import JSONResponse, Response
from openai import OpenAI
from pydantic import BaseModel, ConfigDict, Field

from . import iesco_portal, iesco_refresolve, iesco_sanitize
from .bill_extractor import BillExtractionError, REPAIRABLE_FIELDS, check_bill_file, extract_bill_file, extract_bill_text, reconcile_bill_reads, repair_bill_fields, suspect_bill_fields, verify_bill_file
from .tariffs.context import tariff_context

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["bill"])

LOOKUP_DISABLED_MESSAGE = "Online bill lookup is not available right now."
INVALID_REFERENCE_MESSAGE = "Enter the 14-digit reference number printed on your bill."
LOOKUP_LIMIT = 30            # attempts per client IP per window
LOOKUP_WINDOW_S = 24 * 3600  # one day
FETCH_LIMIT = 15             # successful fetches per IP per window — extraction costs money
SCAN_LIMIT = 120             # live-scan frames + room photos per IP per window
SCAN_WINDOW_S = 3600         # one hour — a scan burns ~30 frames per room
VOICE_LIMIT = 200            # transcribe/parse/tts/ask calls per IP per day
SESSION_TTL_S = 300
SESSION_MAX = 200
CAPTCHA_ANSWER = re.compile(r"^[A-Za-z0-9]{4,8}$")


class _RateLimit:
    """A tiny in-memory window counter; enough for a single-instance stateless service."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._attempts: dict[str, list[float]] = {}
        self._fetches: dict[str, list[float]] = {}
        self._scans: dict[str, list[float]] = {}
        self._voices: dict[str, list[float]] = {}

    def _hit(self, table: dict[str, list[float]], key: str, limit: int,
             window: float = LOOKUP_WINDOW_S) -> float | None:
        now = time.monotonic()
        with self._lock:
            hits = [t for t in table.get(key, []) if now - t < window]
            if len(hits) >= limit:
                return window - (now - hits[0])
            hits.append(now)
            table[key] = hits
            return None

    def attempt(self, ip: str) -> float | None:
        return self._hit(self._attempts, ip, LOOKUP_LIMIT)

    def fetch(self, ip: str) -> float | None:
        return self._hit(self._fetches, ip, FETCH_LIMIT)

    def scan(self, ip: str) -> float | None:
        return self._hit(self._scans, ip, SCAN_LIMIT, SCAN_WINDOW_S)

    def voice(self, ip: str) -> float | None:
        return self._hit(self._voices, ip, VOICE_LIMIT)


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
    disco: str = "iesco"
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
        iesco_portal.search_path(body.disco)  # validates the company whitelist
    except ValueError:
        return _refusal(422, "invalid_reference", INVALID_REFERENCE_MESSAGE)

    if (retry := _ratelimit.attempt(ip)) is not None:
        return _refusal(429, "lookup_limit", "Too many tries. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    # IESCO renumbered consumers: a number read from an old bill maps to the
    # current one. Sessions and the portal lookup use the resolved number.
    resolved = iesco_refresolve.resolve_reference(reference) if body.disco == "iesco" else reference

    start = _find_session(body, resolved)
    if isinstance(start, JSONResponse):
        return start

    try:
        # Phase 1: no parked session yet — open the portal session and show the captcha.
        if start is None:
            start = iesco_portal.start_lookup(resolved, body.ru_code, body.disco, transport=get_portal_transport())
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
        text, charge_layout, page_name = iesco_sanitize.sanitize_bill(page, reference=resolved,
                                                                     company=body.disco.upper())
    except iesco_portal.CaptchaFailed:
        # Fresh session + fresh image so the customer can try the new code.
        try:
            start = iesco_portal.start_lookup(resolved, body.ru_code, body.disco, transport=get_portal_transport())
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
    # Extraction is nondeterministic — a missed card field gets one focused
    # re-read of the same sanitized text before being reported absent.
    missing = [f for f in REPAIRABLE_FIELDS if data.get(f) is None]
    if missing:
        try:
            data.update(repair_bill_fields(text, missing))
        except Exception:
            logger.exception("Field repair pass failed")
    # The name parsed from the page is the printed truth — it wins over the
    # model's transcription, which can drop it or misread it.
    if page_name:
        data["customer_name"] = page_name
    _attach_tariff_context(data)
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
            "disco": body.disco,
            "reference_number": resolved, "resolved_reference": resolved if resolved != reference else None}


MAX_PHOTO_BYTES = 12 * 1024 * 1024
PHOTO_SUFFIXES = {".pdf", ".jpg", ".jpeg", ".png"}


def _attach_tariff_context(data: dict) -> None:
    """Peak hours, TOU rates and the billing kind for this bill — worked out
    from the bill's own printed values. Never breaks the fetch on bad data."""
    try:
        data["tariff_context"] = tariff_context(data)
    except Exception:
        logger.exception("tariff context failed — bill returned without it")


def _bill_payload(result: dict, data: dict, charge_layout: dict | None, reference: str | None) -> dict:
    _attach_tariff_context(data)
    return {
        "bill": {
            "month": data.get("bill_month"),
            "amount_due_pkr": data.get("payable_by_due_date_pkr"),
            "due_date": data.get("due_date"),
            "units_kwh": data.get("billed_units_kwh"),
            "payable_after_due_pkr": data.get("payable_after_due_date_pkr"),
            "reading_date": data.get("reading_date"),
            "issue_date": data.get("issue_date"),
        },
        "data": data,
        "charge_layout": charge_layout,
        "model": result.get("model"),
        "reference_number": reference,
    }


@router.post("/bill/photo")
async def photo_bill(request: Request, file: UploadFile = File(...)):
    """A photo/scan/PDF of a paper bill — the fallback when the online lookup
    cannot help (different company, old bill, portal down). Same extraction as
    the online path, so the bill card reads the same way."""
    ip = request.client.host if request.client else "unknown"
    if (retry := _ratelimit.fetch(ip)) is not None:
        return _refusal(429, "fetch_limit", "Too many bill fetches. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in PHOTO_SUFFIXES:
        return _refusal(422, "photo_type", "Send the bill as a JPG, PNG or PDF file.")
    raw = await file.read()
    if not raw:
        return _refusal(422, "photo_empty", "The file is empty.")
    if len(raw) > MAX_PHOTO_BYTES:
        return _refusal(413, "photo_too_big", "The file is too large. Try a smaller photo.")

    path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp.write(raw)
            path = Path(tmp.name)
        result = extract_bill_file(path)
        if all((result.get("data") or {}).get(f) is None for f in REPAIRABLE_FIELDS):
            # Nothing readable at all — one retry of the same file before giving up.
            result = extract_bill_file(path)
        # A fast second read of the key fields — where two independent reads
        # disagree, neither is shown; the field is nulled and reported instead
        # of trusting a coin-flip. Photo extraction is nondeterministic enough
        # that disagreement is the only honest signal we have.
        data = result.get("data") or {}
        try:
            notes = reconcile_bill_reads(data, check_bill_file(path))
            if notes:
                data["unreadable_fields"] = [*(data.get("unreadable_fields") or []), *notes]
        except Exception:
            logger.exception("Photo bill agreement check failed")
        # Vision misreads the checks can catch (history columns drifted, a number
        # in the wrong box) get one focused re-read of the same file.
        suspects = suspect_bill_fields(data)
        if suspects:
            try:
                data.update(verify_bill_file(path, suspects, data))
            except Exception:
                logger.exception("Photo bill field verify failed")
    except BillExtractionError as exc:
        return _refusal(502, "extraction_failed", str(exc))
    except Exception:
        logger.exception("Photo bill extraction failed unexpectedly")
        return _refusal(502, "extraction_failed", "The bill could not be read. Please try again.")
    finally:
        if path is not None:
            try:
                path.unlink()
            except OSError:
                pass

    return _bill_payload(result, result.get("data") or {}, None,
                         (result.get("data") or {}).get("reference_number"))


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
def transcribe_voice(request: Request, audio: UploadFile = File(...),
                     hint: str = Form(default=""), lang: str = Form(default="")):
    """One short clip → text. Device speech-recognition is weak on Urdu and
    spelled letters, so the app records and we transcribe server-side.
    The clip is piped to OpenAI and discarded — nothing is stored or logged."""
    ip = request.client.host if request.client else "unknown"
    if (retry := _ratelimit.voice(ip)) is not None:
        return _refusal(429, "voice_limit", "Too many tries. Please try again later.",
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
            language=(lang or "")[:2] or None,
        )
        return {"text": (result.text or "").strip()}
    except Exception as exc:  # noqa: BLE001 - API errors carry request details; return a generic refusal
        logger.warning("transcribe failed: %s", type(exc).__name__)
        return _refusal(502, "transcribe_failed", "Voice could not be understood. Please try typing.")


# ---------------------------------------------------------------- voice → appliance parse
#
# "Do ceiling fans aur ek fridge, dedh ton ka AC" → structured items. This is
# the LLM's one job; confirmation and arithmetic stay deterministic on-device.

APPLIANCE_ITEM_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "name": {
            "type": "string",
            "description": (
                "Short canonical English name, e.g. 'ceiling fan', 'fridge', 'AC 1.5 ton', "
                "'LED bulb', 'water motor', 'iron', 'washing machine', 'TV', 'air cooler'. "
                "Keep size words that change the appliance ('dedh ton' → 1.5 ton AC)."
            ),
        },
        "quantity": {"type": "number", "description": "How many of this appliance the user has."},
        "watts": {
            "type": ["number", "null"],
            "description": "Power in watts ONLY when the user stated it ('80 watt ka fan' → 80). Otherwise null.",
        },
        "hours_per_day": {
            "type": ["number", "null"],
            "description": "Daily running hours ONLY when the user stated them ('das ghante chalta hai' → 10). Otherwise null.",
        },
    },
    "required": ["name", "quantity", "watts", "hours_per_day"],
}

APPLIANCE_PARSE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "heard": {
            "type": "string",
            "description": "Short English restatement of what was understood, e.g. '2 ceiling fan, 1 fridge'.",
        },
        "intent": {
            "type": "string",
            "enum": ["add_appliances", "other"],
            "description": "'add_appliances' when the user lists home appliances to save; 'other' for anything else.",
        },
        "items": {"type": "array", "items": APPLIANCE_ITEM_SCHEMA},
    },
    "required": ["heard", "intent", "items"],
}

APPLIANCE_INSTRUCTIONS = """You hear a transcript of an ordinary Pakistani electricity customer telling the app which electric appliances they have at home, in Urdu, roman Urdu, Pashto or English.

Extract each appliance they mention:
- name: short canonical English name. Keep size words that change the appliance: "dedh ton" / "sawa ton" → 'AC 1.5 ton', "do ton" → 'AC 2 ton'. Keep variant words too — "inverter AC" → 'inverter AC', "DC pankha" → 'DC fan', "inverter frij" → 'inverter fridge' (they draw very different watts). Roman-Urdu appliance words map the same way: "pankha" → 'ceiling fan', "frij" → 'fridge', "motor" → 'water motor'. Keep compound devices as themselves — 'gas compressor' → 'compressor', 'stabilizer' → 'voltage stabilizer' — never fold them into 'iron' or 'AC'.
- quantity: how many they have; Urdu, roman-Urdu and Pashto number words count too ("do" = 2, "teen" = 3, "paanch" = 5, "das" = 10; "yaw" = 1, "dwa" = 2, "dre" = 3, "tsalor" = 4, "pinza" = 5, "las" = 10, "shal" = 20). Default 1. "Dedh/sawa" before a size word is the SIZE (1.5 ton), never the count.
- watts and hours_per_day: only when the user actually stated them, else null.

intent is 'add_appliances' when the user lists appliances to add; 'other' when they said something else (a question, a correction, unrelated words).
NEVER invent appliances — if the transcript names no appliance clearly (silence, noise, greetings, unrelated words), return intent 'other' and an empty items list."""

APPLIANCE_PHOTO_INSTRUCTIONS = """You see a photo taken inside a Pakistani home. List every electric appliance actually visible in it.

- name: short canonical English name — 'ceiling fan', 'pedestal fan', 'fridge', 'freezer', 'AC 1.5 ton' (tonnage only if clearly marked on the unit), 'TV', 'washing machine', 'water motor', 'iron', 'microwave', 'oven', 'LED bulb', 'tube light', 'phone charger', 'laptop', 'computer', 'water dispenser', 'air cooler', 'heater', 'UPS/inverter', 'voltage stabilizer'.
- quantity: count each visible unit separately (two fans in frame → quantity 2). Default 1.
- watts and hours_per_day: always null — a photo cannot reveal either.
- heard: a short English restatement, e.g. '2 ceiling fan, 1 fridge, 1 TV'.

intent is 'add_appliances' when at least one appliance is visible; 'other' when the photo shows none.

Count ONLY appliances actually visible — never invent ones that might be in other rooms.
Do not skip the small things — bulbs, tube lights, chargers and switches are appliances too and are easily overlooked.

Be conservative — a low-quality frame invites guesses, and every guess lands on the user's bill:
- A wall socket, switch, plug or wire is NOT an appliance — a charger only counts when the charger brick itself is clearly visible.
- A plain box, cabinet or junction panel is NOT a UPS/inverter — only report one when the unit is clearly identifiable (floor unit with batteries/cabling or a labelled wall unit).
- A voltage stabilizer (a small box with a watt/VA rating plate, often sitting beside a fridge or AC) is 'voltage stabilizer', NOT a UPS/inverter.
- If you are not confident an object is a specific appliance, leave it out — the user can add missing items by voice. Fewer true items beats extra invented ones."""


def _clamp_appliance_items(data: dict) -> dict:
    """Clamp quantities to something sane — a misread must never create 900 fans."""
    for item in data["items"]:
        if isinstance(item, dict):
            for key, lo, hi in (("quantity", 0, 50), ("watts", 0, 10_000), ("hours_per_day", 0, 24)):
                value = item.get(key)
                if isinstance(value, (int, float)) and not isinstance(value, bool):
                    item[key] = min(max(value, lo), hi)
    return data


# -------------------------------------------- one appliance, close-up → specs
#
# A photo of a single appliance or its rating sticker → name/brand/model and
# the printed input watts. When the sticker shows only volts and amps the
# backend derives W = V × A. When nothing electrical is readable but a model
# code is, a web lookup tries the maker's spec page — with the source kept,
# because a guessed wattage must say where it came from.

APPLIANCE_SPEC_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "name": {"type": "string"},
        "brand": {"type": ["string", "null"]},
        "model": {"type": ["string", "null"]},
        "watts": {"type": ["integer", "null"]},
        "voltage_v": {"type": ["number", "null"]},
        "current_a": {"type": ["number", "null"]},
        "heard": {"type": "string"},
    },
    "required": ["name", "brand", "model", "watts", "voltage_v", "current_a", "heard"],
}

APPLIANCE_SPEC_INSTRUCTIONS = """You see a close-up photo of ONE electric appliance or its rating sticker/nameplate in a Pakistani home.

- name: short canonical English name — 'ceiling fan', 'pedestal fan', 'fridge', 'freezer', 'AC 1.5 ton' (tonnage only if printed), 'TV', 'washing machine', 'water motor', 'iron', 'microwave', 'oven', 'LED bulb', 'tube light', 'phone charger', 'laptop', 'water dispenser', 'air cooler', 'heater', 'UPS/inverter'.
- brand and model: exactly as printed, character for character. null when not readable.
- watts: the rated INPUT power in watts ONLY when printed on the label ('75W', '1.2kW' → 1200). Never guess it from size, capacity (BTU/tons are NOT input power), or memory. null when not printed.
- voltage_v and current_a: the printed electrical values, or null.
- heard: a short English restatement, e.g. '1 ceiling fan — Pak Fan, 75W'."""

SPEC_LOOKUP_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "watts": {"type": ["integer", "null"]},
        "source": {"type": ["string", "null"],
                   "description": "Domain of the spec page used, e.g. 'haier.com'."},
    },
    "required": ["watts", "source"],
}

_SPEC_LOOKUP_PROMPT = """Find the rated INPUT power in watts of this appliance: {desc}.
Use the manufacturer's or a reputable spec page. Cooling capacity (BTU, tons) is NOT input power — do not report it.
Reply JSON: {{"watts": <integer>, "source": "<domain used>"}} — or {{"watts": null, "source": null}} when no reliable figure is found."""


@router.post("/voice/appliance-spec")
async def appliance_spec(request: Request, file: UploadFile = File(...)):
    """Close-up of one appliance/sticker → name + brand + model + watts, with
    where the watts came from ('label', V×A 'calc', 'web', or nothing)."""
    ip = request.client.host if request.client else "unknown"
    if (retry := _ratelimit.scan(ip)) is not None:
        return _refusal(429, "scan_limit", "Too many scans. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    suffix = Path(file.filename or "").suffix.lower()
    mime = {".jpg": "image/jpeg", ".jpeg": "image/jpeg",
            ".png": "image/png", ".webp": "image/webp"}.get(suffix)
    if mime is None:
        return _refusal(422, "photo_type", "Send the photo as a JPG, PNG or WEBP file.")
    raw = await file.read()
    if not raw:
        return _refusal(422, "photo_empty", "The file is empty.")
    if len(raw) > MAX_PHOTO_BYTES:
        return _refusal(413, "photo_too_big", "The photo is too large. Try a smaller one.")

    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        return _refusal(503, "parse_disabled", "Photo scanning is not available right now.")

    data_url = f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"
    model_name = os.getenv("OPENAI_MODEL", "gpt-6-luna").strip() or "gpt-6-luna"
    client = OpenAI(api_key=api_key)
    try:
        response = client.responses.create(
            model=model_name,
            input=[{
                "role": "user",
                "content": [
                    {"type": "input_image", "image_url": data_url, "detail": "high"},
                    {"type": "input_text", "text": APPLIANCE_SPEC_INSTRUCTIONS},
                ],
            }],
            text={"format": {"type": "json_schema", "name": "appliance_spec",
                             "strict": True, "schema": APPLIANCE_SPEC_SCHEMA}},
            max_output_tokens=3_000,
        )
        data = json.loads(getattr(response, "output_text", "") or "")
    except Exception as exc:
        logger.warning("appliance spec scan failed: %s", type(exc).__name__)
        return _refusal(502, "parse_failed", "The photo could not be read. Please try again.")

    if not isinstance(data, dict) or not isinstance(data.get("name"), str):
        return _refusal(502, "parse_failed", "The photo could not be read. Please try again.")

    watts = data.get("watts") if isinstance(data.get("watts"), (int, float)) else None
    watt_source = "label" if watts is not None else "none"
    watt_ref = None

    # Label printed volts and amps but not watts → W = V × A.
    volts = data.get("voltage_v") if isinstance(data.get("voltage_v"), (int, float)) else None
    amps = data.get("current_a") if isinstance(data.get("current_a"), (int, float)) else None
    if watts is None and volts and amps:
        watts = int(round(volts * amps))
        watt_source = "calc"
        watt_ref = f"{volts:g}V × {amps:g}A"

    # Sticker unreadable but a model code was → look the spec up online,
    # keeping the source domain so the number shows its provenance.
    desc = " ".join(p for p in (data.get("brand"), data.get("model"), data.get("name")) if p)
    if watts is None and desc.strip():
        try:
            lookup = client.responses.create(
                model=model_name,
                input=[{
                    "role": "user",
                    "content": [{"type": "input_text", "text": _SPEC_LOOKUP_PROMPT.format(desc=desc)}],
                }],
                tools=[{"type": "web_search_preview"}],
                text={"format": {"type": "json_schema", "name": "spec_lookup",
                                 "strict": True, "schema": SPEC_LOOKUP_SCHEMA}},
                max_output_tokens=3_000,
            )
            got = json.loads(getattr(lookup, "output_text", "") or "")
            if isinstance(got.get("watts"), (int, float)) and got["watts"]:
                watts = int(got["watts"])
                watt_source = "web"
                watt_ref = got.get("source")
        except Exception:
            logger.warning("appliance spec web lookup failed", exc_info=True)

    if isinstance(watts, (int, float)):
        watts = min(max(int(watts), 0), 10_000)
    return {
        "heard": data.get("heard") or f"1 {data['name']}",
        "intent": "add_appliances",
        "items": [{
            "name": data["name"], "quantity": 1,
            "watts": watts, "hours_per_day": None,
            "watt_source": watt_source, "watt_ref": watt_ref,
            "brand": data.get("brand"), "model": data.get("model"),
        }],
    }


class VoiceParseBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    transcript: str = Field(min_length=1, max_length=600)


@router.post("/voice/parse")
def parse_voice(body: VoiceParseBody, request: Request):
    """One appliance-listing transcript → structured items for the on-device
    confirm step. Stateless — the transcript is used and discarded."""
    ip = request.client.host if request.client else "unknown"
    if (retry := _ratelimit.voice(ip)) is not None:
        return _refusal(429, "voice_limit", "Too many tries. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        return _refusal(503, "parse_disabled", "Voice parsing is not available right now.")

    try:
        client = OpenAI(api_key=api_key)
        response = client.responses.create(
            model=os.getenv("OPENAI_MODEL", "gpt-6-luna").strip() or "gpt-6-luna",
            input=[{
                "role": "user",
                "content": [
                    {"type": "input_text", "text": f'TRANSCRIPT: """{body.transcript}"""'},
                    {"type": "input_text", "text": APPLIANCE_INSTRUCTIONS},
                ],
            }],
            text={"format": {"type": "json_schema", "name": "appliance_parse",
                             "strict": True, "schema": APPLIANCE_PARSE_SCHEMA}},
            max_output_tokens=4_000,
        )
        text = getattr(response, "output_text", "") or ""
        data = json.loads(text)
    except Exception as exc:
        logger.warning("appliance parse failed: %s", type(exc).__name__)
        return _refusal(502, "parse_failed", "The appliances could not be understood. Please try again.")

    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        return _refusal(502, "parse_failed", "The appliances could not be understood. Please try again.")
    return _clamp_appliance_items(data)


@router.post("/voice/appliances-photo")
async def appliances_photo(request: Request, file: UploadFile = File(...),
                           detail: str = Form("high")):
    """A room photo → the same appliance list the voice flow produces — point
    the camera at a room instead of reciting what's in it. Watts and hours
    can't come from a picture, so the usual hours/review step still runs.
    `detail=low` is for live-scan frames — cheaper and faster per frame."""
    ip = request.client.host if request.client else "unknown"
    if (retry := _ratelimit.scan(ip)) is not None:
        return _refusal(429, "scan_limit", "Too many scans. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    suffix = Path(file.filename or "").suffix.lower()
    mime = {".jpg": "image/jpeg", ".jpeg": "image/jpeg",
            ".png": "image/png", ".webp": "image/webp"}.get(suffix)
    if mime is None:
        return _refusal(422, "photo_type", "Send the room photo as a JPG, PNG or WEBP file.")
    raw = await file.read()
    if not raw:
        return _refusal(422, "photo_empty", "The file is empty.")
    if len(raw) > MAX_PHOTO_BYTES:
        return _refusal(413, "photo_too_big", "The photo is too large. Try a smaller one.")

    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        return _refusal(503, "parse_disabled", "Photo scanning is not available right now.")

    data_url = f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"
    try:
        client = OpenAI(api_key=api_key)
        response = client.responses.create(
            model=os.getenv("OPENAI_MODEL", "gpt-6-luna").strip() or "gpt-6-luna",
            input=[{
                "role": "user",
                "content": [
                    {"type": "input_image", "image_url": data_url,
                     "detail": "low" if detail == "low" else "high"},
                    {"type": "input_text", "text": APPLIANCE_PHOTO_INSTRUCTIONS},
                ],
            }],
            text={"format": {"type": "json_schema", "name": "appliance_parse",
                             "strict": True, "schema": APPLIANCE_PARSE_SCHEMA}},
            max_output_tokens=4_000,
        )
        data = json.loads(getattr(response, "output_text", "") or "")
    except Exception as exc:
        logger.warning("appliance photo scan failed: %s", type(exc).__name__)
        return _refusal(502, "parse_failed", "The photo could not be read. Please try again.")

    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        return _refusal(502, "parse_failed", "The photo could not be read. Please try again.")
    return _clamp_appliance_items(data)


# ---------------------------------------------------------------- voice → speech (TTS)
#
# Desktop browsers ship no Urdu speech voice, so the web app's spoken prompts
# come from here — the same audio everywhere instead of silence on a laptop.

class TtsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=500)
    lang: Literal["ur", "en", "ps"] = "ur"
    voice: str | None = None


# gpt-4o-mini-tts voices — the client can pick one; anything else falls back
# to the configured default rather than erroring.
_TTS_VOICES = {"alloy", "ash", "ballad", "coral", "echo", "fable", "nova",
               "onyx", "sage", "shimmer", "verse", "marin", "cedar"}


# The Urdu voice reads Urdu script well but mangles English tokens — month
# codes and dates on bills are English, so they're reworded before speaking:
# "04 DEC 26" → "4 دسمبر 2026", "NOV 26" → "نومبر 2026".
_UR_MONTHS = {
    "JAN": "جنوری", "FEB": "فروری", "MAR": "مارچ", "APR": "اپریل",
    "MAY": "مئی", "JUN": "جون", "JUL": "جولائی", "AUG": "اگست",
    "SEP": "ستمبر", "OCT": "اکتوبر", "NOV": "نومبر", "DEC": "دسمبر",
}
_MONTH_TOKEN = r'(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)'


def _tts_text(text: str) -> str:
    text = re.sub(rf'\b(\d{{1,2}})\s*{_MONTH_TOKEN}\s*(\d{{2}})\b',
                  lambda m: f"{int(m.group(1))} {_UR_MONTHS[m.group(2).upper()]} 20{m.group(3)}",
                  text, flags=re.I)
    text = re.sub(rf'\b{_MONTH_TOKEN}\s*(\d{{2}})\b',
                  lambda m: f"{_UR_MONTHS[m.group(1).upper()]} 20{m.group(2)}",
                  text, flags=re.I)
    text = _MONTH_TOKEN_RE.sub(lambda m: _UR_MONTHS[m.group(1).upper()], text)
    # Digits in Urdu words — the voice mis-groups numerals ("472" read as
    # "سینتالیس بہتر"), so "472" goes to it as "چار سو بہتر".
    return _NUM_RE.sub(lambda m: _num_urdu(m.group(0)), text)


_MONTH_TOKEN_RE = re.compile(_MONTH_TOKEN, re.I)

# Urdu number words — 0–99 is irregular, so it's a table.
_UR_NUM = [
    "صفر", "ایک", "دو", "تین", "چار", "پانچ", "چھ", "سات", "آٹھ", "نو",
    "دس", "گیارہ", "بارہ", "تیرہ", "چودہ", "پندرہ", "سولہ", "سترہ", "اٹھارہ", "انیس",
    "بیس", "اکیس", "بائیس", "تئیس", "چوبیس", "پچیس", "چھببیس", "ستائیس", "اٹھائیس", "انتیس",
    "تیس", "اکتیس", "بتیس", "تینتیس", "چونتیس", "پینتیس", "چھتیس", "سینتیس", "اڑتیس", "انتالیس",
    "چالیس", "اکتالیس", "بیالیس", "تینتالیس", "چوالیس", "پینتالیس", "چھیالیس", "سینتالیس", "اڑتالیس", "انچاس",
    "پچاس", "اکیاون", "باون", "ترپن", "چون", "پچپن", "چھپن", "ستاون", "اٹھاون", "انسٹھ",
    "ساٹھ", "اکسٹھ", "باسٹھ", "ترسٹھ", "چونسٹھ", "پینسٹھ", "چھیاسٹھ", "سڑسٹھ", "اٹھسٹھ", "انہتتر",
    "ستر", "اکہتر", "بہتر", "تہتر", "چوہتر", "پچھتر", "چھہتر", "ستتر", "اٹھتر", "اناسی",
    "اسی", "اکیاسی", "بیاسی", "تراسی", "چوراسی", "پچاسی", "چھیاسی", "ستاسی", "اٹھاسی", "نواسی",
    "نوے", "اکانوے", "بانوے", "ترانوے", "چورانوے", "پچانوے", "چھانوے", "ستانوے", "اٹھانوے", "نانوے",
]
_NUM_RE = re.compile(r'\d[\d,]*(?:\.\d+)?')


def _ur_int(n: int) -> str:
    if n < 100:
        return _UR_NUM[n]
    if n < 1000:
        hi, lo = divmod(n, 100)
        return f"{_UR_NUM[hi]} سو" + (f" {_ur_int(lo)}" if lo else "")
    if n < 100_000:
        hi, lo = divmod(n, 1000)
        return f"{_ur_int(hi)} ہزار" + (f" {_ur_int(lo)}" if lo else "")
    if n < 10_000_000:
        hi, lo = divmod(n, 100_000)
        return f"{_ur_int(hi)} لاکھ" + (f" {_ur_int(lo)}" if lo else "")
    hi, lo = divmod(n, 10_000_000)
    return f"{_ur_int(hi)} کروڑ" + (f" {_ur_int(lo)}" if lo else "")


def _num_urdu(token: str) -> str:
    token = token.replace(",", "")
    if "." in token:
        whole, frac = token.split(".", 1)
        return f"{_ur_int(int(whole))} اشاریہ " + " ".join(_UR_NUM[int(c)] for c in frac if c.isdigit())
    return _ur_int(int(token))


# Same rewording for Pashto — months and digits go to the voice in پښتو.
_PS_MONTHS = {
    "JAN": "جنوري", "FEB": "فبروري", "MAR": "مارچ", "APR": "اپريل",
    "MAY": "مې", "JUN": "جون", "JUL": "جولاي", "AUG": "اګست",
    "SEP": "سپتمبر", "OCT": "اکتوبر", "NOV": "نومبر", "DEC": "دسمبر",
}

_PS_NUM = [
    "صفر", "یو", "دوه", "درې", "څلور", "پنځه", "شپږ", "اووه", "اته", "نه",
    "لس", "یولس", "دولس", "دیارلس", "څوارلس", "پنځه‌لسمه", "شپاړس", "اوه‌لسمه", "اتلسمه", "نولسمه",
]
# Tens above 20 in Pashto are a unit word + a tens word (یو ویشت = 21).
_PS_TENS = {2: "ویسټ", 3: "دېرش", 4: "څلوېښت", 5: "پنځوس", 6: "شپېته", 7: "اویا", 8: "اتیا", 9: "نوي"}


def _ps_int(n: int) -> str:
    if n < 20:
        return _PS_NUM[n]
    if n == 20:
        return "شل"
    if n < 100:
        tens, unit = divmod(n, 10)
        t = _PS_TENS[tens]
        return f"{_PS_NUM[unit]} {t}" if unit else t
    if n < 1000:
        hi, lo = divmod(n, 100)
        head = "سل" if hi == 1 else f"{_PS_NUM[hi]} سوه"
        return head + (f" {_ps_int(lo)}" if lo else "")
    if n < 100_000:
        hi, lo = divmod(n, 1000)
        return f"{_ps_int(hi)} زره" + (f" {_ps_int(lo)}" if lo else "")
    if n < 10_000_000:
        hi, lo = divmod(n, 100_000)
        return f"{_ps_int(hi)} لک" + (f" {_ps_int(lo)}" if lo else "")
    hi, lo = divmod(n, 10_000_000)
    return f"{_ps_int(hi)} کروړ" + (f" {_ps_int(lo)}" if lo else "")


def _tts_text_ps(text: str) -> str:
    text = re.sub(rf'\b(\d{{1,2}})\s*{_MONTH_TOKEN}\s*(\d{{2}})\b',
                  lambda m: f"{int(m.group(1))} {_PS_MONTHS[m.group(2).upper()]} 20{m.group(3)}",
                  text, flags=re.I)
    text = re.sub(rf'\b{_MONTH_TOKEN}\s*(\d{{2}})\b',
                  lambda m: f"{_PS_MONTHS[m.group(1).upper()]} 20{m.group(2)}",
                  text, flags=re.I)
    text = _MONTH_TOKEN_RE.sub(lambda m: _PS_MONTHS[m.group(1).upper()], text)
    def _num(token: str) -> str:
        token = token.replace(",", "")
        if "." in token:
            whole, frac = token.split(".", 1)
            return f"{_ps_int(int(whole))} اشاريه " + " ".join(_ps_int(int(c)) for c in frac if c.isdigit())
        return _ps_int(int(token))
    return _NUM_RE.sub(lambda m: _num(m.group(0)), text)


@router.post("/voice/tts")
def voice_tts(body: TtsBody, request: Request):
    ip = request.client.host if request.client else "unknown"
    if (retry := _ratelimit.voice(ip)) is not None:
        return _refusal(429, "voice_limit", "Too many tries. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        return _refusal(503, "tts_disabled", "Voice output is not available right now.")

    english = body.lang == "en"
    pashto = body.lang == "ps"
    voice = body.voice if body.voice in _TTS_VOICES else None
    # OpenAI TTS has no dedicated Pashto voice — it pronounces پښتو through
    # the multilingual model, so quality is best-effort rather than tuned.
    tts_input = body.text if english else (_tts_text_ps if pashto else _tts_text)(body.text)
    tts_instr = (
        os.getenv("OPENAI_TTS_INSTRUCTIONS_EN",
                  "Speak in natural, warm, clear English — a friendly helper "
                  "talking to an ordinary Pakistani electricity customer who may "
                  "be elderly. A little slower than normal conversation, numbers "
                  "and dates pronounced carefully and clearly.") if english else
        os.getenv("OPENAI_TTS_INSTRUCTIONS_PS",
                  "Speak in natural, warm, clear Pashto (پښتو) — a friendly helper "
                  "talking to an ordinary Pakistani electricity customer who may "
                  "be elderly. A little slower than normal conversation, numbers "
                  "and dates pronounced carefully and clearly.") if pashto else
        os.getenv("OPENAI_TTS_INSTRUCTIONS",
                  "Speak in natural, warm, clear Urdu (اردو) — a friendly helper "
                  "talking to an ordinary Pakistani electricity customer who may "
                  "be elderly. A little slower than normal conversation, numbers "
                  "and dates pronounced carefully and clearly."))
    try:
        client = OpenAI(api_key=api_key)
        speech = client.audio.speech.create(
            model=os.getenv("OPENAI_TTS_MODEL", "gpt-4o-mini-tts"),
            voice=voice or os.getenv(
                "OPENAI_TTS_VOICE_EN" if english else
                "OPENAI_TTS_VOICE_PS" if pashto else "OPENAI_TTS_VOICE",
                "nova"),
            input=tts_input,
            response_format="mp3",
            instructions=tts_instr,
        )
        return Response(content=speech.content, media_type="audio/mpeg",
                        headers={"Cache-Control": "no-store"})
    except Exception as exc:
        logger.warning("tts failed: %s", type(exc).__name__)
        return _refusal(502, "tts_failed", "Voice output could not be made. Please try again.")


# ---------------------------------------------------------------- voice → ask (M7)
#
# "Bill itna zyada kyun aaya?" answered ONLY from the customer's own extracted
# bill data and stored appliance estimates — the answer names the numbers it
# used and says "ye bill par nahi likha" when the data doesn't say.

ASK_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "answer": {"type": "string", "description": "Simple spoken Urdu, at most 3 sentences."},
        "knows": {"type": "boolean", "description": "True when DATA answered the question."},
    },
    "required": ["answer", "knows"],
}

ASK_INSTRUCTIONS = """You are Bijli Sathi, a helpful assistant answering an ordinary Pakistani electricity customer's question about THEIR OWN bill and appliances. DATA is the extracted bill JSON plus the appliance estimates stored on their phone — it is the ONLY source of truth.

Rules:
- Answer in the language DATA.lang says the app is in: "ur" → simple spoken Urdu written in Urdu script (اردو رسم الخط); "en" → simple spoken English; "ps" → simple spoken Pashto written in Pashto script (پښتو). At most 3 sentences. Numbers and dates may stay in digits.
- Answer the asked question directly. For yes/no questions start with "ہاں"/"نہیں" (ur), "هو"/"نه" (ps) — never dump the whole bill summary as an answer.
- DATA.today is today's date (yyyy-mm-dd) — use it for questions like "tareekh guzar gayi?" by comparing against DATA's due_date ("ہاں، آخری تاریخ 04 دسمبر گزر چکی" / "نہیں، ابھی 5 دن باقی ہیں").
- Use only numbers present in DATA and name the numbers you used ("aapka bill 4212 roopay hai jismein 74 units hain").
- If the answer is not in DATA, say so plainly — "ye bill par nahi likha" — and set knows=false. Never invent a number.
- No financial or legal advice beyond explaining the bill fields."""


class AskBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=300)
    context: dict = Field(default_factory=dict)


@router.post("/voice/ask")
def ask_bill(body: AskBody, request: Request):
    ip = request.client.host if request.client else "unknown"
    if (retry := _ratelimit.voice(ip)) is not None:
        return _refusal(429, "voice_limit", "Too many tries. Please try again later.",
                        headers={"Retry-After": str(int(retry))})

    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        return _refusal(503, "ask_disabled", "The assistant is not available right now.")

    try:
        context_text = json.dumps(body.context, ensure_ascii=False)[:4_000]
        client = OpenAI(api_key=api_key)
        response = client.responses.create(
            model=os.getenv("OPENAI_MODEL", "gpt-6-luna").strip() or "gpt-6-luna",
            input=[{
                "role": "user",
                "content": [
                    {"type": "input_text", "text": f'QUESTION: """{body.question}"""'},
                    {"type": "input_text", "text": f"DATA:\n{context_text}"},
                    {"type": "input_text", "text": ASK_INSTRUCTIONS},
                ],
            }],
            text={"format": {"type": "json_schema", "name": "bill_answer",
                             "strict": True, "schema": ASK_SCHEMA}},
            max_output_tokens=2_000,
        )
        data = json.loads(getattr(response, "output_text", "") or "")
        if not isinstance(data, dict) or not isinstance(data.get("answer"), str):
            raise ValueError("bad shape")
        return {"answer": data["answer"][:800], "knows": bool(data.get("knows"))}
    except Exception as exc:
        logger.warning("ask failed: %s", type(exc).__name__)
        return _refusal(502, "ask_failed", "The assistant could not answer. Please try again.")
