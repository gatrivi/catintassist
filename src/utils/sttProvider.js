// STT provider switch (v4.231.0): Deepgram cloud (default) OR a local Whisper
// gateway that speaks the SAME /v1/listen WebSocket protocol. Local needs no
// API key and runs on this machine. The app pipeline is identical either way,
// so this only decides which URL/protocol a socket is built with.
import { buildListenUrl, loadSttLatencyMode } from './deepgramListenConfig';
import { getEffectiveDeepgramKey } from './deepgramRuntimeKey';

export const STT_PROVIDER_KEY = 'catint_stt_provider_v1';   // 'deepgram' | 'local'
export const STT_LOCAL_URL_KEY = 'catint_local_stt_url_v1';  // ws://127.0.0.1:59211/v1/listen
export const DEFAULT_LOCAL_STT_URL = 'ws://127.0.0.1:59211/v1/listen';

const read = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

export const readSttProvider = () => (read(STT_PROVIDER_KEY) === 'local' ? 'local' : 'deepgram');
export const isLocalStt = () => readSttProvider() === 'local';
export const providerNeedsKey = () => !isLocalStt();

export const saveSttProvider = (next) => {
  const value = next === 'local' ? 'local' : 'deepgram';
  try {
    localStorage.setItem(STT_PROVIDER_KEY, value);
  } catch {
    /* private mode: session default stands */
  }
  try {
    window.dispatchEvent(new CustomEvent('catint_stt_provider_changed', { detail: value }));
  } catch {
    /* no window (tests/SSR) */
  }
  return value;
};

export const readLocalSttUrl = () => {
  const raw = read(STT_LOCAL_URL_KEY);
  return raw && /^wss?:\/\//i.test(raw) ? raw : DEFAULT_LOCAL_STT_URL;
};

export const saveLocalSttUrl = (url) => {
  const clean = String(url || '').trim();
  if (!/^wss?:\/\//i.test(clean)) return readLocalSttUrl();
  try {
    localStorage.setItem(STT_LOCAL_URL_KEY, clean);
  } catch {
    /* ignore */
  }
  return clean;
};

/**
 * Pure-ish: pick URL + subprotocols for the active provider. Exposed separately
 * from buildProviderSocket so it can be unit-tested without a WebSocket.
 */
export const resolveProviderSocketConfig = (lang, mode = loadSttLatencyMode(), bias = {}) => {
  if (isLocalStt()) {
    const base = readLocalSttUrl();
    let url = base;
    try {
      const u = new URL(base);
      u.searchParams.set('language', lang || 'multi');
      url = u.toString();
    } catch {
      /* keep base */
    }
    return { provider: 'local', url, protocols: undefined };
  }
  const key = getEffectiveDeepgramKey();
  return { provider: 'deepgram', url: buildListenUrl(lang, mode, bias), protocols: ['token', key] };
};

export const buildProviderSocket = (lang, mode = loadSttLatencyMode(), bias = {}) => {
  const cfg = resolveProviderSocketConfig(lang, mode, bias);
  return cfg.protocols ? new WebSocket(cfg.url, cfg.protocols) : new WebSocket(cfg.url);
};
