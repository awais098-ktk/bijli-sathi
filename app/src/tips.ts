/**
 * Bachat mashwaray (M6) — deterministic, grounded in the user's own breakdown.
 * Every tip carries its reason and a rough saving in units, or none when it
 * honestly can't estimate. Peak-hour advice follows §M6: the schedule is
 * data (with tariff applicability + last-updated), never hardcoded guesswork.
 */
import { getLang } from './strings'
import { dutyOf } from './catalog'
import type { Appliance } from './storage'

export interface Tip {
  id: string
  text: string
  /** Rough saving in units/month, or null when it can't be estimated. */
  savingUnits: number | null
  /** Rough saving in rupees/month from peak shifting — units stay the same,
   *  the price drops. Null when it can't be estimated. */
  savingRs?: number | null
}

/**
 * Peak-hour guidance comes from the bill's own tariff_context (built backend-
 * side from notified IESCO schedules + NEPRA TOU rates — never hardcoded
 * here). Advice shows ONLY when the bill proves it is charged at peak and
 * off-peak rates; a slab-billed home pays the same rate at every hour, so
 * telling it to shift loads would be wrong.
 */
export interface PeakInfo {
  /** Display labels for this month's peak window, e.g. "5–9 PM" / "5 تا 9 بجے". */
  en: string
  ur: string
  ps: string
  /** Extra rupees per unit during peak, from the bill's matched tariff row.
   *  Null when the row didn't match — the tip then stays unpriced. */
  delta: number | null
}

interface _Row { id?: string; peak?: number; off_peak?: number }
interface _Season { months?: number[]; peak?: { start?: string; end?: string }[] }

function _h12(t: string): string {
  const h = parseInt((t || '').split(':')[0], 10)
  if (isNaN(h)) return t
  return String(h % 12 === 0 ? 12 : h % 12)
}

/** Peak info for TODAY's month from the saved bill's tariff context; null
 *  when the bill isn't TOU or no verified schedule exists. */
export function peakInfoFor(data: Record<string, unknown> | undefined): PeakInfo | null {
  const tc = data?.tariff_context as Record<string, any> | undefined
  if (!tc) return null
  const isTou = tc.billing?.kind === 'time_of_use' || tc.tou_rates?.match?.status === 'applies'
  if (!isTou) return null
  const ph = tc.peak_hours
  const seasons = Array.isArray(ph?.seasons) ? (ph.seasons as _Season[]) : []
  const month = new Date().getMonth() + 1
  const season = seasons.find((s) => Array.isArray(s.months) && s.months.includes(month))
  const w = season?.peak?.[0]
  if (!w?.start || !w.end) return null
  const rows = Array.isArray(tc.tou_rates?.rows) ? (tc.tou_rates.rows as _Row[]) : []
  const row = rows.find((r) => r.id === tc.tou_rates?.match?.row_id)
  const delta = row?.peak != null && row?.off_peak != null ? +(row.peak - row.off_peak).toFixed(2) : null
  const pm = (h: string) => `${_h12(h)} PM`
  return { en: `${pm(w.start)}–${pm(w.end)}`, ur: `${_h12(w.start)} تا ${_h12(w.end)} بجے`, ps: `${_h12(w.start)}–${_h12(w.end)} بجو`, delta }
}

/** Appliances whose run-TIME the user controls — shifting them out of peak
 *  doesn't cut units, it cuts the rate those units are billed at. */
export const PEAK_FLEX = /washing|washer|iron|istri|motor|pump|geyser|water heat|microwave|oven|kettle|charger|dispenser|toaster/i

/** Per-appliance advice. `f` = rough fraction of that appliance's monthly
 *  estimate the habit could save; null = honest "can't quantify". */
