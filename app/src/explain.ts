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
const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.map(rec).filter((r): r is Record<string, unknown> => r !== null) : []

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
  [/total|grand/i, 'مجموعہ — سب چارجز ملا کر'],
  [/current bill/i, 'صرف اس ماہ کا بل — بقایا کے بغیر'],
]

const STATUS_MEANING: [RegExp, string][] = [
  [/protect/i, 'محفوظ صارف — چھوٹے استعمال پر حکومت کی رعایت'],
  [/un-?protect/i, 'غیر محفوظ صارف — عام ریٹ'],
  [/life ?line/i, 'لائف لائن صارف — بہت کم استعمال، سب سے کم ریٹ'],
]

/** Fields the explainer renders itself — kept out of the catch-all tail. */
const HANDLED = new Set([
  'utility_name', 'customer_name', 'guardian_name', 'guardian_relation', 'reference_number',
  'consumer_id', 'service_address', 'contact_number', 'bill_month', 'payable_by_due_date_pkr',
  'due_date', 'payable_after_due_date_pkr', 'billed_units_kwh', 'reading_date', 'issue_date',
  'meter_reading_rows', 'deferred_amount_pkr', 'arrears_pkr', 'outstanding_installments',
  'consumer_category', 'tariff', 'connection_status', 'printed_consumer_status',
  'sanctioned_load_kw', 'connected_load_kw', 'mdi', 'meter_number', 'meter_description',
  'multiplication_factor', 'feeder', 'sub_division', 'transformer', 'dg_capacity_kw',
  'bill_number', 'page_number', 'utility_gst_number', 'units_basis',
  'total_electricity_charges_pkr', 'subsidies_pkr', 'net_electricity_charges_pkr', 'taxes_pkr',
  'adjustments_pkr', 'installment_pkr', 'fpa_pkr', 'current_bill_pkr', 'grand_total_pkr',
  'export_off_peak_kwh', 'export_peak_kwh', 'import_off_peak_kwh', 'import_peak_kwh',
  'net_off_peak_kwh', 'net_peak_kwh', 'charge_lines', 'charge_lines_order_clear',
  'unit_rate_rows', 'bill_history_rows', 'late_payment_terms', 'other_printed_fields',
  'percentage_shares', 'fpa_notice', 'subsidy_notice', 'unreadable_fields', 'field_sources',
])

const pretty = (key: string) => key.replace(/_/g, ' ')

