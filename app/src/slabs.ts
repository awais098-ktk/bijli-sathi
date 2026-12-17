/** Slab maths on the matched NEPRA rate table (tariff_context.residential_rates)
 *  — the ladder each bill's units climb, an honest "does the printed charge
 *  add up" check, a mid-month projection from a fresh meter reading, and the
 *  month-over-month trend across saved bills. Deterministic; nothing invented. */
import type { SavedBill } from './storage'

// ---------------------------------------------------------------- tariff ctx

interface SlabRow {
  status?: string
  slab?: string
  min_units?: number
  max_units?: number | null
  variable?: number | null
  fixed?: number | null
}

interface ResidentialCtx {
  status?: string
  tariff?: string | null
  notification?: string | null
  rows?: SlabRow[]
}

const tariffCtx = (saved: SavedBill): ResidentialCtx | null => {
  const tc = saved.tariff_context as { residential_rates?: ResidentialCtx } | undefined
  const rr = tc?.residential_rates
  return rr && rr.status === 'available' && Array.isArray(rr.rows) && rr.rows.length ? rr : null
}

/** lifeline / protected / unprotected from what the bill prints. Default:
 *  unprotected — the most common case; lifeline and protected are always
 *  marked on the bill so silence means standard. */
const consumerStatus = (saved: SavedBill): 'lifeline' | 'protected' | 'unprotected' => {
  const d = (saved.data ?? {}) as Record<string, unknown>
  const s = String(d.printed_consumer_status ?? '').toLowerCase()
  if (/life ?line/.test(s)) return 'lifeline'
  if (/protect/.test(s) && !/un-?protect/.test(s)) return 'protected'
  return 'unprotected'
}

const billedUnits = (saved: SavedBill): number | null => {
  const d = (saved.data ?? {}) as Record<string, unknown>
  const u = d.billed_units_kwh ?? saved.bill.units_kwh
  return typeof u === 'number' && Number.isFinite(u) && u > 0 ? u : null
}

// ---------------------------------------------------------------- slab ladder

export interface SlabFill {
  slab: string
  variable: number
  /** units of this bill falling inside this band */
  units: number
  /** units × rate for this band */
  pkr: number
  /** the band the bill ends in */
  top: boolean
}

export interface Ladder {
  fills: SlabFill[]
  /** computed energy charge — slabs only, before fixed charges/FPA/taxes */
  computed: number
  status: string
  tariff: string | null
  notification: string | null
  /** next band's rate once the top band is crossed, for the "one slab up" hint */
  nextRate: number | null
  nextSlab: string | null
}

const slabRows = (saved: SavedBill): SlabRow[] | null => {
  const rr = tariffCtx(saved)
  if (!rr?.rows) return null
  const status = consumerStatus(saved)
  const rows = rr.rows
    .filter((r) => r.status === status && typeof r.min_units === 'number' && typeof r.variable === 'number')
    .sort((a, b) => (a.min_units ?? 0) - (b.min_units ?? 0))
  return rows.length ? rows : null
}

/** Cumulative slab fill — Pakistani domestic billing charges each unit at
 *  its own band's rate (1-100 @ r1, 101-200 @ r2 …), not the whole bill at
 *  the top rate. */
export function slabLadder(saved: SavedBill): Ladder | null {
  const rr = tariffCtx(saved)
  const units = billedUnits(saved)
  const rows = slabRows(saved)
  if (!rr || !rows || !units) return null

  const fills: SlabFill[] = []
  let computed = 0
  let remaining = units
  for (const r of rows) {
    const min = r.min_units ?? 0
    const band = (r.max_units ?? Infinity) - min + 1
    const inBand = Math.min(Math.max(remaining, 0), band)
    if (inBand <= 0 && fills.length) break
    const pkr = inBand * (r.variable ?? 0)
    fills.push({ slab: r.slab ?? `${min}+`, variable: r.variable ?? 0, units: inBand, pkr, top: remaining <= band })
    computed += pkr
    remaining -= band
    if (remaining <= 0) break
  }
  if (!fills.length) return null
  const next = rows[fills.length] // fills map 1:1 onto rows, in order
  return {
    fills, computed, status: consumerStatus(saved),
    tariff: rr.tariff ?? null, notification: rr.notification ?? null,
    nextRate: typeof next?.variable === 'number' ? next.variable : null,
    nextSlab: next?.slab ?? null,
  }
}

// ---------------------------------------------------- marginal-rate savings

/** Energy charge for `units` kWh on this bill's own ladder. */
export function slabCost(saved: SavedBill, units: number): number | null {
  const rows = slabRows(saved)
  if (!rows || units < 0 || !Number.isFinite(units)) return null
  let cost = 0, remaining = units
  for (const r of rows) {
    const band = (r.max_units ?? Infinity) - (r.min_units ?? 0) + 1
    const inBand = Math.min(Math.max(remaining, 0), band)
    cost += inBand * (r.variable ?? 0)
    remaining -= band
    if (remaining <= 0) break
  }
  return cost
}

/** Rs escaped by cutting `cut` units — peeled off the TOP slab first, which
 *  is where saved units actually come from (the average rate understates the
 *  saving). Assumes next month lands roughly where this bill did. Null when
 *  the bill has no residential ladder to price against. */
export function marginalSaving(saved: SavedBill, cut: number): number | null {
  const units = billedUnits(saved)
  if (!units || cut <= 0) return null
  const before = slabCost(saved, units)
  const after = slabCost(saved, Math.max(0, units - cut))
  return before != null && after != null ? Math.round(before - after) : null
}

// ------------------------------------------------------------- verification

export interface Verdict {
  computed: number
  printed: number
  diff: number
  /** |diff| as a share of the printed charge */
  pct: number
  ok: boolean
}

