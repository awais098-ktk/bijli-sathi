/**
 * Bachat mashwaray (M6) — deterministic, grounded in the user's own breakdown.
 * Every tip carries its reason and a rough saving in units, or none when it
 * honestly can't estimate. Peak-hour advice follows §M6: the schedule is
 * data (with tariff applicability + last-updated), never hardcoded guesswork.
 */
import { getLang } from './strings'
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
const TIP_BOOK: { match: (en: string) => boolean; id: string; ur: string; en: string; f: number | null }[] = [
  { match: (en) => en.includes('ac') || en.includes('air condition'), id: 'ac-temp', f: 0.15,
    ur: 'اے سی کا تھرمو اسٹیٹ 26°C پر رکھیں اور دروازے کھڑکیاں بند رکھیں — ہر ڈگری کم کرنے پر اے سی کے یونٹس بڑھتے ہیں',
    en: 'Keep the AC thermostat at 26°C with doors and windows shut — every degree lower costs extra units' },
  { match: (en) => en.includes('fan') && !en.includes('exhaust'), id: 'fan-off', f: 0.2,
    ur: 'جس کمرے میں کوئی نہ ہو وہاں پنکھا بند رکھیں — خالی کمرے کا پنکھا مفت یونٹس خرچ کرتا ہے',
    en: 'Switch off fans in empty rooms — a fan in an empty room burns units for nothing' },
  { match: (en) => en.includes('fridge') || en.includes('freezer'), id: 'fridge-door', f: null,
    ur: 'فریج کا دروازہ کم کھولیں اور اسے دیوار سے فاصلے پر رکھیں — ٹھنڈک باہر نکلتی ہے تو کمپریسر زیادہ چلتا ہے',
    en: 'Open the fridge door less and keep it off the wall — escaping cold makes the compressor run longer' },
  { match: (en) => en.includes('energy saver') || en === 'tube light' || en === 'bulb', id: 'led-swap', f: 0.7,
    ur: 'پرانی روشنی کی جگہ ایل ای ڈی بلب لگوائیں — تقریباً 70% کم بجلی اسی روشنی میں',
    en: 'Swap old lights for LED bulbs — roughly 70% less power for the same light' },
  { match: (en) => en === 'led bulb' || en === 'led', id: 'lights-off', f: null,
    ur: 'دن بھر خالی کمرے کی لائٹ بند رکھیں — چھوٹا بلب بھی دن رات جلتا ہے تو یونٹس بنتے ہیں',
    en: 'Keep lights off in empty rooms — even a small bulb adds up running day and night' },
  { match: (en) => en.includes('geyser') || en.includes('water heater'), id: 'geyser-temp', f: 0.25,
    ur: 'گیزر درمیانی تاپ پر رکھیں اور استعمال کے بعد بند کریں — پورے دن آن رکھنا یونٹس جلتا ہے',
    en: 'Keep the geyser on medium and switch it off after use — running it all day burns units' },
  { match: (en) => en.includes('heater') && !en.includes('water'), id: 'heater-low', f: 0.2,
    ur: 'ہیٹر کم تاپ پر اور صرف بند کمرے میں چلائیں — کھلی جگہ پر ہیٹر بیکار چلتا رہتا ہے',
    en: 'Run the heater on low and only in closed rooms — in open space it runs for nothing' },
  { match: (en) => en.includes('iron'), id: 'iron-batch', f: null,
    ur: 'کپڑے ایک ہی بار میں جمع کر کے استری کریں — بار بار گرم ہونا زیادہ بجلی لیتا ہے',
    en: 'Iron clothes in one batch — reheating again and again costs more power' },
  { match: (en) => en.includes('motor') || en.includes('pump'), id: 'motor-tank', f: null,
    ur: 'ٹینکی اوور فلو نہ ہونے دیں — بہتا پانی بھی ضائع ہے اور موٹر کے یونٹس بھی',
    en: 'Don’t let the tank overflow — wasted water means wasted motor units too' },
  { match: (en) => en.includes('washing'), id: 'wash-full', f: null,
    ur: 'واشنگ مشین بھر کر چلائیں — آدھی مشین بھی اتنی ہی بجلی لیتی ہے',
    en: 'Run the washing machine full — a half load uses nearly the same power' },
  { match: (en) => en.includes('cooler'), id: 'cooler-air', f: null,
    ur: 'ایئر کولر کا پانی بھرا رکھیں اور کمرے میں ہوا کی نکاس رکھیں — بند کمرے میں کولر سست ہو جاتا ہے',
    en: 'Keep the air cooler filled and give the room an air outlet — in a sealed room it goes weak' },
  { match: (en) => en.includes('tv'), id: 'tv-off', f: null,
    ur: 'دیکھنے کے بعد ٹی وی بند کریں — اسٹینڈ بائی کی سرخ لائٹ بھی یونٹس لیتی ہے',
    en: 'Switch the TV off after watching — even the standby light eats units' },
  { match: (en) => en.includes('computer') || en.includes('laptop'), id: 'pc-sleep', f: null,
    ur: 'استعمال کے بعد کمپیوٹر بند یا سلیپ پر رکھیں — ساری رات آن رکھنا یونٹس بناتا ہے',
    en: 'Shut down or sleep the computer after use — running all night makes units' },
  { match: (en) => en.includes('kettle'), id: 'kettle-fill', f: null,
    ur: 'کیتلی میں اتنا ہی پانی ڈالیں جتنا چاہیے — زیادہ پانی ابالنا زیادہ بجلی ہے',
    en: 'Fill the kettle only as much as needed — boiling extra water wastes power' },
  { match: (en) => en.includes('dispenser'), id: 'dispenser-hot', f: 0.3,
    ur: 'ڈسپنسر کا گرم پانی بٹن بند رکھیں جب ضرورت نہ ہو — گرم رکھنے والی ٹینکی دن رات بجلی لیتی ہے',
    en: 'Keep the dispenser’s hot-water button off when unneeded — the hot tank drinks power all day' },
  { match: (en) => en.includes('router') || en.includes('wifi'), id: 'router-night', f: 0.3,
    ur: 'رات کو سوتے وقت روٹر بند کر دیں — چھوٹا ہے مگر چوبیس گھنٹے چلتا ہے',
    en: 'Switch the router off at night — it’s small but runs 24 hours' },
  { match: (en) => en.includes('microwave') || en.includes('oven') || en.includes('toaster'), id: 'oven-need', f: null,
    ur: 'اوون/مائیکروویو صرف ضرورت کے حساب سے چلائیں — ہر منٹ کا اپنا حساب ہے',
    en: 'Run the oven/microwave only as needed — every minute counts' },
]

