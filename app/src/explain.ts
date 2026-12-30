/** "بل سمجھیے" / bill explainer — every printed thing on the bill with its
 *  plain meaning, in the app's current language. Deterministic: values come
 *  straight from the extraction, meanings from a fixed glossary. A row whose
 *  meaning is unknown still shows — without one; nothing is invented. */
import { getLang } from './strings'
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

/** Pakistani DISCO tariff codes (A-1, A-2, B, D…) → what the connection is. [re, ur, en, ps] */
const TARIFF_MEANING: [RegExp, string, string, string][] = [
  [/^a-?1/i, 'گھریلو (رہائشی) کنیکشن', 'domestic (residential) connection', 'کورنی (اوسي ځای) کنکشن'],
  [/^a-?2/i, 'تجارتی کنیکشن — دکان، دفتر وغیرہ', 'commercial connection — shop, office', 'سوداګریز کنکشن — دوکان، دفتر'],
  [/^a-?3/i, 'عمومی خدمات — سرکاری دفاتر، تعلیمی ادارے', 'general services — government offices, institutions', 'عمومي خدمتونه — دولتي دفترونه، د زده کړې ادارې'],
  [/^b/i, 'صنعتی کنیکشن — فیکٹری، ورکشاپ', 'industrial connection — factory, workshop', 'صنعتي کنکشن — فېکټوري، ورکشاپ'],
  [/^c/i, 'بلک سپلائی — ایک جگہ سے کئی کنیکشن', 'bulk supply — one point feeding many connections', 'بلک سپلای — له يو ځای ډېر کنکشنونه'],
  [/^d/i, 'زرعی کنیکشن — ٹیوب ویل وغیرہ', 'agricultural connection — tubewell etc.', 'کرنيز کنکشن — ټيوب ويل'],
  [/^e/i, 'عارضی کنیکشن — تعمیر، میلہ وغیرہ', 'temporary connection — construction, events', 'لنډمهال کنکشن — ودانولو، مېله'],
  [/^f/i, 'موسمی صنعتی کنیکشن', 'seasonal industrial connection', 'موسمي صنعتي کنکشن'],
  [/^g/i, 'عوامی لائٹنگ — سڑک کی لائٹیں', 'public lighting — street lights', 'عامه رڼا — د سړک څراغونه'],
  [/^h/i, 'ملازمین کی رہائشی کالونی', 'staff residential colony', 'د کارمنانو اوسي ځای کالوني'],
  [/^i/i, 'ریلوی ٹریکشن', 'railway traction', 'ريلوې ټرکشن'],
  [/^k/i, 'خصوصی معاہدہ', 'special contract', 'ځانګړی تړون'],
]

