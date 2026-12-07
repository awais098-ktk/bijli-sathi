/** All customer-facing text, Urdu first (the app's language), with English kept alongside where it helps. */
export const S = {
  appName: 'بجلی ساتھی',
  tagline: 'اپنی بجلی سمجھیے — بولیے، لکھیے نہیں',
  greeting: 'اسلام علیکم!',
  micCta: 'اپنا ریفرنس نمبر بولیے',
  micHint: 'مائیک دبائیے اور بل پر لکھا 14 ہندسوں کا نمبر پڑھیے',
  orType: 'یا نمبر یہاں لکھیے',
  typePlaceholder: '09 14631 0750806',
  listening: 'سن رہا ہوں… بولتے جائیے',
  listeningHint: 'ختم ہو تو مائیک دوبارہ دبائیے',
  stop: 'رک جاؤ',
  youSaid: 'آپ نے کہا:',
  isThisRight: 'کیا یہ نمبر ٹھیک ہے؟',
  confirmFetch: 'ٹھیک ہے — بل لائیے',
  sayAgain: 'نہیں — دوبارہ بولتا ہوں',
  edit: 'نمبر درست کریے',
  ruralUrban: 'بل کے آخر میں:',
  fetching: 'آپ کا بل ڈھونڈا جا رہا ہے…',
  fetchingHint: 'پہلی بار کچھ سیکنڈ لگ سکتے ہیں',
  yourBill: 'آپ کا بل',
  amount: 'رقم',
  dueDate: 'آخری تاریخ',
  units: 'یونٹس',
  rupees: 'روپے',
  afterDue: (amount: string, date: string) => `${date} کے بعد ادا کرنے پر ${amount} روپے`,
  vsLast: (diff: string) => `پچھلے بل سے ${diff}`,
  newBill: 'نیا بل دیکھیے',
  myBills: 'میرے بل',
  speakAgain: 'دوبارہ بولیے',
  back: 'واپس',
  noSpeech: 'مائیک نہیں چل سکا — نمبر لکھ دیں',
  tryAgain: 'دوبارہ کوشش کریے',
  errors: {
    invalid_reference: 'نمبر ٹھیک نہیں — بل پر چھپا 14 ہندسوں کا ریفرنس نمبر بولیے',
    invalid_reference_typed: 'نمبر ٹھیک نہیں — 14 ہندسے چاہیے',
    reference_not_found: 'یہ نمبر نہیں ملا — بل سے نمبر ملائیے اور دوبارہ بولیے',
    portal_unavailable: 'ابھی بل نہیں مل رہا — انٹرنیٹ چیک کر کے کچھ دیر بعد کوشش کریں',
    verification_required: 'آئی ایس سی او ویب سائٹ تصدیق مانگ رہی ہے — کچھ دیر بعد کوشش کریں',
    lookup_disabled: 'آن لائن بل ابھی دستیاب نہیں',
    lookup_limit: 'بہت زیادہ کوششیں ہو گئیں — کچھ دیر بعد کریں',
    fetch_limit: 'بہت زیادہ بل منگوائے گئے — کچھ دیر بعد کریں',
    extraction_failed: 'بل ملا لیکن پڑھا نہ جا سکا — دوبارہ کوشش کریں',
    photo_type: 'بل کی تصویر JPG، PNG یا PDF میں بھیجیے',
    photo_empty: 'فائل خالی ہے — تصویر دوبارہ لیجیے',
    photo_too_big: 'تصویر بہت بڑی ہے — چھوٹی تصویر بھیجیے',
    offline: 'انٹرنیٹ نہیں چل رہا — کنکشن چیک کریں',
    generic: 'کوئی مسئلہ ہو گیا — دوبارہ کوشش کریں',
  } as Record<string, string>,
  noDigits: 'نمبر سنائی نہیں دیا — بل پر چھپا ریفرنس نمبر بولیے یا لکھیے',
  micErrors: {
    denied: 'مائیک کی اجازت نہیں ملی — فون Settings → Apps → Bijli Sathi → Permissions سے مائیک آن کریں',
    'no-mic': 'مائیک نہیں چل سکا — نیچے نمبر لکھ دیں',
    offline: 'انٹرنیٹ نہیں چل رہا — کنکشن چیک کریں یا نمبر لکھیں',
    'heard-nothing': 'کچھ سنائی نہیں دیا — مائیک کے قریب بولیے',
  } as Record<string, string>,
  refUpdated: 'آئی ایس سی او نے نمبر بدل دیا ہے — نیا نمبر:',
  savedOffline: 'محفوظ شدہ بل — انٹرنیٹ کے بغیر بھی دیکھ سکتے ہیں',
  forecast: (lo: number, hi: number) =>
    `اگلے بل کا اندازہ: ${lo.toLocaleString('en-PK')} – ${hi.toLocaleString('en-PK')} روپے — صرف اندازہ ہے، اصل سے کم یا زیادہ ہو سکتا ہے`,
  customerName: 'نام',
  afterDueLabel: 'تاریخ گزرنے کے بعد',
  askCta: 'بل کے بارے میں پوچھیے',
  askThinking: 'جواب سوچ رہا ہوں…',
  askHint: 'مثلاً: "بل کتنا ہے؟"، "آخری تاریخ کب ہے؟"، "یونٹس کتنے ہیں؟"',
  askNone: 'ابھی بل کھولیے — تب اس کے بارے میں پوچھ سکتے ہیں',
  fieldUnreadable: 'واضح نہیں پڑھا جا سکا',
  fieldMissing: 'بل پر نہیں لکھا',
  photoCta: '📷 بل کی تصویر سے پڑھیں',
  photoHint: 'اُس بل کی تصویر جو آن لائن نہ ملے — JPG، PNG یا PDF',
  photoWait: 'تصویر پڑھی جا رہی ہے — ایک منٹ لگ سکتا ہے…',
  photoNoRef: 'تصویر سے نمبر نہیں ملا — بل الگ محفوظ ہوا',
  nickPlaceholder: 'نام لکھیے — جیسے: گھر، دکان',
  nickSave: '✓',
  photoBill: '📷 تصویر والا بل',
  delBill: 'ہٹائیے',
  delConfirm: 'یہ بل ہٹا دیں؟',
  discoLabel: 'آپ کی بجلی کمپنی',
} as const

