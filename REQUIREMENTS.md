# Bijli Sathi — Requirements Document

**Product:** بجلی ساتھی (Bijli Sathi) — voice-first electricity companion for Pakistani customers
**Status:** Phase 1 live (web + Android APK) · Phase 2 planned
**Version:** 1.0 · **Date:** December 2026
**Audience:** evaluators, supervisors, team

---

## 1. Purpose & Problem Statement

An ordinary Pakistani electricity customer cannot read their own bill: slab
math, FPA, taxes, arrears and TOU windows are printed as raw numbers with no
explanation. Existing portals only *show* the bill; none answer "why is it so
high", "what should I do", or "is it even correct".

**Goal:** make a customer *understand and reduce* their next bill, in Urdu or
English, by voice, on a low-end Android phone — no account, no English
requirement, no computer.

### Non-goals (explicitly out of scope)

- Bill **payment** — the app is read/explain/advise only, never a wallet.
- Exact-watt metering — see §7 (Accuracy Boundaries) for why this is a
  design decision, not a gap.
- Load-shedding schedules — no reliable public data source exists.
- Solar sizing/planning — deferred (needs maintained market-price data).

---

## 2. Users & Assumptions

| User | Reality the design must survive |
|---|---|
| Domestic customer (slab billing, <5 kW) | Reads Urdu, not English; mid/low-end Android; patchy 4G |
| TOU customer (shop, large home ≥5 kW, 3-phase) | Peak/off-peak metered; time-shift advice actually applies |
| Elderly / low-literacy user | Voice in, voice out; large touch targets; zero typing path exists for everything |

**Key assumption:** the bill and the phone are available; internet is
intermittent — every viewed bill must work offline afterwards.

---

## 3. System Overview

```
[Phone: React/Vite + Capacitor APK]                    [Render: FastAPI]
  voice → Whisper STT ───────────────────────────────► /api/voice/stt
  ref number ────────────────────────────────────────► /api/bill/lookup
        (IESCO portal fetch → sanitize → GPT extract)
  bill photo ────────────────────────────────────────► /api/bill/photo
  appliance list (voice) ────────────────────────────► /api/voice/parse
  room/sticker photo ────────────────────────────────► /api/voice/appliances-photo
  question about bill ───────────────────────────────► /api/voice/ask
  spoken replies ◄─────────────────────────────────── /api/voice/tts
```

- **Backend is stateless** — no database, nothing about the customer stored.
- **All personal data lives on the phone** (`localStorage`): bills,
  appliances, budget, nicknames, language, voice choice.
- **All user-facing numbers are computed on-device** from the bill's own
  data — deterministic, never invented by a model.

### 3.1 Bill types covered

Pakistani bills vary by **tariff category** (NEPRA-set, per DISCO) and **billing
setup** (slab, TOU, net metering). The app reads its coverage from the bill's
own evidence — never guessed:

| Bill type | Detect | Verify against notified rates | Advice |
|---|---|---|---|
| Residential slab (A-1a, <5 kW) — the common home bill | ✅ tariff + slab row | ✅ full slab ladder incl. protected/unprotected/lifeline | ✅ usage, budget, slab-aware tips |
| Residential TOU (A-1-TOU, ≥5 kW) | ✅ peak/off-peak registers & rates on the bill | ⚠️ notified peak/off-peak rates shown; units never split (only the meter knows when a unit was drawn) | ✅ peak-shift tips priced at the bill's own peak−off-peak delta |
| Net-metered (solar) | ✅ import/export peak & off-peak rows detected | — | — (export credit explain deferred) |
| Commercial / industrial (A-2, B-1…B-4) | ✅ tariff family shown from reference catalogue | — | — |
| Other DISCOs (non-IESCO) | ⚠️ bill fetches via PITC where the reference resolves | — | — (reference data is IESCO-only today) |

