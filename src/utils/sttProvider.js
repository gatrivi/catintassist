// STT provider switch (v4.231.0 local Whisper; v4.232.0 Groq + AssemblyAI; v4.244.1 default AssemblyAI):
//   assemblyai — same gateway, AssemblyAI streaming bridge (DEFAULT, true streaming;
//                $50 signup credit ≈ 333 streaming hours, billed per session).
//   deepgram   — Deepgram cloud (unchanged byte-for-byte when selected).
//   local      — local Whisper gateway on this machine. No API key.
//   groq       — same gateway, Groq Whisper backend (free tier ~8h audio/day).
// The three gateway providers speak the SAME Deepgram-shaped /v1/listen
// protocol from scripts/local-whisper/server.py, so the app pipeline
// (caption engine, VAD, translation) is identical either way — this file only
// decides which URL/protocol a socket is built with. A pasted gateway key
// (v4.232.1) lives in this device's localStorage and is only ever sent to the
// localhost gateway — never bundled, never sent to Groq/AssemblyAI directly.
import { buildListenUrl, loadSttLatencyMode } from './deepgramListenConfig';
import { getEffectiveDeepgramKey } from './deepgramRuntimeKey';

export const STT_PROVIDER_KEY = 'catint_stt_provider_v1';   // 'deepgram' | 'local' | 'groq' | 'assemblyai'
export const STT_LOCAL_URL_KEY = 'catint_local_stt_url_v1';  // ws://127.0.0.1:59211/v1/listen
export const DEFAULT_LOCAL_STT_URL = 'ws://127.0.0.1:59211/v1/listen';
export const STT_PROVIDERS = ['deepgram', 'local', 'groq', 'assemblyai'];
export const DEFAULT_STT_PROVIDER = 'assemblyai';
// v4.232.1: gateway-provider keys pasted in Settings. Stored on this device
// only and sent to the LOCAL gateway (?key=) at CONNECT — the gateway holds
// no key of its own. (Env vars on the gateway machine still work as fallback.)
export const STT_GATEWAY_KEY_KEYS = {
  groq: 'catint_groq_api_key_v1',
  assemblyai: 'catint_assemblyai_api_key_v1',
};

export const readGatewayApiKey = (provider) => {
  const storageKey = STT_GATEWAY_KEY_KEYS[provider];
  if (!storageKey) return null;
  try {
    const v = localStorage.getItem(storageKey);
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
};

/** Empty key removes the saved one. Returns the stored key or null. */
export const saveGatewayApiKey = (provider, key) => {
  const storageKey = STT_GATEWAY_KEY_KEYS[provider];
  if (!storageKey) return null;
  const clean = String(key || '').trim();
  try {
    if (clean) localStorage.setItem(storageKey, clean);
    else localStorage.removeItem(storageKey);
  } catch {
    /* private mode: key lasts for this session only via the draft input */
  }
  return clean || null;
};

const read = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

export const readSttProvider = () => {
  const raw = read(STT_PROVIDER_KEY);
  return STT_PROVIDERS.includes(raw) ? raw : DEFAULT_STT_PROVIDER;
};
export const isLocalStt = () => readSttProvider() === 'local';
/** Gateway providers (local/groq/assemblyai): no browser key, no warm socket pair. */
export const isGatewayStt = () => readSttProvider() !== 'deepgram';
export const providerNeedsKey = () => readSttProvider() === 'deepgram';

export const saveSttProvider = (next) => {
  const value = STT_PROVIDERS.includes(next) ? next : DEFAULT_STT_PROVIDER;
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

// v4.234.0: Local Shadow (compare) — a second, invisible `local` socket runs
// beside the primary provider purely to measure local-vs-primary latency and
// text overlap on real calls. Default OFF; never touches display.
export const STT_LOCAL_SHADOW_KEY = 'catint_stt_local_shadow_v1';
export const readLocalShadowEnabled = () => read(STT_LOCAL_SHADOW_KEY) === '1';
export const saveLocalShadowEnabled = (on) => {
  try {
    localStorage.setItem(STT_LOCAL_SHADOW_KEY, on ? '1' : '0');
  } catch {
    /* private mode: session default stands */
  }
  try {
    window.dispatchEvent(new CustomEvent('catint_stt_local_shadow_changed', { detail: !!on }));
  } catch {
    /* no window (tests/SSR) */
  }
  return !!on;
};

/**
 * Pure-ish: pick URL + subprotocols for the active provider. Exposed separately
 * from buildProviderSocket so it can be unit-tested without a WebSocket.
 * Gateway providers all hit the local gateway; `provider=` tells the gateway
 * which backend to run for that connection.
 * `providerOverride` (v4.234.0, Local Shadow): build a socket for a DIFFERENT
 * provider than the saved primary without touching the saved setting. When
 * omitted, behavior is byte-identical to before (locked by tests).
 */
export const resolveProviderSocketConfig = (lang, mode = loadSttLatencyMode(), bias = {}, providerOverride) => {
  const provider = providerOverride || readSttProvider();
  if (provider !== 'deepgram') {
    const base = readLocalSttUrl();
    let url = base;
    try {
      const u = new URL(base);
      u.searchParams.set('language', lang || 'multi');
      u.searchParams.set('provider', provider);
      const gatewayKey = readGatewayApiKey(provider); // v4.232.1: Settings-pasted key
      if (gatewayKey) u.searchParams.set('key', gatewayKey);
      url = u.toString();
    } catch {
      /* keep base */
    }
    return { provider, url, protocols: undefined };
  }
  const key = getEffectiveDeepgramKey();
  return { provider: 'deepgram', url: buildListenUrl(lang, mode, bias), protocols: ['token', key] };
};

export const buildProviderSocket = (lang, mode = loadSttLatencyMode(), bias = {}, providerOverride) => {
  const cfg = resolveProviderSocketConfig(lang, mode, bias, providerOverride);
  return cfg.protocols ? new WebSocket(cfg.url, cfg.protocols) : new WebSocket(cfg.url);
};
