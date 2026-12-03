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
  return /\brural\b|\bar\b|\bآر\b|\bدهاتی\b|\bدیہاتی\b/.test(t) ? 'R' : 'U'
}

/** 09146310750806 → "09 14631 0750806" (the printed grouping). */
export function formatRef(digits: string): string {
  return [digits.slice(0, 2), digits.slice(2, 7), digits.slice(7, 13)].filter(Boolean).join(' ')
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
    else if (EN_WORDS[lower]) piece = EN_WORDS[lower]
    else { for (const ch of word) if (/[a-z0-9]/i.test(ch)) piece += ch }
    if (times > 0) { while (times-- > 0) out += piece } else out += piece
  }
  return out.toUpperCase()
}
