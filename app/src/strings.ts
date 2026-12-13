/** All customer-facing text, Urdu and English — the toggle swaps the whole set
 *  at once (ES module live bindings), and speech helpers read getLang(). */
export type Lang = 'ur' | 'en'

let _lang: Lang = 'ur'
export const getLang = () => _lang

const S_UR = {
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
  refUpdated: 'کمپنی نے نمبر بدل دیا ہے — نیا نمبر:',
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
  settings: 'ترتیبات',
  language: 'زبان',
  yourId: 'آپ کی شناخت',
  waking: 'سرور جاگ رہا ہے — ایک منٹ…',
  menu: 'مینیو',
  theme: 'تھیم',
  themeDark: 'ڈارک',
  themeLight: 'برائٹ',
  guide: 'یہ ایپ کیسے چلتی ہے؟',
  guideTitle: 'بجلی ساتھی — رہنمائی',
  guideIntro: 'یہ ایپ آپ کا بجلی کا بل بول کر بتاتی ہے — پڑھنا لکھنا ضروری نہیں۔ بس مائیک دبائیے اور بولیے۔',
  guideSteps: [
    'اپنی بجلی کمپنی چنیے — اوپر فہرست سے (مثلاً آئی ایس سی او، لیسکو، پیسکو)',
    'بڑا 🎙 بٹن دبائیے اور بل کے کونے پر چھپا 14 ہندسوں کا ریفرنس نمبر بولیے',
    'نمبر ٹھیک ہو تو "ہاں" بولیے — پھر تصویر میں لکھا کوڈ بولیے یا لکھیے',
    'آپ کا بل آ جائے گا — رقم، آخری تاریخ، یونٹس سب بول کر سنائے گا',
    'بل کے بارے میں سوال؟ 🎙 دبا کر پوچھیے — "بل کتنا ہے؟"، "تاریخ گزر گئی؟"',
    'بل آن لائن نہ ملے تو 📷 بٹن سے بل کی تصویر بھیجیے — ایپ خود پڑھ لے گی',
    '"آلات" میں پنکھے، فریج، اے سی بتائیے — "مشورے" میں بجلی بچانے کے طریقے ملیں گے',
  ],
  close: 'بند کریے',
  greet: 'اسلام علیکم! بجلی ساتھی میں خوش آمدید — اپنی بجلی کمپنی چنیے اور بل کا چودہ ہندسوں کا ریفرنس نمبر بولیے',
}

