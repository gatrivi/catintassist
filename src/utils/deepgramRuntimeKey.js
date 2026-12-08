let runtimeDeepgramKey = null;

const REMEMBER_KEY = 'dg_remember_key';
const REMEMBER_UNTIL = 'dg_remember_until';
const SESSION_KEY = 'dg_session_key';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export const getRuntimeDeepgramKey = () => runtimeDeepgramKey;

/** Mask key tail for display in errors/settings. */
export const maskDeepgramKey = (key) => {
  if (!key || typeof key !== 'string') return '—';
  const k = key.trim();
  if (k.length <= 4) return '****';
  return `...${k.slice(-4)}`;
};

/** Which key source wins: runtime (Settings) → env → legacy. */
export const getDeepgramKeySource = () => {
  const runtime = getRuntimeDeepgramKey();
  if (isValidDeepgramApiKey(runtime)) return 'runtime';
  const env = process.env.REACT_APP_DEEPGRAM_API_KEY;
  if (isValidDeepgramApiKey(env)) return 'env';
  try {
    const legacy = localStorage.getItem('DEEPGRAM_API_KEY');
    if (isValidDeepgramApiKey(legacy)) return 'legacy';
  } catch (_) {}
  return 'none';
};

export const getDeepgramKeyInfo = () => {
  const source = getDeepgramKeySource();
  const key = getEffectiveDeepgramKey();
  return { source, key, masked: maskDeepgramKey(key) };
};

/** Runtime (Settings) first, then env, then legacy localStorage. */
export const getEffectiveDeepgramKey = () => {
  const runtime = getRuntimeDeepgramKey();
  if (isValidDeepgramApiKey(runtime)) return runtime.trim();
  const env = process.env.REACT_APP_DEEPGRAM_API_KEY;
  if (isValidDeepgramApiKey(env)) return env.trim();
  try {
    const legacy = localStorage.getItem('DEEPGRAM_API_KEY');
    if (isValidDeepgramApiKey(legacy)) return legacy.trim();
  } catch (_) {}
  return null;
};

/** True when env and runtime keys both valid but differ. */
export const hasConflictingDeepgramKeys = () => {
  const runtime = getRuntimeDeepgramKey();
  const env = process.env.REACT_APP_DEEPGRAM_API_KEY;
  if (!isValidDeepgramApiKey(runtime) || !isValidDeepgramApiKey(env)) return false;
  return runtime.trim() !== env.trim();
};

export const hasConfiguredDeepgramKey = () => Boolean(getEffectiveDeepgramKey());

/** True when CRA baked REACT_APP_DEEPGRAM_API_KEY into this build (Vercel deploy-time). */
export const hasBundledDeepgramKey = () =>
  isValidDeepgramApiKey(process.env.REACT_APP_DEEPGRAM_API_KEY);

/** User must paste/unlock a key — false when env/runtime/legacy already works. */
export const needsUserSuppliedDeepgramKey = () => !hasConfiguredDeepgramKey();

export const isValidDeepgramApiKey = (key) => {
  if (!key || typeof key !== 'string') return false;
  const k = key.trim();
  if (!k) return false;
  if (k === 'your_deepgram_api_key_here') return false;
  if (k.length < 10) return false;
  // Real Deepgram keys are base64url-ish tokens. Reject anything that looks
  // like pasted code / whitespace / JSON — the old length-only check accepted
  // such junk and it became an invalid WebSocket subprotocol (SyntaxError).
  if (!/^[A-Za-z0-9_-]+$/.test(k)) return false;
  return true;
};

/** True when an encrypted vault copy exists on this device (legacy storage). */
export const hasSavedDeepgramVault = () => {
  try {
    return !!localStorage.getItem('dg_cipher');
  } catch (_) {
    return false;
  }
};

/**
 * Full wipe of every saved representation of the key: remembered/session key,
 * legacy localStorage key, and the encrypted vault copy. After this the build
 * (Vercel) key wins. Use for "Remove saved key" / "Use build key".
 */
export const clearSavedKey = () => {
  try {
    localStorage.removeItem(REMEMBER_KEY);
    localStorage.removeItem(REMEMBER_UNTIL);
    sessionStorage.removeItem(SESSION_KEY);
    localStorage.removeItem('DEEPGRAM_API_KEY');
    localStorage.removeItem('dg_cipher');
    localStorage.removeItem('dg_salt');
    localStorage.removeItem('dg_iv');
  } catch (_) {}
  runtimeDeepgramKey = null;
  try {
    window.dispatchEvent(new Event('cat_deepgram_runtime_key_changed'));
  } catch (_) {}
};

export const isRememberExpired = () => {
  try {
    const until = Number(localStorage.getItem(REMEMBER_UNTIL) || 0);
    return until > 0 && Date.now() >= until;
  } catch {
    return false;
  }
};

export const rememberDeepgramKey = (key) => {
  const k = (key || '').trim();
  if (!isValidDeepgramApiKey(k)) return;
  try {
    localStorage.setItem(REMEMBER_KEY, k);
    localStorage.setItem(REMEMBER_UNTIL, String(Date.now() + THIRTY_DAYS_MS));
    sessionStorage.setItem(SESSION_KEY, k);
  } catch (_) {}
  runtimeDeepgramKey = k;
  try {
    window.dispatchEvent(new Event('cat_deepgram_runtime_key_changed'));
  } catch (_) {}
};

export const clearRememberedKey = () => {
  try {
    localStorage.removeItem(REMEMBER_KEY);
    localStorage.removeItem(REMEMBER_UNTIL);
    sessionStorage.removeItem(SESSION_KEY);
  } catch (_) {}
  runtimeDeepgramKey = null;
  try {
    window.dispatchEvent(new Event('cat_deepgram_runtime_key_changed'));
  } catch (_) {}
};

export const restoreRememberedKey = () => {
  try {
    const until = Number(localStorage.getItem(REMEMBER_UNTIL) || 0);
    if (until && Date.now() >= until) {
      localStorage.removeItem(REMEMBER_KEY);
      localStorage.removeItem(REMEMBER_UNTIL);
      sessionStorage.removeItem(SESSION_KEY);
      return false;
    }
    const k =
      (until && Date.now() < until ? localStorage.getItem(REMEMBER_KEY) : null) ||
      sessionStorage.getItem(SESSION_KEY);
    if (isValidDeepgramApiKey(k)) {
      runtimeDeepgramKey = k.trim();
      return true;
    }
  } catch (_) {}
  return false;
};

export const setRuntimeDeepgramKey = (key) => {
  if (key && isValidDeepgramApiKey(key)) {
    rememberDeepgramKey(key);
    return;
  }
  if (!key) {
    clearRememberedKey();
    return;
  }
  runtimeDeepgramKey = key || null;
  try {
    window.dispatchEvent(new Event('cat_deepgram_runtime_key_changed'));
  } catch (_) {}
};

restoreRememberedKey();
