/**
 * Bachat mashwaray (M6) — deterministic, grounded in the user's own breakdown.
 * Every tip carries its reason and a rough saving in units, or none when it
 * honestly can't estimate. Peak-hour advice follows §M6: the schedule is
 * data (with tariff applicability + last-updated), never hardcoded guesswork.
 */
import type { Appliance } from './storage'

export interface Tip {
  id: string
  text: string
  /** Rough saving in units/month, or null when it can't be estimated. */
  savingUnits: number | null
}

/**
 * IESCO peak-hour schedule — only valid for TOU (time-of-use) tariffs.
 * Currently UNAVAILABLE: no verified schedule on hand, so per the
 * requirements the app gives NO peak-hour advice rather than a guessed one.
 * When a verified schedule exists, put it here with its date and the tariff
 * categories it applies to.
 */
export const PEAK_SCHEDULE: {
  appliesToCategories: string[]
  windows: { from: string; to: string }[]
  lastUpdated: string
} | null = null

/** Tariff codes that are billed by time-of-use — everything else gets no peak advice. */
const TOU_HINT = /tou|a-2|a-3|industrial|commercial/i

export function peakAdviceAvailable(consumerCategory: string | null | undefined): boolean {
  return PEAK_SCHEDULE != null && !!consumerCategory && TOU_HINT.test(consumerCategory)
}

/** Per-appliance advice. `f` = rough fraction of that appliance's monthly
 *  estimate the habit could save; null = honest "can't quantify". */
const TIP_BOOK: { match: (en: string) => boolean; id: string; text: string; f: number | null }[] = [
  { match: (en) => en.includes('ac') || en.includes('air condition'), id: 'ac-temp', f: 0.15,
    text: 'اے سی کا تھرمو اسٹیٹ 26°C پر رکھیں اور دروازے کھڑکیاں بند رکھیں — ہر ڈگری کم کرنے پر اے سی کے یونٹس بڑھتے ہیں' },
  { match: (en) => en.includes('fan') && !en.includes('exhaust'), id: 'fan-off', f: 0.2,
    text: 'جس کمرے میں کوئی نہ ہو وہاں پنکھا بند رکھیں — خالی کمرے کا پنکھا مفت یونٹس خرچ کرتا ہے' },
  { match: (en) => en.includes('fridge') || en.includes('freezer'), id: 'fridge-door', f: null,
    text: 'فریج کا دروازہ کم کھولیں اور اسے دیوار سے فاصلے پر رکھیں — ٹھنڈک باہر نکلتی ہے تو کمپریسر زیادہ چلتا ہے' },
  { match: (en) => en.includes('energy saver') || en === 'tube light' || en === 'bulb', id: 'led-swap', f: 0.7,
    text: 'پرانی روشنی کی جگہ ایل ای ڈی بلب لگوائیں — تقریباً 70% کم بجلی اسی روشنی میں' },
  { match: (en) => en === 'led bulb' || en === 'led', id: 'lights-off', f: null,
    text: 'دن بھر خالی کمرے کی لائٹ بند رکھیں — چھوٹا بلب بھی دن رات جلتا ہے تو یونٹس بنتے ہیں' },
  { match: (en) => en.includes('geyser') || en.includes('water heater'), id: 'geyser-temp', f: 0.25,
    text: 'گیزر درمیانی تاپ پر رکھیں اور استعمال کے بعد بند کریں — پورے دن آن رکھنا یونٹس جلتا ہے' },
  { match: (en) => en.includes('heater') && !en.includes('water'), id: 'heater-low', f: 0.2,
    text: 'ہیٹر کم تاپ پر اور صرف بند کمرے میں چلائیں — کھلی جگہ پر ہیٹر بیکار چلتا رہتا ہے' },
  { match: (en) => en.includes('iron'), id: 'iron-batch', f: null,
    text: 'کپڑے ایک ہی بار میں جمع کر کے استری کریں — بار بار گرم ہونا زیادہ بجلی لیتا ہے' },
  { match: (en) => en.includes('motor') || en.includes('pump'), id: 'motor-tank', f: null,
    text: 'ٹینکی اوور فلو نہ ہونے دیں — بہتا پانی بھی ضائع ہے اور موٹر کے یونٹس بھی' },
  { match: (en) => en.includes('washing'), id: 'wash-full', f: null,
    text: 'واشنگ مشین بھر کر چلائیں — آدھی مشین بھی اتنی ہی بجلی لیتی ہے' },
  { match: (en) => en.includes('cooler'), id: 'cooler-air', f: null,
    text: 'ایئر کولر کا پانی بھرا رکھیں اور کمرے میں ہوا کی نکاس رکھیں — بند کمرے میں کولر سست ہو جاتا ہے' },
  { match: (en) => en.includes('tv'), id: 'tv-off', f: null,
    text: 'دیکھنے کے بعد ٹی وی بند کریں — اسٹینڈ بائی کی سرخ لائٹ بھی یونٹس لیتی ہے' },
  { match: (en) => en.includes('computer') || en.includes('laptop'), id: 'pc-sleep', f: null,
    text: 'استعمال کے بعد کمپیوٹر بند یا سلیپ پر رکھیں — ساری رات آن رکھنا یونٹس بناتا ہے' },
  { match: (en) => en.includes('kettle'), id: 'kettle-fill', f: null,
    text: 'کیتلی میں اتنا ہی پانی ڈالیں جتنا چاہیے — زیادہ پانی ابالنا زیادہ بجلی ہے' },
  { match: (en) => en.includes('dispenser'), id: 'dispenser-hot', f: 0.3,
    text: 'ڈسپنسر کا گرم پانی بٹن بند رکھیں جب ضرورت نہ ہو — گرم رکھنے والی ٹینکی دن رات بجلی لیتی ہے' },
  { match: (en) => en.includes('router') || en.includes('wifi'), id: 'router-night', f: 0.3,
    text: 'رات کو سوتے وقت روٹر بند کر دیں — چھوٹا ہے مگر چوبیس گھنٹے چلتا ہے' },
  { match: (en) => en.includes('microwave') || en.includes('oven') || en.includes('toaster'), id: 'oven-need', f: null,
    text: 'اوون/مائیکروویو صرف ضرورت کے حساب سے چلائیں — ہر منٹ کا اپنا حساب ہے' },
]