const S_EN: typeof S_UR = {
  appName: 'Bijli Sathi',
  tagline: 'Understand your electricity — speak, don’t type',
  greeting: 'Assalam-o-Alaikum!',
  micCta: 'Speak your reference number',
  micHint: 'Tap the mic and read the 14-digit number on your bill',
  orType: 'Or type the number',
  typePlaceholder: '09 14631 0750806',
  listening: 'Listening… keep speaking',
  listeningHint: 'Tap the mic again when done',
  stop: 'Stop',
  youSaid: 'You said:',
  isThisRight: 'Is this number right?',
  confirmFetch: 'Right — fetch the bill',
  sayAgain: 'No — I’ll speak again',
  edit: 'Fix the number',
  ruralUrban: 'End of the bill:',
  fetching: 'Finding your bill…',
  fetchingHint: 'The first fetch can take a few seconds',
  yourBill: 'Your bill',
  amount: 'Amount',
  dueDate: 'Due date',
  units: 'Units',
  rupees: 'rupees',
  afterDue: (amount: string, date: string) => `${amount} rupees payable after ${date}`,
  vsLast: (diff: string) => `${diff} vs last bill`,
  newBill: 'View a new bill',
  myBills: 'My bills',
  speakAgain: 'Speak again',
  back: 'Back',
  noSpeech: 'Mic didn’t work — type the number',
  tryAgain: 'Try again',
  errors: {
    invalid_reference: 'Number not right — speak the 14-digit reference printed on the bill',
    invalid_reference_typed: 'Number not right — 14 digits needed',
    reference_not_found: 'Number not found — check it against the bill and try again',
    portal_unavailable: 'Bill not reachable right now — check the internet and try later',
    verification_required: 'The company website wants verification — try again later',
    lookup_disabled: 'Online bills unavailable right now',
    lookup_limit: 'Too many tries — try again later',
    fetch_limit: 'Too many bills fetched — try again later',
    extraction_failed: 'Bill found but couldn’t be read — try again',
    photo_type: 'Send the bill photo as JPG, PNG or PDF',
    photo_empty: 'File is empty — take the photo again',
    photo_too_big: 'Photo too large — send a smaller one',
    offline: 'No internet — check your connection',
    generic: 'Something went wrong — try again',
  },
  noDigits: 'No number heard — speak or type the reference on your bill',
  micErrors: {
    denied: 'Mic permission denied — enable the mic in Settings → Apps → Bijli Sathi → Permissions',
    'no-mic': 'Mic didn’t work — type the number below',
    offline: 'No internet — check the connection or type the number',
    'heard-nothing': 'Nothing heard — speak closer to the mic',
  },
  refUpdated: 'The company changed the number — new number:',
  savedOffline: 'Saved bill — viewable without internet',
  forecast: (lo: number, hi: number) =>
    `Next bill estimate: ${lo.toLocaleString('en-PK')} – ${hi.toLocaleString('en-PK')} rupees — only an estimate, the real bill may differ`,
  customerName: 'Name',
  afterDueLabel: 'After due date',
  askCta: 'Ask about the bill',
  askThinking: 'Thinking…',
  askHint: 'e.g. "how much is the bill?", "when is the due date?", "how many units?"',
  askNone: 'Open a bill first to ask about it',
  fieldUnreadable: 'Could not be read clearly',
  fieldMissing: 'Not printed on the bill',
  photoCta: '📷 Read from bill photo',
  photoHint: 'For a bill that isn’t online — JPG, PNG or PDF',
  photoWait: 'Reading the photo — may take a minute…',
  photoNoRef: 'No number found in the photo — bill saved separately',
  nickPlaceholder: 'Name it — e.g. Home, Shop',
  nickSave: '✓',
  photoBill: '📷 Photo bill',
  delBill: 'Remove',
  delConfirm: 'Remove this bill?',
  discoLabel: 'Your electricity company',
  settings: 'Settings',
  language: 'Language',
  yourId: 'Your ID',
  waking: 'Server is waking up — a moment…',
  menu: 'Menu',
  theme: 'Theme',
  themeDark: 'Dark',
  themeLight: 'Bright',
  guide: 'How does this app work?',
  guideTitle: 'Bijli Sathi — Guide',
  guideIntro: 'This app speaks your electricity bill — no reading or typing needed. Just tap the mic and speak.',
  guideSteps: [
    'Choose your electricity company — from the list at the top (IESCO, LESCO, PESCO…)',
    'Tap the big 🎙 button and speak the 14-digit reference number printed on your bill',
    'Say "yes" if the number is right — then speak or type the code shown in the picture',
    'Your bill arrives — amount, due date, units, all spoken aloud',
    'Questions about the bill? Tap 🎙 and ask — "how much is the bill?", "has the date passed?"',
    'Bill not online? Send a photo of it with the 📷 button — the app reads it itself',
    'List your fans, fridge, AC on "Appliances" — "Tips" shows how to save electricity',
  ],
  close: 'Close',
  greet: 'Assalam-o-Alaikum! Welcome to Bijli Sathi — choose your electricity company and speak the 14-digit reference number on your bill',
}

const EX_UR = {
  title: 'بل سمجھیے — ہر چیز کا مطلب',
  speak: 'بول کر سنائیے',
}

const EX_EN: typeof EX_UR = {
  title: 'Understand the bill — every line explained',
  speak: 'Speak it',
}

const C_UR = {
  title: 'تصویر میں لکھا کوڈ بولیے',
  hint: 'کمپنی تصدیق مانگتی ہے — تصویر کے حروف بولیے یا لکھیے',
  placeholder: 'کوڈ لکھیے',
  wrong: 'کوڈ قبول نہیں ہوا — نیا کوڈ آ گیا ہے، دوبارہ بولیے',
  submit: 'بھیجیے',
}

const C_EN: typeof C_UR = {
  title: 'Speak the code in the picture',
  hint: 'The company wants verification — speak or type the letters',
  placeholder: 'Type the code',
  wrong: 'Code not accepted — a new one is shown, try again',
  submit: 'Send',
}

const TABS_UR = { bill: 'بل', appliances: 'آلات', tips: 'مشورے' }
const TABS_EN: typeof TABS_UR = { bill: 'Bill', appliances: 'Appliances', tips: 'Tips' }

