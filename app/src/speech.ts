/** Speech input — Urdu first.
 *
 * Two engines behind one tiny interface:
 *  - Native Android (Capacitor): the device's SpeechRecognizer via
 *    @capacitor-community/speech-recognition — this is what the APK uses.
 *  - Browser (dev machines): the Web Speech API, where Chrome offers it.
 *
 * `done` resolves with the full transcript when the session ends — either the
 * user taps the mic again (our designed UX) or the engine ends on its own.
 */
import { Capacitor } from '@capacitor/core'
import { SpeechRecognition } from '@capacitor-community/speech-recognition'

export interface SpeechSession {
  stop: () => void
  done: Promise<string>
}

const isNative = Capacitor.isNativePlatform()
const WebRecognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition

/** Best-known synchronous answer; native availability is re-checked in listen(). */
export const speechSupported = isNative || Boolean(WebRecognition)

export function listen(lang: string, onPartial: (text: string) => void): SpeechSession {
  return isNative ? nativeListen(lang, onPartial) : webListen(lang, onPartial)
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

function nativeListen(lang: string, onPartial: (text: string) => void): SpeechSession {
  let latest = ''
  let resolveDone: (text: string) => void = () => {}
  let settled = false
  let handle: { remove: () => Promise<void> } | undefined
  const finish = () => {
    if (settled) return
    settled = true
    void handle?.remove()
    resolveDone(latest)
  }
  const done = new Promise<string>((resolve) => { resolveDone = resolve })

  void (async () => {
    try {
      const { available } = await SpeechRecognition.available()
      if (!available) { finish(); return }
      const perm = await SpeechRecognition.requestPermissions()
      if (perm.speechRecognition !== 'granted') { finish(); return }
      handle = await SpeechRecognition.addListener('partialResults', (data: any) => {
        latest = data?.matches?.[0] ?? latest
        if (latest) onPartial(latest)
      })
      await SpeechRecognition.start({ language: lang, partialResults: true, popup: false, maxResults: 1 })
      // Safety: never listen forever — Android ends on silence but cheap devices differ.
      setTimeout(() => { void SpeechRecognition.stop(); finish() }, 30_000)
    } catch {
      finish()
    }
  })()

  return { stop: () => { void SpeechRecognition.stop(); finish() }, done }
}
