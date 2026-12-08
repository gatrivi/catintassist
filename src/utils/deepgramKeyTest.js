// One cheap check that a Deepgram key can actually OPEN A LISTEN SOCKET before
// we rely on it. Browser CORS blocks /v1/projects, but /v1/listen is
// CORS-enabled and is the exact permission we need, so we POST a tiny
// (0.2 s) silent WAV there and read 200/401/403. A bad/revoked key fails here
// instead of turning into a confusing 1006 WebSocket error on the first call.

const buildSilenceWav = (seconds = 0.2, sampleRate = 16000) => {
  const samples = Math.max(1, Math.floor(seconds * sampleRate));
  const dataBytes = samples * 2; // 16-bit mono
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Uint8Array(buf);
};

/**
 * @returns {Promise<{ok: boolean|null, status: number, message: string}>}
 *   ok === true  → key accepted and can listen
 *   ok === false → key rejected (auth)
 *   ok === null  → could not decide (network/CORS/unexpected status)
 */
export const testDeepgramKey = async (key, { timeoutMs = 8000 } = {}) => {
  const k = (key || '').trim();
  if (!k) return { ok: false, status: 0, message: 'No key provided.' };

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(
      'https://api.deepgram.com/v1/listen?model=nova-3-general&language=en&smart_format=true',
      {
        method: 'POST',
        headers: {
          Authorization: `Token ${k}`,
          'Content-Type': 'audio/wav',
        },
        body: buildSilenceWav(),
        signal: ctrl ? ctrl.signal : undefined,
      },
    );
    if (timer) clearTimeout(timer);
    if (res.ok) return { ok: true, status: res.status, message: 'Key accepted (listen OK).' };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: res.status, message: 'Deepgram rejected this key (auth).' };
    }
    return { ok: null, status: res.status, message: `Deepgram answered ${res.status}; could not verify.` };
  } catch (err) {
    if (timer) clearTimeout(timer);
    return { ok: null, status: 0, message: 'Could not reach Deepgram to test (network/CORS).' };
  }
};