/** The PITC companies the portal serves — Karachi's K-Electric is a separate
 *  system, not listed here. */
export const DISCOS: { id: string; name: string }[] = [
  { id: 'iesco', name: 'آئی ایس سی او — اسلام‌آباد' },
  { id: 'lesco', name: 'لیسکو — لاہور' },
  { id: 'gepco', name: 'جپکو — گوجرانوالہ' },
  { id: 'fesco', name: 'فیسکو — فیصل آباد' },
  { id: 'mepco', name: 'میپکو — ملتان' },
  { id: 'pesco', name: 'پیسکو — پشاور' },
  { id: 'hazeco', name: 'ہازیکو — ہزارہ' },
  { id: 'hesco', name: 'ہیسکو — حیدرآباد' },
  { id: 'sepco', name: 'سیپکو — سکھر' },
  { id: 'qesco', name: 'کیسکو — کوئٹہ' },
  { id: 'tesco', name: 'ٹیسکو — قبائلی' },
]

export const discoName = (id: string | undefined) => DISCOS.find((d) => d.id === id)?.name ?? ''

/** "بل سمجھیے" — the plain-Urdu explainer of what is printed on the bill. */
export const EX = {
  title: 'بل سمجھیے — ہر چیز کا مطلب',
  speak: 'بول کر سنائیے',
} as const

export const C = {
  title: 'تصویر میں لکھا کوڈ بولیے',
  hint: 'آئی ایس سی او تصدیق مانگتا ہے — تصویر کے حروف بولیے یا لکھیے',
  placeholder: 'کوڈ لکھیے',
  wrong: 'کوڈ قبول نہیں ہوا — نیا کوڈ آ گیا ہے، دوبارہ بولیے',
  submit: 'بھیجیے',
} as const

/** Tabs + appliances (M4) + units breakdown (M5). */
export const TABS = { bill: 'بل', appliances: 'آلات', tips: 'مشورے' } as const

