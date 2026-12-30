import { useCallback, useEffect, useRef, useState } from 'react'
import { appliancePhoto, applianceSpec, askVoice, health, isCaptcha, lookupBill, parseVoice, ttsAudio, uploadBillPhoto, type ApiError, type BillPayload, type ParsedAppliance } from './api'
import { CATALOG, canonicalEn, dutyOf, matchCatalog } from './catalog'
import { explainBill } from './explain'
import { avgRate, billSoFar, billTrend, lastBilledReading, marginalSaving, slabLadder, trendChange, verifyEnergyCharge, type SoFar, type SoFarFail } from './slabs'
import { captchaCharsOf, digitsOf, formatRef, intentOf, ruCodeOf, smallNumberOf } from './refparse'
import { speak } from './speak'
import { listen, speechSupported, type SpeechSession } from './speech'
import { applianceId, billKey, deleteBill, ensureUid, loadActiveBillKey, loadAppliances, loadBills, loadBudget, loadDisco, loadLang, loadNicknames, loadTheme, loadVoice, saveActiveBillKey, saveAppliances, saveBill, saveBudget, saveDisco, saveLang, saveNickname, saveTheme, saveVoice, type Appliance, type SavedBill } from './storage'
import { scheduleDueReminders } from './remind'
import { applianceKwh, peakInfoFor, tipsFor, unitRate, PEAK_FLEX } from './tips'
import { localAnswer } from './qa'
import { A, applyLang, C, DISCOS, discoName, EX, getLang, S, TABS, TP, U, type Lang } from './strings'

type Stage =
  | { name: 'home' }
  | { name: 'confirm'; digits: string; ru: 'U' | 'R' }
  | { name: 'fetching'; digits: string; ru: 'U' | 'R' }
  | { name: 'captcha'; digits: string; ru: 'U' | 'R'; sessionId: string; image: string; retry: boolean; resolved?: string }
  | { name: 'bill'; saved: SavedBill }
  | { name: 'photo' }
  | { name: 'error'; message: string }

type Tab = 'bill' | 'appliances' | 'tips'

