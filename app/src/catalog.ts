/**
 * Built-in typical-wattage catalog for common Pakistani household appliances.
 * Values are honest typicals — always labelled "معمول" (typical) in the UI and
 * overridable by the user's own stated watts. `cycling` marks appliances that
 * run on a duty cycle (compressor/thermostat), so their estimate is rougher.
 * `defaultHours` pre-fills the "kitne ghante chalta hai?" answer.
 */
export interface CatalogEntry {
  ur: string
  /** Pashto display name — optional, falls back to `ur`. */
  ps?: string
  watts: number
  cycling: boolean
  defaultHours: number
  aliases: string[]
  /** Fraction of stated "on" hours the appliance actually draws rated power —
   *  a fridge's compressor runs ~40% of the time it's plugged in. 1 = draws
   *  full watts whenever on. Absent means 1. */
  duty?: number
}

export const CATALOG: Record<string, CatalogEntry> = {
  'ceiling fan':      { ur: 'پنکھا', ps: 'پنکه',            watts: 75,   cycling: false, defaultHours: 10, aliases: ['fan', 'pankha', 'پنکھا', 'ceeling fan', 'پنکه', 'پنکهه'] },
  // Modern DC-motor fans draw a third of a regular fan — a real variant, not
  // a rounding difference, so it gets its own entry.
  'dc fan':           { ur: 'پنکھا (ڈی سی)', ps: 'پنکه (ډي سي)',     watts: 30,   cycling: false, defaultHours: 10, aliases: ['dc ceiling fan', 'dc pankha', 'ڈی سی پنکھا', 'dc fan'] },
  'inverter fridge':  { ur: 'فریج (انورٹر)', ps: 'فريج (انورټر)',     watts: 100,  cycling: true,  defaultHours: 10, duty: 0.3, aliases: ['inverter refrigerator', 'انورٹر فریج'] },
  'pedestal fan':     { ur: 'اسٹینڈ پنکھا', ps: 'سټينډ پنکه',      watts: 60,   cycling: false, defaultHours: 10, aliases: ['stand fan', 'bracket fan', 'table fan'] },
  'exhaust fan':      { ur: 'ایگزاسٹ فین', ps: 'ايګزاسټ فین',       watts: 25,   cycling: false, defaultHours: 6,  aliases: ['exhaust'] },
  'fridge':           { ur: 'فریج', ps: 'يخچال/فريج',             watts: 150,  cycling: true,  defaultHours: 10, duty: 0.4,  aliases: ['refrigerator', 'frij', 'فریج', 'deep fridge', 'يخچال', 'یخچال'] },
  'freezer':          { ur: 'فریزر', ps: 'فريزر',            watts: 150,  cycling: true,  defaultHours: 10, duty: 0.4,  aliases: ['deep freezer'] },
  'ac':               { ur: 'اے سی', ps: 'اې سي',            watts: 1800, cycling: true,  defaultHours: 6,  duty: 0.65, aliases: ['air conditioner', 'ac', 'a.c', 'ایسی', 'split', 'اې سي', 'اي سي'] },
  'ac 1 ton':         { ur: 'اے سی (ایک ٹن)', ps: 'اې سي (يو ټن)',    watts: 1200, cycling: true,  defaultHours: 6,  duty: 0.65, aliases: ['1 ton ac', 'ek ton ac', 'ac 1 ton'] },
  'ac 1.5 ton':       { ur: 'اے سی (ڈیڑھ ٹن)', ps: 'اې سي (ډېر ټن)',   watts: 1800, cycling: true,  defaultHours: 6,  duty: 0.65, aliases: ['1.5 ton ac', 'dedh ton ac', 'ac 1.5 ton', 'ac 1.5-ton', 'sawa ton ac'] },
  'ac 2 ton':         { ur: 'اے سی (دو ٹن)', ps: 'اې سي (دوه ټن)',     watts: 2400, cycling: true,  defaultHours: 6,  duty: 0.65, aliases: ['2 ton ac', 'do ton ac', 'ac 2 ton'] },
  // Inverter ACs modulate instead of cycling fully on/off — lower rated
  // draw AND a lower duty factor. These exist so "انورٹر اے سی" never gets
  // priced like a 2005 compressor.
  'inverter ac':         { ur: 'اے سی (انورٹر)', ps: 'اې سي (انورټر)',      watts: 1400, cycling: true, defaultHours: 6, duty: 0.55, aliases: ['inverter ac', 'inverter air conditioner', 'انورٹر اے سی'] },
  'inverter ac 1 ton':   { ur: 'اے سی انورٹر (ایک ٹن)', ps: 'اې سي انورټر (يو ټن)', watts: 1000, cycling: true, defaultHours: 6, duty: 0.55, aliases: ['inverter ac 1 ton', '1 ton inverter ac'] },
  'inverter ac 1.5 ton': { ur: 'اے سی انورٹر (ڈیڑھ ٹن)', ps: 'اې سي انورټر (ډېر ټن)', watts: 1400, cycling: true, defaultHours: 6, duty: 0.55, aliases: ['inverter ac 1.5 ton', '1.5 ton inverter ac', 'dedh ton inverter ac'] },
  'inverter ac 2 ton':   { ur: 'اے سی انورٹر (دو ٹن)', ps: 'اې سي انورټر (دوه ټن)',  watts: 1900, cycling: true, defaultHours: 6, duty: 0.55, aliases: ['inverter ac 2 ton', '2 ton inverter ac'] },
  'air cooler':       { ur: 'ایئر کولر', ps: 'اېر کولر',         watts: 180,  cycling: false, defaultHours: 10, aliases: ['cooler', 'room cooler', 'desert cooler'] },
  'led bulb':         { ur: 'ایل ای ڈی بلب', ps: 'اېل اي ډي بلب',     watts: 9,    cycling: false, defaultHours: 6,  aliases: ['led', 'led light', 'led lamp'] },
  'energy saver':     { ur: 'اینرجی سیور', ps: 'اينرجي سيور',       watts: 20,   cycling: false, defaultHours: 6,  aliases: ['saver', 'cfl', 'energy saver bulb'] },
  'tube light':       { ur: 'ٹیوب لائٹ', ps: 'ټيوب لايټ',         watts: 40,   cycling: false, defaultHours: 6,  aliases: ['tube', 'fluorescent'] },
  'bulb':             { ur: 'بلب', ps: 'بلب',              watts: 25,   cycling: false, defaultHours: 6,  aliases: ['light', 'light bulb', 'bub', 'څراغ'] },
  'tv':               { ur: 'ٹی وی', ps: 'ټي وي',            watts: 70,   cycling: false, defaultHours: 5,  aliases: ['television', 'led tv', 'lcd tv', 'led', 'تلویزیون', 'ټي وي'] },
  'washing machine':  { ur: 'واشنگ مشین', ps: 'کالي مینه',        watts: 500,  cycling: false, defaultHours: 1,  aliases: ['washer', 'washing', 'machine', 'کالي مینه', 'مينه'] },
  'iron':             { ur: 'استری', ps: 'اتو',            watts: 1000, cycling: false, defaultHours: 1,  aliases: ['istri', 'استری', 'press', 'اتو', 'استري'] },
  'water motor':      { ur: 'وٹر موٹر', ps: 'واټر موټر',          watts: 750,  cycling: false, defaultHours: 1,  aliases: ['motor', 'pump', 'water pump', 'monoblock', 'پمپ', 'موټر'] },
  'microwave':        { ur: 'مائیکروویو', ps: 'مايکروویو',        watts: 1200, cycling: false, defaultHours: 0.5, aliases: ['microwave oven'] },
  'electric kettle':  { ur: 'الیکٹرک کیتلی', ps: 'بجلي کېتلي',     watts: 1500, cycling: false, defaultHours: 0.5, aliases: ['kettle'] },
  'computer':         { ur: 'کمپیوٹر', ps: 'کمپيوټر',           watts: 200,  cycling: false, defaultHours: 6,  aliases: ['pc', 'desktop', 'desktop computer'] },
  'laptop':           { ur: 'لیپ ٹاپ', ps: 'لپ ټاپ',           watts: 65,   cycling: false, defaultHours: 6,  aliases: [] },
  'electric heater':  { ur: 'الیکٹرک ہیٹر', ps: 'بجلي هیټر',      watts: 1500, cycling: false, defaultHours: 4,  aliases: ['heater', 'room heater', 'blower heater', 'هیټر'] },
  'geyser':           { ur: 'گیزر', ps: 'ګيزر',             watts: 2000, cycling: false, defaultHours: 2,  aliases: ['electric geyser', 'water heater', 'instant geyser', 'ګيزر'] },
  'water dispenser':  { ur: 'واٹر ڈسپنسر', ps: 'واټر ډيسپنسر',       watts: 500,  cycling: true,  defaultHours: 4,  duty: 0.5,  aliases: ['dispenser'] },
  'toaster':          { ur: 'ٹوسٹر', ps: 'ټوسټر',            watts: 800,  cycling: false, defaultHours: 0.5, aliases: [] },
  'electric oven':    { ur: 'الیکٹرک اوون', ps: 'بجلي اوون',      watts: 1500, cycling: false, defaultHours: 0.5, aliases: ['oven', 'baking oven'] },
  'sewing machine':   { ur: 'سلائی مشین', ps: 'سلای ماشين',        watts: 100,  cycling: false, defaultHours: 1,  aliases: ['silai machine'] },
  'wifi router':      { ur: 'وائی فائی روٹر', ps: 'وائي فائي روټر',    watts: 10,   cycling: false, defaultHours: 24, aliases: ['router', 'internet router', 'wifi'] },
  // Chargers: the sticker's watts are the MAXIMUM output, not the draw — and
  // "plugged in all day" is not "charging all day". cycling marks the rough
  // estimate; the default is real charging time, not plugged-in time.
  'phone charger':    { ur: 'موبائل چارجر', ps: 'موبايل چارجر',      watts: 20,   cycling: true,  defaultHours: 3,  aliases: ['charger', 'mobile charger', 'fast charger', 'charging brick', 'adapter', 'vivo charger'] },
  'laptop charger':   { ur: 'لیپ ٹاپ چارجر', ps: 'لپ ټاپ چارجر',     watts: 65,   cycling: true,  defaultHours: 4,  aliases: ['laptop adapter', 'laptop charging'] },
  // A stabilizer is a pass-through device — its own draw is small, but it
  // sits plugged in 24/7 so it still shows on the bill.
  'voltage stabilizer': { ur: 'اسٹیبلائزر', ps: 'سټابلايزر',     watts: 30,   cycling: true,  defaultHours: 24, duty: 0.5, aliases: ['stabilizer', 'steblizer', 'stablizer', 'voltage regulator'] },
  // A UPS/inverter only draws real power while charging its batteries after
  // an outage — standby draw is small. cycling marks that duty cycle.
  'ups/inverter':     { ur: 'یو پی ایس/انورٹر', ps: 'يو پي اېس/انورټر',   watts: 150,  cycling: true,  defaultHours: 4,  duty: 0.5,  aliases: ['ups', 'inverter', 'homage', 'inverex', 'battery backup'] },
}

