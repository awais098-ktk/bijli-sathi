/** Calls to the stateless Bijli Sathi backend. */

/** Empty in dev (Vite proxy); the deployed backend URL is baked in at build time. */
const API_BASE: string = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '')

export interface BillPayload {
  bill: {
    month: string | null
    amount_due_pkr: number | null
    due_date: string | null
    units_kwh: number | null
    payable_after_due_pkr: number | null
    reading_date: string | null
    issue_date: string | null
  }
  data: Record<string, unknown>
  charge_layout?: { rows?: { label?: unknown; amount_pkr?: unknown }[] } | null
  model?: string
  /** Matched tariff/engine context — slab rows, TOU windows, billing kind. */
  tariff_context?: Record<string, unknown> | null
  /** Canonical number actually used — IESCO renumbered consumers; old numbers resolve to new ones. */
  reference_number?: string
  /** Set only when the number the customer gave was an old-format one. */
  resolved_reference?: string | null
  /** Which distribution company served this bill (PITC portal slug). */
  disco?: string
}

/** The IESCO portal needs the customer to read a captcha — returned instead of the bill. */
export interface CaptchaPayload {
  code: 'captcha_required' | 'captcha_retry'
  session_id: string
  captcha_image: string
  resolved_reference?: string | null
}

export interface ApiError { code: string; detail: string }

export function isCaptcha(x: unknown): x is CaptchaPayload {
  return typeof x === 'object' && x !== null && 'session_id' in x && 'captcha_image' in x
}

export async function health(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(90_000) })
    return res.ok
  } catch {
    return false
  }
}

export async function lookupBill(
  referenceNumber: string,
  ruCode: 'U' | 'R',
  sessionId?: string,
  captchaAnswer?: string,
  disco = 'iesco',
): Promise<BillPayload | CaptchaPayload> {
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/bill/lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reference_number: referenceNumber, ru_code: ruCode, disco,
        session_id: sessionId ?? null, captcha_answer: captchaAnswer ?? null,
      }),
      signal: AbortSignal.timeout(60_000),
    })
  } catch {
    throw { code: 'offline', detail: '' } as ApiError
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw { code: body.code ?? 'generic', detail: body.detail ?? '' } as ApiError
  return body as BillPayload | CaptchaPayload
}

/** Recorded clip → text via the backend's transcription call.
 *  `null` on a network/server failure; '' when it heard nothing. */
export async function transcribeAudio(blob: Blob, hint: string, lang = ''): Promise<string | null> {
  const fd = new FormData()
  fd.append('audio', blob, 'clip.webm')
  if (hint) fd.append('hint', hint)
  if (lang) fd.append('lang', lang)
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/voice/transcribe`, {
      method: 'POST', body: fd, signal: AbortSignal.timeout(60_000),
    })
  } catch {
    return null
  }
  if (!res.ok) return null
  const body = await res.json().catch(() => ({}))
  return body.text ?? ''
}

/** A photo/scan/PDF of a paper bill → same bill payload as the online lookup. */
export async function uploadBillPhoto(file: File): Promise<BillPayload> {
  const fd = new FormData()
  fd.append('file', file, file.name || 'bill.jpg')
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/bill/photo`, {
      method: 'POST', body: fd, signal: AbortSignal.timeout(120_000),
    })
  } catch {
    throw { code: 'offline', detail: '' } as ApiError
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw { code: body.code ?? 'generic', detail: body.detail ?? '' } as ApiError
  return body as BillPayload
}

// ------------------------------------------------------- voice → appliances

export interface ParsedAppliance {
  name: string
  quantity: number
  watts: number | null
  hours_per_day: number | null
  /** Sticker-scan extras — where the watts came from and the source used. */
  watt_source?: 'label' | 'calc' | 'web' | 'none'
  watt_ref?: string | null
  brand?: string | null
  model?: string | null
}

export interface VoiceParse {
  heard: string
  intent: 'add_appliances' | 'other'
  items: ParsedAppliance[]
}

export async function parseVoice(transcript: string): Promise<VoiceParse> {
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/voice/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript }),
      signal: AbortSignal.timeout(60_000),
    })
  } catch {
    throw { code: 'offline', detail: '' } as ApiError
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw { code: body.code ?? 'generic', detail: body.detail ?? '' } as ApiError
  return body as VoiceParse
}

/** A room photo → the same appliance list the voice parse returns.
 *  `detail='low'` for live-scan frames — cheaper, faster per call. */
export async function appliancePhoto(file: File | Blob, detail: 'high' | 'low' = 'high'): Promise<VoiceParse> {
  const fd = new FormData()
  fd.append('file', file, 'room.jpg')
  fd.append('detail', detail)
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/voice/appliances-photo`, {
      method: 'POST', body: fd, signal: AbortSignal.timeout(90_000),
    })
  } catch {
    throw { code: 'offline', detail: '' } as ApiError
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw { code: body.code ?? 'generic', detail: body.detail ?? '' } as ApiError
  return body as VoiceParse
}

/** One appliance/sticker close-up → name, brand, model and its watts with
 *  where they came from (printed label, V×A, or a web lookup's source). */
export async function applianceSpec(file: File | Blob): Promise<VoiceParse> {
  const fd = new FormData()
  fd.append('file', file, 'appliance.jpg')
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/voice/appliance-spec`, {
      method: 'POST', body: fd, signal: AbortSignal.timeout(90_000),
    })
  } catch {
    throw { code: 'offline', detail: '' } as ApiError
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw { code: body.code ?? 'generic', detail: body.detail ?? '' } as ApiError
  return body as VoiceParse
}

/** Server-side TTS — a natural voice on every platform, in the UI's language. */
export async function ttsAudio(text: string, lang = 'ur', voice?: string): Promise<Blob | null> {
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/voice/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.slice(0, 500), lang, voice: voice ?? null }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    return null
  }
  return res.ok ? res.blob() : null
}

/** Voice Q&A (M7) — the assistant answers strictly from the given context. */
export async function askVoice(question: string, context: Record<string, unknown>): Promise<{ answer: string; knows: boolean }> {
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/voice/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, context }),
      signal: AbortSignal.timeout(60_000),
    })
  } catch {
    throw { code: 'offline', detail: '' } as ApiError
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw { code: body.code ?? 'generic', detail: body.detail ?? '' } as ApiError
  return body as { answer: string; knows: boolean }
}
