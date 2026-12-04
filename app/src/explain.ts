/** "بل سمجھیے" — every printed thing on the bill with its plain-Urdu meaning.
 *  Deterministic: values come straight from the extraction, meanings from a
 *  fixed glossary. A row whose meaning is unknown still shows — without one;
 *  nothing is invented. */
import type { SavedBill } from './storage'

export interface ExplainRow {
  label: string
  value: string
  meaning?: string
}

const num = (v: unknown): string | null =>
  typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-PK') : null
const txt = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null

/** Pakistani DISCO tariff codes (A-1, A-2, B, D…) → what the connection is. */
const TARIFF_MEANING: [RegExp, string][] = [
  [/^a-?1/i, 'گھریلو (رہائشی) کنیکشن'],
  [/^a-?2/i, 'تجارتی کنیکشن — دکان، دفتر وغیرہ'],
  [/^a-?3/i, 'عمومی خدمات — سرکاری دفاتر، تعلیمی ادارے'],
  [/^b/i, 'صنعتی کنیکشن — فیکٹری، ورکشاپ'],
  [/^c/i, 'بلک سپلائی — ایک جگہ سے کئی کنیکشن'],
  [/^d/i, 'زرعی کنیکشن — ٹیوب ویل وغیرہ'],
  [/^e/i, 'عارضی کنیکشن — تعمیر، میلہ وغیرہ'],
  [/^f/i, 'موسمی صنعتی کنیکشن'],
  [/^g/i, 'عوامی لائٹنگ — سڑک کی لائٹیں'],
  [/^h/i, 'ملازمین کی رہائشی کالونی'],
  [/^i/i, 'ریلوی ٹریکشن'],
  [/^k/i, 'خصوصی معاہدہ'],
]

/** "A-1(a)" → "گھریلو (رہائشی) کنیکشن"; unknown code → null. */
function tariffMeaning(value: string | null): string | undefined {
  if (!value) return undefined
  const hit = TARIFF_MEANING.find(([re]) => re.test(value.trim()))
  return hit ? `${value} = ${hit[1]} — ریٹ اسی قسم سے بدلتا ہے` : undefined
}

/** Common IESCO bill charge labels → what they actually are. */
const CHARGE_MEANING: [RegExp, string][] = [
  [/fuel price adj|\bfpa\b/i, 'ایندھن مہنگا یا سستا ہونے پر لگنے والا سرچارج — ہر ماہ بدلتا ہے'],
  [/general sales tax|\bgst\b|sales tax/i, 'حکومتی سیلز ٹیکس — چارجز پر فیصد'],
  [/income tax/i, 'انکم ٹیکس — غیر فائلر پر زیادہ'],
  [/tv fee|ptv|television/i, 'ٹی وی فیس — ہر بل میں مقررہ سرکاری فیس'],
  [/meter rent/i, 'میٹر کا ماہانہ کرایہ'],
  [/late payment|\blps\b|surcharge.*late/i, 'دیر سے ادائیگی کا جرمانہ'],
  [/electricity duty/i, 'صوبائی حکومت کی بجلی ڈیوٹی'],
  [/fc surcharge|financing cost/i, 'بجلی کمپنی کے قرضوں کا سرچارج — فی یونٹ'],
  [/quarterly|qtr.*adjust|tariff adjust/i, 'تین ماہی ٹیرف ایڈجسٹمنٹ — حکومت مقرر کرتی ہے'],
  [/subsidy|subsidies/i, 'حکومت کی طرف سے رعایت — رقم میں کمی'],
  [/electricity charges|energy charges|cost of electricity/i, 'بجلی کی اصل قیمت — یونٹس کا حساب'],
  [/arrear/i, 'پچھلے مہینوں کا بقایا'],
  [/gst.*arrear|arrear.*gst/i, 'بقایا رقم پر ٹیکس'],
]

