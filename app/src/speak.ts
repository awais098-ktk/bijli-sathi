/** Spoken prompts — the app talks back in Urdu.
 *
 * Native Android uses the device TTS engine via
 * @capacitor-community/text-to-speech (Google TTS ships Urdu on most phones);
 * in browser dev it falls back to the Web Speech synthesis API. Every call
 * interrupts the previous prompt — the newest screen always wins.
 */
import { Capacitor } from '@capacitor/core'
import { TextToSpeech } from '@capacitor-community/text-to-speech'

const isNative = Capacitor.isNativePlatform()
const LANG = 'ur-PK'

export function speak(text: string): void {
  if (!text.trim()) return
  if (isNative) {
    void TextToSpeech.stop().catch(() => {})
    void TextToSpeech.speak({ text, lang: LANG, rate: 0.95 }).catch(() => {})
    return
  }
  try {
    speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = LANG
    u.rate = 0.95
    speechSynthesis.speak(u)
  } catch { /* no TTS in this browser — silent */ }
}