const GENERIC_TIP: Tip = {
  id: 'generic',
  text: 'دن کے وقت خالی کمرے کی لائٹ اور پنکھے بند رکھیں — چھوٹی عادتیں جمع ہو کر یونٹس بنتی ہیں',
  savingUnits: null,
}

/** Units one appliance estimates per month (shared with the breakdown). */
export function applianceKwh(a: Pick<Appliance, 'watts' | 'qty' | 'hoursPerDay'>): number {
  return Math.round((a.watts ?? 0) * a.qty * a.hoursPerDay * 30 / 1000)
}

/** Build the tips list for this meter's appliances — biggest eater first.
 *  Returns the appliance key each tip came from, so the UI can name it. */
export function tipsFor(appliances: Appliance[]): { tip: Tip; from: Appliance }[] {
  const out: { tip: Tip; from: Appliance }[] = []
  const seen = new Set<string>()
  const ranked = appliances
    .filter((a) => a.watts != null)
    .sort((x, y) => applianceKwh(y) - applianceKwh(x))
  for (const a of ranked) {
    const rule = TIP_BOOK.find((r) => r.match(a.en))
    if (!rule || seen.has(rule.id)) continue
    seen.add(rule.id)
    const est = applianceKwh(a)
    out.push({
      tip: { id: rule.id, text: rule.text, savingUnits: rule.f != null ? Math.max(1, Math.round(est * rule.f)) : null },
      from: a,
    })
  }
  if (!out.length) out.push({ tip: GENERIC_TIP, from: appliances[0] ?? ({} as Appliance) })
  return out
}
