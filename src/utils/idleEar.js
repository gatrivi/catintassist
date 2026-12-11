// Idle-ear rules (v4.92.0) — pure helpers, unit-tested.
// Between calls the Deepgram sockets stay warm (KeepAlive pings only — ZERO
// audio sent, so zero Deepgram usage) and a local VAD on the preserved
// tab/cable stream wakes the recorder when speech appears → transcript →
// speech auto-connect starts the call by itself.

/** RMS above this counts as "loud" (speech energy vs silence/hiss). */
export const IDLE_EAR_RMS_THRESHOLD = 0.02;

/** Consecutive loud 100ms frames needed before waking (~300ms of speech). */
export const IDLE_EAR_TRIGGER_FRAMES = 3;

export const updateVadLoudFrames = ({ rms, prevLoudFrames }) =>
  rms >= IDLE_EAR_RMS_THRESHOLD ? prevLoudFrames + 1 : 0;

export const shouldWakeFromVad = (loudFrames) =>
  loudFrames >= IDLE_EAR_TRIGGER_FRAMES;

/** Any non-empty transcript counts as audible speech for auto-START
 * (v4.123.0 fix B — a mumbled opener is still intake). */
export const hasSpeechText = (transcript) =>
  String(transcript || '').trim().length > 0;

/** Off-call start gate: audible text + not active + not zombie. Confidence
 * is deliberately NOT part of this gate — it stays for billing/activity
 * signals only (useDeepgram keeps the >0.4 checks there). v4.235.3: still
 * refuses known silence hallucinations (stock phrases on beeps/music). */
export const shouldSpeechAutoStart = ({ transcript, isActive, isZombie }) =>
  hasSpeechText(transcript) && !isSilenceHallucination(transcript) && !isActive && !isZombie;

// Phrases Whisper/Groq hallucinate on silence, beeps, hold music, chimes.
// Blocked ONLY when they are the whole content. CONNECT always works.
const SILENCE_HALLUCINATIONS = new Set([
  'thank you', 'thanks', 'thank you for watching', 'thanks for watching',
  'you', 'u', 'tu', 'tú', 'muchas gracias', 'gracias', 'gracias por ver',
  'music', 'música', 'musica', 'beep', 'pitido', 'bell rings', 'suena la campana',
  'silence', 'silencio', 'bye', 'goodbye', 'adios', 'adiós',
]);
const norm = (s) =>
  String(s || '').toLowerCase().trim()
    .replace(/^[.!?,;:…\-\s]+/u, '')
    .replace(/[.!?,;:…\-\s]+$/u, '');
export const isSilenceHallucination = (transcript) => {
  const t = norm(transcript);
  if (!t) return true;             // punctuation-only counts as no speech
  if (!/[a-z0-9áéíóúñ]/i.test(t)) return true;
  return SILENCE_HALLUCINATIONS.has(t);
};

/** Post-STOP refractory (ms): call-end chimes/beeps can't wake a new call. */
export const STOP_REFACTORY_MS = 10_000;
export const inRefractory = (stoppedAtMs, nowMs = Date.now(), ms = STOP_REFACTORY_MS) =>
  Number(stoppedAtMs) > 0 && nowMs - stoppedAtMs < ms;
