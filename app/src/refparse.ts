/**
 * Deterministic reference-number parsing — no LLM: digits only.
 * Understands ASCII digits, Urdu-Indic digits, English number words,
 * Urdu script words and common roman-Urdu spellings.
 * IESCO reference: 14 digits + optional U/R letter.
 */
const EN_WORDS: Record<string, string> = {
  zero: '0', oh: '0', o: '0', one: '1', two: '2', to: '2', three: '3', four: '4', for: '4',
  five: '5', six: '6', seven: '7', eight: '8', ate: '8', nine: '9',
}
const UR_WORDS: Record<string, string> = {
  'صفر': '0', 'سفر': '0', 'ایک': '1', 'اک': '1', 'دو': '2', 'تین': '3', 'تن': '3',
  'چار': '4', 'پانچ': '5', 'پانچھ': '5', 'چھے': '6', 'چھ': '6', 'سات': '7', 'آٹھ': '8', 'اٹھ': '8', 'نو': '9',
}
const ROMAN_UR: Record<string, string> = {
  sifar: '0', sifr: '0', sifir: '0', sufri: '0', ek: '1', aik: '1', yak: '1',
  do: '2', teen: '3', tin: '3', char: '4', chaar: '4', paanch: '5', panch: '5', paanj: '5',
  chhay: '6', chhe: '6', chhey: '6', che: '6', saat: '7', sat: '7', saath: '7',
  aath: '8', ath: '8', aat: '8', nau: '9', no: '9', nao: '9',
}
// Pashto — script and roman (KPK speakers often read numbers aloud in Pashto
// even inside an Urdu sentence). "نه" is 9 in Pashto AND the word "no" —
// in the digit-reading context the transcript IS the number, so mapping it
// to 9 is the right call there.
const PS_WORDS: Record<string, string> = {
  'صفر': '0', 'یو': '1', 'يو': '1', 'دوه': '2', 'درې': '3', 'څلور': '4',
  'پنځه': '5', 'شپږ': '6', 'اووه': '7', 'اته': '8', 'نه': '9',
}
const ROMAN_PS: Record<string, string> = {
  sifar: '0', yaw: '1', yo: '1', dwa: '2', dre: '3', tsalor: '4', calor: '4',
  pinza: '5', shpag: '6', spag: '6', owa: '7', awa: '7', ata: '8', na: '9',
}
const URDU_INDIC = '۰۱۲۳۴۵۶۷۸۹' // ۰-۹

/** Pull every digit the customer said, in order. */
export function digitsOf(transcript: string): string {
  let out = ''
  for (const word of transcript.split(/[\s,.;:،۔]+/)) {
    if (!word) continue
    const lower = word.toLowerCase()
    if (EN_WORDS[lower]) { out += EN_WORDS[lower]; continue }
    if (UR_WORDS[word]) { out += UR_WORDS[word]; continue }
    if (ROMAN_UR[lower]) { out += ROMAN_UR[lower]; continue }
    if (PS_WORDS[word]) { out += PS_WORDS[word]; continue }
    if (ROMAN_PS[lower]) { out += ROMAN_PS[lower]; continue }
    for (const ch of word) {
      if (ch >= '0' && ch <= '9') out += ch
      else if (ch >= '۰' && ch <= '۹') out += URDU_INDIC.indexOf(ch)
      else if (ch >= '٠' && ch <= '٩') out += ch.charCodeAt(0) - '٠'.charCodeAt(0)
    }
  }
  return out
}

/** Spoken "rural / آر" etc. → 'R', otherwise 'U'. */
export function ruCodeOf(transcript: string): 'U' | 'R' {
  const t = transcript.toLowerCase()
  return /\brural\b|\bar\b|\bآر\b|\bدهاتی\b|\bدیہاتی\b|\bکليوال\b|\bکلیوال\b/.test(t) ? 'R' : 'U'
}

/** 09146310750806 → "09 14631 0750806" (the printed grouping — 14 digits). */
export function formatRef(digits: string): string {
  return [digits.slice(0, 2), digits.slice(2, 7), digits.slice(7)].filter(Boolean).join(' ')
}

