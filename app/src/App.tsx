import { useCallback, useEffect, useRef, useState } from 'react'
import { health, isCaptcha, lookupBill, type ApiError } from './api'
import { captchaCharsOf, digitsOf, formatRef, ruCodeOf } from './refparse'
import { speak } from './speak'
import { listen, speechSupported, type SpeechSession } from './speech'
import { loadBills, saveBill, type SavedBill } from './storage'
import { C, S } from './strings'

type Stage =
  | { name: 'home' }
  | { name: 'confirm'; digits: string; ru: 'U' | 'R' }
  | { name: 'fetching'; digits: string; ru: 'U' | 'R' }
  | { name: 'captcha'; digits: string; ru: 'U' | 'R'; sessionId: string; image: string; retry: boolean; resolved?: string }
  | { name: 'bill'; saved: SavedBill }
  | { name: 'error'; message: string }

export function App() {
  const [stage, setStage] = useState<Stage>({ name: 'home' })
  const [listening, setListening] = useState(false)
  const [partial, setPartial] = useState('')
  const [typed, setTyped] = useState('')
  const [bills, setBills] = useState<SavedBill[]>([])
  const [wakeNote, setWakeNote] = useState(false)
  const session = useRef<SpeechSession | null>(null)

  useEffect(() => { setBills(loadBills()) }, [])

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
    const s = listen('ur-PK', setPartial,
      'The speaker reads a 14-digit electricity bill reference number in Urdu or English, digit by digit or as groups.',
      12_000)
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
      const payload = await lookupBill(digits, ru, sessionId, captchaAnswer)
      if (isCaptcha(payload)) {
        setStage({ name: 'captcha', digits, ru, sessionId: payload.session_id, image: payload.captcha_image,
          retry: payload.code === 'captcha_retry', resolved: payload.resolved_reference ?? undefined })
        return
      }
      const canonical = payload.reference_number ?? digits
      const updated = saveBill(canonical, payload)
      setBills(updated)
      const saved = updated.find((b) => b.refNumber === canonical && b.bill.month === payload.bill.month)!
      setStage({ name: 'bill', saved })
    } catch (err) {
      const e = err as ApiError
      setStage({ name: 'error', message: S.errors[e.code] ?? e.detail ?? S.errors.generic })
    } finally {
      inFlight.current = false
    }
  }, [])

  // The app talks — announce each screen change in Urdu.
  useEffect(() => {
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
        speak(`${S.yourBill} — ${b.amount_due_pkr ?? ''} ${S.rupees} — ${S.dueDate} ${b.due_date ?? ''}`)
        break
      }
      case 'error':
        speak(stage.message)
        break
    }
  }, [stage])

  return <div className="app">
    <header className="top">
      <h1>{S.appName}</h1>
      <p className="tagline">{S.tagline}</p>
      {wakeNote && <p className="wake">سرور جاگ رہا ہے — ایک منٹ…</p>}
    </header>

    {stage.name === 'home' && <>
      <button type="button" className={`mic${listening ? ' is-live' : ''}`} onClick={toggleMic}
        aria-label={listening ? S.stop : S.micCta}>
        <span className="mic-icon">{listening ? '◼' : '🎙'}</span>
        <span className="mic-label">{listening ? S.listening : S.micCta}</span>
        <span className="mic-hint">{listening ? S.listeningHint : S.micHint}</span>
      </button>
      {partial && <p className="partial">“{partial}”</p>}
      <div className="typed">
        <label htmlFor="ref">{S.orType}</label>
        <div className="typed-row">
          <input id="ref" dir="ltr" inputMode="numeric" placeholder={S.typePlaceholder} value={typed}
            onChange={(e) => setTyped(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && submitTyped()}/>
          <button type="button" onClick={submitTyped} disabled={!typed.trim()}>✓</button>
        </div>
      </div>
      {bills.length > 0 && <section className="saved">
        <h2>{S.myBills}</h2>
        {bills.map((b) => <button key={`${b.refNumber}-${b.bill.month}`} type="button" className="saved-item"
          onClick={() => setStage({ name: 'bill', saved: b })}>
          <strong>{b.bill.month ?? '—'}</strong>
          <span>{b.bill.amount_due_pkr != null ? `${b.bill.amount_due_pkr} ${S.rupees}` : ''}</span>
          <small dir="ltr">{formatRef(b.refNumber)}</small>
        </button>)}
      </section>}
    </>}

    {stage.name === 'confirm' && <section className="card">
      <h2>{S.isThisRight}</h2>
      <div className="ref-big" dir="ltr">{formatRef(stage.digits)}</div>
      {stage.digits.length !== 14 && <p className="warn">⚠ {stage.digits.length}/14</p>}
      <div className="ru">
        <span>{S.ruralUrban}</span>
        {(['U', 'R'] as const).map((r) => <button key={r} type="button" dir="ltr"
          className={`ru-opt${stage.ru === r ? ' is-on' : ''}`}
          onClick={() => setStage({ name: 'confirm', digits: stage.digits, ru: r })}>{r}</button>)}
      </div>
      <div className="actions">
        <button type="button" className="primary" disabled={stage.digits.length !== 14}
          onClick={() => void fetchBill(stage.digits, stage.ru)}>{S.confirmFetch}</button>
        <button type="button" className="ghost" onClick={() => setStage({ name: 'home' })}>{S.sayAgain}</button>
      </div>
    </section>}

    {stage.name === 'fetching' && <section className="card center">
      <div className="spinner" aria-hidden="true"/>
      <h2>{S.fetching}</h2>
      <p className="hint">{S.fetchingHint}</p>
      <div className="ref-big small" dir="ltr">{formatRef(stage.digits)}</div>
    </section>}

    {stage.name === 'captcha' && <CaptchaView digits={stage.digits} ru={stage.ru} sessionId={stage.sessionId}
      image={stage.image} retry={stage.retry} resolved={stage.resolved}
      onSubmit={(answer) => void fetchBill(stage.digits, stage.ru, stage.sessionId, answer)}
      onCancel={() => setStage({ name: 'home' })}/>}

    {stage.name === 'bill' && <BillView saved={stage.saved} onBack={() => setStage({ name: 'home' })}/>}

    {stage.name === 'error' && <section className="card center">
      <div className="err-icon" aria-hidden="true">!</div>
      <p className="err-text">{stage.message}</p>
      <div className="actions">
        <button type="button" className="primary" onClick={() => setStage({ name: 'home' })}>{S.tryAgain}</button>
      </div>
    </section>}
  </div>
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
      'The speaker spells out a six character captcha code as letter names and digits, like "em el you three es gee".',
      7_000)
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

function BillView({ saved, onBack }: { saved: SavedBill; onBack: () => void }) {
  const { bill } = saved
  const money = (v: number | null) => v != null ? `${v.toLocaleString('en-PK')} ${S.rupees}` : '—'
  return <section className="card">
    <h2>{S.yourBill} — {bill.month ?? ''}</h2>
    <div className="bignum"><span className="bignum-label">{S.amount}</span><span className="bignum-value">{money(bill.amount_due_pkr)}</span></div>
    <div className="bignum"><span className="bignum-label">{S.dueDate}</span><span className="bignum-value" dir="ltr">{bill.due_date ?? '—'}</span></div>
    <div className="bignum"><span className="bignum-label">{S.units}</span><span className="bignum-value" dir="ltr">{bill.units_kwh ?? '—'}</span></div>
    {bill.payable_after_due_pkr != null && bill.due_date &&
      <p className="warn">{S.afterDue(money(bill.payable_after_due_pkr).replace(` ${S.rupees}`, ''), bill.due_date)}</p>}
    <p className="hint">{S.savedOffline}</p>
    <div className="actions"><button type="button" className="primary" onClick={onBack}>{S.back}</button></div>
  </section>
}