/** Duty-cycle factor for a name — 1 when the catalog has none. */
export function dutyOf(name: string): number {
  return matchCatalog(name)?.duty ?? 1
}

const _norm = (s: string) =>
  s.toLowerCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/s$/, '')

const _index: [string, CatalogEntry][] = Object.entries(CATALOG)
  .flatMap(([key, entry]) => [key, ...entry.aliases].map((alias): [string, CatalogEntry] => [_norm(alias), entry]))
  .sort((a, b) => b[0].length - a[0].length) // longest alias first — 'ac 1 5 ton' before 'ac'

/** The catalog's canonical English name for a matched name — 'fan' →
 *  'ceiling fan'. Null when the name isn't in the catalog. */
export function canonicalEn(name: string): string | null {
  const entry = matchCatalog(name)
  if (!entry) return null
  return Object.keys(CATALOG).find((k) => CATALOG[k] === entry) ?? null
}

/** Map a parsed/typed appliance name to a catalog entry; null when unknown.
 *  Exact alias hits win over fuzzy ones — otherwise 'inverter' would match
 *  the 'inverter ac …' aliases and become an air conditioner. Fuzzy matching
 *  is whole-WORD, not substring — 'press' must never match 'compressor'
 *  (a gas compressor is not an iron). */
export function matchCatalog(name: string): CatalogEntry | null {
  const n = _norm(name)
  for (const [alias, entry] of _index) if (n === alias) return entry
  const bounded = (phrase: string) => new RegExp(`(?:^| )${phrase}(?: |$)`)
  for (const [alias, entry] of _index) if (bounded(alias).test(n)) return entry
  for (const [alias, entry] of _index) if (n.length >= 3 && bounded(n).test(alias)) return entry
  return null
}