/** Common bill charge labels → what they actually are. [re, ur, en, ps] */
const CHARGE_MEANING: [RegExp, string, string, string][] = [
  [/fuel price adj|\bfpa\b/i, 'ایندھن مہنگا یا سستا ہونے پر لگنے والا سرچارج — ہر ماہ بدلتا ہے', 'fuel surcharge — changes every month', 'د تېلو د بيې سرچارج — هره مياشت بدلېږي'],
  [/general sales tax|\bgst\b|sales tax/i, 'حکومتی سیلز ٹیکس — چارجز پر فیصد', 'government sales tax — a percent of the charges', 'دولتي سيلز ټکس — په چارجونو فيصدي'],
  [/income tax/i, 'انکم ٹیکس — غیر فائلر پر زیادہ', 'income tax — higher for non-filers', 'انکم ټکس — بې فايلر ته ډېر'],
  [/tv fee|ptv|television/i, 'ٹی وی فیس — ہر بل میں مقررہ سرکاری فیس', 'TV fee — a fixed government charge on every bill', 'ټي وي فیس — په هر بیل ټاکل شوی دولتي چارج'],
  [/meter rent/i, 'میٹر کا ماہانہ کرایہ', 'monthly rent for the meter', 'د ميټر میاشتنی کرايه'],
  [/late payment|\blps\b|surcharge.*late/i, 'دیر سے ادائیگی کا جرمانہ', 'late-payment penalty', 'د ناوخته تادیې جريمه'],
  [/electricity duty/i, 'صوبائی حکومت کی بجلی ڈیوٹی', 'provincial electricity duty', 'د ولايتي حکومت برقي ډيوټي'],
  [/fc surcharge|financing cost/i, 'بجلی کمپنی کے قرضوں کا سرچارج — فی یونٹ', 'financing-cost surcharge — per unit', 'د برق شرکت د پورونو سرچارج — فی یونټ'],
  [/quarterly|qtr.*adjust|tariff adjust/i, 'تین ماہی ٹیرف ایڈجسٹمنٹ — حکومت مقرر کرتی ہے', 'quarterly tariff adjustment — set by the government', 'درې مياشتنی ټيرف سمون — حکومت يې ټاکي'],
  [/subsidy|subsidies/i, 'حکومت کی طرف سے رعایت — رقم میں کمی', 'government subsidy — lowers the amount', 'له حکومتخه رعايت — په رقم کې کموالی'],
  [/electricity charges|energy charges|cost of electricity/i, 'بجلی کی اصل قیمت — یونٹس کا حساب', 'the actual electricity cost — the units charge', 'د برق اصلي بيه — د یونټونو حساب'],
  [/arrear/i, 'پچھلے مہینوں کا بقایا', 'leftover from previous months', 'د تېرو مياشتو باقي'],
  [/gst.*arrear|arrear.*gst/i, 'بقایا رقم پر ٹیکس', 'tax on the arrears amount', 'په باقي رقم ټکس'],
  [/total|grand/i, 'مجموعہ — سب چارجز ملا کر', 'grand total — everything added', 'ټوله رقم — هر څه راټول'],
  [/current bill/i, 'صرف اس ماہ کا بل — بقایا کے بغیر', "this month's bill only — no arrears", 'يوازې د دې مياشتې بیل — بې له باقي'],
]

