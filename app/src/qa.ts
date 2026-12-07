/** Instant answers to everyday bill questions — deterministic and offline,
 *  so there's no LLM round-trip (and no summary-dump) for the questions the
 *  bill itself can answer. Returns null for anything unrecognised; the caller
 *  then falls back to the server assistant. */
import { billDateOf } from './remind'
import { applianceKwh } from './tips'
import type { Appliance, SavedBill } from './storage'

const DAY = 86_400_000
const has = (q: string, ...w: string[]) => w.some((x) => q.includes(x))
const num = (v: number) => v.toLocaleString('en-PK')

export function localAnswer(question: string, saved: SavedBill, appliances: Appliance[]): string | null {
  const q = question.toLowerCase()
  const { bill } = saved
  const d = saved.data ?? {}
  const amount = bill.amount_due_pkr
  const after = bill.payable_after_due_pkr
  const units = bill.units_kwh
  const arrears = typeof d.arrears_pkr === 'number' ? (d.arrears_pkr as number) : null
  const due = billDateOf(bill.due_date)
  const daysLeft = due ? Math.round((due.getTime() - Date.now()) / DAY) : null
  const lateFee = amount != null && after != null && after > amount ? after - amount : null

  // "tareekh guzar gayi?" — overdue yes/no.
  if (has(q, 'گزر', 'guzar', 'guzri', 'passed')) {
    if (!bill.due_date) return null
    if (daysLeft == null) return `آخری تاریخ ${bill.due_date} ہے`
    return daysLeft < 0
      ? `ہاں، آخری تاریخ ${bill.due_date} ${-daysLeft} دن پہلے گزر چکی — اب ${num(after ?? amount ?? 0)} روپے دینے ہیں`
      : `نہیں، آخری تاریخ ${bill.due_date} ہے — ابھی ${daysLeft} دن باقی ہیں`
  }
  // after-due amount / penalty.
  if (has(q, 'بعد', 'جرمانہ', 'jurmana', 'penalty', 'surcharge', 'baad', 'after')) {
    return after != null
      ? `تاریخ کے بعد ${num(after)} روپے دینے ہوں گے${lateFee != null ? ` — جرمانہ ${num(lateFee)} روپے ہے` : ''}`
      : null
  }
  // units.
  if (has(q, 'یونٹ', 'unit')) {
    return units != null ? `اس ماہ ${num(units)} یونٹس آئے ہیں` : null
  }
  // arrears.
  if (has(q, 'بقایا', 'baqaya', 'arrear', 'پرانا', 'purana')) {
    return arrears != null && arrears > 0
      ? `پچھلوں کا بقایا ${num(arrears)} روپے ہے`
      : 'پچھلا کوئی بقایا نہیں ہے'
  }
  // due date.
  if (has(q, 'تاریخ', 'tareekh', 'tarekh', 'date', 'آخر', 'due')) {
    if (!bill.due_date) return null
    const status = daysLeft == null ? '' :
      daysLeft < 0 ? ` — ${-daysLeft} دن پہلے گزر گئی` :
      daysLeft === 0 ? ' — آج ہی آخری دن ہے' : ` — ${daysLeft} دن باقی ہیں`
    return `آخری تاریخ ${bill.due_date} ہے${status}`
  }
  // amount.
  if (has(q, 'کتنا', 'کتنے', 'kitna', 'kitne', 'amount', 'رقم', 'raqam', 'total', 'کل', 'paisa', 'پیسے')) {
    if (amount == null) return null
    const u = units != null ? ` — ${num(units)} یونٹس` : ''
    const dd = bill.due_date ? `، آخری تاریخ ${bill.due_date}` : ''
    return `آپ کا بل ${num(amount)} روپے ہے${u}${dd}`
  }
  // "bill itna zyada kyun?" — reasons, named from the bill.
  if (has(q, 'زیادہ', 'زيادہ', 'zyada', 'ziyada', 'کیوں', 'kyun', 'وجہ', 'waja')) {
    const parts = []
    if (units != null) parts.push(`اس ماہ ${num(units)} یونٹس آئے`)
    if (arrears != null && arrears > 0) parts.push(`پچھلا بقایا ${num(arrears)} روپے بھی شامل ہے`)
    const top = appliances.filter((a) => a.refNumber === saved.refNumber && a.watts != null)
      .sort((x, y) => applianceKwh(y) - applianceKwh(x))[0]
    if (top) parts.push(`آلات میں سب سے زیادہ بجلی ${top.name} کا ہے`)
    return parts.length ? `بل کی وجہ: ${parts.join('، ')}` : null
  }
  // "kiske naam hai?" / "number kya hai?"
  if (has(q, 'نام', 'name', 'کس کے')) {
    const n = d.customer_name
    return typeof n === 'string' && n ? `یہ میٹر ${n} کے نام پر ہے` : null
  }
  if (has(q, 'نمبر', 'number', 'ریفرنس', 'reference', 'میٹر', 'meter')) {
    return `آپ کا ریفرنس نمبر ${saved.refNumber} ہے`
  }
  return null
}