/** Spelled-out letters for the captcha code: "ay bee five" → "ab5". */
const LETTER_WORDS: Record<string, string> = {
  a: 'a', ay: 'a', b: 'b', be: 'b', bee: 'b', c: 'c', see: 'c', sea: 'c', cee: 'c',
  d: 'd', de: 'd', dee: 'd', e: 'e', ee: 'e', f: 'f', ef: 'f', eff: 'f',
  g: 'g', ge: 'g', gee: 'g', h: 'h', aitch: 'h', ech: 'h', i: 'i', eye: 'i',
  j: 'j', jay: 'j', k: 'k', kay: 'k', l: 'l', el: 'l', ell: 'l', m: 'm', em: 'm',
  n: 'n', en: 'n', o: 'o', ow: 'o', p: 'p', pe: 'p', pee: 'p', q: 'q', cue: 'q', queue: 'q',
  r: 'r', ar: 'r', are: 'r', s: 's', es: 's', ess: 's', t: 't', te: 't', tee: 't', tea: 't',
  u: 'u', you: 'u', v: 'v', ve: 'v', vee: 'v', we: 'v', w: 'w', x: 'x', ex: 'x', eks: 'x',
  y: 'y', why: 'y', z: 'z', zed: 'z', zee: 'z', double: '',
}

/** English letter names the way an Urdu speaker says them — whisper writes
 *  the Urdu script form. (کے/او are common Urdu words, but in the captcha
 *  step the whole transcript IS the code, so the overlap is safe.) */
const UR_LETTERS: Record<string, string> = {
  'اے': 'a', 'بی': 'b', 'سی': 'c', 'ڈی': 'd', 'ای': 'e', 'ایف': 'f',
  'جی': 'g', 'ایچ': 'h', 'آئی': 'i', 'جے': 'j', 'کے': 'k', 'ایل': 'l',
  'ایم': 'm', 'این': 'n', 'او': 'o', 'پی': 'p', 'کیو': 'q', 'آر': 'r',
  'ایس': 's', 'ٹی': 't', 'یو': 'u', 'وی': 'v', 'ڈبلیو': 'w', 'ایکس': 'x',
  'وائی': 'y', 'زی': 'z', 'زیڈ': 'z', 'زڈ': 'z',
}

export function captchaCharsOf(transcript: string): string {
  let out = ''
  let times = 0 // "double em" → mm, "triple three" → 333
  for (const word of transcript.split(/[\s,.;:،۔]+/)) {
    if (!word) continue
    const lower = word.toLowerCase()
    if (lower === 'double') { times = 2; continue }
    if (lower === 'triple') { times = 3; continue }
    let piece = ''
    if (LETTER_WORDS[lower] !== undefined) piece = LETTER_WORDS[lower]
    else if (UR_LETTERS[word]) piece = UR_LETTERS[word]
    else if (EN_WORDS[lower]) piece = EN_WORDS[lower]
    else if (UR_WORDS[word]) piece = UR_WORDS[word]
    else if (ROMAN_UR[lower]) piece = ROMAN_UR[lower]
    else if (PS_WORDS[word]) piece = PS_WORDS[word]
    else if (ROMAN_PS[lower]) piece = ROMAN_PS[lower]
    else { for (const ch of word) if (/[a-z0-9]/i.test(ch)) piece += ch }
    if (times > 0) { while (times-- > 0) out += piece } else out += piece
  }
  return out.toUpperCase()
}