/** Computed slab energy charge vs the printed "total electricity charges" —
 *  both are pre-FPA, pre-tax so they should agree within a few rupees of
 *  rounding (plus the fixed monthly charge the print may fold in). */
export function verifyEnergyCharge(saved: SavedBill): Verdict | null {
  const ladder = slabLadder(saved)
  const d = (saved.data ?? {}) as Record<string, unknown>
  const printed = typeof d.total_electricity_charges_pkr === 'number' ? d.total_electricity_charges_pkr : null
  if (!ladder || !printed || printed <= 0) return null
  const diff = printed - ladder.computed
  const pct = Math.abs(diff) / printed
  return { computed: ladder.computed, printed, diff, pct, ok: pct <= 0.08 }
}

// ------------------------------------------------------------- bill so far

/** Loose date parse — PITC prints "12-DEC-25", photos often "12/12/2025". */
const parseDay = (s: string): Date | null => {
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (iso) { const d = new Date(+iso[1], +iso[2] - 1, +iso[3]); return isNaN(+d) ? null : d }
  const dmy = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})$/)
  if (dmy) {
    const y = +dmy[3] < 100 ? 2000 + +dmy[3] : +dmy[3]
    const d = new Date(y, +dmy[2] - 1, +dmy[1])
    return isNaN(+d) ? null : d
  }
  const mon = s.match(/^(\d{1,2})[- ]([A-Za-z]{3})[a-z]*[- ](\d{2,4})$/)
  if (mon) {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    const m = months.indexOf(mon[2].slice(0, 3).toLowerCase())
    const y = +mon[3] < 100 ? 2000 + +mon[3] : +mon[3]
    const d = new Date(y, m, +mon[1])
    return m >= 0 && !isNaN(+d) ? d : null
  }
  return null
}

export interface SoFar {
  /** meter's last billed reading — where the counting restarted */
  lastReading: number
  days: number
  consumed: number
  perDay: number
  projectedUnits: number
  projectedPkr: number | null
}

/** "Ab tak ka bill" — today's meter reading vs the last billed reading,
 *  projected straight-line to a 30-day month. Honest range in the UI; the
 *  rupee figure uses this bill's average rate, not slab maths (the slab a
 *  mid-month reading lands in is genuinely unknown until month end). */
/** The meter's last billed reading — what counting restarted from. */
export function lastBilledReading(saved: SavedBill): number | null {
  const d = (saved.data ?? {}) as Record<string, unknown>
  const rows = Array.isArray(d.meter_reading_rows) ? d.meter_reading_rows as Record<string, unknown>[] : []
  const readings = rows
    .map((r) => (typeof r.present_reading === 'number' ? r.present_reading : null))
    .filter((v): v is number => v !== null)
  return readings.length ? Math.max(...readings) : null
}

/** Why a so-far estimate can't be made — each needs its own message,
 *  collapsing them showed "reading must be higher" for a stale bill. */
export type SoFarFail = 'low' | 'nodate' | 'stale'

export function billSoFar(saved: SavedBill, currentReading: number): SoFar | SoFarFail {
  const d = (saved.data ?? {}) as Record<string, unknown>
  const lastReading = lastBilledReading(saved)
  if (!lastReading || currentReading <= lastReading) return 'low'
  const day = parseDay(String(d.reading_date ?? saved.bill.reading_date ?? ''))
  if (!day) return 'nodate'
  const days = Math.max(1, Math.round((Date.now() - +day) / 86400000))
  if (days > 370) return 'stale' // older than a year — the average stops meaning much
  const consumed = Math.round((currentReading - lastReading) * 10) / 10
  const perDay = consumed / days
  const projectedUnits = Math.round(perDay * 30)
  const u = billedUnits(saved)
  const amt = saved.bill.amount_due_pkr
  const avgRate = u && amt ? amt / u : null
  return { lastReading, days, consumed, perDay, projectedUnits, projectedPkr: avgRate ? Math.round(projectedUnits * avgRate) : null }
}

// ------------------------------------------------------------------ compare

export interface TrendPoint {
  key: string
  month: string
  units: number | null
  amount: number | null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** "NOV 25" / "November 2025" → sortable yyyymm. Unknown months sink last. */
const monthKey = (m: string | null): number => {
  if (!m) return -1
  const s = m.toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
  const mi = MONTHS.findIndex((mm) => s.includes(mm))
  const y = s.match(/\b(20\d{2})\b/)?.[1] ?? s.match(/\b(\d{2})\b/)?.[1]
  if (mi < 0 || !y) return -1
  const year = y.length === 2 ? 2000 + +y : +y
  return year * 100 + mi + 1
}

/** Saved bills for this meter, oldest → newest. */
export function billTrend(bills: SavedBill[], refNumber: string): TrendPoint[] {
  return bills
    .filter((b) => b.refNumber === refNumber && (b.bill.units_kwh != null || b.bill.amount_due_pkr != null))
    .map((b) => ({ key: `${b.refNumber}|${b.bill.month}`, month: b.bill.month ?? '—', units: b.bill.units_kwh, amount: b.bill.amount_due_pkr }))
    .sort((a, b) => monthKey(a.month) - monthKey(b.month))
    .slice(-6)
}

/** % change vs the previous point — null when either side is missing. */
export function trendChange(cur: number | null, prev: number | null): number | null {
  if (cur == null || prev == null || prev <= 0) return null
  return (cur - prev) / prev
}

/** rupees/kWh of this bill — the honest average for unit→money estimates. */
export function avgRate(saved: SavedBill): number | null {
  const u = billedUnits(saved)
  const amt = saved.bill.amount_due_pkr
  return u && amt ? amt / u : null
}

export { consumerStatus, billedUnits }