const TP_UR = {
  title: 'بچت کے مشورے',
  forMeter: (ref: string) => `${ref} کے آلات کے حساب سے`,
  biggest: (name: string, kwh: number) => `سب سے زیادہ یونٹس: ${name} — ~${kwh} یونٹ/مہینہ`,
  saving: (n: number) => `تقریباً ${n} یونٹ/مہینہ بچ سکتے ہیں`,
  savingRs: (u: number, rs: number) => `~${u} یونٹ ≈ ${rs.toLocaleString('en-PK')} روپے/مہینہ`,
  faida: (rs: number) => `💰 فائدہ: ~${rs.toLocaleString('en-PK')} روپے/مہینہ بچ سکتے ہیں`,
  nextBill: (from: number, to: number) => `اگلا بل ${from.toLocaleString('en-PK')} → تقریباً ${to.toLocaleString('en-PK')} روپے ہو سکتا ہے`,
  rateNote: 'آپ کے بل کی اوسط فی یونٹ قیمت سے — تخمینی بچت ہے',
  usesUnits: (name: string, kwh: number) => `${name}: ~${kwh} یونٹ/مہینہ`,
  peakNote: (w: string, d: number | null) =>
    `⏰ پیک وقت آج کل: ${w} — اس وقت ہر یونٹ ${d != null ? `~${d} روپے` : 'زیادہ'} مہنگی ہوتی ہے`,
  peakSave: (rs: number) => `وقت بدلنے سے اگلے بل پر ~${rs.toLocaleString('en-PK')} روپے تک`,
  noSavingEstimate: 'کتنا بچے گا یہ اندازہ نہیں لگا سکتے',
  noAppliances: 'پہلے "آلات" ٹیب سے آلات بتائیے — تب آپ کے حساب کے مشورے بنیں گے',
  noBill: 'پہلے اپنا بل لائیے — مشورے اسی نمبر کے آلات پر بنتے ہیں',
}

const TP_EN: typeof TP_UR = {
  title: 'Saving tips',
  forMeter: (ref: string) => `Based on ${ref}'s appliances`,
  biggest: (name: string, kwh: number) => `Biggest eater: ${name} — ~${kwh} units/mo`,
  saving: (n: number) => `Could save ~${n} units/mo`,
  savingRs: (u: number, rs: number) => `~${u} units ≈ Rs ${rs.toLocaleString('en-PK')}/mo`,
  faida: (rs: number) => `💰 The benefit: ~Rs ${rs.toLocaleString('en-PK')}/mo you could save`,
  nextBill: (from: number, to: number) => `Next bill could drop ${from.toLocaleString('en-PK')} → ~${to.toLocaleString('en-PK')}`,
  rateNote: 'Priced at your bill’s average per-unit rate — an estimate',
  usesUnits: (name: string, kwh: number) => `${name}: ~${kwh} units/mo`,
  peakNote: (w: string, d: number | null) =>
    `⏰ Peak time these days: ${w} — every unit then costs ${d != null ? `~Rs ${d}` : 'extra'} more`,
  peakSave: (rs: number) => `up to ~Rs ${rs.toLocaleString('en-PK')} off the next bill by shifting`,
  noSavingEstimate: 'Can’t estimate the saving',
  noAppliances: 'Add appliances on the "Appliances" tab first — tips follow your list',
  noBill: 'Fetch your bill first — tips are per meter',
}

