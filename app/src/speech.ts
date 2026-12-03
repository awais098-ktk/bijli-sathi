/** Speech input — Urdu first.
 *
 * Two engines behind one tiny interface:
 *  - Native Android (Capacitor): records a clip with MediaRecorder and sends
 *    it to the backend's Whisper transcription — far more reliable on Urdu
 *    and spelled letters than the device's SpeechRecognizer.
 *  - Browser (dev machines): the Web Speech API, where Chrome offers it.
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

/** Best-known synchronous answer; the native path re-checks at record time. */
export const speechSupported = isNative || Boolean(WebRecognition)

export function listen(lang: string, onPartial: (text: string) => void, hint = ''): SpeechSession {
  return isNative ? nativeListen(onPartial, hint) : webListen(lang, onPartial)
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

function nativeListen(onPartial: (text: string) => void, hint: string): SpeechSession {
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
    // OS-level mic grant — reuse the speech plugin's permission prompt.
    try {
      const perm = await SpeechRecognition.requestPermissions()
      if (perm.speechRecognition !== 'granted') { finish({ text: '', error: 'denied' }); return }
    } catch { /* plugin call failed — still try getUserMedia, which prompts too */ }

    try {
      if (!navigator.mediaDevices?.getUserMedia) { finish({ text: '', error: 'no-mic' }); return }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (e: any) {
      finish({ text: '', error: e?.name === 'NotAllowedError' ? 'denied' : 'no-mic' })
      return
    }

    try {
      recorder = new MediaRecorder(stream)
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' })
        onPartial('…')
        void transcribeAudio(blob, hint).then((text) =>
          finish(text === null ? { text: '', error: 'offline' }
                                : text.trim() ? { text } : { text: '', error: 'heard-nothing' }))
      }
      recorder.start()
    } catch {
      finish({ text: '', error: 'no-mic' })
    }
  })()

  setTimeout(() => { try { recorder?.stop() } catch { /* not started yet */ } }, 30_000)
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