/** Savings tips (M6) + forecast/reminders (M8). */
export const TP = {
  title: 'بچت کے مشورے',
  forMeter: (ref: string) => `${ref} کے آلات کے حساب سے`,
  biggest: (name: string, kwh: number) => `سب سے زیادہ یونٹس: ${name} — ~${kwh} یونٹ/مہینہ`,
  saving: (n: number) => `تقریباً ${n} یونٹ/مہینہ بچ سکتے ہیں`,
  noSavingEstimate: 'کتنا بچے گا یہ اندازہ نہیں لگا سکتے',
  noAppliances: 'پہلے "آلات" ٹیب سے آلات بتائیے — تب آپ کے حساب کے مشورے بنیں گے',
  noBill: 'پہلے اپنا بل لائیے — مشورے اسی نمبر کے آلات پر بنتے ہیں',
} as const

export const A = {
  title: 'آپ کے آلات',
  meterLabel: 'کس نمبر کے آلات؟',
  needBillFirst: 'پہلے "بل" ٹیب سے اپنا بل لائیے — پھر اس نمبر کے آلات بتائیے',
  empty: 'ابھی کوئی آلہ نہیں — مائیک دبا کر بتائیے',
  noneForMeter: 'اس نمبر کے آلات ابھی نہیں — مائیک دبا کر بتائیے',
  micCta: 'اپنے آلات بولیے',
  micHint: 'مثلاً: "دو سیلنگ فین، ایک فریج، ڈیڑھ ٹن کا اے سی"',
  parsing: 'سمجھا جا رہا ہے…',
  heardTitle: 'آپ نے کہا — ٹھیک ہے؟',
  heardConfirm: 'ٹھیک ہے — آگے بڑھیے',
  heardAgain: 'نہیں — دوبارہ بولتا ہوں',
  noItems: 'کوئی آلہ نہیں سنا — آلات کے نام بولیے',
  hoursQ: (name: string) => `${name} دن میں کتنے گھنٹے چلتا ہے؟`,
  hoursHint: 'بولیے یا لکھیے — مثلاً "دس" یا 8',
  hoursNext: 'اگلا',
  hoursDontKnow: 'نہیں پتہ — معمول رکھیں',
  hoursPlaceholder: 'گھنٹے',
  typicalW: (w: number) => `${w}W (معمول)`,
  userW: (w: number) => `${w}W (آپ کی بتائی)`,
  unknownW: 'وات نہیں معلوم — یونٹس کا اندازہ نہیں لگے گا',
  hours: (h: number) => `${h} گھنٹے/دن`,
  estUnits: (n: number) => `~${n} یونٹ/مہینہ`,
  remove: 'ہٹائیے',
  saved: 'محفوظ ہو گئے — اب یونٹس دیکھیے',
  count: (n: number) => `${n} آلات`,
  qtyOf: (q: number) => `تعداد ${q}`,
  parseFailed: 'سمجھ نہیں آیا — آہستہ دوبارہ بولیے',
  itemLine: (qty: number, name: string) => `${qty} ${name}`,
} as const

export const U = {
  title: 'یونٹس کہاں گئے',
  billUnits: 'بل کے اصل یونٹس',
  estTotal: 'آلات کا تخمینی استعمال',
  unexplained: 'ابھی باقی یونٹس',
  noBill: 'پہلے اپنا بل لائیے — پھر یونٹس کا حساب دکھائے گا',
  noAppliances: 'پہلے "آلات" ٹیب سے آلات بتائیے — پھر اندازہ بنے گا',
  perItem: (name: string, qty: number, kwh: number | null) =>
    kwh == null ? `${qty} × ${name} — اندازہ نہیں` : `${qty} × ${name} — ~${kwh} یونٹ`,
  cyclingNote: 'فریج اور اے سی آن-آف ہوتے ہیں — ان کا اندازہ تقریباً ہے، اصل سے کم یا زیادہ ہو سکتا ہے',
  tooHigh: 'آلات کا اندازہ بل کے یونٹس سے زیادہ ہے — گھنٹے یا تعداد دوبارہ دیکھیے',
  estimateNote: 'یہ اندازہ ہے، بل کا حصہ نہیں — اصل بل وہی ہے جو بل پر لکھا ہے',
} as const
