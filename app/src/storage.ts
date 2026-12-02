/** On-device storage — the only place bill data is kept. No accounts. */
import type { BillPayload } from './api'

export interface SavedBill {
  refNumber: string
  fetchedAt: string
  bill: BillPayload['bill']
  data: BillPayload['data']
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
  const entry: SavedBill = { refNumber, fetchedAt: new Date().toISOString(), bill: payload.bill, data: payload.data }
  const rest = loadBills().filter((b) => !(b.refNumber === refNumber && b.bill.month === payload.bill.month))
  const next = [entry, ...rest].slice(0, 24)
  localStorage.setItem(KEY, JSON.stringify(next))
  return next
}