const TIP_BOOK: { match: (en: string) => boolean; id: string; ur: string; en: string; ps: string; f: number | null }[] = [
  { match: (en) => en.includes('ac') || en.includes('air condition'), id: 'ac-temp', f: 0.15,
    ur: 'اے سی کا تھرمو اسٹیٹ 26°C پر رکھیں اور دروازے کھڑکیاں بند رکھیں — ہر ڈگری کم کرنے پر اے سی کے یونٹس بڑھتے ہیں',
    en: 'Keep the AC thermostat at 26°C with doors and windows shut — every degree lower costs extra units',
    ps: 'د اې سي تيرموسټاټ په 26°C کې وساته او دروازې کړکۍ بندې وساته — هر درجه کموالی اې سي یونټونه ډېروي' },
  { match: (en) => en.includes('fan') && !en.includes('exhaust'), id: 'fan-off', f: 0.2,
    ur: 'جس کمرے میں کوئی نہ ہو وہاں پنکھا بند رکھیں — خالی کمرے کا پنکھا مفت یونٹس خرچ کرتا ہے',
    en: 'Switch off fans in empty rooms — a fan in an empty room burns units for nothing',
    ps: 'چېرته چې څوک نه وي هلته پنکه بنده کړه — د تشې خونې پنکه بې ګټې یونټونه سوځوي' },
  { match: (en) => en.includes('fridge') || en.includes('freezer'), id: 'fridge-door', f: 0.05,
    ur: 'فریج کا دروازہ کم کھولیں اور اسے دیوار سے فاصلے پر رکھیں — ٹھنڈک باہر نکلتی ہے تو کمپریسر زیادہ چلتا ہے',
    en: 'Open the fridge door less and keep it off the wall — escaping cold makes the compressor run longer',
    ps: 'د يخچال دروازه لږ پرانيږه او يې له دېوار سره لرې کړه — يخنتيا وتل کمپريسر ډېر چلوي' },
  { match: (en) => en.includes('energy saver') || en === 'tube light' || en === 'bulb', id: 'led-swap', f: 0.7,
    ur: 'پرانی روشنی کی جگہ ایل ای ڈی بلب لگوائیں — تقریباً 70% کم بجلی اسی روشنی میں',
    en: 'Swap old lights for LED bulbs — roughly 70% less power for the same light',
    ps: 'زوړه څراغونه له LED بلب سره بدل کړه — نږدې 70% کم برق په همدې رڼا' },
  { match: (en) => en === 'led bulb' || en === 'led', id: 'lights-off', f: 0.3,
    ur: 'دن بھر خالی کمرے کی لائٹ بند رکھیں — چھوٹا بلب بھی دن رات جلتا ہے تو یونٹس بنتے ہیں',
    en: 'Keep lights off in empty rooms — even a small bulb adds up running day and night',
    ps: 'د ورځې د تشې خونې څراغ بند کړه — واړه بلب هم شپه ورځ وي او یونټونه جوړوي' },
  { match: (en) => en.includes('geyser') || en.includes('water heater'), id: 'geyser-temp', f: 0.25,
    ur: 'گیزر درمیانی تاپ پر رکھیں اور استعمال کے بعد بند کریں — پورے دن آن رکھنا یونٹس جلتا ہے',
    en: 'Keep the geyser on medium and switch it off after use — running it all day burns units',
    ps: 'ګیزر منځوی تودوخې وساته او له کار وروسته بند کړه — ورځ چلول یونټونه سوځوي' },
  { match: (en) => en.includes('heater') && !en.includes('water'), id: 'heater-low', f: 0.2,
    ur: 'ہیٹر کم تاپ پر اور صرف بند کمرے میں چلائیں — کھلی جگہ پر ہیٹر بیکار چلتا رہتا ہے',
    en: 'Run the heater on low and only in closed rooms — in open space it runs for nothing',
    ps: 'هیټر کم تودوخه او يوازې په بندې خونه کې وګرځوه — په خلاصه ځای کې بې ګټې چليږي' },
  { match: (en) => en.includes('iron'), id: 'iron-batch', f: 0.15,
    ur: 'کپڑے ایک ہی بار میں جمع کر کے استری کریں — بار بار گرم ہونا زیادہ بجلی لیتا ہے',
    en: 'Iron clothes in one batch — reheating again and again costs more power',
    ps: 'کالي په يو وار راټولې استري کړه — بيا بيا ګرمول ډېره برق لري' },
  { match: (en) => en.includes('motor') || en.includes('pump'), id: 'motor-tank', f: 0.1,
    ur: 'ٹینکی اوور فلو نہ ہونے دیں — بہتا پانی بھی ضائع ہے اور موٹر کے یونٹس بھی',
    en: 'Don’t let the tank overflow — wasted water means wasted motor units too',
    ps: 'ټانک ته اوورفلو مه کوه — تویېدلې اوبه ضايع او د موټر یونټونه هم' },
  { match: (en) => en.includes('washing'), id: 'wash-full', f: 0.15,
    ur: 'واشنگ مشین بھر کر چلائیں — آدھی مشین بھی اتنی ہی بجلی لیتی ہے',
    en: 'Run the washing machine full — a half load uses nearly the same power',
    ps: 'واشنگ ماشين ډکه وګرځوه — نيما ماشين هم همدومره برق اخلي' },
  { match: (en) => en.includes('cooler'), id: 'cooler-air', f: 0.1,
    ur: 'ایئر کولر کا پانی بھرا رکھیں اور کمرے میں ہوا کی نکاس رکھیں — بند کمرے میں کولر سست ہو جاتا ہے',
    en: 'Keep the air cooler filled and give the room an air outlet — in a sealed room it goes weak',
    ps: 'د اېر کولر اوبه ډکې وساته او خونې ته د هوا وتل ورکړه — په بندې خونه کې کمزوری کېږي' },
  { match: (en) => en.includes('tv'), id: 'tv-off', f: 0.15,
    ur: 'دیکھنے کے بعد ٹی وی بند کریں — اسٹینڈ بائی کی سرخ لائٹ بھی یونٹس لیتی ہے',
    en: 'Switch the TV off after watching — even the standby light eats units',
    ps: 'کتلو وروسته ټي وي بند کړه — د سټينډ باي سپين څراغ هم یونټونه اخلي' },
  { match: (en) => en.includes('computer') || en.includes('laptop'), id: 'pc-sleep', f: 0.15,
    ur: 'استعمال کے بعد کمپیوٹر بند یا سلیپ پر رکھیں — ساری رات آن رکھنا یونٹس بناتا ہے',
    en: 'Shut down or sleep the computer after use — running all night makes units',
    ps: 'له کار وروسته کمپيوټر بند يا سلیپ کړه — شپه چلول یونټونه جوړوي' },
  { match: (en) => en.includes('kettle'), id: 'kettle-fill', f: 0.1,
    ur: 'کیتلی میں اتنا ہی پانی ڈالیں جتنا چاہیے — زیادہ پانی ابالنا زیادہ بجلی ہے',
    en: 'Fill the kettle only as much as needed — boiling extra water wastes power',
    ps: 'کېتلې کې همدومره اوبه واچوه څومره چې اړين دي — ډېرې اوبه يېلول ډېره برق ده' },
  { match: (en) => en.includes('dispenser'), id: 'dispenser-hot', f: 0.3,
    ur: 'ڈسپنسر کا گرم پانی بٹن بند رکھیں جب ضرورت نہ ہو — گرم رکھنے والی ٹینکی دن رات بجلی لیتی ہے',
    en: 'Keep the dispenser’s hot-water button off when unneeded — the hot tank drinks power all day',
    ps: 'چې اړتيا نه وي د ډيسپنسر ګرمو اوبو بټن بند وساته — ګرم ټانک شپه ورځ برق اخلي' },
  { match: (en) => en.includes('router') || en.includes('wifi'), id: 'router-night', f: 0.3,
    ur: 'رات کو سوتے وقت روٹر بند کر دیں — چھوٹا ہے مگر چوبیس گھنٹے چلتا ہے',
    en: 'Switch the router off at night — it’s small but runs 24 hours',
    ps: 'په شپه د ويده کېدو پر مهال روټر بند کړه — واړی دی خو 24 ساعته چليږي' },
  { match: (en) => en.includes('microwave') || en.includes('oven') || en.includes('toaster'), id: 'oven-need', f: 0.15,
    ur: 'اوون/مائیکروویو صرف ضرورت کے حساب سے چلائیں — ہر منٹ کا اپنا حساب ہے',
    en: 'Run the oven/microwave only as needed — every minute counts',
    ps: 'اوون/مايکروویو يوازې د اړتيا له مخې وګرځوه — هره دقيقة حساب لري' },
]