**Scope honesty:** detection is evidence-based — a slab home is never shown
peak-shift advice (it would be false), and a TOU bill never gets slab math.
Adding a DISCO means adding its `reference/*.json` — no app-code change.

---

## 4. Functional Requirements — DELIVERED (Phase 1)

### FR-1 Bill lookup (reference number)

| ID | Requirement | Status |
|---|---|---|
| FR-1.1 | Customer speaks or types a 14-digit reference number; Urdu/English/roman digits all parse | ✅ |
| FR-1.2 | Voice confirmation step ("haan/theek hai" = yes) before fetching | ✅ |
| FR-1.3 | PITC portal captcha shown to the *customer*; answer accepted by voice (Urdu & English letter names) or typing — nothing is bypassed | ✅ |
| FR-1.4 | IESCO-renumbered references auto-resolve via the official mapping | ✅ |
| FR-1.5 | Multiple DISCOs supported via whitelist (IESCO default) | ✅ |
| FR-1.6 | Bill photo upload → OCR-style extraction when the number isn't handy | ✅ |

### FR-2 Bill understanding

| ID | Requirement | Status |
|---|---|---|
| FR-2.1 | Structured bill card: units, amount, due date, after-due amount, company, customer name when printed | ✅ |
| FR-2.2 | "Every line explained" — per-charge plain-language meanings | ✅ |
| FR-2.3 | **Slab ladder** — the bill's units broken into official NEPRA rate bands, the band the bill ends in highlighted, next-slab rate shown | ✅ |
| FR-2.4 | **Bill verification** — slab-computed energy charge vs printed charge, honest verdict with the caveat to confirm at the DISCO office before complaining | ✅ |
| FR-2.5 | Printed bill history table (previous months as printed on the bill) | ✅ |
| FR-2.6 | Month-over-month trend bars across saved bills | ✅ |
| FR-2.7 | **"Bill so far"** — today's meter reading → consumed units and a straight-line month-end projection (rupees at the bill's average rate) | ✅ |
| FR-2.8 | Late-payment/forecast strip; WhatsApp/native share of a summary | ✅ |
| FR-2.9 | Offline viewing of saved bills; per-meter nicknames; multi-meter support | ✅ |

### FR-3 Question answering

| ID | Requirement | Status |
|---|---|---|
| FR-3.1 | Deterministic local QA for bill facts (amount, units, due date, arrears, "baqaya nikaal ke kitna", overdue checks) — works offline, zero hallucination surface | ✅ |
| FR-3.2 | Free-form questions → assistant that answers **only** from the bill context + appliance estimates; "I don't know" is an allowed answer | ✅ |

### FR-4 Appliance registry

| ID | Requirement | Status |
|---|---|---|
| FR-4.1 | Voice listing ("do punkha ek fridge") → structured parse → review → p0er-item usage hours | ✅ |
| FR-4.2 | Live room scan — camera sweep detects appliances; **two-frame confirmation** required (single-frame hallucinations rejected); dark/covered frames skipped | ✅ |
| FR-4.3 | Multi-room scanning ("next room" seals counts; final high-detail pass reconciles) | ✅ |
| FR-4.4 | Sticker/nameplate photo → brand/model/watts (label, V×A calc, or web lookup) | ✅ |
| FR-4.5 | Usage entry supports hours/day, minutes/day and per-week — iron, geyser etc. | ✅ |
| FR-4.6 | Watts sources are labeled: user-stated, sticker, calculated, web, catalog-typical, unknown | ✅ |
| FR-4.7 | Catalog defaults prefill hours — one-tap confirm; user's own number always wins | ✅ |

### FR-5 Estimation (bounded — see §7)

| ID | Requirement | Status |
|---|---|---|
| FR-5.1 | Per-appliance monthly units estimate = watts × qty × hours × **duty cycle** (compressor-class appliances draw rated power only part of the time) | ✅ |
| FR-5.2 | Bill-vs-estimate summary with honestly-labelled unexplained units | ✅ |
| FR-5.3 | "What-if" calculator — any catalog appliance or custom watts × hours (day/week, h/min) → units + rupees at the bill's own average rate; one tap adds it to the list | ✅ |