export function App() {
  const [stage, setStage] = useState<Stage>({ name: 'home' })
  const [tab, setTab] = useState<Tab>('bill')
  const [listening, setListening] = useState(false)
  const [partial, setPartial] = useState('')
  const [typed, setTyped] = useState('')
  const [bills, setBills] = useState<SavedBill[]>([])
  const [appliances, setAppliances] = useState<Appliance[]>([])
  // The bill "units" is about — the one the customer last opened.
  const [activeBill, setActiveBill] = useState<string | null>(loadActiveBillKey())
  const [disco, setDiscoState] = useState(loadDisco())
  const setDisco = useCallback((d: string) => { setDiscoState(d); saveDisco(d) }, [])
  // The language toggle swaps every string set at once via live bindings.
  const [lang, setLangState] = useState<Lang>(() => { const l = loadLang(); applyLang(l); return l })
  const [uid] = useState(ensureUid)
  const [menuOpen, setMenuOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [voice, setVoice] = useState<string | null>(loadVoice)
  const [previewing, setPreviewing] = useState<string | null>(null)
  const previewAudio = useRef<HTMLAudioElement | null>(null)
  const pickVoice = useCallback((v: string | null) => { saveVoice(v); setVoice(v) }, [])
  const previewVoice = useCallback(async (v: string) => {
    previewAudio.current?.pause()
    setPreviewing(v)
    const blob = await ttsAudio(S.voiceSample, getLang(), v)
    if (!blob) { setPreviewing(null); return }
    const audio = new Audio(URL.createObjectURL(blob))
    audio.onended = () => { URL.revokeObjectURL(audio.src); if (previewAudio.current === audio) previewAudio.current = null; setPreviewing(null) }
    previewAudio.current = audio
    try { await audio.play() } catch { setPreviewing(null) }
  }, [])
  // Dark by default; "bright" swaps every --var via [data-theme='light'].
  const [theme, setThemeState] = useState<'dark' | 'light'>(() => {
    const t = loadTheme()
    document.documentElement.dataset.theme = t
    return t
  })
  const setTheme = useCallback((t: 'dark' | 'light') => {
    document.documentElement.dataset.theme = t
    saveTheme(t)
    setThemeState(t)
  }, [])
  const setLang = useCallback((l: Lang) => { applyLang(l); saveLang(l); setLangState(l) }, [])
  useEffect(() => {
    document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl'
    document.documentElement.lang = lang
  }, [lang])
  const [wakeNote, setWakeNote] = useState(false)
  const [nicks, setNicks] = useState<Record<string, string>>(loadNicknames)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoErr, setPhotoErr] = useState('')
  const [nickEdit, setNickEdit] = useState<string | null>(null)
  const [nickVal, setNickVal] = useState('')
  const session = useRef<SpeechSession | null>(null)

  /** What to call a meter — the family nickname when set, else the ref. */
  const meterName = useCallback((ref: string) => nicks[ref] ?? refLabel(ref), [nicks])

  useEffect(() => {
    const bs = loadBills()
    let apps = loadAppliances()
    // Pre-meter appliances (saved before appliances became per-reference):
    // assume they belong to the oldest bill's meter — the one in use first.
    const oldest = bs[bs.length - 1]?.refNumber
    if (oldest && apps.some((a) => !a.refNumber)) {
      apps = saveAppliances(apps.map((a) => a.refNumber ? a : { ...a, refNumber: oldest }))
    }
    setBills(bs)
    setAppliances(apps)
    bs.forEach((b) => void scheduleDueReminders(b))
  }, [])

  // Wake the (possibly sleeping free-tier) backend as soon as the app opens.
  useEffect(() => {
    let tries = 0
    const ping = async () => {
      const ok = await health()
      if (!ok && ++tries < 3) { setWakeNote(true); setTimeout(ping, 3000) }
      else if (ok) setWakeNote(false)
    }
    void ping()
  }, [])

  const toConfirm = useCallback((transcript: string) => {
    const digits = digitsOf(transcript)
    setPartial('')
    if (!digits) { setStage({ name: 'error', message: S.noDigits }); return }
    setStage({ name: 'confirm', digits, ru: ruCodeOf(transcript) })
  }, [])

  const toggleMic = useCallback(() => {
    if (listening) { session.current?.stop(); setListening(false); return }
    if (!speechSupported) { setStage({ name: 'error', message: S.noSpeech }); return }
    const s = listen(getLang(), setPartial,
      'The speaker reads a 14-digit electricity bill reference number in Urdu or English, digit by digit or as groups.',
      22_000)
    session.current = s
    setListening(true)
    void s.done.then((out) => {
      setListening(false)
      if (out.text.trim()) toConfirm(out.text)
      else setStage({ name: 'error', message: S.micErrors[out.error ?? 'heard-nothing'] })
    })
  }, [listening, toConfirm])

  const submitTyped = useCallback(() => {
    if (!typed.trim()) return
    const digits = digitsOf(typed)
    if (digits.length !== 14) { setStage({ name: 'error', message: S.errors.invalid_reference_typed }); return }
    setTyped('')
    setStage({ name: 'confirm', digits, ru: 'U' })
  }, [typed])

  // One lookup at a time — a second submit (mic auto-send + tap, double-tap)
  // would pop the parked session and flash a bogus "session expired" error.
  const inFlight = useRef(false)

  const fetchBill = useCallback(async (digits: string, ru: 'U' | 'R', sessionId?: string, captchaAnswer?: string) => {
    if (inFlight.current) return
    inFlight.current = true
    if (!sessionId) setStage({ name: 'fetching', digits, ru })
    try {
      const payload = await lookupBill(digits, ru, sessionId, captchaAnswer, disco)
      if (isCaptcha(payload)) {
        setStage({ name: 'captcha', digits, ru, sessionId: payload.session_id, image: payload.captcha_image,
          retry: payload.code === 'captcha_retry', resolved: payload.resolved_reference ?? undefined })
        return
      }
      const canonical = payload.reference_number ?? digits
      const updated = saveBill(canonical, payload)
      setBills(updated)
      const saved = updated.find((b) => b.refNumber === canonical && b.bill.month === payload.bill.month)!
      setActiveBill(billKey(saved))
      saveActiveBillKey(billKey(saved))
      void scheduleDueReminders(saved)
      setStage({ name: 'bill', saved })
    } catch (err) {
      const e = err as ApiError
      setStage({ name: 'error', message: S.errors[e.code] ?? e.detail ?? S.errors.generic })
    } finally {
      inFlight.current = false
    }
  }, [disco])

  // Paper-bill fallback — photo/scan/PDF through the same extraction.
  const uploadPhoto = useCallback(async (f: File) => {
    setPhotoBusy(true)
    setPhotoErr('')
    try {
      const payload = await uploadBillPhoto(f)
      const ref = photoKeyOf(payload)
      const updated = saveBill(ref, payload)
      setBills(updated)
      const saved = updated.find((b) => b.refNumber === ref && b.bill.month === payload.bill.month) ?? updated[0]
      setActiveBill(billKey(saved))
      saveActiveBillKey(billKey(saved))
      setStage({ name: 'bill', saved })
    } catch (err) {
      const e = err as ApiError
      setPhotoErr(S.errors[e.code] ?? e.detail ?? S.errors.generic)
    } finally {
      setPhotoBusy(false)
    }
  }, [])

  // Greet on open — "ref number boliye" without any tap. Browsers may block
  // autoplay before the first gesture: if the voice couldn't play, the very
  // first tap anywhere delivers the greeting instead (then never again).
  useEffect(() => {
    let greeted = false
    const onFirstTap = () => {
      let speaking = false
      try { speaking = speechSynthesis.speaking } catch { /* no Web Speech here */ }
      if (!greeted && !speaking) { greeted = true; void speak(S.greet) }
    }
    void speak(S.greet).then((played) => {
      greeted = played
      if (!played) window.addEventListener('pointerdown', onFirstTap, { once: true })
    })
    return () => window.removeEventListener('pointerdown', onFirstTap)
  }, [])

  // The app talks — announce each screen change in Urdu.
  const firstScreen = useRef(true)
  useEffect(() => {
    // The greeting already covers the first home screen — don't speak twice.
    if (firstScreen.current && stage.name === 'home') { firstScreen.current = false; return }
    firstScreen.current = false
    switch (stage.name) {
      case 'home':
        speak(S.micCta)
        break
      case 'confirm':
        speak(`${S.isThisRight} ${stage.digits.split('').join(' ')}`)
        break
      case 'captcha':
        speak(C.title)
        break
      case 'bill': {
        const b = stage.saved.bill
        const name = String(stage.saved.data?.customer_name ?? '')
        speak(`${name ? `${name} — ` : ''}${S.yourBill} — ${b.amount_due_pkr ?? ''} ${S.rupees} — ${S.dueDate} ${b.due_date ?? ''}${b.units_kwh != null ? ` — ${S.units} ${b.units_kwh}` : ''}${b.payable_after_due_pkr != null ? ` — ${S.afterDueLabel} ${b.payable_after_due_pkr}` : ''}`)
        break
      }
      case 'error':
        speak(stage.message)
        break
    }
  }, [stage])

  return <div className="app">
    <header className="top">
      <span className="logo" aria-hidden="true">🏠</span>
      <div className="top-txt">
        <h1>{S.appName}</h1>
        <p className="tagline">{S.tagline}</p>
      </div>
      <button type="button" className="lang-pill" onClick={() =>
        setLang(lang === 'ur' ? 'en' : lang === 'en' ? 'ps' : 'ur')}>
        {lang === 'ur' ? 'EN' : lang === 'en' ? 'پښتو' : 'اردو'}</button>
      <button type="button" className="gear" aria-label={S.menu} onClick={() => setMenuOpen(true)}>☰</button>
      {wakeNote && <p className="wake">{S.waking}</p>}
    </header>

    {tab === 'bill' && stage.name === 'home' && <>
      <section className="hero">
        <p className="hero-title">{S.heroTitle}</p>
        <p className="hero-sub">{S.heroSub}</p>
        <HeroArt/>
      </section>
      <section className="mic-card">
        <label className="disco-pick">
          <span className="disco-label">{S.discoLabel}</span>
          <select value={disco} onChange={(e) => setDisco(e.currentTarget.value)}>
            {DISCOS.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <div className="mic-wrap">
          <WaveBars/>
          <button type="button" className={`mic mic-round${listening ? ' is-live' : ''}`} onClick={toggleMic}
            aria-label={listening ? S.stop : S.micCta}>
            <span className="mic-icon">{listening ? '◼' : '🎙'}</span>
          </button>
          <WaveBars/>
        </div>
        <p className="mic-cta">{listening ? S.listening : S.micCta}</p>
        <p className="mic-sub">{listening ? S.listeningHint : S.micHint}</p>
        {partial && <p className="partial">“{partial}”</p>}
        <div className="typed hero-typed">
          <div className="typed-row">
            <input id="ref" dir="ltr" inputMode="numeric" placeholder={S.typePlaceholder} value={typed}
              onChange={(e) => setTyped(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && submitTyped()}/>
            <button type="button" onClick={submitTyped} disabled={!typed.trim()}>✓</button>
          </div>
        </div>
      </section>
      {bills.length > 0 && <p className="ok-strip">✓ {S.infoOk}</p>}
      {bills.length > 0 && (() => {
        const last = bills[0]
        return <button type="button" className="lastbill" onClick={() => {
          setActiveBill(billKey(last)); saveActiveBillKey(billKey(last)); setStage({ name: 'bill', saved: last })
        }}>
          <span className="lastbill-title">{S.lastBill} · <span dir="ltr">{last.bill.month ?? ''}</span></span>
          <span className="lastbill-stats">
            <span className="lb-cell"><strong dir="ltr">{last.bill.units_kwh ?? '—'}</strong><small>{S.units}</small></span>
            <span className="lb-cell"><strong dir="ltr">{last.bill.amount_due_pkr != null ? last.bill.amount_due_pkr.toLocaleString('en-PK') : '—'}</strong><small>{S.rupees}</small></span>
            <span className="lb-cell"><strong dir="ltr">{last.bill.due_date ?? '—'}</strong><small>{S.dueDate}</small></span>
          </span>
          <span className="lastbill-view">{S.viewBill}</span>
        </button>
      })()}
      <div className="quick-head"><h3>{S.quickActions}</h3><small>{discoName(disco)}</small></div>
      <div className="quick-grid">
        <button type="button" className="qtile" onClick={() => setTab('tips')}>
          <span className="qtile-ic qic-green">💡</span><span>{S.quickTips}</span></button>
        <button type="button" className="qtile" onClick={() => setTab('appliances')}>
          <span className="qtile-ic qic-blue">🔌</span><span>{S.quickAppliances}</span></button>
        <button type="button" className={`qtile${photoBusy ? ' is-busy' : ''}`}
          onClick={() => setStage({ name: 'photo' })}>
          <span className="qtile-ic qic-amber">📷</span><span>{photoBusy ? S.photoWait : S.quickPhoto}</span>
        </button>
        <button type="button" className="qtile" onClick={() => {
          if (bills[0]) { setActiveBill(billKey(bills[0])); saveActiveBillKey(billKey(bills[0])); setStage({ name: 'bill', saved: bills[0] }) }
        }}>
          <span className="qtile-ic qic-purple">💬</span><span>{S.quickAsk}</span></button>
      </div>
      <p className="hint" style={{ textAlign: 'center' }}>{S.photoHint}</p>
      {photoErr && <p className="warn">{photoErr}</p>}
      {bills.length > 0 && <details className="saved saved-dd">
        <summary><span>{S.myBills}</span><span className="dd-count">{bills.length}</span></summary>
        <div className="saved-list">
        {bills.map((b) => <div key={`${b.refNumber}-${b.bill.month}`} className="saved-row">
          {nickEdit === b.refNumber
            ? <div className="nick-edit">
                <input autoFocus dir="auto" placeholder={S.nickPlaceholder} value={nickVal}
                  onChange={(e) => setNickVal(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setNicks(saveNickname(b.refNumber, nickVal)); setNickEdit(null)
                    }
                  }}/>
                <button type="button" onClick={() => {
                  setNicks(saveNickname(b.refNumber, nickVal)); setNickEdit(null)
                }}>{S.nickSave}</button>
              </div>
            : <>
              <button type="button" className="saved-item"
                onClick={() => { setActiveBill(billKey(b)); saveActiveBillKey(billKey(b)); setStage({ name: 'bill', saved: b }) }}>
                <strong>{nicks[b.refNumber] ?? b.bill.month ?? '—'}</strong>
                {b.data?.customer_name ? <em className="saved-name">{String(b.data.customer_name)}</em> : null}
                <span>{b.bill.amount_due_pkr != null ? `${b.bill.amount_due_pkr} ${S.rupees}` : ''}</span>
                <small dir="ltr">{nicks[b.refNumber] ? `${b.bill.month ?? ''} · ${refLabel(b.refNumber)}` : refLabel(b.refNumber)}</small>
                {b.disco && b.disco !== 'iesco' && <small dir="auto" className="saved-disco">{discoName(b.disco)}</small>}
              </button>
              <button type="button" className="nick-btn" aria-label="نام"
                onClick={() => { setNickEdit(b.refNumber); setNickVal(nicks[b.refNumber] ?? '') }}>✎</button>
              <button type="button" className="nick-btn del-btn" aria-label={S.delBill}
                onClick={() => {
                  if (!window.confirm(S.delConfirm)) return
                  const next = deleteBill(b.refNumber, b.bill.month)
                  setBills(next)
                  if (activeBill === billKey(b)) { setActiveBill(next[0] ? billKey(next[0]) : null); saveActiveBillKey(next[0] ? billKey(next[0]) : '') }
                }}>🗑</button>
            </>}
        </div>)}
        </div>
      </details>}
    </>}

    {tab === 'bill' && stage.name === 'confirm' && <ConfirmView digits={stage.digits} ru={stage.ru}
      onDigits={(d) => setStage({ name: 'confirm', digits: d, ru: stage.ru })}
      onRu={(r) => setStage({ name: 'confirm', digits: stage.digits, ru: r })}
      onConfirm={() => void fetchBill(stage.digits, stage.ru)}
      onCancel={() => setStage({ name: 'home' })}/>}

    {tab === 'bill' && stage.name === 'fetching' && <section className="card center">
      <div className="skel-card" aria-hidden="true">
        <div className="skel-line w40"/><div className="skel-line w80"/>
        <div className="skel-line w60"/><div className="skel-line w70"/>
      </div>
      <h2>{S.fetching}</h2>
      <p className="hint">{S.fetchingHint}</p>
      <div className="ref-big small" dir="ltr">{formatRef(stage.digits)}</div>
    </section>}

    {tab === 'bill' && stage.name === 'captcha' && <CaptchaView digits={stage.digits} ru={stage.ru} sessionId={stage.sessionId}
      image={stage.image} retry={stage.retry} resolved={stage.resolved}
      onSubmit={(answer) => void fetchBill(stage.digits, stage.ru, stage.sessionId, answer)}
      onCancel={() => setStage({ name: 'home' })}/>}

    {tab === 'bill' && stage.name === 'photo' && <>
      <div className="page-head">
        <button type="button" className="page-head-back" aria-label={S.back}
          onClick={() => setStage({ name: 'home' })}>‹</button>
        <div className="page-head-txt">
          <p className="page-head-title">{S.quickPhoto}</p>
          <p className="page-head-sub">{S.photoSub}</p>
        </div>
      </div>
      <section className="card">
        <div className="cap-hero">
          <div className="cap-phone" aria-hidden="true"/>
          <p className="cap-title">{S.photoTitle}</p>
          <p className="cap-sub">{S.photoSub}</p>
        </div>
        <div className="cap-actions">
          <label className={`cap-btn cam${photoBusy ? ' is-busy' : ''}`}>
            {photoBusy ? S.photoWait : S.openCam}
            <input type="file" accept="image/*" capture="environment" hidden disabled={photoBusy}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (f) void uploadPhoto(f)
              }}/>
          </label>
          <label className={`cap-btn up${photoBusy ? ' is-busy' : ''}`}>
            ⬆️ {S.uploadFileBtn}
            <input type="file" accept="image/*,application/pdf" hidden disabled={photoBusy}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (f) void uploadPhoto(f)
              }}/>
          </label>
          {photoBusy && <div className="spinner small" aria-hidden="true"/>}
          {photoErr && <p className="warn">{photoErr}</p>}
          <button type="button" className="ghost" onClick={() => setStage({ name: 'home' })}>{S.back}</button>
        </div>
      </section>
    </>}

    {tab === 'bill' && stage.name === 'bill' && <BillView saved={stage.saved} bills={bills} appliances={appliances}
      meterName={meterName} onBack={() => setStage({ name: 'home' })}/>}

    {tab === 'bill' && stage.name === 'error' && <section className="card center">
      <div className="err-icon" aria-hidden="true">!</div>
      <p className="err-text">{stage.message}</p>
      <div className="actions">
        <button type="button" className="primary" onClick={() => setStage({ name: 'home' })}>{S.tryAgain}</button>
      </div>
    </section>}

    {tab === 'appliances' && <AppliancesScreen appliances={appliances} setAppliances={setAppliances}
      bills={bills} activeBillKey={activeBill} meterName={meterName}
      onPickBill={(key) => { setActiveBill(key); saveActiveBillKey(key) }} />}
    {tab === 'tips' && <TipsScreen appliances={appliances} bills={bills} activeKey={activeBill} meterName={meterName} />}

    <nav className="tabs" aria-label="main">
      <button type="button" className={`tab${tab === 'bill' && stage.name === 'home' ? ' is-on' : ''}`}
        onClick={() => { setTab('bill'); setStage({ name: 'home' }) }}>{S.homeTab}</button>
      {(['bill', 'appliances', 'tips'] as const).map((t) =>
        <button key={t} type="button"
          className={`tab${tab === t && !(t === 'bill' && stage.name === 'home') ? ' is-on' : ''}`}
          onClick={() => setTab(t)}>{TABS[t]}</button>)}
    </nav>

    {menuOpen && <div className="sheet-bg" onClick={() => setMenuOpen(false)}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <h3>{S.menu}</h3>
        <div className="sheet-row">
          <span>🌐 {S.language}</span>
          <div className="seg">
            <button type="button" className={lang === 'ur' ? 'is-on' : ''}
              onClick={() => setLang('ur')}>اردو</button>
            <button type="button" className={lang === 'en' ? 'is-on' : ''}
              onClick={() => setLang('en')}>English</button>
            <button type="button" className={lang === 'ps' ? 'is-on' : ''}
              onClick={() => setLang('ps')}>پښتو</button>
          </div>
        </div>
        <div className="sheet-row">
          <span>{theme === 'dark' ? '🌙' : '☀️'} {S.theme}</span>
          <div className="seg">
            <button type="button" className={theme === 'dark' ? 'is-on' : ''}
              onClick={() => setTheme('dark')}>{S.themeDark}</button>
            <button type="button" className={theme === 'light' ? 'is-on' : ''}
              onClick={() => setTheme('light')}>{S.themeLight}</button>
          </div>
        </div>
        <div className="sheet-row voice-block">
          <span>🔊 {S.voiceLabel}</span>
          <div className="voice-list">
            <p className="hint">{S.voicePick}</p>
            {VOICES.map((v) => <div key={v} className={`voice-row${voice === v ? ' is-on' : ''}`}>
              <button type="button" className="voice-play" disabled={previewing === v}
                onClick={() => void previewVoice(v)}>
                {previewing === v ? '…' : '▶'}
              </button>
              <button type="button" className="voice-name" dir="ltr"
                onClick={() => pickVoice(v)}>{v}</button>
            </div>)}
            {voice && <button type="button" className="voice-name voice-reset"
              onClick={() => pickVoice(null)}>nova ({getLang() === 'en' ? 'default' : getLang() === 'ps' ? 'ډیفالټ' : 'ڈیفالٹ'})</button>}
          </div>
        </div>
        <button type="button" className="menu-item"
          onClick={() => { setMenuOpen(false); setGuideOpen(true) }}>
          ❓ {S.guide}<span className="chev" aria-hidden="true">›</span>
        </button>
        <div className="sheet-row">
          <span>🆔 {S.yourId}</span>
          <code className="uid" dir="ltr">{uid}</code>
        </div>
      </div>
    </div>}

    {guideOpen && <div className="sheet-bg" onClick={() => setGuideOpen(false)}>
      <div className="sheet guide" onClick={(e) => e.stopPropagation()}>
        <h3>{S.guideTitle}</h3>
        <p className="guide-intro">{S.guideIntro}</p>
        <ol className="guide-steps">
          {S.guideSteps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
        <button type="button" className="primary" style={{ width: '100%' }}
          onClick={() => setGuideOpen(false)}>{S.close}</button>
      </div>
    </div>}
  </div>
}

/** Confirm by voice or tap — "haan/theek hai" fetches, "nahi/wapas" repeats,
 *  and saying new digits replaces the number outright. */
function WaveBars() {
  return <span className="waves" aria-hidden="true">
    <i/><i/><i/><i/><i/>
  </span>
}

