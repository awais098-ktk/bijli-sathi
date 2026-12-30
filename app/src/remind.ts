/**
 * Due-date reminders (M8) — local notifications on the phone, nothing leaves
 * the device. Scheduled when a bill lands and when the app opens; a denied
 * permission or an unparseable date just skips scheduling — never an error.
 */
import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import { getLang } from './strings'
import type { SavedBill } from './storage'

const isNative = Capacitor.isNativePlatform()

const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
}

/** "04 DEC 26" / "04-DEC-2026" → Date at 09:00, or null when unparseable. */
export function billDateOf(text: string | null | undefined): Date | null {
  if (!text) return null
  const m = text.trim().match(/^(\d{1,2})[ /-]([A-Za-z]{3,})[ /-](\d{2,4})$/)
  if (!m) return null
  const month = MONTHS[m[2].slice(0, 3).toUpperCase()]
  if (month === undefined) return null
  const year = m[3].length === 2 ? 2000 + +m[3] : +m[3]
  const d = new Date(year, month, +m[1], 9, 0, 0)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Stable small int id per bill + slot (0 = day before, 1 = due day). */
function notifId(b: SavedBill, slot: number): number {
  const s = `${b.refNumber}|${b.bill.month}|${slot}`
  let h = 0
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) & 0x7fffffff
  return h
}

export async function scheduleDueReminders(bill: SavedBill): Promise<void> {
  if (!isNative) return
  const due = billDateOf(bill.bill.due_date)
  const amount = bill.bill.amount_due_pkr
  if (!due || amount == null) return

  try {
    const perm = await LocalNotifications.checkPermissions()
    if (perm.display !== 'granted') {
      const req = await LocalNotifications.requestPermissions()
      if (req.display !== 'granted') return
    }
    const now = Date.now()
    const dayBefore = new Date(due.getTime() - 86400_000)
    const l = getLang()
    const en = l === 'en'
    const title = en ? 'Bijli Sathi' : l === 'ps' ? 'بجلي ساتي' : 'بجلی ساتھی'
    const amt = amount.toLocaleString('en-PK')
    const notes = []
    // Mid-cycle nudge (FR-10.1) — ~15 days after the meter was read, prompt a
    // fresh reading so "اب تک کا بل" stays honest before month end.
    const readAt = billDateOf(String((bill.data as Record<string, unknown> | null)?.reading_date ?? bill.bill.reading_date ?? ''))
      ?? billDateOf(String((bill.data as Record<string, unknown> | null)?.issue_date ?? bill.bill.issue_date ?? ''))
    const midCycle = readAt ? new Date(readAt.getTime() + 15 * 86400_000) : null
    if (midCycle && midCycle.getTime() > now && midCycle.getTime() < due.getTime() - 86400_000) {
      notes.push({
        id: notifId(bill, 2), title,
        body: en ? 'Mid-month check — send a meter reading to see your bill so far'
          : l === 'ps' ? 'د مياشتې منځ ده — د ميټر ريډنګ ورکړه او تر اوسه بیل وګوره'
          : 'مہینے کا وسط ہے — میٹر ریڈنگ درج کر کے اب تک کا بل دیکھیے',
        schedule: { at: midCycle },
      })
    }
    if (dayBefore.getTime() > now) {
      notes.push({
        id: notifId(bill, 0), title,
        body: en ? `Your bill is due tomorrow — ${amt} rupees`
          : l === 'ps' ? `سبا ستاسو د بیل وروستۍ نېټه ده — ${amt} روپۍ`
          : `کل آپ کے بل کی آخری تاریخ ہے — ${amt} روپے`,
        schedule: { at: dayBefore },
      })
    }
    if (due.getTime() > now) {
      notes.push({
        id: notifId(bill, 1), title,
        body: en ? `Bill due today — pay ${amt} rupees`
          : l === 'ps' ? `نن د بیل وروستۍ نېټه ده — ${amt} روپۍ وادا کړه`
          : `آج بل کی آخری تاریخ ہے — ${amt} روپے ادا کریں`,
        schedule: { at: due },
      })
    }
    if (notes.length) await LocalNotifications.schedule({ notifications: notes })
  } catch { /* no permission / platform — reminders are best-effort */ }
}