const STATUS_MEANING: [RegExp, string, string, string][] = [
  [/protect/i, 'محفوظ صارف — چھوٹے استعمال پر حکومت کی رعایت', 'protected consumer — government relief on small usage', 'ساتل شوی ګټه اخيستونکی — کم استعمال کې دولتي رعايت'],
  [/un-?protect/i, 'غیر محفوظ صارف — عام ریٹ', 'un-protected consumer — standard rate', 'نه ساتل شوی ګټه اخيستونکی — عام نرخ'],
  [/life ?line/i, 'لائف لائن صارف — بہت کم استعمال، سب سے کم ریٹ', 'lifeline consumer — very low usage, lowest rate', 'لايف لاین ګټه اخيستونکی — ډېر کم استعمال، تر ټولو ټيټ نرخ'],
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
  const l = getLang()
  const en = l === 'en'
  const t = (ur: string, e: string, ps: string) => en ? e : l === 'ps' ? ps : ur
  const word = (pairs: [RegExp, string, string, string][], label: string) =>
    pairs.find(([re]) => re.test(label))?.[en ? 2 : l === 'ps' ? 3 : 1]

  const d = (saved.data ?? {}) as Record<string, unknown>
  const rows: ExplainRow[] = []
  const push = (label: string, value: string | null, meaning?: string) => {
    if (value) rows.push({ label, value, meaning })
  }

  const tariffMeaning = (value: string | null): string | undefined => {
    if (!value) return undefined
    const m = word(TARIFF_MEANING, value.trim())
    return m ? `${value} = ${m} — ${t('ریٹ اسی قسم سے بدلتا ہے', 'the rate depends on this category', 'نرخ د همدې ډول له مخې بدلېږي')}` : undefined
  }

  // ---- identity: whose meter, where, which ----
  push(t('بجلی کمپنی', 'Power company', 'د برق شرکت'), txt(d.utility_name))
  push(t('نام', 'Name', 'نوم'), txt(d.customer_name), t('جس کے نام پر یہ میٹر ہے', 'who this meter belongs to', 'دا ميټر د چا په نوم دی'))
  push(t('والد/شوہر کا نام', 'Father/husband name', 'د پلار/میړه نوم'),
    [txt(d.guardian_relation), txt(d.guardian_name)].filter(Boolean).join(' ') || null)
  push(t('رجوع نمبر', 'Reference number', 'حواله شمېره'), txt(d.reference_number),
    t('میٹر کا شناختی نمبر — بل اسی سے نکلتا ہے', "the meter's ID — the bill comes from this", 'د ميټر پېژندن شمېره — بیل هماغې څخه راځي'))
  push(t('صارف نمبر', 'Consumer number', 'د ګټه اخيستونکي شمېره'), txt(d.consumer_id), t('بل کی دائیں جانب والا مختصر نمبر', 'the shorter number on the right of the bill', 'د بیل ښي اړخ لنډه شمېره'))
  push(t('پتہ', 'Address', 'پته'), txt(d.service_address), t('جہاں میٹر لگا ہے', 'where the meter is installed', 'چېرته چې ميټر نصب دی'))
  push(t('رابطہ نمبر', 'Contact number', 'د اړيکې شمېره'), txt(d.contact_number))

  // ---- this month's bill ----
  push(t('بل کا مہینہ', 'Bill month', 'د بیل مياشت'), txt(d.bill_month) ?? txt(saved.bill.month))
  push(t('رقم', 'Amount', 'رقم'), num(d.payable_by_due_date_pkr) ?? num(saved.bill.amount_due_pkr),
    t('آخری تاریخ تک ادا کرنے کی رقم', 'pay this by the due date', 'تر وروستۍ نېټې د تادیې رقم'))
  push(t('آخری تاریخ', 'Due date', 'وروستۍ نېټه'), txt(d.due_date) ?? txt(saved.bill.due_date),
    t('اس دن تک ادا کریں تو جرمانہ نہیں لگتا', 'pay by this day to avoid a penalty', 'تر دې ورځې ورکړه نو جريمه نه لګېږي'))
  push(t('تاریخ کے بعد کی رقم', 'After-due amount', 'له نېټې وروسته رقم'), num(d.payable_after_due_date_pkr) ?? num(saved.bill.payable_after_due_pkr),
    t('دیر سے ادا کرنے پر جرمانہ سمیت رقم', 'amount with penalty if paid late', 'ناوخته تادیې له جريمې سره رقم'))
  push(t('یونٹس', 'Units', 'یونټونه'), num(d.billed_units_kwh) ?? num(saved.bill.units_kwh),
    t('اس ماہ استعمال کی بجلی — ایک یونٹ = 1 kWh', 'electricity used this month — 1 unit = 1 kWh', 'په دې مياشت کې کارول شوې برق — يو یونټ = 1 kWh'))
  push(t('ریڈنگ کی تاریخ', 'Reading date', 'د ريډنګ نېټه'), txt(d.reading_date) ?? txt(saved.bill.reading_date), t('جس دن میٹر پڑھا گیا', 'the day the meter was read', 'هغه ورځ چې ميټر لوستل شو'))
  push(t('بل کی تاریخ', 'Bill date', 'د بیل نېټه'), txt(d.issue_date) ?? txt(saved.bill.issue_date), t('جس دن بل بنا', 'the day the bill was issued', 'هغه ورځ چې بیل جوړ شو'))

  const regs = list(d.meter_reading_rows)
  regs.forEach((rr, i) => {
    const prev = num(rr.previous_reading), cur = num(rr.present_reading)
    if (prev && cur) push(
      `${t('میٹر ریڈنگ', 'Meter reading', 'د ميټر ريډنګ')}${regs.length > 1 ? ` (${txt(rr.register_label) ?? i + 1})` : ''}`,
      `${prev} ← ${cur}${num(rr.units_kwh) ? ` — ${num(rr.units_kwh)} ${t('یونٹ', 'units', 'یونټ')}` : ''}`,
      t('پچھلی ریڈنگ سے اب کی — فرق ہی اس ماہ کے یونٹس ہیں', 'previous to current — the difference is this month’s units', 'له تېرې ريډنګه تر اوسنۍ — توپير د دې مياشتې یونټونه دي'))
  })

  // ---- the money maths ----
  push(t('بجلی کے کل چارجز', 'Total electricity charges', 'د برق ټول چارجونه'), num(d.total_electricity_charges_pkr), t('یونٹس کی قیمت — ٹیکس سے پہلے', 'price of the units — before tax', 'د یونټونو بيه — له ټکس مخکې'))
  push(t('سبسڈی', 'Subsidy', 'سبسيډي'), num(d.subsidies_pkr), t('حکومت کی رعایت — رقم میں کمی', 'government relief — lowers the amount', 'دولتي رعايت — په رقم کې کموالی'))
  push(t('خالص بجلی چارجز', 'Net electricity charges', 'خالص برقي چارجونه'), num(d.net_electricity_charges_pkr), t('سبسڈی کے بعد بچنے والے چارجز', 'charges left after subsidy', 'له سبسيډي وروسته پاتې چارجونه'))
  push('FPA', num(d.fpa_pkr), t('ایندھن کی قیمت کا سرچارج', 'fuel price surcharge', 'د تېلو د بيې سرچارج'))
  push(t('کل ٹیکس', 'Total taxes', 'ټول ټکس'), num(d.taxes_pkr), t('تمام ٹیکس ملا کر', 'all taxes combined', 'ټول ټکس راټول'))
  push(t('ایڈجسٹمنٹ', 'Adjustment', 'سمون'), num(d.adjustments_pkr))
  push(t('قسط کی رقم', 'Installment', 'د قسط رقم'), num(d.installment_pkr), t('اس ماہ ادا کرنے والی قسط', 'the installment due this month', 'په دې مياشت کې د تادیې قسط'))
  push(t('بقایا', 'Arrears', 'باقي'), num(d.deferred_amount_pkr) ?? num(d.arrears_pkr), t('پچھلے مہینوں کی باقی رقم', 'leftover from previous months', 'د تېرو مياشتو پاتې رقم'))
  push(t('قسطیں باقی', 'Installments left', 'پاتې قسطونه'), num(d.outstanding_installments), t('رقم قسطوں میں بٹی ہے — اتنی قسطیں رہتی ہیں', 'the amount is split — this many installments remain', 'رقم په قسطونو وېشل شوې — دومره قسطونه پاتې'))
  push(t('موجودہ بل', 'Current bill', 'اوسنی بیل'), num(d.current_bill_pkr), t('بقایا کے بغیر اس ماہ کا بل', "this month's bill without arrears", 'بې له باقي د دې مياشتې بیل'))
  push(t('کل رقم', 'Grand total', 'ټوله رقم'), num(d.grand_total_pkr), t('بقایا سمیت سب کچھ', 'everything including arrears', 'له باقي سره هر څه'))

  // ---- late-payment stages ----
  list(d.late_payment_terms).forEach((tt) => {
    const label = txt(tt.period_description) ?? t('دیر کی ادائیگی', 'Late payment', 'ناوخته تاديه')
    const parts = [num(tt.late_payment_surcharge_pkr) && `${t('جرمانہ', 'penalty', 'جريمه')} ${num(tt.late_payment_surcharge_pkr)}`,
      num(tt.amount_payable_pkr) && `${t('رقم', 'amount', 'رقم')} ${num(tt.amount_payable_pkr)}`].filter(Boolean).join(' · ')
    push(label, parts || null, t('دیر سے ادا کرنے پر کیا لگے گا', 'what paying late will cost', 'ناوخته تاديه به څومره لګي'))
  })

  // ---- connection details ----
  const category = txt(d.consumer_category)
  push(t('کنیکشن کی قسم', 'Connection type', 'د کنکشن ډول'),
    [category, txt(d.tariff)].filter(Boolean).join(' · ') || null,
    tariffMeaning(category) ?? t('ریٹ اسی قسم سے بدلتا ہے', 'the rate depends on this category', 'نرخ د همدې ډول له مخې بدلېږي'))
  const status = txt(d.printed_consumer_status)
  push(t('صارف کی قسم', 'Consumer type', 'د ګټه اخيستونکي ډول'), status,
    status ? word(STATUS_MEANING, status) : undefined)
  push(t('کنیکشن کی حالت', 'Connection status', 'د کنکشن حالت'), txt(d.connection_status), t('میٹر چالو ہے یا بند', 'whether the meter is live or disconnected', 'ميټر چالو دی يا بند'))
  push(t('منظور شدہ لوڈ', 'Sanctioned load', 'منظور شوی لوډ'), num(d.sanctioned_load_kw) ? `${num(d.sanctioned_load_kw)} kW` : null,
    t('کنیکشن پر اجازت کی زیادہ سے زیادہ بجلی', 'maximum power allowed on this connection', 'په دې کنکشن د اجازت تر ټولو ډېره برق'))
  push(t('منسلکہ لوڈ', 'Connected load', 'نښتي لوډ'), num(d.connected_load_kw) ? `${num(d.connected_load_kw)} kW` : null,
    t('آلات کی کل طاقت جو کمپنی کو بتائی گئی', 'total appliance power declared to the company', 'ټوله د وسايلو ځواک چې شرکت ته ويل شوی'))
  push(t('زیادہ سے زیادہ طلب (MDI)', 'Max demand (MDI)', 'تر ټولو لويه غوښتنه (MDI)'), num(d.mdi) ? `${num(d.mdi)} kW` : null,
    t('ماہ کی سب سے بڑی بجلی کی طلب — کمرشل کنیکشنوں پر', 'peak power demand in the month — on commercial connections', 'په مياشت کې تر ټولو لویه برقي غوښتنه — په سوداګريزو کنکشنونو'))
  push(t('میٹر نمبر', 'Meter number', 'د ميټر شمېره'), txt(d.meter_number))
  push(t('میٹر کی تفصیل', 'Meter detail', 'د ميټر تفصيل'), txt(d.meter_description))
  push(t('ملٹی پلائیکشن فیکٹر', 'Multiplying factor', 'د ضرب فېکټر'), num(d.multiplication_factor),
    t('ریڈنگ اس سے ضرب دے کر یونٹس بنتے ہیں — عام میٹروں پر 1', 'reading × this = units — usually 1 on home meters', 'ريډنګ × دا = یونټونه — په کورنيو ميټرو کې عموماً 1'))
  push(t('فیڈر', 'Feeder', 'فيډر'), txt(d.feeder), t('جس لائن سے آپ کے علاقے کو بجلی آتی ہے', 'the line feeding your area', 'هغه ليک چې ستاسو سيمو ته برق راوړي'))
  push(t('سب ڈویژن', 'Sub-division', 'سب ډويژن'), txt(d.sub_division), t('آپ کے علاقے کا بجلی دفتر', 'your area’s electricity office', 'ستاسو د سيمې د برق دفتر'))
  push(t('ٹرانسفارمر', 'Transformer', 'ټرانسفارمر'), txt(d.transformer))
  push(t('سولر/جنریٹر', 'Solar/generator', 'سولر/جنريټر'), num(d.dg_capacity_kw) ? `${num(d.dg_capacity_kw)} kW` : null,
    t('سولر یا جنریٹر کی گنجائش — اگر لگا ہو', 'solar or generator capacity — if installed', 'د سولر يا جنريټر وړتيا — که نصب وي'))
  push(t('بل نمبر', 'Bill number', 'د بیل شمېره'), txt(d.bill_number))
  push(t('صفحہ نمبر', 'Page number', 'د پاڼې شمېره'), txt(d.page_number))
  push(t('کمپنی کا GST نمبر', 'Company GST number', 'د شرکت GST شمېره'), txt(d.utility_gst_number))
  if (txt(d.units_basis) === 'net_metered') push(t('سولر میٹرنگ', 'Net metering', 'سولر ميټرنګ'), t('نیٹ میٹرنگ', 'Net metered', 'نيټ ميټرګ'),
    t('سولر سے بھیجی گئی بجلی کاٹ کر باقی یونٹس لگتے ہیں', 'units given via solar are subtracted from units taken', 'له سولره ورلېږل شوې برق له اخيستل شوو یونټونو وييستل کېږي'))

  // ---- net-metering units ----
  const kwh = (label: string, key: string, meaning: string) =>
    push(label, num(d[key]) ? `${num(d[key])} kWh` : null, meaning)
  kwh(t('بھیجی گئی بجلی (آف پیک)', 'Exported (off-peak)', 'ورلېږل شوې برق (آف پیک)'), 'export_off_peak_kwh', t('سولر سے واپس دی گئی بجلی — سستے اوقات', 'power sent back via solar — cheap hours', 'له سولره بېرته ورکړل شوې برق — ارزان وختونه'))
  kwh(t('بھیجی گئی بجلی (پیک)', 'Exported (peak)', 'ورلېږل شوې برق (پیک)'), 'export_peak_kwh', t('سولر سے واپس دی گئی بجلی — مہنگے اوقات', 'power sent back via solar — peak hours', 'له سولره بېرته ورکړل شوې برق — ګران وختونه'))
  kwh(t('لی گئی بجلی (آف پیک)', 'Imported (off-peak)', 'اخيستل شوې برق (آف پیک)'), 'import_off_peak_kwh', t('لائن سے لی گئی بجلی — سستے اوقات', 'power drawn — off-peak hours', 'له ليک اخيستل شوې برق — ارزان وختونه'))
  kwh(t('لی گئی بجلی (پیک)', 'Imported (peak)', 'اخيستل شوې برق (پیک)'), 'import_peak_kwh', t('لائن سے لی گئی بجلی — مہنگے اوقات', 'power drawn — peak hours', 'له ليک اخيستل شوې برق — ګران وختونه'))
  kwh(t('خالص یونٹس (آف پیک)', 'Net units (off-peak)', 'خالص یونټونه (آف پیک)'), 'net_off_peak_kwh', t('لی گئی منفی بھیجی گئی — سستے اوقات', 'imported minus exported — off-peak', 'اخيستل شوي منفي ورلېږل شوي — ارزان وختونه'))
  kwh(t('خالص یونٹس (پیک)', 'Net units (peak)', 'خالص یونټونه (پیک)'), 'net_peak_kwh', t('لی گئی منفی بھیجی گئی — مہنگے اوقات', 'imported minus exported — peak', 'اخيستل شوي منفي ورلېږل شوي — ګران وختونه'))

  // ---- slab/time rates printed on the bill ----
  list(d.unit_rate_rows).forEach((r) => {
    const label = txt(r.rate_description) ?? txt(r.rate_type) ?? t('ریٹ', 'Rate', 'نرخ')
    const parts = [
      num(r.rate_pkr_per_kwh) && `${num(r.rate_pkr_per_kwh)}${t('/یونٹ', '/unit', '/یونټ')}`,
      num(r.units_kwh) && `${num(r.units_kwh)} ${t('یونٹ', 'units', 'یونټ')}`,
      num(r.amount_pkr) && `${num(r.amount_pkr)} ${t('روپے', 'rupees', 'روپۍ')}`,
    ].filter(Boolean).join(' · ')
    push(label, parts || null, t('بل پر چھپا فی یونٹ ریٹ', 'the per-unit rate printed on the bill', 'په بیل چاپ شوی فی یونټ نرخ'))
  })

  // ---- past months' record ----
  const curUnits = typeof d.billed_units_kwh === 'number' ? d.billed_units_kwh : null
  list(d.bill_history_rows).slice(0, 8).forEach((h) => {
    const units = num(h.units_kwh), amt = num(h.bill_amount_pkr)
    const value = [units && `${units} ${t('یونٹ', 'units', 'یونټ')}`, amt && `${amt} ${t('روپے', 'rupees', 'روپۍ')}`,
      txt(h.status)].filter(Boolean).join(' · ')
    // Units wildly above this month's, or a 0-unit month carrying a large
    // bill — likely a photo misread, say so honestly.
    const u = h.units_kwh, a = h.bill_amount_pkr
    const suspect = (curUnits && typeof u === 'number' && Math.abs(u) > curUnits * 8)
      || (u === 0 && typeof a === 'number' && a > 2000)
    push(txt(h.month) ?? t('پچھلا مہینہ', 'Past month', 'تېره مياشت'), value || null,
      suspect
        ? t('شاید تصویر سے غلط پڑھی گئی — تصویر صاف لے کر دوبارہ بھیجیے', 'probably misread from the photo — retake it clearly', 'ښايي له انځوره غلط لوستل شوي — روښانه انځور واخله او بيا يې ليږه')
        : t('پچھلے مہینوں کا ریکارڈ', 'record of past months', 'د تېرو مياشتو ريکارډ'))
  })

  // ---- charge list, as printed ----
  const chargeLines = list(d.charge_lines)
  chargeLines.sort((a, b) =>
    ((a.page as number) ?? 1) * 10000 + ((a.row as number) ?? 999) * 100 + ((a.column as number) ?? 1)
    - (((b.page as number) ?? 1) * 10000 + ((b.row as number) ?? 999) * 100 + ((b.column as number) ?? 1)))
  chargeLines.forEach((c) => {
    const label = txt(c.label)
    if (!label) return
    const amount = num(c.amount_pkr) ?? txt(c.printed_text)
    push(label, amount ? `${amount} ${t('روپے', 'rupees', 'روپۍ')}` : '—', word(CHARGE_MEANING, label))
  })

  // ---- online bill's charge layout (when charge_lines absent) ----
  if (!chargeLines.length) {
    const layout = (saved as unknown as { layout?: { rows?: unknown } }).layout
    list(layout?.rows).forEach((c) => {
      const label = txt(c.label)
      const amount = num(c.amount_pkr)
      if (!label || !amount) return
      push(label, `${amount} ${t('روپے', 'rupees', 'روپۍ')}`, word(CHARGE_MEANING, label))
    })
  }

  // ---- notices printed on the bill ----
  const fpa = rec(d.fpa_notice)
  if (fpa) {
    const parts = [
      txt(fpa.reference_month_text) && `${t('ماہ', 'month', 'مياشت')}: ${txt(fpa.reference_month_text)}`,
      num(fpa.rate_pkr_per_kwh) && `${t('ریٹ', 'rate', 'نرخ')}: ${num(fpa.rate_pkr_per_kwh)}`,
      num(fpa.amount_pkr) && `${t('رقم', 'amount', 'رقم')}: ${num(fpa.amount_pkr)}`,
    ].filter(Boolean).join(' · ')
    push(t('FPA کا نوٹس', 'FPA notice', 'د FPA نوټس'), txt(fpa.raw_text) ?? (parts || '—'), t('ایندھن سرچارج کی وضاحت', 'explains the fuel surcharge', 'د تېلو سرچارج څرګندونه'))
  }
  const sub = rec(d.subsidy_notice)
  if (sub) push(t('سبسڈی کا نوٹس', 'Subsidy notice', 'د سبسيډي نوټس'), txt(sub.raw_text) ?? '—', t('حکومتی رعایت کی وضاحت', 'explains the government relief', 'د دولتي رعايت څرګندونه'))

  // ---- printed percentages ----
  list(d.percentage_shares).forEach((p) => {
    const label = txt(p.printed_label) ?? txt(p.beside_label)
    const value = txt(p.printed_text)
    if (label || value) push(label ?? t('فیصد', 'Percent', 'فيصدي'), value ?? '—', t('بل پر چھپا فیصد کا عدد', 'a percent figure printed on the bill', 'په بیل چاپ شوی فيصدي عدد'))
  })

  // ---- anything that didn't fit a box ----
  list(d.other_printed_fields).forEach((f) => {
    const label = txt(f.printed_label)
    const value = txt(f.printed_text)
    if (label && value) push(label, value)
  })

  // ---- everything else — nothing left out ----
  Object.keys(d).forEach((key) => {
    if (HANDLED.has(key)) return
    const v = d[key]
    const scalar = typeof v === 'number' ? num(v) : txt(v)
    if (scalar) push(pretty(key), scalar)
  })

  // ---- what couldn't be read ----
  const unread = Array.isArray(d.unreadable_fields)
    ? d.unreadable_fields.filter((f): f is string => typeof f === 'string' && !!f.trim()) : []
  if (unread.length) push(t('پڑھے نہ جا سکے', 'Unreadable', 'نه لوستل کېدونکي'), unread.join('، '), t('یہ حصے تصویر/بل پر واضح نہیں تھے', 'these parts were not clear on the photo/bill', 'دا برخې په انځور/بیل روښانه نه وې'))

  return rows
}