const A_UR = {
  title: 'آپ کے آلات',
  meterLabel: 'کس نمبر کے آلات؟',
  needBillFirst: 'پہلے "بل" ٹیب سے اپنا بل لائیے — پھر اس نمبر کے آلات بتائیے',
  empty: 'ابھی کوئی آلہ نہیں — مائیک دبا کر بتائیے',
  noneForMeter: 'اس نمبر کے آلات ابھی نہیں — مائیک دبا کر بتائیے',
  micCta: 'اپنے آلات بولیے',
  micHint: 'مثلاً: "دو سیلنگ فین، ایک فریج، ڈیڑھ ٹن کا اے سی"',
  photoCta: '📷 کمرے کی تصویر سے آلات پڑھیں',
  photoHint: 'کمرے کی تصویر لیجیے — ایپ خود آلات گن لے گی',
  specCta: '📷 آلہ یا اسٹیکر کی تصویر — watts پڑھیں',
  specHint: 'قریب سے تصویر لیجیے — برانڈ، ماڈل اور watts خود پڑھے گا؛ نہ ملے تو آن لائن تلاش کرے گا',
  srcSticker: (w: number) => `${w}W (اسٹیکر سے)`,
  srcWeb: (w: number, d: string) => `${w}W (آن لائن — ${d || 'ذریعہ نامعلوم'})`,
  srcCalc: (w: number) => `${w}W (وولٹ × ایمپیئر سے)`,
  liveCta: '🎥 لائیو اسکین — کمرہ دکھائیے',
  liveHint: 'کمرے میں کیمرہ آہستہ گھمائیے — نیا کمرہ دکھانے سے پہلے "اگلا کمرہ" دبائیے',
  liveStop: 'ہو گیا — دکھائیے',
  liveScanning: 'دیکھ رہا ہوں…',
  liveNone: 'کوئی آلہ نہیں ملا — کمرہ دوبارہ گھمائیے یا بول کر بتائیے',
  nextRoom: 'اگلا کمرہ →',
  roomDone: (n: number) => `کمرہ ${n} مکمل — اگلا کمرہ دکھائیے`,
  camDenied: 'کیمرے کی اجازت نہیں ملی — تصویر والا بٹن استعمال کریے',
  found: (name: string) => `${name} ملا`,
  foundMore: (name: string, qty: number) => `اور ایک ${name} — اب تک ${qty}`,
  parsing: 'سمجھا جا رہا ہے…',
  heardTitle: 'آپ نے کہا — ٹھیک ہے؟',
  heardConfirm: 'ٹھیک ہے — آگے بڑھیے',
  heardAgain: 'نہیں — دوبارہ بولتا ہوں',
  noItems: 'کوئی آلہ نہیں سنا — آلات کے نام بولیے',
  hoursQ: (name: string) => `${name} کتنی دیر چلتا ہے؟`,
  hoursHint: 'بولیے یا لکھیے — مثلاً "دس"، "بیس منٹ" یا "ہفتے میں دو بار"',
  hoursNext: 'اگلا',
  hoursDontKnow: 'نہیں پتہ — معمول رکھیں',
  hoursPlaceholder: 'کتنی دیر',
  unitH: 'گھنٹے',
  unitMin: 'منٹ',
  perDay: 'روز',
  perWeek: 'ہفتہ',
  usageOf: (v: number, unit: 'h' | 'min', weekly: boolean) =>
    `${v} ${unit === 'min' ? 'منٹ' : 'گھنٹے'}/${weekly ? 'ہفتہ' : 'دن'}`,
  typicalW: (w: number) => `${w}W (معمول)`,
  userW: (w: number) => `${w}W (آپ کی بتائی)`,
  unknownW: 'وات نہیں معلوم — یونٹس کا اندازہ نہیں لگے گا',
  hours: (h: number) => h >= 1 ? `${h} گھنٹے/دن` : `${Math.round(h * 60)} منٹ/دن`,
  estUnits: (n: number) => `~${n} یونٹ/مہینہ`,
  remove: 'ہٹائیے',
  saved: 'محفوظ ہو گئے — اب یونٹس دیکھیے',
  count: (n: number) => `${n} آلات`,
  qtyOf: (q: number) => `تعداد ${q}`,
  parseFailed: 'سمجھ نہیں آیا — آہستہ دوبارہ بولیے',
  itemLine: (qty: number, name: string) => `${qty} ${name}`,
}

