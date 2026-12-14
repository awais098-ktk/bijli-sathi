/** Instant answers to everyday bill questions — deterministic and offline,
 *  so there's no LLM round-trip (and no summary-dump) for the questions the
 *  bill itself can answer. Returns null for anything unrecognised; the caller
 *  then falls back to the server assistant. Answers follow the app language. */
import { billDateOf } from './remind'
import { applianceKwh } from './tips'
import { getLang } from './strings'
import type { Appliance, SavedBill } from './storage'

const DAY = 86_400_000
const has = (q: string, ...w: string[]) => w.some((x) => q.includes(x))
const num = (v: number) => v.toLocaleString('en-PK')

export function localAnswer(question: string, saved: SavedBill, appliances: Appliance[]): string | null {
  const q = question.toLowerCase()
  const en = getLang() === 'en'
  const t = (ur: string, e: string) => en ? e : ur

  const { bill } = saved
  const d = saved.data ?? {}
  const amount = bill.amount_due_pkr
  const after = bill.payable_after_due_pkr
  const units = bill.units_kwh
  const arrears = typeof d.arrears_pkr === 'number' ? (d.arrears_pkr as number) : null
  const due = billDateOf(bill.due_date)
  const daysLeft = due ? Math.round((due.getTime() - Date.now()) / DAY) : null
  const lateFee = amount != null && after != null && after > amount ? after - amount : null

  // "tareekh guzar gayi?" / "did the date pass?" — overdue yes/no.
  if (has(q, 'گزر', 'guzar', 'guzri', 'passed', 'overdue', 'expire')) {
    if (!bill.due_date) return null
    if (daysLeft == null) return t(`آخری تاریخ ${bill.due_date} ہے`, `The due date is ${bill.due_date}`)
    return daysLeft < 0
      ? t(`ہاں، آخری تاریخ ${bill.due_date} ${-daysLeft} دن پہلے گزر چکی — اب ${num(after ?? amount ?? 0)} روپے دینے ہیں`,
          `Yes, the due date ${bill.due_date} passed ${-daysLeft} days ago — pay ${num(after ?? amount ?? 0)} rupees now`)
      : t(`نہیں، آخری تاریخ ${bill.due_date} ہے — ابھی ${daysLeft} دن باقی ہیں`,
          `No, the due date is ${bill.due_date} — ${daysLeft} days left`)
  }
  // after-due amount / penalty.
  if (has(q, 'بعد', 'جرمانہ', 'jurmana', 'penalty', 'surcharge', 'baad', 'after', 'fine')) {
    return after != null
      ? t(`تاریخ کے بعد ${num(after)} روپے دینے ہوں گے${lateFee != null ? ` — جرمانہ ${num(lateFee)} روپے ہے` : ''}`,
          `After the due date you pay ${num(after)} rupees${lateFee != null ? ` — the penalty is ${num(lateFee)} rupees` : ''}`)
      : null
  }
  // units.
  if (has(q, 'یونٹ', 'unit')) {
    return units != null
      ? t(`اس ماہ ${num(units)} یونٹس آئے ہیں`, `${num(units)} units this month`)
      : null
  }
  // "baqaya nikaal ke is maah ka bill kitna?" — payable minus arrears.
  if (has(q, 'بقایا', 'baqaya', 'arrear', 'پرانا', 'purana', 'پچھل', 'pichl')
    && has(q, 'نکال', 'nikaal', 'nikal', 'کاٹ', 'kaat', 'kat', 'minus', 'baghair', 'bagair', 'بغیر', 'bina', 'بنا', 'without', 'maaf', 'معاف', 'chhod', 'چھوڑ', 'hatāo', 'hatao', 'ہٹا')) {
    if (amount == null) return null
    if (arrears == null || arrears <= 0) return t('کوئی بقایا نہیں — پورا بل اسی ماہ کا ہے', 'There are no arrears — the whole bill is this month’s')
    const cur = amount - arrears
    return t(`بقایا ${num(arrears)} روپے نکالیں تو اس ماہ کا بل ${num(cur)} روپے بنتا ہے`,
      `Minus the ${num(arrears)} rupees of arrears, this month’s bill comes to ${num(cur)} rupees`)
  }
  // arrears.
  if (has(q, 'بقایا', 'baqaya', 'arrear', 'پرانا', 'purana', 'outstanding')) {
    return arrears != null && arrears > 0
      ? t(`پچھلوں کا بقایا ${num(arrears)} روپے ہے`, `Arrears of ${num(arrears)} rupees from past months`)
      : t('پچھلا کوئی بقایا نہیں ہے', 'No arrears from past months')
  }
  // due date.
  if (has(q, 'تاریخ', 'tareekh', 'tarekh', 'date', 'آخر', 'due')) {
    if (!bill.due_date) return null
    const status = daysLeft == null ? '' :
      daysLeft < 0 ? t(` — ${-daysLeft} دن پہلے گزر گئی`, ` — passed ${-daysLeft} days ago`) :
      daysLeft === 0 ? t(' — آج ہی آخری دن ہے', ' — today is the last day') : t(` — ${daysLeft} دن باقی ہیں`, ` — ${daysLeft} days left`)
    return t(`آخری تاریخ ${bill.due_date} ہے${status}`, `The due date is ${bill.due_date}${status}`)
  }
  // amount.
  if (has(q, 'کتنا', 'کتنے', 'kitna', 'kitne', 'amount', 'رقم', 'raqam', 'total', 'کل', 'paisa', 'پیسے', 'how much', 'bill')) {
    if (amount == null) return null
    const u = units != null ? t(` — ${num(units)} یونٹس`, ` — ${num(units)} units`) : ''
    const dd = bill.due_date ? t(`، آخری تاریخ ${bill.due_date}`, `, due ${bill.due_date}`) : ''
    return t(`آپ کا بل ${num(amount)} روپے ہے${u}${dd}`, `Your bill is ${num(amount)} rupees${u}${dd}`)
  }
  // "bill itna zyada kyun?" / "why so high?" — reasons, named from the bill.
  if (has(q, 'زیادہ', 'زيادہ', 'zyada', 'ziyada', 'کیوں', 'kyun', 'وجہ', 'waja', 'why', 'high')) {
    const parts = []
    if (units != null) parts.push(t(`${num(units)} یونٹس آئے`, `${num(units)} units came`))
    if (arrears != null && arrears > 0) parts.push(t(`پچھلا بقایا ${num(arrears)} روپے بھی شامل ہے`, `arrears of ${num(arrears)} rupees are included`))
    const top = appliances.filter((a) => a.refNumber === saved.refNumber && a.watts != null)
      .sort((x, y) => applianceKwh(y) - applianceKwh(x))[0]
    if (top) parts.push(t(`آلات میں سب سے زیادہ بجلی ${top.name} کا ہے`, `of your appliances, ${top.name} uses the most power`))
    return parts.length
      ? t(`بل کی وجہ: ${parts.join('، ')}`, `Because: ${parts.join(', ')}`)
      : null
  }
  // "kiske naam hai?" / "whose name?" / "number kya hai?"
  if (has(q, 'نام', 'name', 'کس کے', 'whose')) {
    const n = d.customer_name
    return typeof n === 'string' && n
      ? t(`یہ میٹر ${n} کے نام پر ہے`, `This meter is registered to ${n}`)
      : null
  }
  if (has(q, 'نمبر', 'number', 'ریفرنس', 'reference', 'میٹر', 'meter')) {
    return t(`آپ کا ریفرنس نمبر ${saved.refNumber} ہے`, `Your reference number is ${saved.refNumber}`)
  }
  return null
}
