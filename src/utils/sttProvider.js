// STT provider switch (v4.231.0 local Whisper; v4.232.0 Groq + AssemblyAI):
//   deepgram   — Deepgram cloud (default, unchanged byte-for-byte).
//   local      — local Whisper gateway on this machine. No API key.
//   groq       — same gateway, Groq Whisper backend (free tier ~8h audio/day).
//   assemblyai — same gateway, AssemblyAI streaming bridge (true streaming;
//                $50 signup credit ≈ 333 streaming hours, billed per session).
// The three gateway providers speak the SAME Deepgram-shaped /v1/listen
// protocol from scripts/local-whisper/server.py, so the app pipeline
// (caption engine, VAD, translation) is identical either way — this file only
// decides which URL/protocol a socket is built with. Gateway API keys stay on
// the gateway machine (env vars), never in the browser bundle.
import { buildListenUrl, loadSttLatencyMode } from './deepgramListenConfig';
import { getEffectiveDeepgramKey } from './deepgramRuntimeKey';

export const STT_PROVIDER_KEY = 'catint_stt_provider_v1';   // 'deepgram' | 'local' | 'groq' | 'assemblyai'
export const STT_LOCAL_URL_KEY = 'catint_local_stt_url_v1';  // ws://127.0.0.1:59211/v1/listen
export const DEFAULT_LOCAL_STT_URL = 'ws://127.0.0.1:59211/v1/listen';
export const STT_PROVIDERS = ['deepgram', 'local', 'groq', 'assemblyai'];

const read = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

export const readSttProvider = () => {
  const raw = read(STT_PROVIDER_KEY);
  return STT_PROVIDERS.includes(raw) ? raw : 'deepgram';
};
export const isLocalStt = () => readSttProvider() === 'local';
/** Gateway providers (local/groq/assemblyai): no browser key, no warm socket pair. */
export const isGatewayStt = () => readSttProvider() !== 'deepgram';
export const providerNeedsKey = () => readSttProvider() === 'deepgram';

export const saveSttProvider = (next) => {
  const value = STT_PROVIDERS.includes(next) ? next : 'deepgram';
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
 * Gateway providers all hit the local gateway; `provider=` tells the gateway
 * which backend to run for that connection.
 */
export const resolveProviderSocketConfig = (lang, mode = loadSttLatencyMode(), bias = {}) => {
  const provider = readSttProvider();
  if (provider !== 'deepgram') {
    const base = readLocalSttUrl();
    let url = base;
    try {
      const u = new URL(base);
      u.searchParams.set('language', lang || 'multi');
      u.searchParams.set('provider', provider);
      url = u.toString();
    } catch {
      /* keep base */
    }
    return { provider, url, protocols: undefined };
  }
  const key = getEffectiveDeepgramKey();
  return { provider: 'deepgram', url: buildListenUrl(lang, mode, bias), protocols: ['token', key] };
};

export const buildProviderSocket = (lang, mode = loadSttLatencyMode(), bias = {}) => {
  const cfg = resolveProviderSocketConfig(lang, mode, bias);
  return cfg.protocols ? new WebSocket(cfg.url, cfg.protocols) : new WebSocket(cfg.url);
};
