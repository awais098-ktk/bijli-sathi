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
  const l = getLang()
  const en = l === 'en'
  const t = (ur: string, e: string, ps: string) => en ? e : l === 'ps' ? ps : ur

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
  if (has(q, 'گزر', 'guzar', 'guzri', 'passed', 'overdue', 'expire', 'تېر', 'اوهل')) {
    if (!bill.due_date) return null
    if (daysLeft == null) return t(`آخری تاریخ ${bill.due_date} ہے`, `The due date is ${bill.due_date}`, `وروستۍ نېټه ${bill.due_date} ده`)
    return daysLeft < 0
      ? t(`ہاں، آخری تاریخ ${bill.due_date} ${-daysLeft} دن پہلے گزر چکی — اب ${num(after ?? amount ?? 0)} روپے دینے ہیں`,
          `Yes, the due date ${bill.due_date} passed ${-daysLeft} days ago — pay ${num(after ?? amount ?? 0)} rupees now`,
          `هو، وروستۍ نېټه ${bill.due_date} ${-daysLeft} ورځې مخکې تېره شوه — اوس ${num(after ?? amount ?? 0)} روپۍ ورکړه`)
      : t(`نہیں، آخری تاریخ ${bill.due_date} ہے — ابھی ${daysLeft} دن باقی ہیں`,
          `No, the due date is ${bill.due_date} — ${daysLeft} days left`,
          `نه، وروستۍ نېټه ${bill.due_date} ده — لا ${daysLeft} ورځې پاتې دي`)
  }
  // after-due amount / penalty.
  if (has(q, 'بعد', 'جرمانہ', 'jurmana', 'penalty', 'surcharge', 'baad', 'after', 'fine', 'جريمه', 'وروسته')) {
    return after != null
      ? t(`تاریخ کے بعد ${num(after)} روپے دینے ہوں گے${lateFee != null ? ` — جرمانہ ${num(lateFee)} روپے ہے` : ''}`,
          `After the due date you pay ${num(after)} rupees${lateFee != null ? ` — the penalty is ${num(lateFee)} rupees` : ''}`,
          `له نېټې وروسته ${num(after)} روپۍ تاديه کوې${lateFee != null ? ` — جريمه ${num(lateFee)} روپۍ ده` : ''}`)
      : null
  }
  // units.
  if (has(q, 'یونٹ', 'unit', 'یونټ')) {
    return units != null
      ? t(`اس ماہ ${num(units)} یونٹس آئے ہیں`, `${num(units)} units this month`, `په دې مياشت کې ${num(units)} یونټونه راغلي`)
      : null
  }
  // "baqaya nikaal ke is maah ka bill kitna?" — payable minus arrears.
  if (has(q, 'بقایا', 'baqaya', 'arrear', 'پرانا', 'purana', 'پچھل', 'pichl', 'باقي')
    && has(q, 'نکال', 'nikaal', 'nikal', 'کاٹ', 'kaat', 'kat', 'minus', 'baghair', 'bagair', 'بغیر', 'bina', 'بنا', 'without', 'maaf', 'معاف', 'chhod', 'چھوڑ', 'hatāo', 'hatao', 'ہٹا', 'پرته', 'بې')) {
    if (amount == null) return null
    if (arrears == null || arrears <= 0) return t('کوئی بقایا نہیں — پورا بل اسی ماہ کا ہے', 'There are no arrears — the whole bill is this month’s', 'هېڅ باقي نشته — ټول بیل د همدې مياشتې دی')
    const cur = amount - arrears
    return t(`بقایا ${num(arrears)} روپے نکالیں تو اس ماہ کا بل ${num(cur)} روپے بنتا ہے`,
      `Minus the ${num(arrears)} rupees of arrears, this month’s bill comes to ${num(cur)} rupees`,
      `که باقي ${num(arrears)} روپۍ وييستل شي نو د دې مياشتې بیل ${num(cur)} روپۍ کېږي`)
  }
  // arrears.
  if (has(q, 'بقایا', 'baqaya', 'arrear', 'پرانا', 'purana', 'outstanding', 'باقي', 'زومړې')) {
    return arrears != null && arrears > 0
      ? t(`پچھلوں کا بقایا ${num(arrears)} روپے ہے`, `Arrears of ${num(arrears)} rupees from past months`, `د تېرو مياشتو باقي ${num(arrears)} روپۍ ده`)
      : t('پچھلا کوئی بقایا نہیں ہے', 'No arrears from past months', 'د تېرو مياشتو هېڅ باقي نشته')
  }
  // due date.
  if (has(q, 'تاریخ', 'tareekh', 'tarekh', 'date', 'آخر', 'due', 'نېټه', 'وروستۍ')) {
    if (!bill.due_date) return null
    const status = daysLeft == null ? '' :
      daysLeft < 0 ? t(` — ${-daysLeft} دن پہلے گزر گئی`, ` — passed ${-daysLeft} days ago`, ` — ${-daysLeft} ورځې مخکې تېره شوه`) :
      daysLeft === 0 ? t(' — آج ہی آخری دن ہے', ' — today is the last day', ' — نن ورځ وروستۍ ده') : t(` — ${daysLeft} دن باقی ہیں`, ` — ${daysLeft} days left`, ` — ${daysLeft} ورځې پاتې دي`)
    return t(`آخری تاریخ ${bill.due_date} ہے${status}`, `The due date is ${bill.due_date}${status}`, `وروستۍ نېټه ${bill.due_date} ده${status}`)
  }
  // amount.
  if (has(q, 'کتنا', 'کتنے', 'kitna', 'kitne', 'amount', 'رقم', 'raqam', 'total', 'کل', 'paisa', 'پیسے', 'how much', 'bill', 'څومره', 'پيسې', 'بیل')) {
    if (amount == null) return null
    const u = units != null ? t(` — ${num(units)} یونٹس`, ` — ${num(units)} units`, ` — ${num(units)} یونټونه`) : ''
    const dd = bill.due_date ? t(`، آخری تاریخ ${bill.due_date}`, `, due ${bill.due_date}`, `، وروستۍ نېټه ${bill.due_date}`) : ''
    return t(`آپ کا بل ${num(amount)} روپے ہے${u}${dd}`, `Your bill is ${num(amount)} rupees${u}${dd}`, `ستاسو بیل ${num(amount)} روپۍ دی${u}${dd}`)
  }
  // "bill itna zyada kyun?" / "why so high?" — reasons, named from the bill.
  if (has(q, 'زیادہ', 'زيادہ', 'zyada', 'ziyada', 'کیوں', 'kyun', 'وجہ', 'waja', 'why', 'high', 'ډېر', 'ولې', 'څه لپاره')) {
    const parts = []
    if (units != null) parts.push(t(`${num(units)} یونٹس آئے`, `${num(units)} units came`, `${num(units)} یونټونه راغلي`))
    if (arrears != null && arrears > 0) parts.push(t(`پچھلا بقایا ${num(arrears)} روپے بھی شامل ہے`, `arrears of ${num(arrears)} rupees are included`, `د تېرو مياشتو باقي ${num(arrears)} روپۍ هم شامله ده`))
    const top = appliances.filter((a) => a.refNumber === saved.refNumber && a.watts != null)
      .sort((x, y) => applianceKwh(y) - applianceKwh(x))[0]
    if (top) parts.push(t(`آلات میں سب سے زیادہ بجلی ${top.name} کا ہے`, `of your appliances, ${top.name} uses the most power`, `په وسايلو کې تر ټولو ډېره برق ${top.name} لري`))
    return parts.length
      ? t(`بل کی وجہ: ${parts.join('، ')}`, `Because: ${parts.join(', ')}`, `د بیل وجه: ${parts.join('، ')}`)
      : null
  }
  // "kiske naam hai?" / "whose name?" / "number kya hai?"
  if (has(q, 'نام', 'name', 'کس کے', 'whose', 'نوم', 'څوک')) {
    const n = d.customer_name
    return typeof n === 'string' && n
      ? t(`یہ میٹر ${n} کے نام پر ہے`, `This meter is registered to ${n}`, `دا ميټر د ${n} په نوم دی`)
      : null
  }
  if (has(q, 'نمبر', 'number', 'ریفرنس', 'reference', 'میٹر', 'meter', 'شمېره', 'حواله')) {
    return t(`آپ کا ریفرنس نمبر ${saved.refNumber} ہے`, `Your reference number is ${saved.refNumber}`, `ستاسو حواله شمېره ${saved.refNumber} ده`)
  }
  return null
}
