/** On-device storage — the only place bill data is kept. No accounts. */
import type { BillPayload } from './api'

export interface SavedBill {
  refNumber: string
  fetchedAt: string
  bill: BillPayload['bill']
  data: BillPayload['data']
  /** Online bills only — the printed charge list; absent on photo bills and
   *  older saves. Used by the "بل سمجھیے" explainer. */
  layout?: BillPayload['charge_layout']
  /** Which company served this bill (PITC slug); absent on older saves. */
  disco?: string
  /** Matched tariff/engine context — slab rows, TOU windows. Drives slab
   *  ladder, verification and peak tips; absent on older saves. */
  tariff_context?: BillPayload['tariff_context']
}

const KEY = 'bs_bills_v1'

export function loadBills(): SavedBill[] {
  try {
    const raw = localStorage.getItem(KEY)
    const list = raw ? JSON.parse(raw) : []
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export function saveBill(refNumber: string, payload: BillPayload): SavedBill[] {
  const entry: SavedBill = { refNumber, fetchedAt: new Date().toISOString(), bill: payload.bill, data: payload.data, layout: payload.charge_layout ?? undefined, disco: payload.disco, tariff_context: payload.tariff_context }
  const rest = loadBills().filter((b) => !(b.refNumber === refNumber && b.bill.month === payload.bill.month))
  const next = [entry, ...rest].slice(0, 24)
  localStorage.setItem(KEY, JSON.stringify(next))
  return next
}

export function deleteBill(refNumber: string, month: string | null): SavedBill[] {
  const next = loadBills().filter((b) => !(b.refNumber === refNumber && b.bill.month === month))
  localStorage.setItem(KEY, JSON.stringify(next))
  return next
}

// ------------------------------------------------------------ appliances (M4)

export interface Appliance {
  id: string
  /** The meter this appliance belongs to — two references are two different
   *  homes; one meter's fan must never count against another's bill. */
  refNumber: string
  /** Display name — Urdu when the catalog knows it, else what the model heard. */
  name: string
  /** Canonical English key (for matching/tips later). */
  en: string
  qty: number
  watts: number | null
  /** 'label'/'calc'/'web' come from the sticker scan — wattRef keeps the source. */
  wattSource: 'user' | 'typical' | 'unknown' | 'label' | 'calc' | 'web'
  wattRef?: string
  /** Sticker scan extras — make the web source a meaningful search link. */
  brand?: string
  model?: string
  hoursPerDay: number
  /** What the user actually said — "20 منٹ/ہفتہ". Displayed as-is; the math
   *  still runs on hoursPerDay (the daily equivalent). */
  usage?: string
  /** Compressor/thermostat appliance — estimate is approximate by nature. */
  cycling: boolean
  /** Duty-cycle fraction of "on" hours at rated draw (fridge ≈ 0.4). 1 = full
   *  draw whenever on. Falls back to the catalog when absent. */
  duty?: number
  addedAt: string
}

const AKEY = 'bs_appliances_v1'

export function loadAppliances(): Appliance[] {
  try {
    const raw = localStorage.getItem(AKEY)
    const list = raw ? JSON.parse(raw) : []
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export function saveAppliances(list: Appliance[]): Appliance[] {
  localStorage.setItem(AKEY, JSON.stringify(list.slice(0, 60)))
  return list.slice(0, 60)
}

export function applianceId(): string {
  return `a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

// -------------------------------------------- which bill "units" talks about

const BKEY = 'bs_active_bill_v1'

export const billKey = (b: SavedBill) => `${b.refNumber}|${b.bill.month}`

export function loadActiveBillKey(): string | null {
  try { return localStorage.getItem(BKEY) } catch { return null }
}

export function saveActiveBillKey(key: string): void {
  try { localStorage.setItem(BKEY, key) } catch { /* storage full — harmless */ }
}

// ------------------------------------------------ chosen electricity company

const DKEY = 'bs_disco_v1'

export function loadDisco(): string {
  try { return localStorage.getItem(DKEY) || 'iesco' } catch { return 'iesco' }
}

export function saveDisco(disco: string): void {
  try { localStorage.setItem(DKEY, disco) } catch { /* harmless */ }
}

// ------------------------------------------------ language + device identity

const LKEY = 'bs_lang_v1'

export function loadLang(): 'ur' | 'en' | 'ps' {
  try {
    const v = localStorage.getItem(LKEY)
    return v === 'en' || v === 'ps' ? v : 'ur'
  } catch { return 'ur' }
}

export function saveLang(lang: 'ur' | 'en' | 'ps'): void {
  try { localStorage.setItem(LKEY, lang) } catch { /* harmless */ }
}

const UIDKEY = 'bs_uid_v1'

/** A stable ID for this install — local only, generated once. */
export function ensureUid(): string {
  try {
    let uid = localStorage.getItem(UIDKEY)
    if (!uid) {
      uid = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
      localStorage.setItem(UIDKEY, uid)
    }
    return uid
  } catch {
    return 'u_local'
  }
}

const TKEY = 'bs_theme_v1'

export function loadTheme(): 'dark' | 'light' {
  try { return localStorage.getItem(TKEY) === 'dark' ? 'dark' : 'light' } catch { return 'light' }
}

export function saveTheme(theme: 'dark' | 'light'): void {
  try { localStorage.setItem(TKEY, theme) } catch { /* harmless */ }
}

// ------------------------------------------------ meter nicknames

const NKEY = 'bs_nicknames_v1'

export function loadNicknames(): Record<string, string> {
  try {
    const raw = localStorage.getItem(NKEY)
    const map = raw ? JSON.parse(raw) : {}
    return map && typeof map === 'object' ? map : {}
  } catch {
    return {}
  }
}

export function saveNickname(refNumber: string, name: string): Record<string, string> {
  const map = loadNicknames()
  if (name.trim()) map[refNumber] = name.trim()
  else delete map[refNumber]
  try { localStorage.setItem(NKEY, JSON.stringify(map)) } catch { /* harmless */ }
  return map
}

// ------------------------------------------------ monthly budget target

const BGKEY = 'bs_budget_v1'

function loadBudgets(): Record<string, number> {
  try {
    const raw = localStorage.getItem(BGKEY)
    const map = raw ? JSON.parse(raw) : {}
    return map && typeof map === 'object' ? map : {}
  } catch {
    return {}
  }
}

export function loadBudget(refNumber: string): number | null {
  const v = loadBudgets()[refNumber]
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

export function saveBudget(refNumber: string, pkr: number | null): void {
  const map = loadBudgets()
  if (pkr && pkr > 0) map[refNumber] = pkr
  else delete map[refNumber]
  try { localStorage.setItem(BGKEY, JSON.stringify(map)) } catch { /* harmless */ }
}

// ------------------------------------------------ chosen TTS voice

const VKEY = 'bs_voice_v1'

export function loadVoice(): string | null {
  try { return localStorage.getItem(VKEY) || null } catch { return null }
}

export function saveVoice(voice: string | null): void {
  try {
    if (voice) localStorage.setItem(VKEY, voice)
    else localStorage.removeItem(VKEY)
  } catch { /* harmless */ }
}