const GENERIC_TIP_UR = 'دن کے وقت خالی کمرے کی لائٹ اور پنکھے بند رکھیں — چھوٹی عادتیں جمع ہو کر یونٹس بنتی ہیں'
const GENERIC_TIP_EN = 'Keep lights and fans off in empty rooms — small habits add up to units'

/** Units one appliance estimates per month (shared with the breakdown). */
export function applianceKwh(a: Pick<Appliance, 'watts' | 'qty' | 'hoursPerDay'>): number {
  return Math.round((a.watts ?? 0) * a.qty * a.hoursPerDay * 30 / 1000)
}

/** Effective Rs per unit — what this bill actually charged per kWh, taxes
 *  included. It's an average, not the marginal slab rate, so savings priced
 *  off it stay honest ("at your bill's average price"). Null when the bill
 *  has no usable units figure. */
export function unitRate(amountDue: number | null, units: number | null): number | null {
  if (amountDue != null && units != null && units > 0) return amountDue / units
  return null
}

/** Build the tips list for this meter's appliances — biggest eater first.
 *  Returns the appliance key each tip came from, so the UI can name it. */
export function tipsFor(appliances: Appliance[]): { tip: Tip; from: Appliance }[] {
  const out: { tip: Tip; from: Appliance }[] = []
  const seen = new Set<string>()
  const ranked = appliances
    .filter((a) => a.watts != null)
    .sort((x, y) => applianceKwh(y) - applianceKwh(x))
  const en = getLang() === 'en'
  for (const a of ranked) {
    const rule = TIP_BOOK.find((r) => r.match(a.en))
    if (!rule || seen.has(rule.id)) continue
    seen.add(rule.id)
    const est = applianceKwh(a)
    out.push({
      tip: { id: rule.id, text: en ? rule.en : rule.ur,
        savingUnits: rule.f != null ? Math.max(1, Math.round(est * rule.f)) : null },
      from: a,
    })
  }
  if (!out.length) out.push({
    tip: { id: 'generic', text: en ? GENERIC_TIP_EN : GENERIC_TIP_UR, savingUnits: null },
    from: appliances[0] ?? ({} as Appliance),
  })
  return out
}