const A_EN: typeof A_UR = {
  title: 'Your appliances',
  meterLabel: 'Which meter?',
  needBillFirst: 'Fetch your bill on the "Bill" tab first — then list its appliances',
  empty: 'No appliances yet — tap the mic and tell me',
  noneForMeter: 'None for this meter yet — tap the mic',
  micCta: 'Speak your appliances',
  micHint: 'e.g. "two ceiling fans, one fridge, a 1.5-ton AC"',
  photoCta: '📷 Scan the room for appliances',
  photoHint: 'Take a photo of the room — the app counts appliances itself',
  specCta: '📷 Photo of appliance or sticker — read its watts',
  specHint: 'Take a close-up — brand, model and watts are read; if missing, it looks online',
  srcSticker: (w: number) => `${w}W (from sticker)`,
  srcWeb: (w: number, d: string) => `${w}W (online — ${d || 'source unknown'})`,
  srcCalc: (w: number) => `${w}W (volts × amps)`,
  liveCta: '🎥 Live scan — show the room',
  liveHint: 'Slowly pan the camera — moving to a new room? Tap "Next room" first',
  liveStop: 'Done — show me',
  liveScanning: 'Looking…',
  liveNone: 'Nothing spotted — pan the camera again or speak them instead',
  nextRoom: 'Next room →',
  roomDone: (n: number) => `Room ${n} done — show me the next room`,
  camDenied: 'Camera permission denied — use the photo button instead',
  found: (name: string) => `${name} found`,
  foundMore: (name: string, qty: number) => `Another ${name} — ${qty} so far`,
  parsing: 'Understanding…',
  heardTitle: 'You said — right?',
  heardConfirm: 'Right — continue',
  heardAgain: 'No — I’ll speak again',
  noItems: 'No appliance heard — speak appliance names',
  hoursQ: (name: string) => `How long does ${name} run?`,
  hoursHint: 'Speak or type — e.g. "ten", "20 mins" or "twice a week"',
  hoursNext: 'Next',
  hoursDontKnow: 'Don’t know — use typical',
  hoursPlaceholder: 'how long',
  unitH: 'hours',
  unitMin: 'mins',
  perDay: 'per day',
  perWeek: 'per week',
  usageOf: (v: number, unit: 'h' | 'min', weekly: boolean) =>
    `${v} ${unit === 'min' ? 'mins' : 'hrs'}/${weekly ? 'week' : 'day'}`,
  typicalW: (w: number) => `${w}W (typical)`,
  userW: (w: number) => `${w}W (yours)`,
  unknownW: 'Watts unknown — no units estimate',
  hours: (h: number) => h >= 1 ? `${h} hrs/day` : `${Math.round(h * 60)} mins/day`,
  estUnits: (n: number) => `~${n} units/mo`,
  remove: 'Remove',
  saved: 'Saved — see the units now',
  count: (n: number) => `${n} appliances`,
  qtyOf: (q: number) => `qty ${q}`,
  parseFailed: 'Didn’t understand — speak slowly again',
  itemLine: (qty: number, name: string) => `${qty} ${name}`,
}

const U_UR = {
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
}

const U_EN: typeof U_UR = {
  title: 'Where the units went',
  billUnits: 'Actual bill units',
  estTotal: 'Appliance estimate',
  unexplained: 'Unexplained units',
  noBill: 'Fetch your bill first — then the breakdown shows',
  noAppliances: 'Add appliances on the "Appliances" tab first',
  perItem: (name: string, qty: number, kwh: number | null) =>
    kwh == null ? `${qty} × ${name} — no estimate` : `${qty} × ${name} — ~${kwh} units`,
  cyclingNote: 'Fridges and ACs cycle on-off — their estimate is approximate',
  tooHigh: 'Appliance estimate exceeds the bill units — check hours or counts',
  estimateNote: 'This is an estimate, not part of the bill — the printed bill is the truth',
}

const DISCOS_UR: { id: string; name: string }[] = [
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

const DISCOS_EN: { id: string; name: string }[] = [
  { id: 'iesco', name: 'IESCO — Islamabad' },
  { id: 'lesco', name: 'LESCO — Lahore' },
  { id: 'gepco', name: 'GEPCO — Gujranwala' },
  { id: 'fesco', name: 'FESCO — Faisalabad' },
  { id: 'mepco', name: 'MEPCO — Multan' },
  { id: 'pesco', name: 'PESCO — Peshawar' },
  { id: 'hazeco', name: 'HAZECO — Hazara' },
  { id: 'hesco', name: 'HESCO — Hyderabad' },
  { id: 'sepco', name: 'SEPCO — Sukkur' },
  { id: 'qesco', name: 'QESCO — Quetta' },
  { id: 'tesco', name: 'TESCO — Tribal belt' },
]

// ---- live exports: applyLang() swaps every set at once (ESM live bindings) ----

export let S = S_UR
export let EX = EX_UR
export let C = C_UR
export let TABS = TABS_UR
export let TP = TP_UR
export let A = A_UR
export let U = U_UR
export let DISCOS = DISCOS_UR

export function applyLang(l: Lang): void {
  _lang = l
  const en = l === 'en'
  S = en ? S_EN : S_UR
  EX = en ? EX_EN : EX_UR
  C = en ? C_EN : C_UR
  TABS = en ? TABS_EN : TABS_UR
  TP = en ? TP_EN : TP_UR
  A = en ? A_EN : A_UR
  U = en ? U_EN : U_UR
  DISCOS = en ? DISCOS_EN : DISCOS_UR
}

export function discoName(id: string | undefined): string {
  return DISCOS.find((d) => d.id === id)?.name ?? ''
}
