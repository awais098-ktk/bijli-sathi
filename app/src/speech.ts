/** Speech input — Urdu first.
 *
 * Two engines behind one tiny interface:
 *  - Native Android (Capacitor): records a clip with MediaRecorder and sends
 *    it to the backend's Whisper transcription — far more reliable on Urdu
 *    and spelled letters than the device's SpeechRecognizer.
 *  - Browser (dev machines): the Web Speech API, where Chrome offers it.
 *
 * `done` resolves with the full transcript when the session ends — either the
 * user taps the mic again (our designed UX) or the safety timeout fires.
 */
import { Capacitor } from '@capacitor/core'
import { SpeechRecognition } from '@capacitor-community/speech-recognition'
import { transcribeAudio } from './api'

export interface SpeechSession {
  stop: () => void
  done: Promise<string>
}

const isNative = Capacitor.isNativePlatform()
const WebRecognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition

/** Best-known synchronous answer; native availability is re-checked in listen(). */
export const speechSupported = isNative || Boolean(WebRecognition)

export function listen(lang: string, onPartial: (text: string) => void, hint = ''): SpeechSession {
  return isNative ? nativeListen(lang, onPartial, hint) : webListen(lang, onPartial)
}

function webListen(lang: string, onPartial: (text: string) => void): SpeechSession {
  const rec = new WebRecognition()
  rec.lang = lang
  rec.interimResults = true
  rec.continuous = false
  let final = ''
  const done = new Promise<string>((resolve) => {
    rec.onresult = (e: any) => {
      let interim = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript
        else interim += e.results[i][0].transcript
      }
      onPartial(final + interim)
    }
    rec.onend = () => resolve(final)
    rec.onerror = () => resolve(final)
  })
  rec.start()
  return { stop: () => rec.stop(), done }
}

function nativeListen(_lang: string, onPartial: (text: string) => void, hint: string): SpeechSession {
  let resolveDone: (text: string) => void = () => {}
  let settled = false
  let recorder: MediaRecorder | undefined
  let stream: MediaStream | undefined
  const chunks: Blob[] = []
  const finish = (text = '') => {
    if (settled) return
    settled = true
    stream?.getTracks().forEach((t) => t.stop())
    resolveDone(text)
  }
  const done = new Promise<string>((resolve) => { resolveDone = resolve })

  void (async () => {
    try {
      // Reuse the speech plugin only for the OS-level mic permission prompt.
      const perm = await SpeechRecognition.requestPermissions()
      if (perm.speechRecognition !== 'granted') { finish(); return }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      recorder = new MediaRecorder(stream)
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' })
        onPartial('…')
        void transcribeAudio(blob, hint).then(finish)
      }
      recorder.start()
    } catch {
      finish()
    }
  })()

  setTimeout(() => { try { recorder?.stop() } catch { /* not started yet */ } }, 30_000)
  return { stop: () => { try { recorder?.stop() } catch { finish() } }, done }
}