export function explainBill(saved: SavedBill): ExplainRow[] {
  const d = (saved.data ?? {}) as Record<string, unknown>
  const rows: ExplainRow[] = []
  const push = (label: string, value: string | null, meaning?: string) => {
    if (value) rows.push({ label, value, meaning })
  }

  push('نام', txt(d.customer_name), 'جس کے نام پر یہ میٹر ہے')
  push('والد/شوہر کا نام',
    [txt(d.guardian_relation), txt(d.guardian_name)].filter(Boolean).join(' ') || null)
  push('رجوع نمبر', txt(d.reference_number), 'میٹر کا شناختی نمبر — بل اسی سے نکلتا ہے')
  push('صارف نمبر', txt(d.consumer_id), 'بل کی دائیں جانب والا مختصر نمبر')
  push('پتہ', txt(d.service_address), 'جہاں میٹر لگا ہے')
  push('رابطہ نمبر', txt(d.contact_number))
  push('بل کا مہینہ', txt(d.bill_month) ?? txt(saved.bill.month))
  push('رقم', num(d.payable_by_due_date_pkr) ?? num(saved.bill.amount_due_pkr),
    'آخری تاریخ تک ادا کرنے کی رقم')
  push('آخری تاریخ', txt(d.due_date) ?? txt(saved.bill.due_date),
    'اس دن تک ادا کریں تو جرمانہ نہیں لگتا')
  push('تاریخ کے بعد کی رقم', num(d.payable_after_due_date_pkr) ?? num(saved.bill.payable_after_due_pkr),
    'دیر سے ادا کرنے پر جرمانہ سمیت رقم')
  push('یونٹس', num(d.billed_units_kwh) ?? num(saved.bill.units_kwh),
    'اس ماہ استعمال کی بجلی — ایک یونٹ = 1 kWh')
  push('ریڈنگ کی تاریخ', txt(d.reading_date) ?? txt(saved.bill.reading_date), 'جس دن میٹر پڑھا گیا')
  push('بل کی تاریخ', txt(d.issue_date) ?? txt(saved.bill.issue_date), 'جس دن بل بنا')

  const regs = Array.isArray(d.meter_reading_rows) ? d.meter_reading_rows : []
  regs.forEach((r, i) => {
    const rr = r as Record<string, unknown>
    const prev = num(rr.previous_reading), cur = num(rr.present_reading)
    if (prev && cur) push(
      `میٹر ریڈنگ${regs.length > 1 ? ` (${txt(rr.register_label) ?? i + 1})` : ''}`,
      `${prev} ← ${cur}`,
      'پچھلی ریڈنگ سے اب کی — فرق ہی اس ماہ کے یونٹس ہیں')
  })

  push('بقایا', num(d.deferred_amount_pkr) ?? num(d.arrears_pkr), 'پچھلے مہینوں کی باقی رقم')
  push('قسطیں باقی', num(d.outstanding_installments), 'رقم قسطوں میں بٹی ہے — اتنی قسطیں رہتی ہیں')

  const category = txt(d.consumer_category)
  push('کنیکشن کی قسم',
    [category, txt(d.tariff)].filter(Boolean).join(' · ') || null,
    tariffMeaning(category) ?? 'ریٹ اسی قسم سے بدلتا ہے')
  push('کنیکشن کی حالت', txt(d.connection_status) ?? txt(d.printed_consumer_status),
    'میٹر چالو ہے یا بند')
  push('منظور شدہ لوڈ', num(d.sanctioned_load_kw) ? `${num(d.sanctioned_load_kw)} kW` : null,
    'کنیکشن پر اجازت کی زیادہ سے زیادہ بجلی')
  push('منسلکہ لوڈ', num(d.connected_load_kw) ? `${num(d.connected_load_kw)} kW` : null,
    'آلات کی کل طاقت جو کمپنی کو بتائی گئی')
  push('زیادہ سے زیادہ طلب (MDI)', num(d.mdi) ? `${num(d.mdi)} kW` : null,
    'ماہ کی سب سے بڑی بجلی کی طلب — کمرشل کنیکشنوں پر')
  push('میٹر نمبر', txt(d.meter_number))
  push('میٹر کی تفصیل', txt(d.meter_description))
  push('ملٹی پلائیکشن فیکٹر', num(d.multiplication_factor),
    'ریڈنگ اس سے ضرب دے کر یونٹس بنتے ہیں — عام میٹروں پر 1')
  push('فیڈر', txt(d.feeder), 'جس لائن سے آپ کے علاقے کو بجلی آتی ہے')
  push('سب ڈویژن', txt(d.sub_division), 'آپ کے علاقے کا بجلی دفتر')
  push('ٹرانسفارمر', txt(d.transformer))
  push('سولر/جنریٹر', num(d.dg_capacity_kw) ? `${num(d.dg_capacity_kw)} kW` : null,
    'سولر یا جنریٹر کی گنجائش — اگر لگا ہو')
  push('بل نمبر', txt(d.bill_number))
  if (txt(d.units_basis) === 'net_metered') push('سولر میٹرنگ', 'نیٹ میٹرنگ',
    'سولر سے بھیجی گئی بجلی کاٹ کر باقی یونٹس لگتے ہیں')

  const hist = Array.isArray(d.bill_history) ? d.bill_history : []
  hist.slice(0, 6).forEach((h) => {
    const hh = h as Record<string, unknown>
    const units = num(hh.units), amt = num(hh.bill_pkr ?? hh.bill)
    const value = [units && `${units} یونٹ`, amt && `${amt} روپے`].filter(Boolean).join(' · ')
    push(txt(hh.month) ?? 'پچھلا مہینہ', value || null, 'پچھلے مہینوں کا ریکارڈ')
  })

  // Online bills also carry the printed charge list (paper-photo bills usually
  // do not — the extractor keeps it in the text only).
  const layout = (saved as unknown as { layout?: { rows?: unknown } }).layout
  const charges = layout && Array.isArray(layout.rows) ? layout.rows : []
  charges.forEach((c) => {
    const cc = c as { label?: unknown; amount_pkr?: unknown }
    const label = txt(cc.label)
    const amount = num(cc.amount_pkr)
    if (!label || !amount) return
    const meaning = CHARGE_MEANING.find(([re]) => re.test(label))?.[1]
    push(label, `${amount} روپے`, meaning)
  })

  return rows
}