### FR-6 Savings advice & budgeting

| ID | Requirement | Status |
|---|---|---|
| FR-6.1 | Per-appliance tips — each carries a quantified saving (units + Rs at the bill's average rate) or an honest "cannot estimate" | ✅ |
| FR-6.2 | **فائدہ card** — total possible monthly saving with named top contributors; arithmetic adds up on screen | ✅ |
| FR-6.3 | Monthly target — user sets a rupee target; if the estimate exceeds it, the app produces a concrete cut-plan ("run AC 2h/day less → ~Rs X") | ✅ |
| FR-6.4 | **TOU/peak advice** — only when the bill proves TOU metering: seasonal peak window + shiftable appliances priced at the notified peak/off-peak delta | ✅ |

### FR-7 Voice & accessibility

| ID | Requirement | Status |
|---|---|---|
| FR-7.1 | Full voice path: number → confirm → captcha → questions → appliances → hours | ✅ |
| FR-7.2 | Urdu TTS with 7 selectable voices + preview; silence/phantom input never creates data | ✅ |
| FR-7.3 | Urdu RTL + English LTR, user-toggleable; Noto Arabic fonts | ✅ |
| FR-7.4 | Due-date reminders (notification permission asked once) | ✅ |

---

## 5. Non-Functional Requirements

| Area | Requirement | State |
|---|---|---|
| Privacy | No accounts; customer data on-device only; backend stateless; transcripts used & discarded | ✅ |
| Cost | Per-IP rate limits per feature bucket (voice/scan/fetch/lookup) so free-tier APIs can't be drained | ✅ |
| Mobile-first | 360–430 px widths, ≥48 px targets, no horizontal scroll, navy-header card design | ✅ |
| Offline | Saved bills, appliances, tips, local QA work with no network | ✅ |
| Robustness | Vision/STT hallucination guards (two-frame rule, transcript sanity, "never invent" prompts); TTS race protection; graceful error strings in both languages | ✅ |
| Cost of ops | Backend on Render paid instance (always-on), OpenAI key per deployment | ✅ |

---

## 6. Architecture Decisions (the "why")

1. **Deterministic math on-device** — slab ladder, projections, savings and
   budgets are pure functions of the bill's own printed data. A language
   model is never allowed to emit a number the user might act on.
2. **LLMs only where language/vision is unavoidable** — speech parsing,
   room photos, free-form questions; always behind strict schemas with
   "I don't know / intent=other" as first-class outputs.
3. **Verified tariff engine** — NEPRA-notified slab rates and seasonal TOU
   windows ship as versioned reference data (`backend/app/tariffs/`); a
   bill is only priced when its tariff row actually matches.
4. **Privacy by architecture** — nothing to breach because nothing is kept.

---

## 7. Accuracy Boundaries (honest by design)

> This section exists because a fixed wattage estimate can *never* be
> perfectly right — inverter ACs modulate, DC fans draw ~30 W, weather and
> thermostat settings change real draw hourly. The requirement is therefore
> **correctness of the mechanism, and honesty about the estimate** — not
> fake precision.

| Rule | Consequence in product |
|---|---|
| The printed bill is the only source of truth | Estimates never overwrite or "correct" bill figures |
| Wattage is a labeled guess until proven | Every watts figure carries its source tag (معمول / آپ کی بتائی / اسٹیکر / ویب); "unknown" is a valid state |
| Estimates are for ranking, not auditing | Tips/هدف work on which appliances eat most — a 20% watt error doesn't change the advice |
| Unexplained units are shown, never hidden | Breakdown displays the gap between bill and estimate explicitly |
| Modern-equipment variants are first-class | Inverter/DC variants are asked on add and spoken-name detected — a 30 W DC fan never estimates at 75 W ✅ |

---

## 8. Phase 2 — Planned Requirements

### FR-8 Accuracy improvements (direct answer to evaluation feedback)

| ID | Requirement | Status |
|---|---|---|
| FR-8.1 | One distinguishing question on add — **"انورٹر یا عام؟"** (AC/fridge), **"ڈی سی یا عام؟"** (fan) — one tap or spoken, swaps catalog watts before the estimate | ✅ Delivered |
| FR-8.2 | Catalog modernization — inverter AC (≈1/1.5/2-ton), DC fan (≈30 W), inverter fridge as separate entries; spoken "inverter AC"/"DC پنکھا" parses straight to the variant | ✅ Delivered |
| FR-8.3 | Estimates displayed as **ranges** (~9–14 units/mo) — spread tracks the watts source (typical ±35%, web ±20%, sticker/user ±12%) | ✅ Delivered |
| FR-8.4 | Optional weather adjustment — local temperature scales cooling appliances' estimates (defensible heuristic, still labeled estimate) | Planned — research |
| FR-8.5 | Mid-month calibration — the meter's own per-day pace shown against the appliance estimate; a >30% gap flags the list needs fixing | ✅ Delivered |
| FR-8.6 | **Editable watts** on the appliance list — tap ✎, type the real rating, source flips to "آپ کی بتائی" and every estimate recalculates | ✅ Delivered |

### FR-9 Deeper savings intelligence

| ID | Requirement | Status |
|---|---|---|
| FR-9.1 | **Slab-aware savings** — savings priced at the marginal slab rate (saved units peel off the top band first), not the average — ~40% more honest figure on mid/high bills | ✅ Delivered |
| FR-9.2 | TOU planner — peak plan block lists every time-flexible appliance with its priced off-peak saving | ✅ Delivered |
| FR-9.3 | Monthly verdict — "what actually changed" line under the trend: units-driven vs rate-driven attribution | ✅ Delivered |
| FR-9.4 | Household multi-bill comparison — latest bill per meter side by side | ✅ Delivered |

### FR-10 Engagement & reach

| ID | Requirement | Status |
|---|---|---|
| FR-10.1 | Proactive reminders — due-date alerts + mid-cycle "meter reading bhejo" nudge (native notifications) | ✅ Delivered |
| FR-10.2 | Shareable household report — bill + appliance estimate + biggest eater in one card | ✅ Delivered |
| FR-10.3 | Seasonal context line in tips (summer/winter/mild by month) | ✅ Delivered |

### FR-11 Platform

| ID | Requirement | Status |
|---|---|---|
| FR-11.1 | Release-signed APK + Play-Store-ready build | Planned — medium |
| FR-11.2 | More DISCOs verified end-to-end (LESCO/MEPCO portals) | Planned — medium |
| FR-11.3 | Offline speech fallback quality check on low-end devices | Planned — low |

---

## 9. Data & Privacy Requirements

1. Bill JSON, appliance list, budget, nickname → `localStorage` only.
2. Backend keeps nothing: no bill log, no transcript log, no photo store.
3. Rate limits prevent abuse without identifying users.
4. No analytics/tracking in Phase 1.

---

## 10. Verification Status

| Surface | Verified how |
|---|---|
| Slab ladder & rates | Matched against `residential_context` output (NEPRA S.R.O. 279(I)/2026 rows) |
| TOU windows | Notified seasonal schedule reference data (`iesco_peak_hours.json`) |
| Voice flows | Manual golden-path testing on live build (ref → captcha → bill → appliances → tips) |
| Estimation | Duty-cycle math unit-checked; bill-vs-estimate gap surfaced to user |

**Known limits:** remaining catalog wattages are generation-typical where no
variant exists (the distinguishing question + editable watts bound the error);
photo-extracted fields may be marked unreadable/missing rather than
guessed; TOU advice appears only for genuinely TOU-billed meters.
