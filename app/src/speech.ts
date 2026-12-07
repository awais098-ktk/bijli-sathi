/** Speech input — Urdu first.
 *
 * One path everywhere MediaRecorder works (native WebView AND desktop/mobile
 * browsers): record a clip → backend Whisper transcription. The browser's own
 * Web Speech API is only a last-resort fallback — it ends on a short pause and
 * its Urdu is weak, which was why spoken numbers took 5-6 tries on the web.
 *
 * `done` resolves with a MicOutcome — text plus, on failure, a reason the UI
 * can turn into an honest message (denied / no-mic / offline / heard-nothing)
 * instead of a bare "couldn't hear you".
 */
import { Capacitor } from '@capacitor/core'
import { SpeechRecognition } from '@capacitor-community/speech-recognition'
import { transcribeAudio } from './api'

export interface MicOutcome {
  text: string
  error?: 'denied' | 'no-mic' | 'offline' | 'heard-nothing'
}

export interface SpeechSession {
  stop: () => void
  done: Promise<MicOutcome>
}

const isNative = Capacitor.isNativePlatform()
const WebRecognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition

const openMic = () => navigator.mediaDevices.getUserMedia({ audio: true })

const hasRecorder = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)

/** Best-known synchronous answer; the record path re-checks at record time. */
export const speechSupported = hasRecorder || isNative || Boolean(WebRecognition)

export function listen(
  lang: string,
  onPartial: (text: string) => void,
  hint = '',
  autoStopMs = 30_000,
): SpeechSession {
  if (hasRecorder) return recorderListen(onPartial, hint, autoStopMs, lang.slice(0, 2))
  return webListen(lang, onPartial)
}

function webListen(lang: string, onPartial: (text: string) => void): SpeechSession {
  const rec = new WebRecognition()
  rec.lang = lang
  rec.interimResults = true
  rec.continuous = false
  let final = ''
  const done = new Promise<MicOutcome>((resolve) => {
    rec.onresult = (e: any) => {
      let interim = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript
        else interim += e.results[i][0].transcript
      }
      onPartial(final + interim)
    }
    rec.onend = () => resolve({ text: final, error: final.trim() ? undefined : 'heard-nothing' })
    rec.onerror = (e: any) => resolve({
      text: final,
      error: e?.error === 'not-allowed' ? 'denied' : (final.trim() ? undefined : 'heard-nothing'),
    })
  })
  rec.start()
  return { stop: () => rec.stop(), done }
}

function recorderListen(onPartial: (text: string) => void, hint: string, autoStopMs: number, lang = ''): SpeechSession {
  let resolveDone: (o: MicOutcome) => void = () => {}
  let settled = false
  let recorder: MediaRecorder | undefined
  let stream: MediaStream | undefined
  const chunks: Blob[] = []
  const finish = (o: MicOutcome) => {
    if (settled) return
    settled = true
    stream?.getTracks().forEach((t) => t.stop())
    resolveDone(o)
  }
  const done = new Promise<MicOutcome>((resolve) => { resolveDone = resolve })

  void (async () => {
    if (!navigator.mediaDevices?.getUserMedia) { finish({ text: '', error: 'no-mic' }); return }

    // Ask the WebView directly first — the OS grant may already exist and the
    // speech plugin's own permission report is unreliable on some phones.
    let denied = false
    stream = await openMic().catch((e: any) => {
      denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError'
      return undefined
    })
    if (!stream && denied && isNative) {
      // Native only: surface the OS prompt via the plugin, then retry once.
      // On web, getUserMedia's own prompt already covers this.
      try { await SpeechRecognition.requestPermissions() } catch { /* keep going */ }
      stream = await openMic().catch(() => undefined)
    }
    if (!stream) { finish({ text: '', error: denied ? 'denied' : 'no-mic' }); return }

    try {
      recorder = new MediaRecorder(stream)
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
      // The window counts from when recording ACTUALLY starts — getUserMedia
      // and the permission dialog can eat seconds before that, which was
      // cutting the last spoken digits on slow first-time grants.
      recorder.onstart = () => {
        setTimeout(() => { try { recorder?.stop() } catch { /* already off */ } }, autoStopMs)
      }
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' })
        onPartial('…')
        void transcribeAudio(blob, hint, lang).then((text) =>
          finish(text === null ? { text: '', error: 'offline' }
                                : text.trim() ? { text } : { text: '', error: 'heard-nothing' }))
      }
      recorder.start()
    } catch {
      finish({ text: '', error: 'no-mic' })
    }
  })()

  return {
    stop: () => {
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop() } catch { finish({ text: '', error: 'heard-nothing' }) }
      } else {
        finish({ text: '', error: 'heard-nothing' })
      }
    },
    done,
  }
}
