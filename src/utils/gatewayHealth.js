// Gateway health pre-flight (v4.245.0). The STT gateway (local/groq/assemblyai)
// answers plain HTTP GET /health on the same port as /v1/listen, so the app
// can warn BEFORE CONNECT instead of failing every socket with 1006.
import { readLocalSttUrl, readSttProvider, isGatewayStt } from './sttProvider';

/** ws://127.0.0.1:59211/v1/listen -> http://127.0.0.1:59211/health */
export const gatewayHealthUrl = (baseUrl) => {
  try {
    const u = new URL(baseUrl);
    u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
    u.pathname = '/health';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
};

/**
 * Probe the gateway /health. ok=true only on a 200 from our gateway.
 * If no fetch exists (SSR/old test env) we return skipped+ok so we never
 * false-alarm.
 */
export const probeGatewayHealth = async (baseUrl, opts = {}) => {
  const url = gatewayHealthUrl(baseUrl);
  if (!url) return { ok: false, url: null, error: 'bad url' };
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) return { ok: true, url, skipped: true };
  const timeoutMs = opts.timeoutMs ?? 2500;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, { signal: ctrl ? ctrl.signal : undefined, cache: 'no-store' });
    if (!res || !res.ok) {
      return { ok: false, url, status: res ? res.status : 0, error: `HTTP ${res ? res.status : '?'}` };
    }
    const body = await res.json().catch(() => null);
    if (body && body.service && body.service !== 'catint-stt-gateway') {
      return { ok: false, url, status: res.status, error: 'wrong service on port' };
    }
    return { ok: true, url, status: res.status };
  } catch (err) {
    return {
      ok: false,
      url,
      error: err && err.name === 'AbortError' ? 'timeout' : String((err && err.message) || err),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** One-shot check for the saved provider. Non-gateway providers are always ok. */
export const checkSavedGateway = async (opts = {}) => {
  if (!isGatewayStt()) return { ok: true, provider: readSttProvider(), skipped: true };
  const provider = readSttProvider();
  const base = readLocalSttUrl();
  const res = await (opts.probeImpl || probeGatewayHealth)(base, opts);
  return { ...res, provider, base };
};