const GENERIC_TIP_UR = 'دن کے وقت خالی کمرے کی لائٹ اور پنکھے بند رکھیں — چھوٹی عادتیں جمع ہو کر یونٹس بنتی ہیں'
const GENERIC_TIP_EN = 'Keep lights and fans off in empty rooms — small habits add up to units'
const GENERIC_TIP_PS = 'د ورځې د تشې خونې څراغ او پنکه بنده وساته — واړې عادتونه راټولې یونټونه جوړوي'

/** Units one appliance estimates per month (shared with the breakdown).
 *  Duty-cycle appliances draw rated watts only part of their "on" time. */
export function applianceKwh(a: Pick<Appliance, 'watts' | 'qty' | 'hoursPerDay' | 'en' | 'duty'>): number {
  const duty = a.duty ?? dutyOf(a.en)
  return Math.round((a.watts ?? 0) * a.qty * a.hoursPerDay * 30 * duty / 1000)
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
 *  `peak` comes from the bill's tariff context; when present, each flexible
 *  appliance also gets a peak-shift tip priced at the peak/off-peak delta.
 *  Returns the appliance each tip came from, so the UI can name it. */
export function tipsFor(appliances: Appliance[], peak?: PeakInfo | null): { tip: Tip; from: Appliance }[] {
  const out: { tip: Tip; from: Appliance }[] = []
  const seen = new Set<string>()
  const ranked = appliances
    .filter((a) => a.watts != null)
    .sort((x, y) => applianceKwh(y) - applianceKwh(x))
  const l = getLang()
  const en = l === 'en'
  for (const a of ranked) {
    const rule = TIP_BOOK.find((r) => r.match(a.en))
    if (rule && !seen.has(rule.id)) {
      seen.add(rule.id)
      const est = applianceKwh(a)
      out.push({
        tip: { id: rule.id, text: en ? rule.en : l === 'ps' ? rule.ps : rule.ur,
          savingUnits: rule.f != null ? Math.max(1, Math.round(est * rule.f)) : null },
        from: a,
      })
    }
    if (peak && PEAK_FLEX.test(a.en)) {
      const kwh = applianceKwh(a)
      out.push({
        tip: {
          id: `peak-${a.id}`,
          text: en
            ? `Run the ${a.name} outside peak hours (${peak.en}) — every peak unit costs ${peak.delta != null ? `~Rs ${peak.delta}` : 'more'}`
            : l === 'ps'
            ? `${a.name} له پیک وخته (${peak.ps}) بهر وګرځوه — د پیک هر یونټ ${peak.delta != null ? `~${peak.delta} روپۍ` : 'ډېر'} ګران وي`
            : `${a.name} پیک وقت (${peak.ur}) کے علاوہ چلائیں — پیک کی ہر یونٹ ${peak.delta != null ? `~${peak.delta} روپے` : 'زیادہ'} مہنگی ہوتی ہے`,
          savingUnits: null,
          savingRs: peak.delta != null ? Math.max(1, Math.round(kwh * peak.delta)) : null,
        },
        from: a,
      })
    }
  }
  if (!out.length) out.push({
    tip: { id: 'generic', text: en ? GENERIC_TIP_EN : l === 'ps' ? GENERIC_TIP_PS : GENERIC_TIP_UR, savingUnits: null },
    from: appliances[0] ?? ({} as Appliance),
  })
  return out
}