export function explainBill(saved: SavedBill): ExplainRow[] {
  const d = (saved.data ?? {}) as Record<string, unknown>
  const rows: ExplainRow[] = []
  const push = (label: string, value: string | null, meaning?: string) => {
    if (value) rows.push({ label, value, meaning })
  }

  // ---- شناخت: میٹر کس کا، کہاں، کون سا ----
  push('بجلی کمپنی', txt(d.utility_name))
  push('نام', txt(d.customer_name), 'جس کے نام پر یہ میٹر ہے')
  push('والد/شوہر کا نام',
    [txt(d.guardian_relation), txt(d.guardian_name)].filter(Boolean).join(' ') || null)
  push('رجوع نمبر', txt(d.reference_number), 'میٹر کا شناختی نمبر — بل اسی سے نکلتا ہے')
  push('صارف نمبر', txt(d.consumer_id), 'بل کی دائیں جانب والا مختصر نمبر')
  push('پتہ', txt(d.service_address), 'جہاں میٹر لگا ہے')
  push('رابطہ نمبر', txt(d.contact_number))

  // ---- اس ماہ کا بل ----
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

  const regs = list(d.meter_reading_rows)
  regs.forEach((rr, i) => {
    const prev = num(rr.previous_reading), cur = num(rr.present_reading)
    if (prev && cur) push(
      `میٹر ریڈنگ${regs.length > 1 ? ` (${txt(rr.register_label) ?? i + 1})` : ''}`,
      `${prev} ← ${cur}${num(rr.units_kwh) ? ` — ${num(rr.units_kwh)} یونٹ` : ''}`,
      'پچھلی ریڈنگ سے اب کی — فرق ہی اس ماہ کے یونٹس ہیں')
  })

  // ---- رقم کا حساب ----
  push('بجلی کے کل چارجز', num(d.total_electricity_charges_pkr), 'یونٹس کی قیمت — ٹیکس سے پہلے')
  push('سبسڈی', num(d.subsidies_pkr), 'حکومت کی رعایت — رقم میں کمی')
  push('خالص بجلی چارجز', num(d.net_electricity_charges_pkr), 'سبسڈی کے بعد بچنے والے چارجز')
  push('FPA', num(d.fpa_pkr), 'ایندھن کی قیمت کا سرچارج')
  push('کل ٹیکس', num(d.taxes_pkr), 'تمام ٹیکس ملا کر')
  push('ایڈجسٹمنٹ', num(d.adjustments_pkr))
  push('قسط کی رقم', num(d.installment_pkr), 'اس ماہ ادا کرنے والی قسط')
  push('بقایا', num(d.deferred_amount_pkr) ?? num(d.arrears_pkr), 'پچھلے مہینوں کی باقی رقم')
  push('قسطیں باقی', num(d.outstanding_installments), 'رقم قسطوں میں بٹی ہے — اتنی قسطیں رہتی ہیں')
  push('موجودہ بل', num(d.current_bill_pkr), 'بقایا کے بغیر اس ماہ کا بل')
  push('کل رقم', num(d.grand_total_pkr), 'بقایا سمیت سب کچھ')

  // ---- دیر کی ادائیگی کے مراحل ----
  list(d.late_payment_terms).forEach((t) => {
    const label = txt(t.period_description) ?? 'دیر کی ادائیگی'
    const parts = [num(t.late_payment_surcharge_pkr) && `جرمانہ ${num(t.late_payment_surcharge_pkr)}`,
      num(t.amount_payable_pkr) && `رقم ${num(t.amount_payable_pkr)}`].filter(Boolean).join(' · ')
    push(label, parts || null, 'دیر سے ادا کرنے پر کیا لگے گا')
  })

  // ---- کنیکشن کی تفصیل ----
  const category = txt(d.consumer_category)
  push('کنیکشن کی قسم',
    [category, txt(d.tariff)].filter(Boolean).join(' · ') || null,
    tariffMeaning(category) ?? 'ریٹ اسی قسم سے بدلتا ہے')
  const status = txt(d.printed_consumer_status)
  push('صارف کی قسم', status,
    status ? STATUS_MEANING.find(([re]) => re.test(status))?.[1] : undefined)
  push('کنیکشن کی حالت', txt(d.connection_status), 'میٹر چالو ہے یا بند')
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
  push('صفحہ نمبر', txt(d.page_number))
  push('کمپنی کا GST نمبر', txt(d.utility_gst_number))
  if (txt(d.units_basis) === 'net_metered') push('سولر میٹرنگ', 'نیٹ میٹرنگ',
    'سولر سے بھیجی گئی بجلی کاٹ کر باقی یونٹس لگتے ہیں')

  // ---- سولر میٹرنگ کے یونٹس ----
  const kwh = (label: string, key: string, meaning: string) =>
    push(label, num(d[key]) ? `${num(d[key])} kWh` : null, meaning)
  kwh('بھیجی گئی بجلی (آف پیک)', 'export_off_peak_kwh', 'سولر سے واپس دی گئی بجلی — سستے اوقات')
  kwh('بھیجی گئی بجلی (پیک)', 'export_peak_kwh', 'سولر سے واپس دی گئی بجلی — مہنگے اوقات')
  kwh('لی گئی بجلی (آف پیک)', 'import_off_peak_kwh', 'لائن سے لی گئی بجلی — سستے اوقات')
  kwh('لی گئی بجلی (پیک)', 'import_peak_kwh', 'لائن سے لی گئی بجلی — مہنگے اوقات')
  kwh('خالص یونٹس (آف پیک)', 'net_off_peak_kwh', 'لی گئی منفی بھیجی گئی — سستے اوقات')
  kwh('خالص یونٹس (پیک)', 'net_peak_kwh', 'لی گئی منفی بھیجی گئی — مہنگے اوقات')

  // ---- سلاب/وقتی ریٹس جو بل پر چھپے ہیں ----
  list(d.unit_rate_rows).forEach((r) => {
    const label = txt(r.rate_description) ?? txt(r.rate_type) ?? 'ریٹ'
    const parts = [
      num(r.rate_pkr_per_kwh) && `${num(r.rate_pkr_per_kwh)}/یونٹ`,
      num(r.units_kwh) && `${num(r.units_kwh)} یونٹ`,
      num(r.amount_pkr) && `${num(r.amount_pkr)} روپے`,
    ].filter(Boolean).join(' · ')
    push(label, parts || null, 'بل پر چھپا فی یونٹ ریٹ')
  })

  // ---- پچھلے مہینوں کا ریکارڈ ----
  const curUnits = typeof d.billed_units_kwh === 'number' ? d.billed_units_kwh : null
  list(d.bill_history_rows).slice(0, 8).forEach((h) => {
    const units = num(h.units_kwh), amt = num(h.bill_amount_pkr)
    const value = [units && `${units} یونٹ`, amt && `${amt} روپے`,
      txt(h.status)].filter(Boolean).join(' · ')
    // Units wildly above this month's, or a 0-unit month carrying a large
    // bill — likely a photo misread, say so honestly.
    const u = h.units_kwh, a = h.bill_amount_pkr
    const suspect = (curUnits && typeof u === 'number' && Math.abs(u) > curUnits * 8)
      || (u === 0 && typeof a === 'number' && a > 2000)
    push(txt(h.month) ?? 'پچھلا مہینہ', value || null,
      suspect ? 'شاید تصویر سے غلط پڑھی گئی — تصویر صاف لے کر دوبارہ بھیجیے' : 'پچھلے مہینوں کا ریکارڈ')
  })

  // ---- چارجز کی فہرست — جیسے بل پر چھپی ہے ----
  const chargeLines = list(d.charge_lines)
  chargeLines.sort((a, b) =>
    ((a.page as number) ?? 1) * 10000 + ((a.row as number) ?? 999) * 100 + ((a.column as number) ?? 1)
    - (((b.page as number) ?? 1) * 10000 + ((b.row as number) ?? 999) * 100 + ((b.column as number) ?? 1)))
  chargeLines.forEach((c) => {
    const label = txt(c.label)
    if (!label) return
    const amount = num(c.amount_pkr) ?? txt(c.printed_text)
    const meaning = CHARGE_MEANING.find(([re]) => re.test(label))?.[1]
    push(label, amount ? `${amount} روپے` : '—', meaning)
  })

  // ---- آن لائن بل کا چارج لے آؤٹ (اگر charge_lines نہ ہو) ----
  if (!chargeLines.length) {
    const layout = (saved as unknown as { layout?: { rows?: unknown } }).layout
    list(layout?.rows).forEach((c) => {
      const label = txt(c.label)
      const amount = num(c.amount_pkr)
      if (!label || !amount) return
      const meaning = CHARGE_MEANING.find(([re]) => re.test(label))?.[1]
      push(label, `${amount} روپے`, meaning)
    })
  }

  // ---- بل کے چھپے نوٹس ----
  const fpa = rec(d.fpa_notice)
  if (fpa) {
    const parts = [
      txt(fpa.reference_month_text) && `ماہ: ${txt(fpa.reference_month_text)}`,
      num(fpa.rate_pkr_per_kwh) && `ریٹ: ${num(fpa.rate_pkr_per_kwh)}`,
      num(fpa.amount_pkr) && `رقم: ${num(fpa.amount_pkr)}`,
    ].filter(Boolean).join(' · ')
    push('FPA کا نوٹس', txt(fpa.raw_text) ?? (parts || '—'), 'ایندھن سرچارج کی وضاحت')
  }
  const sub = rec(d.subsidy_notice)
  if (sub) push('سبسڈی کا نوٹس', txt(sub.raw_text) ?? '—', 'حکومتی رعایت کی وضاحت')

  // ---- فیصد کے اعداد ----
  list(d.percentage_shares).forEach((p) => {
    const label = txt(p.printed_label) ?? txt(p.beside_label)
    const value = txt(p.printed_text)
    if (label || value) push(label ?? 'فیصد', value ?? '—', 'بل پر چھپا فیصد کا عدد')
  })

  // ---- جو کسی خانے میں نہ آیا ----
  list(d.other_printed_fields).forEach((f) => {
    const label = txt(f.printed_label)
    const value = txt(f.printed_text)
    if (label && value) push(label, value)
  })

  // ---- باقی سب — کچھ چھوٹے نہیں ----
  Object.keys(d).forEach((key) => {
    if (HANDLED.has(key)) return
    const v = d[key]
    const scalar = typeof v === 'number' ? num(v) : txt(v)
    if (scalar) push(pretty(key), scalar)
  })

  // ---- جو پڑھا نہ جا سکا ----
  const unread = Array.isArray(d.unreadable_fields)
    ? d.unreadable_fields.filter((f): f is string => typeof f === 'string' && !!f.trim()) : []
  if (unread.length) push('پڑھے نہ جا سکے', unread.join('، '), 'یہ حصے تصویر/بل پر واضح نہیں تھے')

  return rows
}