function HeroArt() {
  return <svg className="hero-art" viewBox="0 0 360 110" aria-hidden="true">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#7dd3fc"/><stop offset="1" stopColor="#e0f2fe"/>
      </linearGradient>
      <linearGradient id="panel" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#1e40af"/><stop offset="1" stopColor="#3b82f6"/>
      </linearGradient>
    </defs>
    <rect width="360" height="110" fill="url(#sky)"/>
    <circle cx="312" cy="24" r="16" fill="#fde047" stroke="#facc15" stroke-width="3"/>
    <path d="M0 78 Q60 52 120 74 T240 70 T360 76 V110 H0 Z" fill="#86efac" opacity=".55"/>
    <path d="M0 88 Q80 66 180 84 T360 86 V110 H0 Z" fill="#4ade80" opacity=".7"/>
    {/* house */}
    <rect x="118" y="58" width="78" height="46" rx="3" fill="#fef9c3" stroke="#d6c26a" stroke-width="1.5"/>
    <polygon points="112,58 157,32 202,58" fill="#b45309"/>
    <polygon points="157,32 202,58 190,58 157,38 124,58" fill="#92400e" opacity=".3"/>
    {/* solar panels on roof */}
    <g transform="rotate(23 150 46)">
      <rect x="128" y="40" width="40" height="14" rx="1.5" fill="url(#panel)" stroke="#1e3a8a" stroke-width="1"/>
      <line x1="141" y1="40" x2="141" y2="54" stroke="#bfdbfe" stroke-width="1"/>
      <line x1="154" y1="40" x2="154" y2="54" stroke="#bfdbfe" stroke-width="1"/>
      <line x1="128" y1="47" x2="168" y2="47" stroke="#bfdbfe" stroke-width="1"/>
    </g>
    {/* door + window */}
    <rect x="148" y="76" width="16" height="28" rx="2" fill="#78350f"/>
    <circle cx="160" cy="90" r="1.4" fill="#fef3c7"/>
    <rect x="128" y="68" width="14" height="14" rx="1.5" fill="#bae6fd" stroke="#7dd3fc" stroke-width="1.5"/>
    <rect x="172" y="68" width="14" height="14" rx="1.5" fill="#bae6fd" stroke="#7dd3fc" stroke-width="1.5"/>
    {/* tree */}
    <rect x="68" y="80" width="6" height="24" fill="#78350f"/>
    <circle cx="71" cy="72" r="16" fill="#16a34a"/>
    <circle cx="60" cy="80" r="10" fill="#22c55e"/>
    <circle cx="82" cy="80" r="10" fill="#22c55e"/>
    {/* water tank */}
    <rect x="248" y="48" width="30" height="18" rx="3" fill="#94a3b8"/>
    <ellipse cx="263" cy="48" rx="15" ry="4" fill="#cbd5e1"/>
    <rect x="252" y="66" width="4" height="38" fill="#64748b"/>
    <rect x="270" y="66" width="4" height="38" fill="#64748b"/>
    {/* electric pole + wire */}
    <rect x="24" y="46" width="5" height="58" fill="#78350f"/>
    <rect x="14" y="50" width="25" height="4" rx="2" fill="#78350f"/>
    <path d="M39 52 Q90 66 112 50" stroke="#475569" stroke-width="1.5" fill="none"/>
    {/* spark */}
    <g transform="translate(206 30)">
      <polygon points="0,-10 3,-2 10,-2 4,2 6,10 0,4 -6,10 -4,2 -10,-2 -3,-2" fill="#facc15"/>
    </g>
    {/* clouds */}
    <g fill="#fff" opacity=".85">
      <ellipse cx="50" cy="22" rx="18" ry="7"/><ellipse cx="66" cy="18" rx="12" ry="6"/>
      <ellipse cx="240" cy="16" rx="14" ry="6"/><ellipse cx="252" cy="13" rx="10" ry="5"/>
    </g>
  </svg>
}

function ConfirmView({ digits, ru, onDigits, onRu, onConfirm, onCancel }: {
  digits: string; ru: 'U' | 'R';
  onDigits: (d: string) => void; onRu: (r: 'U' | 'R') => void;
  onConfirm: () => void; onCancel: () => void
}) {
  const [hearing, setHearing] = useState(false)
  const [micErr, setMicErr] = useState('')
  const session = useRef<SpeechSession | null>(null)

  const toggleMic = useCallback(() => {
    if (hearing) { session.current?.stop(); setHearing(false); return }
    if (!speechSupported) return
    // No example words in the prompt — on silence whisper echoes the prompt
    // itself, which once turned "haan" into a phantom confirmation.
    const s = listen(getLang(), () => {},
      'The speaker confirms or corrects a reference number in Urdu or English.',
      20_000)
    session.current = s
    setHearing(true)
    setMicErr('')
    void s.done.then((out) => {
      setHearing(false)
      const t = out.text.trim()
      if (!t) { setMicErr(S.micErrors[out.error ?? 'heard-nothing']); return }
      const d = digitsOf(t)
      if (d.length >= 10) { onDigits(d); return }
      const intent = intentOf(t)
      if (intent === 'yes') onConfirm()
      else if (intent === 'no' || intent === 'back') onCancel()
      else setMicErr(S.micErrors['heard-nothing'])
    })
  }, [hearing, onDigits, onConfirm, onCancel])

  return <section className="card">
    <h2>{S.isThisRight}</h2>
    <div className="ref-big" dir="ltr">{formatRef(digits)}</div>
    {digits.length !== 14 && <p className="warn">⚠ {digits.length}/14</p>}
    <div className="ru">
      <span>{S.ruralUrban}</span>
      {(['U', 'R'] as const).map((r) => <button key={r} type="button" dir="ltr"
        className={`ru-opt${ru === r ? ' is-on' : ''}`}
        onClick={() => onRu(r)}>{r}</button>)}
    </div>
    {micErr && <p className="warn">{micErr}</p>}
    <button type="button" className={`mini-mic${hearing ? ' is-live' : ''}`} onClick={toggleMic}>
      {hearing ? '◼' : '🎙'} {hearing ? S.listening : '"ہاں" / "نہیں" بولیے'}
    </button>
    <div className="actions">
      <button type="button" className="primary" disabled={digits.length !== 14}
        onClick={onConfirm}>{S.confirmFetch}</button>
      <button type="button" className="ghost" onClick={onCancel}>{S.sayAgain}</button>
    </div>
  </section>
}

