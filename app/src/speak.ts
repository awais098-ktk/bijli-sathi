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
import { getLang } from './strings'
import { loadVoice } from './storage'

const isNative = Capacitor.isNativePlatform()

let currentAudio: HTMLAudioElement | null = null
let speakGen = 0 // newest speak() wins — a stale slow TTS reply must not play

function stopVoices() {
  if (currentAudio) { currentAudio.pause(); currentAudio = null }
  try { speechSynthesis.cancel() } catch { /* not everywhere */ }
  if (isNative) void TextToSpeech.stop().catch(() => {})
}

async function deviceFallback(text: string, lang: string) {
  if (isNative) {
    try { await TextToSpeech.speak({ text, lang, rate: 0.95 }); return } catch { /* fall through */ }
  }
  try {
    const u = new SpeechSynthesisUtterance(text)
    u.lang = lang
    u.rate = 0.95
    speechSynthesis.speak(u)
  } catch { /* no TTS here — silent */ }
}

/** Speaks `text`; resolves true only when audio actually played (or native
 *  TTS was invoked) — false means "probably silent", e.g. autoplay blocked
 *  before the first user gesture, so the caller can retry on first tap. */
export function speak(text: string): Promise<boolean> {
  if (!text.trim()) return Promise.resolve(false)
  stopVoices()
  const gen = ++speakGen
  const stale = () => gen !== speakGen
  const l = getLang()
  const lang = l === 'en' ? 'en-US' : l === 'ps' ? 'ps-AF' : 'ur-PK'
  return (async () => {
    let blob: Blob | null = null
    try { blob = await ttsAudio(text, lang.slice(0, 2), loadVoice() ?? undefined) }
    catch { /* server TTS down/rate-limited — device voice still tries */ }
    if (stale()) return false
    if (blob) {
      const audio = new Audio(URL.createObjectURL(blob))
      audio.onended = () => { URL.revokeObjectURL(audio.src); if (currentAudio === audio) currentAudio = null }
      currentAudio = audio
      try { await audio.play(); return true } catch { /* autoplay blocked — fall through */ }
      currentAudio = null
    }
    if (stale()) return false
    if (isNative) {
      try { await TextToSpeech.speak({ text, lang, rate: 0.95 }); return true } catch { /* fall through */ }
    }
    if (!stale()) await deviceFallback(text, lang)
    return false
  })()
}
