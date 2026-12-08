// One cheap, zero-audio check that a Deepgram key is real before we save it.
// GET /v1/projects is free (no audio minutes) and returns 200/401/403, so a
// bad or expired key fails here instead of turning into a confusing WebSocket
// error on the first call.

/**
 * @returns {Promise<{ok: boolean|null, status: number, message: string}>}
 *   ok === true  → key accepted
 *   ok === false → key rejected (auth)
 *   ok === null  → could not decide (network/CORS/unexpected status)
 */
export const testDeepgramKey = async (key, { timeoutMs = 8000 } = {}) => {
  const k = (key || '').trim();
  if (!k) return { ok: false, status: 0, message: 'No key provided.' };

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch('https://api.deepgram.com/v1/projects', {
      method: 'GET',
      headers: { Authorization: `Token ${k}` },
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    if (res.ok) return { ok: true, status: res.status, message: 'Key accepted by Deepgram.' };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: res.status, message: 'Deepgram rejected this key (auth).' };
    }
    return { ok: null, status: res.status, message: `Deepgram answered ${res.status}; could not verify.` };
  } catch (err) {
    if (timer) clearTimeout(timer);
    return { ok: null, status: 0, message: 'Could not reach Deepgram to test (network/CORS).' };
  }
};
