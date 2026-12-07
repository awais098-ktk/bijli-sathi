/** Spoken prompts — the app talks back in Urdu.
 *
 * One voice everywhere: the backend's OpenAI TTS (gpt-4o-mini-tts, guided to
 * speak slow, clear Urdu) serves the same natural audio on the phone and the
 * laptop. The device TTS engine is the fallback when the server call fails —
 * Google TTS ships Urdu on most phones but quality varies device to device,
 * which is why it no longer leads. Every call interrupts the previous prompt
 * — the newest screen always wins.
 */
import { Capacitor } from '@capacitor/core'
import { TextToSpeech } from '@capacitor-community/text-to-speech'
import { ttsAudio } from './api'

const isNative = Capacitor.isNativePlatform()
const LANG = 'ur-PK'

let currentAudio: HTMLAudioElement | null = null

function stopVoices() {
  if (currentAudio) { currentAudio.pause(); currentAudio = null }
  try { speechSynthesis.cancel() } catch { /* not everywhere */ }
  if (isNative) void TextToSpeech.stop().catch(() => {})
}

async function deviceFallback(text: string) {
  if (isNative) {
    try { await TextToSpeech.speak({ text, lang: LANG, rate: 0.95 }); return } catch { /* fall through */ }
  }
  try {
    const u = new SpeechSynthesisUtterance(text)
    u.lang = LANG
    u.rate = 0.95
    speechSynthesis.speak(u)
  } catch { /* no TTS here — silent */ }
}

export function speak(text: string): void {
  if (!text.trim()) return
  stopVoices()
  void (async () => {
    const blob = await ttsAudio(text)
    if (blob) {
      const audio = new Audio(URL.createObjectURL(blob))
      audio.onended = () => { URL.revokeObjectURL(audio.src); if (currentAudio === audio) currentAudio = null }
      currentAudio = audio
      try { await audio.play(); return } catch { /* autoplay blocked — fall through */ }
      currentAudio = null
    }
    await deviceFallback(text)
  })()
}