/** Small whole/half numbers for "kitne ghante chalta hai?" — words in en/ur/roman. */
const SMALL_WORDS: Record<string, number> = {
  zero: 0, half: 0.5, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  'twenty one': 21, 'twenty two': 22, 'twenty three': 23, 'twenty four': 24,
  'صفر': 0, 'سفر': 0, 'آدھا': 0.5, 'ادھا': 0.5, 'ایک': 1, 'اک': 1, 'دو': 2, 'تین': 3,
  'چار': 4, 'پانچ': 5, 'چھے': 6, 'چھ': 6, 'سات': 7, 'آٹھ': 8, 'نو': 9, 'دس': 10,
  'گیارہ': 11, 'بارہ': 12, 'تیرہ': 13, 'چودہ': 14, 'پندرہ': 15, 'سولہ': 16,
  'سترہ': 17, 'اٹھارہ': 18, 'انیس': 19, 'بیس': 20, 'اکیس': 21, 'بائیس': 22,
  'تیئیس': 23, 'چوبیس': 24,
  sifar: 0, adha: 0.5, dedh: 1.5, dhai: 2.5, ek: 1, aik: 1, do: 2, teen: 3, char: 4,
  chaar: 4, paanch: 5, panch: 5, chhay: 6, chhe: 6, saat: 7, sat: 7, aath: 8, ath: 8,
  nau: 9, no: 9, das: 10, dasghante: 10, gyarah: 11, barah: 12, terah: 13,
  chaudah: 14, choda: 14, pandrah: 15, solah: 16, satrah: 17, atharah: 18,
  unnis: 19, unees: 19, bees: 20, ikkis: 21, bais: 22, teis: 23, chaubis: 24,
  tees: 30, tis: 30, chalis: 40, chalees: 40, paintalis: 45, pachas: 50,
  pachpan: 55, sath: 60, saath: 60, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  ghanta: -1, ghante: -1, hour: -1, hours: -1,
  // Pashto — script + roman. "نیم" = half like Urdu آدھا.
  'نیم': 0.5, 'نیمه': 0.5, 'یو': 1, 'يو': 1, 'دوه': 2, 'درې': 3, 'څلور': 4,
  'پنځه': 5, 'شپږ': 6, 'اووه': 7, 'اته': 8, 'نه': 9, 'لس': 10,
  'یولس': 11, 'دولس': 12, 'دیارلس': 13, 'څوارلس': 14, 'پنځه‌لسم': 15,
  'شپاړس': 16, 'اوه‌لسم': 17, 'اتلس': 18, 'نولسم': 19, 'شل': 20,
  'دېرش': 30, 'څلوېښت': 40, 'پنځوس': 50, 'شپېته': 60,
  yaw: 1, yo: 1, dwa: 2, dre: 3, tsalor: 4, calor: 4, pinza: 5, shpag: 6,
  spag: 6, owa: 7, awa: 7, ata: 8, na: 9, las: 10, yawlas: 11, dwolas: 12,
  dyarlas: 13, tswarlas: 14, pinzolas: 15, shparlas: 16, owelas: 17,
  atalas: 18, nolas: 19, shal: 20, dersh: 30, tsalwesht: 40, pinzos: 50,
  shpeta: 60, nim: 0.5,
}

/** Voice commands for taps — "haan" / "nahi" / "wapas" replace buttons. */
export type VoiceIntent = 'yes' | 'no' | 'back' | null

const YES_WORDS = new Set([
  'haan', 'han', 'hanji', 'jee', 'ji', 'bilkul', 'theek', 'thik', 'sahi', 'sahee',
  'yes', 'yeah', 'yep', 'ok', 'okay', 'confirm', 'correct', 'right',
  'ہاں', 'هاں', 'جی', 'ٹھیک', 'صحیح', 'بالکل',
  // Pashto — هو / بله / سمه ده (that's right)
  'هو', 'هوه', 'بله', 'سمه', 'ho', 'bala', 'sama',
])
const NO_WORDS = new Set([
  'nahi', 'nai', 'nay', 'nahin', 'na', 'galat', 'ghalat', 'no', 'nope', 'wrong',
  'نہیں', 'نہی', 'غلط', 'نا',
  // Pashto — نه (both "no" and the number 9; intent words win here because
  // this set is only read in the confirm step)
  'نهه', 'نه', 'غلطه',
])
const BACK_WORDS = new Set([
  'wapas', 'waps', 'peechay', 'pichay', 'peeche', 'back', 'cancel', 'chhodo', 'chodo', 'ruko', 'stop',
  'واپس', 'پیچھے', 'چھوڑو', 'رکو',
  // Pashto — بېرته / شاته / پرېږه
  'بېرته', 'شاته', 'پرېږه', 'berta', 'shata',
])

/** First intent word wins — "haan theek hai" → yes, "nahi wapas" → no. */
export function intentOf(transcript: string): VoiceIntent {
  for (const word of transcript.toLowerCase().split(/[\s,.;:،۔!؟?]+/)) {
    if (!word) continue
    if (YES_WORDS.has(word)) return 'yes'
    if (NO_WORDS.has(word)) return 'no'
    if (BACK_WORDS.has(word)) return 'back'
  }
  return null
}

/** "das ghante" / "دس گھنٹے" / "8 hours" / "8" → 8. null when no number heard. */
export function smallNumberOf(transcript: string): number | null {
  for (const word of transcript.toLowerCase().split(/[\s,.;:،۔]+/)) {
    if (!word) continue
    const n = SMALL_WORDS[word]
    if (n !== undefined && n >= 0) return n
    if (/^\d{1,3}(\.\d)?$/.test(word)) {
      const v = parseFloat(word)
      // The caller scales by unit (minutes/weekly → hours/day) and clamps to
      // 24 there — rejecting >24 here silently killed "30 min per week".
      if (v >= 0 && v <= 720) return v
    }
  }
  return null
}