function CaptchaView({ image, retry, resolved, onSubmit, onCancel }: {
  digits: string, ru: 'U' | 'R', sessionId: string, image: string, retry: boolean, resolved?: string,
  onSubmit: (answer: string) => void, onCancel: () => void
}) {
  const [code, setCode] = useState('')
  const [hearing, setHearing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [micErr, setMicErr] = useState('')
  const session = useRef<SpeechSession | null>(null)

  // A new image means the previous submit finished (and failed) — unlock.
  useEffect(() => setBusy(false), [image])

  const submit = useCallback((answer: string) => {
    if (busy || answer.trim().length < 4) return
    session.current?.stop()
    setHearing(false)
    setBusy(true)
    onSubmit(answer.trim())
  }, [busy, onSubmit])

  const toggleMic = useCallback(() => {
    if (hearing) { session.current?.stop(); setHearing(false); return }
    if (!speechSupported || busy) return
    const s = listen('en-US', (text) => setCode(captchaCharsOf(text)),
      'The speaker spells out a captcha code as letter names and digits.',
      10_000)
    session.current = s
    setHearing(true)
    void s.done.then((out) => {
      setHearing(false)
      const chars = captchaCharsOf(out.text)
      if (chars.length >= 4) submit(chars)
      else setMicErr(S.micErrors[out.error ?? 'heard-nothing'])
    })
  }, [hearing, busy, submit])

  return <section className="card center">
    <h2>{C.title}</h2>
    <img className="captcha-img" src={image} alt="CAPTCHA" />
    {resolved && <p className="hint">{S.refUpdated} <bdi dir="ltr">{formatRef(resolved)}</bdi></p>}
    <p className="hint">{C.hint}</p>
    {retry && <p className="warn">{C.wrong}</p>}
    {micErr && !retry && <p className="warn">{micErr}</p>}
    {busy && <div className="spinner small" aria-hidden="true"/>}
    <div className="typed-row">
      <input dir="ltr" inputMode="text" maxLength={8} autoComplete="off" placeholder={C.placeholder}
        value={code} onChange={(e) => setCode(e.currentTarget.value.toUpperCase())} disabled={busy}
        onKeyDown={(e) => e.key === 'Enter' && submit(code)}/>
      <button type="button" onClick={() => submit(code)} disabled={busy || code.length < 4}>{C.submit}</button>
    </div>
    <button type="button" className={`mini-mic${hearing ? ' is-live' : ''}`} onClick={toggleMic} disabled={busy}>
      {hearing ? '◼' : '🎙'} {hearing ? S.listening : 'بولیے'}
    </button>
    <div className="actions">
      <button type="button" className="ghost" onClick={onCancel}>{S.back}</button>
    </div>
  </section>
}

// A photo read is only trusted as an identity when the reference came out in
// the real 14-digit shape — photo OCR scrambles it too often to key off.
// Otherwise the bill keys off who/when/how-much, so re-uploading the same
// paper bill updates one entry instead of stacking misread duplicates.
function photoKeyOf(p: BillPayload): string {
  const digits = (p.reference_number ?? '').replace(/\D/g, '')
  if (digits.length === 14) return p.reference_number!
  const name = String(p.data?.customer_name ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  return `photo|${name}|${p.bill.month ?? ''}|${p.bill.amount_due_pkr ?? ''}`
}

/** Display form of any stored key — photo keys aren't printable references. */
const refLabel = (r: string) => r.startsWith('photo|') ? S.photoBill : formatRef(r)

/** What the assistant is allowed to know — the extracted bill plus this
 *  meter's appliance estimates. Nothing else is sent. */
function billContext(saved: SavedBill, appliances: Appliance[]): Record<string, unknown> {
  const d = saved.data ?? {}
  const pick = (k: string) => (k in d ? { [k]: d[k] } : {})
  return {
    today: new Date().toISOString().slice(0, 10),
    lang: getLang(),
    bill: saved.bill,
    printed: {
      ...pick('customer_name'), ...pick('bill_month'), ...pick('billed_units_kwh'),
      ...pick('payable_by_due_date_pkr'), ...pick('payable_after_due_date_pkr'),
      ...pick('due_date'), ...pick('arrears_pkr'), ...pick('fpa_pkr'),
      ...pick('taxes_pkr'), ...pick('tariff'), ...pick('consumer_category'),
      ...pick('sanctioned_load_kw'), ...pick('connection_status'),
    },
    appliances_monthly_estimate_kwh: appliances
      .filter((a) => a.refNumber === saved.refNumber && a.watts != null)
      .map((a) => ({ name: a.en, qty: a.qty, watts: a.watts,
        hours_per_day: a.hoursPerDay, est_kwh_per_month: applianceKwh(a) })),
  }
}

const moneyFmt = (v: number | null) => v != null ? `${Math.round(v).toLocaleString('en-PK')} ${S.rupees}` : '—'

/** Voices offered in settings — a spread of tones (nova is the default). */
const VOICES = ['nova', 'coral', 'shimmer', 'sage', 'fable', 'onyx', 'echo']

/** Slab ladder — how this bill's units climbed the official rate bands, plus
 *  the honest check: does the printed energy charge add up? */
function SlabSection({ saved }: { saved: SavedBill }) {
  const ladder = slabLadder(saved)
  const verdict = verifyEnergyCharge(saved)
  if (!ladder && !verdict) return null
  return <details className="explain slab-block">
    <summary>{S.slabsTitle}</summary>
    {ladder && <dl>
      {ladder.fills.map((f, i) => <div key={i} className={`ex-row slab-row${f.top ? ' slab-top' : ''}`}>
        <dt dir="auto">{f.slab}</dt>
        <dd>
          <span dir="ltr">{f.units} × {f.variable}</span>
          <strong dir="ltr">{moneyFmt(f.pkr)}</strong>
          {f.top && <small className="slab-here">{S.slabYouHere}</small>}
        </dd>
      </div>)}
    </dl>}
    {ladder?.nextRate != null && <p className="hint">{S.slabNext(ladder.nextSlab ?? '', ladder.nextRate)}</p>}
    <p className="hint">{S.slabNote}</p>
    {verdict && <p className={`verdict ${verdict.ok ? 'verdict-ok' : 'verdict-warn'}`}>
      {verdict.ok ? S.verifyOk : S.verifyDiff(Math.round(verdict.diff))}
    </p>}
    {!ladder && <p className="hint">{S.slabNoRates}</p>}
  </details>
}

/** Month-over-month — saved bills for this meter as bars, with a one-line
 *  verdict on WHAT drove the change: units or rates (FR-9.3). */
function TrendSection({ saved, bills }: { saved: SavedBill; bills: SavedBill[] }) {
  const trend = billTrend(bills, saved.refNumber)
  if (trend.length < 2) return null
  const maxAmt = Math.max(...trend.map((p) => p.amount ?? 0), 1)
  // Verdict — compare the latest point with the one before it.
  const cur = trend[trend.length - 1], prev = trend[trend.length - 2]
  const chU = trendChange(cur.units, prev.units)
  const chA = trendChange(cur.amount, prev.amount)
  const verdict = chA != null && chU != null && chA - chU > 0.05
      ? S.verdictRateUp(Math.round((chA - chU) * 100))
      : chU != null && chU > 0.05 ? S.verdictUnitsUp(Math.round(chU * 100))
      : chU != null && chU < -0.05 ? S.verdictDown(Math.round(-chU * 100))
      : chA != null && chA < -0.05 ? S.verdictDown(Math.round(-chA * 100))
      : S.verdictSame
  return <details className="explain trend-block">
    <summary>{S.compareTitle}</summary>
    <div className="trend-bars">
      {trend.map((p, i) => {
        const prev = trend[i - 1]
        const ch = i > 0 ? trendChange(p.amount, prev?.amount ?? null) : null
        const pct = ch == null ? null : Math.round(Math.abs(ch) * 100)
        const isCur = p.key === `${saved.refNumber}|${saved.bill.month}`
        return <div key={p.key} className={`trend-col${isCur ? ' is-current' : ''}`}>
          <span className="trend-val" dir="ltr">{p.amount != null ? Math.round(p.amount).toLocaleString('en-PK') : '—'}</span>
          <div className="trend-bar" style={{ height: `${Math.max(4, Math.round(((p.amount ?? 0) / maxAmt) * 72))}px` }} />
          <span className="trend-mon" dir="ltr">{p.month}</span>
          {pct != null && <span className={`trend-ch ${ch! > 0 ? 'up' : 'down'}`}>{ch! > 0 ? S.compareMore(pct) : S.compareLess(pct)}</span>}
        </div>
      })}
    </div>
    <p className="hint">{verdict}</p>
  </details>
}

/** Household multi-meter view (FR-9.4) — the latest bill per meter, side by
 *  side, so a two-meter home sees where the money went this month. */
function MetersSection({ bills, saved, meterName }: {
  bills: SavedBill[]; saved: SavedBill; meterName: (ref: string) => string
}) {
  const latest = new Map<string, SavedBill>()
  for (const b of bills) {
    const cur = latest.get(b.refNumber)
    if (!cur || (b.bill.month ?? '') > (cur.bill.month ?? '')) latest.set(b.refNumber, b)
  }
  if (latest.size < 2) return null
  const rows = [...latest.values()].sort((a, b) =>
    (b.bill.amount_due_pkr ?? 0) - (a.bill.amount_due_pkr ?? 0))
  return <details className="explain">
    <summary>{S.metersTitle}</summary>
    {rows.map((b) => <p key={b.refNumber} className={b.refNumber === saved.refNumber ? 'hint' : 'hint'}>
      {S.metersLine(meterName(b.refNumber), moneyFmt(b.bill.amount_due_pkr))}
      {b.refNumber === saved.refNumber ? ' ←' : ''}
    </p>)}
  </details>
}

/** "Ab tak ka bill" — current meter reading → straight-line month-end estimate,
 *  calibrated against the appliance estimate (FR-8.5): the meter's own pace is
 *  the ground truth the list has to explain. */
function SoFarSection({ saved, mine }: { saved: SavedBill; mine: Appliance[] }) {
  const [reading, setReading] = useState('')
  const [result, setResult] = useState<SoFar | SoFarFail | null>(null)
  const hasReading = Array.isArray((saved.data as Record<string, unknown> | null)?.meter_reading_rows)
    && ((saved.data as Record<string, unknown>).meter_reading_rows as unknown[]).length > 0
  if (!hasReading) return null
  const go = () => {
    const r = parseFloat(reading.replace(/,/g, ''))
    if (!Number.isFinite(r)) { setResult('low'); return }
    setResult(billSoFar(saved, r))
  }
  const lastReading = lastBilledReading(saved)
  return <details className="explain sofar-block">
    <summary>{S.sofarTitle}</summary>
    <p className="hint">{S.sofarHint}{lastReading != null && <> {S.sofarLast(lastReading)}</>}</p>
    <div className="sofar-input">
      <input type="text" inputMode="numeric" value={reading} dir="ltr"
        placeholder={S.sofarPlaceholder}
        onChange={(e) => setReading(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') go() }} />
      <button type="button" className="mini-mic" onClick={go}>{S.sofarGo}</button>
    </div>
    {typeof result === 'string' && <p className="warn">
      {result === 'low' ? S.sofarBad : result === 'nodate' ? S.sofarNoDate : S.sofarStale}</p>}
    {result && typeof result !== 'string' && <div className="sofar-result">
      <p>{S.sofarResult(result.consumed, result.days, result.projectedUnits)}</p>
      {result.projectedPkr != null && <p className="hint">{S.sofarMoney(result.projectedPkr)}</p>}
      {(() => {
        const estKwh = mine.reduce((s, a) => s + applianceKwh(a), 0)
        if (!mine.length || !estKwh) return null
        const estPd = Math.round((estKwh / 30) * 10) / 10
        const meterPd = Math.round(result.perDay * 10) / 10
        const gap = Math.abs(meterPd - estPd) / Math.max(meterPd, estPd, 0.1)
        return <>
          <p className="hint">{S.sofarCalib(meterPd, estPd)}</p>
          {gap > 0.3 && <p className="warn">{S.sofarCalibHint}</p>}
        </>
      })()}
    </div>}
  </details>
}

/** Share a household monthly summary (FR-10.2) — bill + where the units sit
 *  + the biggest eater, so the family sees the whole picture, not just a
 *  number. navigator.share where present, else copy. */
async function shareBill(saved: SavedBill, meterName: string | null, mine: Appliance[], onCopied: () => void) {
  const l = getLang()
  const t = (ur: string, e: string, ps: string) => l === 'en' ? e : l === 'ps' ? ps : ur
  const top = mine.filter((a) => a.watts != null)
    .sort((x, y) => applianceKwh(y) - applianceKwh(x))[0]
  const est = Math.round(mine.reduce((s, a) => s + applianceKwh(a), 0))
  const lines = [
    `${discoName(saved.disco)} ${t('بل', 'bill', 'بیل')} — ${saved.bill.month ?? ''}`,
    meterName ? `${t('نام', 'Name', 'نوم')}: ${meterName}` : null,
    `Ref: ${saved.refNumber}`,
    `${t('رقم', 'Amount', 'رقم')}: ${moneyFmt(saved.bill.amount_due_pkr)}`,
    `${t('یونٹس', 'Units', 'یونټونه')}: ${saved.bill.units_kwh ?? '—'}`,
    `${t('آخری تاریخ', 'Due', 'وروستۍ نېټه')}: ${saved.bill.due_date ?? '—'}`,
    est > 0 ? `${t('آلات کا اندازہ', 'Appliances est', 'د وسايلو اټکل')}: ~${est} ${t('یونٹ/مہینہ', 'units/mo', 'یونټ/میاشت')}` : null,
    top ? `${t('سب سے بڑا خرچ', 'Biggest eater', 'تر ټولو لوی لګښت')}: ${top.name} (~${applianceKwh(top)} ${t('یونٹ/مہینہ', 'units/mo', 'یونټ/میاشت')})` : null,
    `— Bijli Sathi`,
  ].filter(Boolean).join('\n')
  try {
    if (navigator.share) { await navigator.share({ text: lines }); return }
  } catch { return } // user cancelled native share
  try { await navigator.clipboard.writeText(lines) } catch { /* no clipboard */ }
  onCopied()
}

function BillView({ saved, bills, appliances, meterName, onBack }: {
  saved: SavedBill; bills: SavedBill[]; appliances: Appliance[]
  meterName: (ref: string) => string; onBack: () => void
}) {
  const { bill } = saved
  const name = String(saved.data?.customer_name ?? '')
  const money = (v: number | null) => v != null ? `${v.toLocaleString('en-PK')} ${S.rupees}` : '—'
  // Why a printed field is empty — the extractor records each field's state.
  const fieldState = (field: string): string | null => {
    const src = saved.data?.field_sources
    if (!Array.isArray(src)) return null
    const row = src.find((r) => r && typeof r === 'object' && (r as { field?: unknown }).field === field)
    const st = row && typeof row === 'object' ? (row as { state?: unknown }).state : null
    return typeof st === 'string' ? st : null
  }
  const missingNote = (field: string) => {
    const st = fieldState(field)
    return st === 'unreadable' ? S.fieldUnreadable : st ? S.fieldMissing : '—'
  }
  // Forecast-lite (M8): a range over this meter's recent amounts — the
  // bill's own printed history first, saved bills as fallback. Never a promise.
  const history = bills
    .filter((b) => b.refNumber === saved.refNumber && b.bill.amount_due_pkr != null)
    .map((b) => b.bill.amount_due_pkr!)
  const histRows = (saved.data as Record<string, unknown> | undefined)?.bill_history_rows
  const histAmounts = Array.isArray(histRows)
    ? (histRows as Record<string, unknown>[])
        .map((r) => Number(r.bill_amount_pkr))
        .filter((n) => Number.isFinite(n) && n > 0)
    : []
  const pool = [...histAmounts.slice(-3), ...(bill.amount_due_pkr != null ? [bill.amount_due_pkr] : [])]
  const forecastSrc = pool.length >= 2 ? pool : history
  // One extreme month (a summer peak or an arrears bill) shouldn't stretch
  // the band — with 4+ values, drop the single highest and lowest.
  const sorted = [...forecastSrc].sort((a, b) => a - b)
  const band = sorted.length >= 4 ? sorted.slice(1, -1) : sorted
  const forecast = band.length >= 2 ? [band[0], band[band.length - 1]] : null
  const [shared, setShared] = useState(false)

  const [hearing, setHearing] = useState(false)
  const [asking, setAsking] = useState(false)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [askErr, setAskErr] = useState('')
  const askSession = useRef<SpeechSession | null>(null)

  const ask = useCallback(async (q: string) => {
    setAnswer(''); setAskErr('')
    const local = localAnswer(q, saved, appliances)
    if (local) { setAnswer(local); speak(local); return }
    setAsking(true)
    try {
      const r = await askVoice(q, billContext(saved, appliances))
      setAnswer(r.answer)
      speak(r.answer)
    } catch (e) {
      setAskErr(S.errors[(e as ApiError).code] ?? S.errors.generic)
    } finally {
      setAsking(false)
    }
  }, [saved, appliances])

  const toggleAskMic = useCallback(() => {
    if (hearing) { askSession.current?.stop(); setHearing(false); return }
    if (!speechSupported || asking) return
    const s = listen(getLang(), () => {},
      'The customer asks a short question about their electricity bill in Urdu or English.',
      10_000)
    askSession.current = s
    setHearing(true)
    void s.done.then((out) => {
      setHearing(false)
      const q = out.text.trim()
      if (q) { setQuestion(q); void ask(q) }
      else setAskErr(S.micErrors[out.error ?? 'heard-nothing'])
    })
  }, [hearing, asking, ask])

  return <>
    <div className="page-head">
      <button type="button" className="page-head-back" aria-label={S.back} onClick={onBack}>‹</button>
      <div className="page-head-txt">
        <p className="page-head-title">{S.myBillTitle}</p>
        <p className="page-head-sub">{S.subBill}</p>
      </div>
      <span className="page-head-ic" aria-hidden="true">🧾</span>
    </div>
    <div className="ready-strip">
      <span className="rs-ic" aria-hidden="true">✓</span>
      <span><strong>{S.readyBill}</strong><small>{S.infoOk} — {discoName(saved.disco)}</small></span>
    </div>
    <section className="card">
    <div className="bill-head">
      <div className="bill-head-left">
        <strong className="bill-co" dir="auto">{discoName(saved.disco)}</strong>
        <small className="bill-ref" dir="ltr">Ref: {refLabel(saved.refNumber)}</small>
      </div>
      <span className="ok-badge">✓ {S.infoOk}</span>
    </div>
    <h2>{S.yourBill} — {bill.month ?? ''}</h2>
    {name && <p className="bill-name" dir="ltr">{name}</p>}
    <div className="stat-grid">
      <div className="stat"><span className="stat-ic">⚡</span>
        <span className="stat-val" dir="ltr">{bill.units_kwh ?? missingNote('billed_units_kwh')}</span>
        <span className="stat-lb">{S.units}</span></div>
      <div className="stat stat-main"><span className="stat-ic">💵</span>
        <span className="stat-val">{money(bill.amount_due_pkr)}</span>
        <span className="stat-lb">{S.amount}</span></div>
      <div className="stat"><span className="stat-ic">📅</span>
        <span className="stat-val" dir="ltr">{bill.due_date ?? '—'}</span>
        <span className="stat-lb">{S.dueDate}</span></div>
    </div>
    {bill.payable_after_due_pkr != null &&
      <p className="due-strip"><span>{S.afterDueLabel}</span><strong dir="ltr">{money(bill.payable_after_due_pkr)}</strong></p>}
    {forecast && <p className="forecast-strip">⚠️ {S.forecast(forecast[0], forecast[1])}</p>}

    {(() => {
      const d = saved.data as Record<string, unknown> | undefined
      const rows = Array.isArray(d?.bill_history_rows) ? d.bill_history_rows as Record<string, unknown>[] : []
      const hist = rows.filter((r) => (r.month || r.bill_month) && (r.bill_amount_pkr != null || r.units_kwh != null)).slice(0, 6)
      if (!hist.length) return null
      return <div className="hist-block">
        <h3 className="hist-title">{S.historyTitle}</h3>
        {hist.map((h, i) => <div className="hist-row" key={i}>
          <span dir="ltr">{String(h.month ?? h.bill_month)}</span>
          <span dir="ltr">{h.units_kwh != null ? `${h.units_kwh} ${S.units}` : '—'}</span>
          <strong dir="ltr">{h.bill_amount_pkr != null ? `Rs ${Number(h.bill_amount_pkr).toLocaleString('en-PK')}` : '—'}</strong>
        </div>)}
      </div>
    })()}

    <SlabSection saved={saved} />
    <TrendSection saved={saved} bills={bills} />
    <SoFarSection saved={saved} mine={appliances.filter((a) => a.refNumber === saved.refNumber)} />
    <MetersSection bills={bills} saved={saved} meterName={meterName} />

    <div className="ask">
      <div className="ask-thread">
        <div className="chat-row">
          <span className="chat-av" aria-hidden="true">🤖</span>
          <div className="chat-bubble">{S.askHello}</div>
        </div>
        {question && <div className="chat-row user">
          <span className="chat-av" aria-hidden="true">👤</span>
          <div className="chat-bubble" dir="auto">{question}</div>
        </div>}
        {asking && <div className="chat-row">
          <span className="chat-av" aria-hidden="true">🤖</span>
          <div className="chat-bubble"><div className="spinner small" aria-hidden="true"/></div>
        </div>}
        {answer && <div className="chat-row">
          <span className="chat-av" aria-hidden="true">🤖</span>
          <div className="chat-bubble" dir="auto">{answer}</div>
        </div>}
      </div>
      <div className="ask-sugs">
        {S.askSugs.map((q) => <button key={q} type="button" className="ask-sug" dir="auto"
          disabled={asking || hearing} onClick={() => { setQuestion(q); void ask(q) }}>{q}</button>)}
      </div>
      <form className="ask-input" onSubmit={(e) => {
        e.preventDefault()
        const inp = e.currentTarget.elements.namedItem('q') as HTMLInputElement
        const q = inp.value.trim()
        if (!q || asking || hearing) return
        inp.value = ''
        setQuestion(q)
        void ask(q)
      }}>
        <input name="q" dir="auto" placeholder={S.askCta} disabled={asking || hearing}/>
        <button type="submit" disabled={asking || hearing} aria-label={S.askCta}>➤</button>
        <button type="button" className={`mini-mic ask-voice${hearing ? ' is-live' : ''}`}
          onClick={toggleAskMic} disabled={asking} aria-label={S.askCta}>
          {hearing ? '◼' : '🎙'}
        </button>
      </form>
      {askErr && <p className="warn">{askErr}</p>}
    </div>

    <details className="explain">
      <summary>{EX.title}</summary>
      <dl>
        {explainBill(saved).map((r, i) => <div key={i} className="ex-row">
          <dt>{r.label}</dt>
          <dd><strong dir="auto">{r.value}</strong>{r.meaning && <small>{r.meaning}</small>}</dd>
        </div>)}
      </dl>
      <button type="button" className="mini-mic" onClick={() =>
        speak(explainBill(saved).map((r) => r.meaning ? `${r.label}: ${r.meaning}` : `${r.label}: ${r.value}`).join('۔ '))}>
        🔊 {EX.speak}
      </button>
    </details>

    <p className="hint">{S.savedOffline}</p>
    {shared && <p className="hint">{S.shareCopied}</p>}
    <div className="actions">
      <button type="button" className="primary" onClick={() => { setShared(false); void shareBill(saved, name || null, appliances.filter((a) => a.refNumber === saved.refNumber), () => setShared(true)) }}>{S.shareBill}</button>
      <button type="button" className="ghost" onClick={onBack}>{S.back}</button>
    </div>
  </section>
  </>
}

// ------------------------------------------------------------- appliances (M4)

/** Where a web-sourced wattage leads — a real URL when the lookup gave one,
 *  else a Google search for that appliance's rated power. */
/** Emoji icon for an appliance row — matched on the catalog's canonical key. */
function appIcon(a: { en?: string; name?: string }): string {
  const k = `${a.en ?? ''} ${a.name ?? ''}`.toLowerCase()
  if (/fan|پنکھ/.test(k)) return '🌀'
  if (/fridge|freezer|یخچال|فریج|فریزر/.test(k)) return '🧊'
  if (/\bac\b|air.?condition|a\/c|اے سی|اي سي/.test(k)) return '❄️'
  if (/iron|استری|اتو/.test(k)) return '👔'
  if (/tv|television|ٹیلی|ټلۍ/.test(k)) return '📺'
  if (/wash|دھلائی|ماشین/.test(k)) return '🧺'
  if (/geyser|rod|گیزر|راډ/.test(k)) return '♨️'
  if (/bulb|light|led|بلب|څراغ/.test(k)) return '💡'
  if (/microwave|oven|مائکرو/.test(k)) return '🍲'
  if (/pump|motor|پمپ|موټر/.test(k)) return '⚙️'
  if (/computer|laptop|کمپیو/.test(k)) return '💻'
  if (/ups|inverter|یو پی|انورٹر/.test(k)) return '🔋'
  if (/heater|ہیٹر/.test(k)) return '🔥'
  if (/stabilizer|سٹیبل/.test(k)) return '🔌'
  if (/charg|چارجر/.test(k)) return '🔌'
  return '🔌'
}

function wattLink(a: { wattRef?: string | null; brand?: string | null; model?: string | null; en?: string; name?: string }): string {
  const ref = a.wattRef ?? ''
  if (/^https?:\/\//i.test(ref)) return ref
  const q = [a.brand, a.model ?? a.en ?? a.name, 'watts specification'].filter(Boolean).join(' ')
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`
}

/** Parsed LLM item → stored appliance. Catalog fills typical watts and a
 *  sensible default for hours; the user's own numbers always win. */
function toAppliance(item: ParsedAppliance, refNumber: string): Appliance {
  const cat = matchCatalog(item.name)
  return {
    id: applianceId(),
    refNumber,
    en: item.name.toLowerCase().trim(),
    name: cat?.ur ?? item.name,
    qty: Math.max(1, Math.min(50, Math.round(item.quantity || 1))),
    watts: item.watts ?? cat?.watts ?? null,
    wattSource: item.watts != null
      ? (item.watt_source === 'label' || item.watt_source === 'calc' || item.watt_source === 'web'
        ? item.watt_source : 'user')
      : cat ? 'typical' : 'unknown',
    wattRef: item.watt_ref ?? undefined,
    brand: item.brand ?? undefined,
    model: item.model ?? undefined,
    hoursPerDay: item.hours_per_day ?? cat?.defaultHours ?? 6,
    cycling: cat?.cycling ?? false,
    duty: cat?.duty,
    addedAt: new Date().toISOString(),
  }
}

/** Appliances whose watts genuinely depend on a variant — an inverter AC is
 *  NOT a 1800W compressor, a DC fan is NOT 75W. Ask once instead of guessing.
 *  Null when the name already carries the variant or has no variants. */
function variantKind(a: { en: string }): 'ac' | 'fan' | 'fridge' | null {
  if (/inverter|dc\b/i.test(a.en)) return null
  const c = canonicalEn(a.en) ?? ''
  if (c.startsWith('ac')) return 'ac'
  if (c === 'ceiling fan' || c === 'pedestal fan') return 'fan'
  if (c === 'fridge' || c === 'freezer') return 'fridge'
  return null
}

/** Catalog key for the chosen variant of this appliance. */
function variantCatalogKey(a: { en: string }, kind: 'dc' | 'inverter'): string | null {
  const c = canonicalEn(a.en) ?? ''
  if (kind === 'dc') return c === 'ceiling fan' || c === 'pedestal fan' ? 'dc fan' : null
  if (c === 'fridge' || c === 'freezer') return 'inverter fridge'
  if (c.startsWith('ac')) return c === 'ac' ? 'inverter ac' : `inverter ${c}`
  return null
}

function AppliancesScreen({ appliances, setAppliances, bills, activeBillKey, meterName, onPickBill }: {
  appliances: Appliance[]; setAppliances: (l: Appliance[]) => void
  bills: SavedBill[]; activeBillKey: string | null
  meterName: (ref: string) => string; onPickBill: (key: string) => void
}) {
  type AStage = 'list' | 'parsing' | 'review' | 'hours' | 'scan'
  const [astage, setAstage] = useState<AStage>('list')
  const [hearing, setHearing] = useState(false)
  const [err, setErr] = useState('')
  const [heard, setHeard] = useState('')
  const [items, setItems] = useState<ParsedAppliance[]>([])
  const [pending, setPending] = useState<Appliance[]>([])
  const [hidx, setHidx] = useState(0)
  const [hval, setHval] = useState('')
  // "20 mins / per week" — usage isn't always daily hours (iron, geyser rod).
  const [hUnit, setHunit] = useState<'h' | 'min'>('h')
  const [hFreq, setHfreq] = useState<'day' | 'week'>('day')
  const [vChoice, setVChoice] = useState<'dc' | 'inverter' | 'normal' | 'unknown' | null>(null)
  const [wEdit, setWEdit] = useState<string | null>(null)
  const [wVal, setWVal] = useState('')
  const [note, setNote] = useState('')
  const session = useRef<SpeechSession | null>(null)

  // The meter being managed — the bill the customer picked (or last opened).
  const active = bills.find((b) => billKey(b) === activeBillKey) ?? bills[0]
  const meterRef = active?.refNumber ?? null
  const mine = meterRef ? appliances.filter((a) => a.refNumber === meterRef) : []

  const update = useCallback((list: Appliance[]) => setAppliances(saveAppliances(list)), [setAppliances])

  const toggleMic = useCallback(() => {
    if (hearing) { session.current?.stop(); setHearing(false); return }
    if (!speechSupported) { setErr(S.noSpeech); return }
    // Generic prompt — an appliance example here made whisper "hear" those
    // very items out of silence (the phantom 2-fan-1-fridge bug).
    const s = listen(getLang(), () => {},
      'The speaker lists home electric appliances in Urdu, roman Urdu or English.',
      25_000)
    session.current = s
    setHearing(true)
    setErr('')
    void s.done.then(async (out) => {
      setHearing(false)
      const said = out.text.trim()
      // Whisper can hallucinate a plausible-sounding line out of silence or
      // background noise — a transcript with no real word content must not
      // reach the parser, or it "hears" appliances nobody named.
      if (!said || !/[a-z0-9\u0600-\u06FF]{3,}/i.test(said) || said.length < 4) {
        setErr(S.micErrors[out.error ?? 'heard-nothing'])
        return
      }
      setAstage('parsing')
      try {
        const parsed = await parseVoice(said)
        const real = parsed.items.filter((i) => i.name.trim())
        if (parsed.intent !== 'add_appliances' || !real.length) {
          setErr(A.noItems)
          setAstage('list')
          return
        }
        setHeard(parsed.heard)
        setItems(real)
        setAstage('review')
      } catch (e) {
        const errObj = e as ApiError
        setErr(S.errors[errObj.code] ?? A.parseFailed)
        setAstage('list')
      }
    })
  }, [hearing])

  // One appliance/sticker close-up → brand, model, watts (label, V×A, web).
  const specPhoto = useCallback(async (f: File) => {
    setErr('')
    setAstage('parsing')
    try {
      const parsed = await applianceSpec(f)
      const real = parsed.items.filter((i) => i.name.trim())
      if (!real.length) {
        setErr(A.noItems)
        setAstage('list')
        return
      }
      setHeard(parsed.heard)
      setItems(real)
      setAstage('review')
    } catch (e) {
      const errObj = e as ApiError
      setErr(S.errors[errObj.code] ?? A.parseFailed)
      setAstage('list')
    }
  }, [])

  // Talk through the flow: review echoes what was heard; hours asks each item.
  useEffect(() => {
    if (astage === 'review' && items.length) {
      const cat = items.map((i) => A.itemLine(Math.round(i.quantity || 1), matchCatalog(i.name)?.ur ?? i.name))
      speak(`${A.heardTitle.replace(' — ٹھیک ہے؟', '')} ${cat.join('، ')}`)
    } else if (astage === 'hours' && pending[hidx]) {
      speak(A.hoursQ(pending[hidx].name))
    }
  }, [astage, hidx, items, pending])

  const startHours = useCallback(() => {
    if (!meterRef) return
    const built = items.map((i) => toAppliance(i, meterRef))
    setPending(built)
    setHidx(0)
    // Pre-fill the catalog/typical hours — the user confirms with one tap
    // instead of typing; their own number still wins if they change it.
    setHval(String(built[0]?.hoursPerDay ?? ''))
    setVChoice(null)
    setAstage('hours')
  }, [items, meterRef])

  // Tap ✎ next to a row's watts → type the real rating → source becomes
  // "آپ کی بتائی" and every estimate using it recalculates.
  const saveWatts = useCallback((a: Appliance) => {
    const v = parseFloat(wVal)
    if (Number.isFinite(v) && v > 0 && v < 20000) {
      update(appliances.map((x) => x.id === a.id ? { ...x, watts: v, wattSource: 'user' } : x))
    }
    setWEdit(null)
  }, [wVal, appliances, update])

  const advanceHours = useCallback((hours: number, usage?: string) => {
    const next = pending.map((p, i) => i === hidx
      ? { ...p, hoursPerDay: Math.min(24, Math.max(0, hours)), usage }
      : p)
    setHunit('h')
    setHfreq('day')
    if (hidx + 1 >= next.length) {
      // Replace same-named entries on THIS meter only — other meters keep theirs.
      const fresh = appliances.filter((a) => !(a.refNumber === meterRef && next.some((p) => p.en === a.en)))
      update([...next, ...fresh])
      setPending([])
      setNote(A.saved)
      setAstage('list')
      speak(A.saved)
    } else {
      setPending(next)
      setHidx(hidx + 1)
      setHval(String(next[hidx + 1]?.hoursPerDay ?? ''))
      setVChoice(null)
    }
  }, [hidx, pending, appliances, update, meterRef])

  // The one-tap variant question — "انورٹر یا عام؟" swaps the item's watts
  // for the variant's catalog figures before the estimate is computed.
  const applyVariant = useCallback((kind: 'dc' | 'inverter' | 'normal' | 'unknown') => {
    setVChoice(kind)
    if (kind === 'normal' || kind === 'unknown' || !pending[hidx]) return
    const key = variantCatalogKey(pending[hidx], kind)
    const e = key ? CATALOG[key] : null
    if (!e) return
    setPending(pending.map((p, i) => i === hidx
      ? { ...p, watts: e.watts, duty: e.duty, cycling: e.cycling, name: e.ur, en: key!, wattSource: 'typical' }
      : p))
  }, [hidx, pending])

  const hoursMic = useCallback(() => {
    if (hearing) { session.current?.stop(); setHearing(false); return }
    if (!speechSupported) return
    const s = listen(getLang(), () => {},
      'The speaker says how long an appliance runs — hours, minutes, or times per week.',
      10_000)
    session.current = s
    setHearing(true)
    void s.done.then((out) => {
      setHearing(false)
      const t = out.text.toLowerCase()
      // Variant words spoken here ("inverter", "ڈی سی") answer the kind
      // question too — often together with the hours.
      const item = pending[hidx]
      if (item && variantKind(item)) {
        if (/inverter|anverter|انورٹر/.test(t) && variantKind(item) !== 'fan') applyVariant('inverter')
        if (/\bdc\b|ڈی سی/.test(t)) applyVariant('dc')
        if (/normal|aam|عام/.test(t)) applyVariant('normal')
      }
      const n = smallNumberOf(out.text)
      if (n != null) {
        const mins = /min|منٹ/.test(t)
        const weekly = /haft|ہفت|week|بار/.test(t)
        const hours = n * (mins ? 1 / 60 : 1) * (weekly ? 1 / 7 : 1)
        advanceHours(hours, A.usageOf(n, mins ? 'min' : 'h', weekly))
      } else if (out.error) setErr(S.micErrors[out.error])
    })
  }, [hearing, advanceHours, pending, hidx, applyVariant])

  const cur = pending[hidx]

  const submitHours = useCallback(() => {
    const v = parseFloat(hval)
    if (!isFinite(v) || v <= 0) { advanceHours(cur?.hoursPerDay ?? 6); return }
    const hours = v * (hUnit === 'min' ? 1 / 60 : 1) * (hFreq === 'week' ? 1 / 7 : 1)
    advanceHours(hours, A.usageOf(v, hUnit, hFreq === 'week'))
  }, [hval, hUnit, hFreq, cur, advanceHours])

  return <>
    {astage === 'list' && <>
      <div className="page-head">
        <div className="page-head-txt">
          <p className="page-head-title">{TABS.appliances}</p>
          <p className="page-head-sub">{S.subAppliances}</p>
        </div>
        <span className="page-head-ic" aria-hidden="true">🔌</span>
      </div>
      {!bills.length && <section className="card center"><p className="err-text">{A.needBillFirst}</p></section>}
      {bills.length > 1 && <div className="bill-picker">
        <p className="hint" style={{ margin: '0 0 2px' }}>{A.meterLabel}</p>
        <select className="saved-select" dir="auto"
          value={active ? billKey(active) : ''}
          onChange={(e) => onPickBill(e.currentTarget.value)}>
          {bills.map((b) => <option key={billKey(b)} value={billKey(b)}>
            {b.bill.month} — {meterName(b.refNumber)}
          </option>)}
        </select>
      </div>}
      {meterRef && <button type="button" className={`mic${hearing ? ' is-live' : ''}`} onClick={toggleMic}>
        <span className="mic-icon">{hearing ? '◼' : '🎙'}</span>
        <span className="mic-label">{hearing ? S.listening : A.micCta}</span>
        <span className="mic-hint">{A.micHint}</span>
      </button>}
      {meterRef && <button type="button" className="cap-btn cam" style={{ width: '100%', marginTop: 12 }}
        onClick={() => setAstage('scan')}>{A.liveCta}</button>}
      {meterRef && <div className="photo-row">
        <label className="photo-btn">
          {A.specCta}
          <input type="file" accept="image/*" capture="environment" hidden
            onChange={(e) => {
              const f = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (f) void specPhoto(f)
            }}/>
        </label>
        <p className="hint">{A.specHint}</p>
      </div>}
      {err && <p className="warn">{err}</p>}
      {note && <p className="hint">{note}</p>}
      <UnitsSummary bills={bills} appliances={mine} activeKey={activeBillKey} />
      <WhatIfCard bills={bills} activeKey={activeBillKey} meterRef={meterRef} appliances={appliances} update={update} />
      <section className="saved">
        <h2>{A.title}{mine.length ? ` — ${A.count(mine.length)}` : ''}</h2>
        {meterRef && !mine.length && <p className="hint">{A.noneForMeter}</p>}
        {mine.map((a) => <div key={a.id} className="appliance-row">
          <span className="app-ic" aria-hidden="true">{appIcon(a)}</span>
          <div className="appliance-main">
            <strong>{a.qty} × {a.name}</strong>
            {wEdit === a.id
              ? <span className="wedit">
                  <input dir="ltr" inputMode="decimal" autoFocus value={wVal}
                    onChange={(e) => setWVal(e.currentTarget.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveWatts(a); if (e.key === 'Escape') setWEdit(null) }}
                    onBlur={() => saveWatts(a)} />
                  <span>W</span>
                </span>
              : <small>{a.watts != null
                  ? (a.wattSource === 'user' ? A.userW(a.watts)
                    : a.wattSource === 'label' ? A.srcSticker(a.watts)
                    : a.wattSource === 'calc' ? A.srcCalc(a.watts)
                    : a.wattSource === 'web'
                      ? <a className="watt-src" target="_blank" rel="noreferrer"
                          href={wattLink(a)}>{A.srcWeb(a.watts, a.wattRef ?? '')}</a>
                    : A.typicalW(a.watts))
                  : A.unknownW}
                  <button type="button" className="wedit-btn" aria-label={A.editWatts}
                    onClick={() => { setWEdit(a.id); setWVal(String(a.watts ?? '')) }}>✎</button>
                  {' · '}{a.usage ?? A.hours(a.hoursPerDay)}</small>}
          </div>
          <div className="appliance-est">{a.watts != null
            ? (() => { const r = estRange(a); return r.lo === r.hi ? A.estUnits(r.lo) : A.estRange(r.lo, r.hi) })()
            : '—'}</div>
          <div className="appliance-ctl">
            <button type="button" onClick={() => update(appliances.map((x) => x.id === a.id
              ? { ...x, hoursPerDay: Math.min(24, +(x.hoursPerDay + (x.hoursPerDay < 1 ? 0.25 : 1)).toFixed(2)), usage: undefined } : x))}>+h</button>
            <button type="button" onClick={() => update(appliances.map((x) => x.id === a.id
              ? { ...x, hoursPerDay: Math.max(0, +(x.hoursPerDay - (x.hoursPerDay < 1 ? 0.25 : 1)).toFixed(2)), usage: undefined } : x))}>−h</button>
            <button type="button" className="danger" onClick={() =>
              update(appliances.filter((x) => x.id !== a.id))}>{A.remove}</button>
          </div>
        </div>)}
      </section>
    </>}

    {astage === 'scan' && <RoomScanner
      onDone={(its, heard) => {
        if (!its.length) { setErr(A.liveNone); setAstage('list'); return }
        setItems(its)
        setHeard(heard)
        setAstage('review')
      }}
      onCancel={() => setAstage('list')} />}

    {astage === 'parsing' && <section className="card center">
      <div className="spinner" aria-hidden="true"/>
      <h2>{A.parsing}</h2>
    </section>}

    {astage === 'review' && <section className="card">
      <h2>{A.heardTitle}</h2>
      {heard && <p className="hint" dir="ltr">“{heard}”</p>}
      {items.map((i, idx) => {
        const cat = matchCatalog(i.name)
        const wattLine = i.watts != null
          ? (i.watt_source === 'label' ? A.srcSticker(i.watts)
            : i.watt_source === 'calc' ? A.srcCalc(i.watts)
            : i.watt_source === 'web'
              ? <a className="watt-src" target="_blank" rel="noreferrer"
                  href={wattLink({ wattRef: i.watt_ref, brand: i.brand, model: i.model, name: i.name })}>{A.srcWeb(i.watts, i.watt_ref ?? '')}</a>
            : A.userW(i.watts))
          : cat ? A.typicalW(cat.watts) : A.unknownW
        return <div key={idx} className="appliance-row">
          <div className="appliance-main">
            <strong>{Math.round(i.quantity || 1)} × {cat?.ur ?? i.name}</strong>
            <small>{wattLine}{(i.brand || i.model)
              ? ` · ${[i.brand, i.model].filter(Boolean).join(' ')}` : ''}</small>
          </div>
        </div>
      })}
      <div className="actions">
        <button type="button" className="primary" onClick={startHours}>{A.heardConfirm}</button>
        <button type="button" className="ghost" onClick={() => { setAstage('list'); setItems([]) }}>{A.heardAgain}</button>
      </div>
    </section>}

    {astage === 'hours' && cur && <section className="card center">
      <h2>{A.hoursQ(cur.name)}</h2>
      <p className="hint">{A.hoursHint} · {hidx + 1}/{pending.length}</p>
      {variantKind(cur) && <div className="variant-pick">
        <p className="hint">{A.variantQ}</p>
        <div className="seg">
          {variantKind(cur) === 'fan'
            ? <button type="button" className={vChoice === 'dc' ? 'is-on' : ''}
                onClick={() => applyVariant('dc')}>{A.variantDc}</button>
            : <button type="button" className={vChoice === 'inverter' ? 'is-on' : ''}
                onClick={() => applyVariant('inverter')}>{A.variantInv}</button>}
          <button type="button" className={vChoice === 'normal' ? 'is-on' : ''}
            onClick={() => applyVariant('normal')}>{A.variantNormal}</button>
          <button type="button" className={vChoice === 'unknown' ? 'is-on' : ''}
            onClick={() => applyVariant('unknown')}>{A.variantUnknown}</button>
        </div>
        {cur.watts != null && <p className="hint" dir="ltr">{cur.watts}W</p>}
      </div>}
      <p className="hint">{A.hoursPrefilled}</p>
      <div className="usage-pick">
        <div className="seg">
          <button type="button" className={hUnit === 'h' ? 'is-on' : ''} onClick={() => setHunit('h')}>{A.unitH}</button>
          <button type="button" className={hUnit === 'min' ? 'is-on' : ''} onClick={() => setHunit('min')}>{A.unitMin}</button>
        </div>
        <div className="seg">
          <button type="button" className={hFreq === 'day' ? 'is-on' : ''} onClick={() => setHfreq('day')}>{A.perDay}</button>
          <button type="button" className={hFreq === 'week' ? 'is-on' : ''} onClick={() => setHfreq('week')}>{A.perWeek}</button>
        </div>
      </div>
      <div className="typed-row">
        <input dir="ltr" inputMode="decimal" placeholder={A.hoursPlaceholder}
          value={hval} onChange={(e) => setHval(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && submitHours()}/>
        <button type="button" onClick={submitHours}>✓</button>
      </div>
      <button type="button" className={`mini-mic${hearing ? ' is-live' : ''}`} onClick={hoursMic}>
        {hearing ? '◼' : '🎙'} {hearing ? S.listening : 'بولیے'}
      </button>
      <div className="actions">
        <button type="button" className="ghost" onClick={() => advanceHours(cur.hoursPerDay)}>{A.hoursDontKnow}</button>
      </div>
    </section>}
  </>
}

// ------------------------------------------------------- live room scanner

/** Pan the camera around a room — each frame is scanned; newly spotted
 *  appliances are spoken and chip up. Within a room, items merge by
 *  canonical name (max count seen) so a fan that stays in frame isn't
 *  counted twice. "Next room" seals that room's counts into the running
 *  total and starts a fresh count — identical appliances in a second
 *  room then add instead of being swallowed by the max. The next frame
 *  only goes out when the previous scan returns — the pace adapts to
 *  the network instead of piling requests up. */
function RoomScanner({ onDone, onCancel }: {
  onDone: (items: ParsedAppliance[], heard: string) => void
  onCancel: () => void
}) {
  const MAX_FRAMES = 30
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const alive = useRef(true)
  const inFlight = useRef(false)
  const frames = useRef(0)
  const foundMap = useRef<Map<string, ParsedAppliance>>(new Map())
  const sealed = useRef<Map<string, ParsedAppliance>>(new Map())
  const roomNo = useRef(1)
  const [foundList, setFoundList] = useState<ParsedAppliance[]>([])
  const [camErr, setCamErr] = useState('')
  const sightings = useRef<Map<string, number>>(new Map()) // frames each item was seen in

  const keyOf = (name: string) => canonicalEn(name) ?? name.trim().toLowerCase()
  const displayOf = (name: string) => {
    const cat = matchCatalog(name)
    return getLang() === 'en' ? (canonicalEn(name) ?? name) : (cat?.ps ?? cat?.ur ?? name)
  }
  const combined = (): ParsedAppliance[] => {
    const m = new Map<string, ParsedAppliance>()
    for (const [k, v] of sealed.current) m.set(k, { ...v })
    for (const [k, v] of foundMap.current) {
      const s = m.get(k)
      m.set(k, { ...v, quantity: (s?.quantity ?? 0) + Math.round(v.quantity || 1) })
    }
    return [...m.values()]
  }

  useEffect(() => {
    alive.current = true
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' }, audio: false,
        })
        streamRef.current = stream
        if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play() }
      } catch {
        setCamErr(A.camDenied)
      }
    })()
    return () => {
      alive.current = false
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
  }, [])

  useEffect(() => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const grab = (): Promise<Blob | null> => new Promise((res) => {
      const v = videoRef.current
      if (!v?.videoWidth) { res(null); return }
      const scale = Math.min(1, 640 / v.videoWidth)
      const c = document.createElement('canvas')
      c.width = Math.round(v.videoWidth * scale)
      c.height = Math.round(v.videoHeight * scale)
      const ctx = c.getContext('2d')
      if (!ctx) { res(null); return }
      ctx.drawImage(v, 0, 0, c.width, c.height)
      // Camera still warming up or lens covered → a dark frame the vision
      // model would happily hallucinate on. Skip it cheaply.
      try {
        const px = ctx.getImageData(0, 0, c.width, c.height).data
        let lum = 0
        for (let i = 0; i < px.length; i += 64) lum += (px[i] * 3 + px[i + 1] * 6 + px[i + 2]) / 10
        if (lum / (px.length / 64) < 18) { res(null); return }
      } catch { /* getImageData blocked — just send the frame */ }
      c.toBlob((b) => res(b), 'image/jpeg', 0.7)
    })
    const tick = async () => {
      while (alive.current && frames.current < MAX_FRAMES) {
        if (inFlight.current || !streamRef.current) { await sleep(400); continue }
        inFlight.current = true
        frames.current++
        try {
          const blob = await grab()
          if (blob) {
            const parsed = await appliancePhoto(blob, 'low')
            let fresh = false
            for (const item of parsed.items) {
              const k = keyOf(item.name)
              if (!k) continue
              // One stray frame can't invent an appliance — it must be seen
              // in a second frame before it counts. (A genuinely visible item
              // reappears; a hallucination doesn't.)
              const seen = (sightings.current.get(k) ?? 0) + 1
              sightings.current.set(k, seen)
              if (seen < 2) continue
              const prev = foundMap.current.get(k)
              const qty = Math.max(prev?.quantity ?? 0, item.quantity || 1)
              foundMap.current.set(k, { ...item, quantity: qty })
              if (!prev) { fresh = true; speak(A.found(displayOf(item.name))) }
              else if (qty > (prev.quantity ?? 0)) { fresh = true; speak(A.foundMore(displayOf(item.name), qty)) }
            }
            if (fresh) setFoundList(combined())
          }
        } catch { /* a missed frame is not fatal — keep scanning */ }
        inFlight.current = false
        await sleep(800)
      }
    }
    void tick()
  }, [])

  const nextRoom = () => {
    for (const [k, v] of foundMap.current) {
      const s = sealed.current.get(k)
      sealed.current.set(k, { ...v, quantity: (s?.quantity ?? 0) + Math.round(v.quantity || 1) })
    }
    foundMap.current.clear()
    sightings.current.clear()
    frames.current = 0
    speak(A.roomDone(roomNo.current++))
    setFoundList(combined())
  }

  const [finalizing, setFinalizing] = useState(false)

  /** One last high-detail frame — the careful pass that catches what the
   *  fast low-detail sweeps missed, merged in like any other frame. */
  const finish = async () => {
    frames.current = MAX_FRAMES // stop the low-detail loop
    setFinalizing(true)
    try {
      const v = videoRef.current
      if (v?.videoWidth) {
        const scale = Math.min(1, 1280 / v.videoWidth)
        const c = document.createElement('canvas')
        c.width = Math.round(v.videoWidth * scale)
        c.height = Math.round(v.videoHeight * scale)
        c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height)
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85))
        if (blob) {
          const parsed = await appliancePhoto(blob, 'high')
          for (const item of parsed.items) {
            const k = keyOf(item.name)
            if (!k) continue
            const prev = foundMap.current.get(k)
            const qty = Math.max(prev?.quantity ?? 0, item.quantity || 1)
            foundMap.current.set(k, { ...item, quantity: qty })
          }
          setFoundList(combined())
        }
      }
    } catch { /* the careful pass is best-effort — the sweep's tally stands */ }
    setFinalizing(false)
    const items = combined()
    const heard = items.map((i) => `${Math.round(i.quantity || 1)} ${i.name}`).join(', ')
    onDone(items, heard)
  }

  return <div className="scanner">
    <video ref={videoRef} className="scanner-video" playsInline muted />
    <div className="scanner-top">{A.liveScanning} · {foundList.length}</div>
    <div className="scanner-chips">
      {foundList.map((i) => <span key={keyOf(i.name)} className="scan-chip">
        {Math.round(i.quantity || 1)}× {displayOf(i.name)}
      </span>)}
    </div>
    <div className="scanner-bar">
      {camErr
        ? <p className="warn" style={{ margin: 0 }}>{camErr}</p>
        : <p className="hint" style={{ margin: 0 }}>{A.liveHint}</p>}
      <button type="button" className="ghost" onClick={nextRoom} disabled={finalizing}>{A.nextRoom}</button>
      <button type="button" className="primary" onClick={() => void finish()} disabled={finalizing}>
        {finalizing ? A.rechecking : A.liveStop}</button>
      <button type="button" className="ghost" onClick={onCancel} disabled={finalizing}>{S.back}</button>
    </div>
  </div>
}

// ------------------------------------------------------------- units (M5)

/** "Kya hoga agar" — a what-if sandbox: pick an appliance (or your own
 *  watts), set hours and days, see monthly units and rupees instantly
 *  without touching the saved list. Results update live as you type. */
function WhatIfCard({ bills, activeKey, meterRef, appliances, update }: {
  bills: SavedBill[]; activeKey: string | null; meterRef: string | null
  appliances: Appliance[]; update: (l: Appliance[]) => void
}) {
  const keys = Object.keys(CATALOG)
  const [sel, setSel] = useState(keys[0])
  const [watts, setWatts] = useState(String(CATALOG[keys[0]].watts))
  const [hrs, setHrs] = useState(String(CATALOG[keys[0]].defaultHours))
  const [freq, setFreq] = useState<'day' | 'week'>('day')
  const [unit, setUnit] = useState<'h' | 'min'>('h')
  const [addedId, setAddedId] = useState<string | null>(null)
  const active = bills.find((b) => billKey(b) === activeKey) ?? bills[0]
  const rate = active ? avgRate(active) : null
  const entry = sel !== '__custom' ? CATALOG[sel] : null
  const w = parseFloat(watts), v = parseFloat(hrs)
  const ok = w > 0 && v > 0
  const h = v * (unit === 'min' ? 1 / 60 : 1)
  // Weekly × ~4.345 weeks; daily × 30 days.
  const units = ok ? Math.round(w * h * (freq === 'week' ? 4.345 : 30) * (entry?.duty ?? 1) / 1000) : null
  const pkr = units != null && rate != null ? Math.round(units * rate) : null
  // The ✓ stays only while the added row is actually in the list — deleting
  // it flips the button back to "شامل کریں".
  const added = addedId != null && appliances.some((a) => a.id === addedId)
  const pick = (v2: string) => {
    setSel(v2)
    setAddedId(null)
    const e = CATALOG[v2]
    if (e) { setWatts(String(e.watts)); setHrs(String(e.defaultHours)) }
  }
  const addToList = () => {
    if (!ok || !meterRef) return
    const a: Appliance = {
      id: applianceId(), refNumber: meterRef,
      en: entry ? sel : 'custom',
      name: entry ? (getLang() === 'en' ? sel : entry.ps ?? entry.ur) : sel,
      qty: 1, watts: w, wattSource: sel === '__custom' ? 'user' : 'typical',
      hoursPerDay: Math.min(24, h * (freq === 'week' ? 1 / 7 : 1)), cycling: entry?.cycling ?? false, duty: entry?.duty,
      usage: A.usageOf(v, unit, freq === 'week'),
      addedAt: new Date().toISOString(),
    }
    update([a, ...appliances])
    setAddedId(a.id)
  }
  return <details className="explain whatif-block">
    <summary>{S.whatIfTitle}</summary>
    <p className="hint">{S.whatIfPick}</p>
    <select className="whatif-sel" value={sel} onChange={(e) => pick(e.currentTarget.value)}>
      {keys.map((k) => <option key={k} value={k}>
        {getLang() === 'en' ? k : CATALOG[k].ps ?? CATALOG[k].ur} — {CATALOG[k].watts}W</option>)}
      <option value="__custom">{S.whatIfCustom}</option>
    </select>
    <div className="whatif-row">
      <label>{S.whatIfWatts}
        <input dir="ltr" inputMode="decimal" value={watts} onChange={(e) => setWatts(e.currentTarget.value)} /></label>
      <label>{S.whatIfHours}
        <input dir="ltr" inputMode="decimal" value={hrs} onChange={(e) => setHrs(e.currentTarget.value)} /></label>
      <label>{S.whatIfUnitH}/{S.whatIfUnitMin}
        <span className="seg whatif-seg">
          <button type="button" className={unit === 'h' ? 'is-on' : ''} onClick={() => setUnit('h')}>{S.whatIfUnitH}</button>
          <button type="button" className={unit === 'min' ? 'is-on' : ''} onClick={() => setUnit('min')}>{S.whatIfUnitMin}</button>
        </span></label>
      <label>{S.whatIfPer}
        <span className="seg whatif-seg">
          <button type="button" className={freq === 'day' ? 'is-on' : ''} onClick={() => setFreq('day')}>{S.whatIfPerDay}</button>
          <button type="button" className={freq === 'week' ? 'is-on' : ''} onClick={() => setFreq('week')}>{S.whatIfPerWeek}</button>
        </span></label>
    </div>
    {units != null && <>
      <p className="whatif-out">{S.whatIfResult(units, pkr)}</p>
      <p className="hint">{S.whatIfRate}{entry?.cycling ? ` · ${U.cyclingNote}` : ''}</p>
      {meterRef && <button type="button" className="mini-mic" disabled={added} onClick={addToList}>
        {added ? S.whatIfAdded : `＋ ${S.whatIfAdd}`}
      </button>}
    </>}
  </details>
}

function estUnits(a: Appliance): number {
  const duty = a.duty ?? dutyOf(a.en)
  return Math.round((a.watts ?? 0) * a.qty * a.hoursPerDay * 30 * duty / 1000)
}

/** Honest {lo,hi} band on the monthly estimate. The spread tracks where the
 *  watts came from — a sticker is nearly exact, "typical" is a guess — plus
 *  a floor for day-to-day usage wobble. A single number pretends precision
 *  we don't have; the range shows the real confidence. */
function estRange(a: Appliance): { lo: number; hi: number } {
  const mid = estUnits(a)
  const spread = a.wattSource === 'typical' || a.wattSource === 'unknown' ? 0.35
    : a.wattSource === 'web' ? 0.20 : 0.12 // user / label / calc — watts known
  return { lo: Math.max(0, Math.round(mid * (1 - spread))), hi: Math.round(mid * (1 + spread)) }
}

/** Bill-vs-appliances summary inside the آلات screen — the three numbers stay
 *  separate; the estimate never pretends to be part of the bill. */
function UnitsSummary({ bills, appliances, activeKey }: {
  bills: SavedBill[]; appliances: Appliance[]; activeKey: string | null
}) {
  const active = bills.find((b) => billKey(b) === activeKey) ?? bills[0]
  const billUnits = active?.bill.units_kwh ?? null
  if (!appliances.length || billUnits == null) return null

  const estTotal = Math.round(appliances.reduce((s, a) => s + (a.watts != null ? estUnits(a) : 0), 0))
  const unexplained = billUnits - estTotal
  const hasCycling = appliances.some((a) => a.cycling)

  return <section className="card">
    <h2>{U.title}</h2>
    <div className="bignum"><span className="bignum-label">{U.billUnits}</span><span className="bignum-value" dir="ltr">{billUnits}</span></div>
    <div className="bignum"><span className="bignum-label">{U.estTotal}</span><span className="bignum-value" dir="ltr">~{estTotal}</span></div>
    <div className="bignum"><span className="bignum-label">{U.unexplained}</span><span className="bignum-value" dir="ltr">{unexplained}</span></div>
    {estTotal > billUnits && <p className="warn">{U.tooHigh}</p>}
    {hasCycling && <p className="hint">{U.cyclingNote}</p>}
    <p className="hint">{U.estimateNote}</p>
  </section>
}

// ------------------------------------------------------------- tips (M6)

/** Monthly target — estimated appliance bill vs a rupee goal the user sets. */
function BudgetCard({ saved, mine }: { saved: SavedBill; mine: Appliance[] }) {
  const [budget, setBudget] = useState<number | null>(() => loadBudget(saved.refNumber))
  const [draft, setDraft] = useState('')
  const rate = avgRate(saved)
  const estUnits = mine.reduce((s, a) => s + applianceKwh(a), 0)
  const estPkr = rate != null ? Math.round(estUnits * rate) : null
  // Over target → a concrete plan: cut the biggest appliances' daily hours,
  // largest first, until the deficit is covered (each line priced in Rs).
  const plan: { name: string; hrs: number; rs: number }[] = []
  let planRest = 0
  if (budget != null && estPkr != null && estPkr > budget && rate != null) {
    let need = estPkr - budget
    for (const a of [...mine].filter((x) => x.watts != null && x.hoursPerDay > 0.5)
      .sort((x, y) => applianceKwh(y) - applianceKwh(x))) {
      if (need <= 0 || plan.length >= 3) break
      const perHourRs = (a.watts! * a.qty * 30 * (a.duty ?? dutyOf(a.en)) / 1000) * rate
      if (perHourRs < 1) continue
      // A cut must be livable — never "run the fridge 24h less". Always-on
      // devices cap at a few hours; others at ~60% of stated use.
      const maxCut = Math.floor(a.hoursPerDay > 20 ? 4 : a.hoursPerDay * 0.6)
      const hrs = Math.min(Math.max(1, Math.ceil(need / perHourRs)), maxCut)
      if (hrs < 1) continue
      plan.push({ name: a.name, hrs, rs: Math.round(perHourRs * hrs) })
      need -= perHourRs * hrs
    }
    // Capped cuts may not cover the whole deficit — show the leftover
    // honestly instead of letting the lines look like they sum wrong.
    planRest = Math.max(0, Math.round(need))
  }
  const setTarget = () => {
    const v = parseFloat(draft.replace(/,/g, ''))
    if (Number.isFinite(v) && v > 0) { saveBudget(saved.refNumber, v); setBudget(v); setDraft('') }
  }
  return <div className="budget-card">
    <strong>{S.budgetTitle}</strong>
    {budget == null
      ? <div className="sofar-input">
          <input type="text" inputMode="numeric" value={draft} dir="ltr" placeholder={S.budgetSet}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') setTarget() }} />
          <button type="button" className="mini-mic" onClick={setTarget}>✓</button>
        </div>
      : <>
          <p className="hint"><strong>{S.budgetTarget(budget)}</strong></p>
          {estPkr != null && <p className={estPkr > budget ? 'warn' : 'hint'}>
            {estPkr > budget ? S.budgetOver(estPkr, estPkr - budget) : S.budgetUnder(estPkr, budget)}
          </p>}
          {estPkr != null && <div className="budget-bar"><div className={`budget-fill${estPkr > budget ? ' over' : ''}`}
            style={{ width: `${Math.min(100, Math.round((estPkr / budget) * 100))}%` }} /></div>}
          {plan.length > 0 && <div className="budget-plan">
            <strong>{S.budgetPlan}</strong>
            {plan.map((p, i) => <p key={i} className="hint">• {S.budgetCut(p.name, p.hrs, p.rs)}</p>)}
            {planRest > 10 && <p className="hint">• {S.budgetRest(planRest)}</p>}
          </div>}
          <button type="button" className="mini-mic" onClick={() => { saveBudget(saved.refNumber, null); setBudget(null) }}>{S.budgetClear}</button>
        </>}
  </div>
}

function TipsScreen({ appliances, bills, activeKey, meterName }: {
  appliances: Appliance[]; bills: SavedBill[]; activeKey: string | null
  meterName: (ref: string) => string
}) {
  const active = bills.find((b) => billKey(b) === activeKey) ?? bills[0]
  if (!active) return <section className="card center"><p className="err-text">{TP.noBill}</p></section>
  const mine = appliances.filter((a) => a.refNumber === active.refNumber)
  if (!mine.length) return <section className="card center"><p className="err-text">{TP.noAppliances}</p></section>

  // Peak-hour info comes from the bill's own tariff context — only a bill
  // actually charged at peak/off-peak rates gets peak advice.
  const peak = peakInfoFor(active.data)
  const tips = tipsFor(mine, peak)
  const top = mine.filter((a) => a.watts != null).sort((x, y) => applianceKwh(y) - applianceKwh(x))[0]

  // The "faida" — savings priced at the MARGINAL slab rate when the bill has
  // a ladder (saved units peel off the most expensive band first — average
  // rate understates it), falling back to the bill's average rate when no
  // ladder applies. Peak-shift savings stay priced by the tariff delta.
  const rate = unitRate(active.bill.amount_due_pkr, active.bill.units_kwh)
  const margin = (u: number) => marginalSaving(active, u)
  const hasMargin = margin(1) != null
  const priced = tips.map(({ tip, from }) => ({
    tip, from,
    rs: tip.savingRs ?? (tip.savingUnits != null
      ? (margin(tip.savingUnits) ?? (rate != null ? tip.savingUnits * rate : 0))
      : 0),
    units: tip.savingUnits ?? 0,
  }))
  const hero = priced.reduce<typeof priced[number] | null>(
    (best, t) => (t.rs + t.units > (best ? best.rs + best.units : 0) ? t : best), null)
  const totalUnits = tips.reduce((s, { tip }) => s + (tip.savingUnits ?? 0), 0)
  const peakRs = tips.reduce((s, { tip }) => s + (tip.savingRs ?? 0), 0)
  const usageRs = totalUnits > 0
    ? (margin(totalUnits) ?? (rate != null ? Math.round(totalUnits * rate) : 0))
    : 0
  const totalRs = Math.round(usageRs + peakRs) || null
  const nextAmount = totalRs != null && active.bill.amount_due_pkr != null
    ? Math.max(0, Math.round(active.bill.amount_due_pkr - totalRs)) : null
  // Where the faida actually comes from — the biggest contributors, named.
  const contributors = priced
    .filter((p) => p.rs > 0 && p.from?.name)
    .sort((a, b) => b.rs - a.rs)
    .slice(0, 3)
  const contribRs = contributors.reduce((s, p) => s + p.rs, 0)
  const restRs = totalRs != null ? Math.round(totalRs - contribRs) : 0

  // Seasonal context (FR-10.3) — the month decides which habits matter most.
  const m = new Date().getMonth() + 1
  const season = m >= 6 && m <= 8 ? TP.seasonSummer : (m === 12 || m <= 2) ? TP.seasonWinter : TP.seasonMild

  return <>
    <div className="page-head">
      <div className="page-head-txt">
        <p className="page-head-title">{TP.title}</p>
        <p className="page-head-sub">{S.subTips}</p>
      </div>
      <span className="page-head-ic" aria-hidden="true">💡</span>
    </div>
    <section className="card">
    <p className="hint">{TP.forMeter(meterName(active.refNumber))}</p>
    <p className="hint">{season}</p>
    <BudgetCard saved={active} mine={mine} />
    {hero && <div className="tip-hero">
      <span className="tip-hero-ic" aria-hidden="true">{hero.from ? appIcon(hero.from) : '🏆'}</span>
      <span className="tip-hero-lb">{S.topTip}</span>
      <strong className="tip-hero-name">{hero.from?.name ?? top?.name ?? ''}</strong>
      {hero.from?.watts != null && <span className="tip-hero-u" dir="ltr">
        ~{applianceKwh(hero.from)} {S.units}/{getLang() === 'en' ? 'mo' : getLang() === 'ps' ? 'میاشت' : 'مہینہ'}</span>}
      {hero.rs > 0 && <span className="tip-hero-rs" dir="ltr">
        ≈ Rs {Math.round(hero.rs).toLocaleString('en-PK')}/{getLang() === 'en' ? 'mo' : getLang() === 'ps' ? 'میاشت' : 'مہینہ'}</span>}
      <small className="tip-hero-why" dir="auto">{hero.tip.text}</small>
    </div>}
    {totalRs != null && <div className="faida-card">
      <strong>{TP.faida(totalRs)}</strong>
      {nextAmount != null && <span>{TP.nextBill(active.bill.amount_due_pkr!, nextAmount)}</span>}
      {contributors.length > 0 && <ul className="faida-src">
        {contributors.map((p, i) => <li key={i}>
          {TP.faidaFrom(p.from!.name, Math.round(p.rs))}
        </li>)}
        {restRs > 5 && <li>{TP.faidaRest(restRs)}</li>}
      </ul>}
      <small>{TP.faidaHow}</small>
      <small>{hasMargin ? TP.marginNote : TP.rateNote}</small>
    </div>}
    {(() => {
      // Reduction plan — concrete daily hour-cuts on the biggest eaters,
      // each priced at the marginal slab rate. This is the "how do I get
      // the bill down" answer the habit tips alone couldn't give.
      const cuts = mine
        .filter((a) => a.watts != null && a.hoursPerDay > 0.25 && a.hoursPerDay <= 20)
        .sort((x, y) => applianceKwh(y) - applianceKwh(x))
        .slice(0, 4)
        .map((a) => {
          const cut = Math.round(Math.min(a.hoursPerDay * 0.5, Math.max(0.25, a.hoursPerDay * 0.3)) * 4) / 4
          const saveKwh = Math.round(a.watts! * a.qty * cut * 30 * (a.duty ?? dutyOf(a.en)) / 1000)
          if (saveKwh < 1) return null
          return { a, cut, saveKwh, rs: margin(saveKwh) ?? (rate != null ? Math.round(saveKwh * rate) : null) }
        })
        .filter((p): p is { a: Appliance; cut: number; saveKwh: number; rs: number | null } => p != null)
      if (!cuts.length) return null
      const cutUnits = cuts.reduce((s, p) => s + p.saveKwh, 0)
      const cutRs = margin(cutUnits) ?? (rate != null ? Math.round(cutUnits * rate) : null)
      const cutNext = cutRs != null && active.bill.amount_due_pkr != null
        ? Math.max(0, Math.round(active.bill.amount_due_pkr - cutRs)) : null
      return <div className="budget-plan">
        <strong>{TP.planTitle}</strong>
        {cuts.map((p) => <p key={p.a.id} className="hint">
          • {TP.planRow(p.a.name, p.cut, p.saveKwh)}{p.rs != null ? ` ≈ Rs ${p.rs.toLocaleString('en-PK')}` : ''}
        </p>)}
        {cutRs != null && <p className="hint">
          <strong>{TP.planTotal(cutRs)}</strong>
          {cutNext != null && ` — ${TP.nextBill(active.bill.amount_due_pkr!, cutNext)}`}
        </p>}
      </div>
    })()}
    {top && !hero?.from && <p className="hint"><strong>{TP.biggest(top.name, applianceKwh(top))}</strong></p>}
    {peak && <p className="hint">{TP.peakNote(getLang() === 'en' ? peak.en : getLang() === 'ps' ? peak.ps : peak.ur, peak.delta)}</p>}
    {peak?.delta != null && (() => {
      // TOU planner (FR-9.2) — every time-flexible appliance with its priced
      // off-peak saving, so the user can plan the whole week at a glance.
      const flex = mine.filter((a) => a.watts != null && PEAK_FLEX.test(a.en))
      if (!flex.length) return null
      return <div className="budget-plan">
        <strong>{TP.touPlanTitle}</strong>
        {flex.map((a) => <p key={a.id} className="hint">
          • {TP.touPlanRow(a.name, Math.max(1, Math.round(applianceKwh(a) * peak.delta!)))}
        </p>)}
      </div>
    })()}
    <p className="tip-how">{S.tipHow}</p>
    <div className="tip-list">
      {priced.map(({ tip, from, rs }, i) => <div key={tip.id} className="tip-row">
        <span className={`tip-ic tic-check tic-${i % 4}`} aria-hidden="true">✓</span>
        <div className="tip-body">
          <p className="tip-text">{tip.text}</p>
          <p className="hint">{from?.name && from.watts != null
            ? `${TP.usesUnits(from.name, applianceKwh(from))} · `
            : (from?.name ? `${from.name} · ` : '')}
            {tip.savingUnits != null
              ? (rs > 0 ? TP.savingRs(tip.savingUnits, Math.round(rs)) : TP.saving(tip.savingUnits))
              : tip.savingRs != null ? TP.peakSave(tip.savingRs)
              : TP.noSavingEstimate}</p>
        </div>
      </div>)}
    </div>
  </section>
  </>
}
