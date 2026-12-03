/** Spoken prompts — the app talks back in Urdu.
 *
 * Native Android uses the device TTS engine via
 * @capacitor-community/text-to-speech (Google TTS ships Urdu on most phones).
 * Browsers get the backend's OpenAI TTS — desktop Chrome ships no Urdu voice
 * at all, and the same audio sounds identical everywhere. If the backend TTS
 * call fails, the Web Speech synthesis API is the quiet fallback.
 * Every call interrupts the previous prompt — the newest screen always wins.
 */
import { Capacitor } from '@capacitor/core'
import { TextToSpeech } from '@capacitor-community/text-to-speech'
import { ttsAudio } from './api'

const isNative = Capacitor.isNativePlatform()
const LANG = 'ur-PK'

let currentAudio: HTMLAudioElement | null = null

function stopWebVoice() {
  if (currentAudio) { currentAudio.pause(); currentAudio = null }
  try { speechSynthesis.cancel() } catch { /* not everywhere */ }
}

async function webSpeak(text: string) {
  stopWebVoice()
  const blob = await ttsAudio(text)
  if (blob) {
    const audio = new Audio(URL.createObjectURL(blob))
    audio.onended = () => { URL.revokeObjectURL(audio.src); if (currentAudio === audio) currentAudio = null }
    currentAudio = audio
    try { await audio.play(); return } catch { /* autoplay blocked — fall through */ }
    currentAudio = null
  }
  try {
    const u = new SpeechSynthesisUtterance(text)
    u.lang = LANG
    u.rate = 0.95
    speechSynthesis.speak(u)
  } catch { /* no TTS in this browser — silent */ }
}

export function speak(text: string): void {
  if (!text.trim()) return
  if (isNative) {
    void TextToSpeech.stop().catch(() => {})
    void TextToSpeech.speak({ text, lang: LANG, rate: 0.95 }).catch(() => {})
    return
  }
  void webSpeak(text)
}
