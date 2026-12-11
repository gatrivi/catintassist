import {
  shouldWakeFromVad,
  updateVadLoudFrames,
  hasSpeechText,
  shouldSpeechAutoStart,
  IDLE_EAR_RMS_THRESHOLD,
  IDLE_EAR_TRIGGER_FRAMES,
  isSilenceHallucination,
  inRefractory,
  STOP_REFACTORY_MS,
} from './idleEar';

describe('idleEar VAD wake rules', () => {
  it('needs N consecutive loud frames to wake', () => {
    expect(shouldWakeFromVad(IDLE_EAR_TRIGGER_FRAMES)).toBe(true);
    expect(shouldWakeFromVad(10)).toBe(true);
    expect(shouldWakeFromVad(IDLE_EAR_TRIGGER_FRAMES - 1)).toBe(false);
    expect(shouldWakeFromVad(0)).toBe(false);
  });

  it('counts loud frames and resets on silence', () => {
    const loud = { rms: IDLE_EAR_RMS_THRESHOLD, prevLoudFrames: 0 };
    const next = updateVadLoudFrames(loud);
    expect(next).toBe(1);
    expect(updateVadLoudFrames({ ...loud, prevLoudFrames: next })).toBe(2);
    // quiet frame resets the streak
    expect(updateVadLoudFrames({ rms: 0.001, prevLoudFrames: 2 })).toBe(0);
  });

  it('starts on any audible text, even low-confidence mumbling (v4.123.0 fix B)', () => {
    const idle = { isActive: false, isZombie: false };
    expect(hasSpeechText('hello?')).toBe(true);
    expect(hasSpeechText('  ')).toBe(false);
    expect(hasSpeechText('')).toBe(false);
    expect(hasSpeechText(null)).toBe(false);
    // low-conf opener still starts — confidence is not in this gate
    expect(shouldSpeechAutoStart({ transcript: 'mumbld name', ...idle })).toBe(true);
    expect(shouldSpeechAutoStart({ transcript: '', ...idle })).toBe(false);
    expect(shouldSpeechAutoStart({ transcript: 'hi', isActive: true, isZombie: false })).toBe(false);
    expect(shouldSpeechAutoStart({ transcript: 'hi', isActive: false, isZombie: true })).toBe(false);
  });

  // v4.235.3: call-end phantom loop — stock hallucinations can't auto-start.
  it('refuses known silence hallucinations + punctuation-only + known phrases', () => {
    const idle = { isActive: false, isZombie: false };
    for (const t of ['Thank you.', 'Thank you', 'Muchas gracias.', 'Gracias', 'Music', 'Música', 'BELL RINGS', 'Suena la campana', 'Beep.', 'Pitido', '...', '.', '…', 'you', 'tú', 'Silence', 'Silencio', 'Bye', 'Goodbye', 'Adiós']) {
      expect(isSilenceHallucination(t)).toBe(true);
      expect(shouldSpeechAutoStart({ transcript: t, ...idle })).toBe(false);
    }
    expect(isSilenceHallucination('mumbld name')).toBe(false);
    expect(isSilenceHallucination('thank you, doctor Smith')).toBe(false); // real words inside
    expect(isSilenceHallucination('')).toBe(true);
  });

  it('inRefractory blocks waking shortly after STOP, releases after the window', () => {
    expect(inRefractory(1000, 1000 + STOP_REFACTORY_MS - 1)).toBe(true);
    expect(inRefractory(1000, 1000 + STOP_REFACTORY_MS)).toBe(false);
    expect(inRefractory(0, 5000)).toBe(false); // never stopped
  });
});
