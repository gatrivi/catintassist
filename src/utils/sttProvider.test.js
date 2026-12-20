import {
  readSttProvider,
  saveSttProvider,
  isLocalStt,
  isGatewayStt,
  readGatewayApiKey,
  saveGatewayApiKey,
  providerNeedsKey,
  resolveProviderSocketConfig,
  saveLocalSttUrl,
  readLocalSttUrl,
  DEFAULT_LOCAL_STT_URL,
  STT_LOCAL_URL_KEY,
  STT_PROVIDER_KEY,
  STT_LOCAL_SHADOW_KEY,
  readLocalShadowEnabled,
  saveLocalShadowEnabled,
} from './sttProvider';

describe('sttProvider', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('default provider is assemblyai (gateway, no browser key)', () => {
    expect(readSttProvider()).toBe('assemblyai');
    expect(isLocalStt()).toBe(false);
    expect(isGatewayStt()).toBe(true);
    expect(providerNeedsKey()).toBe(false);
  });

  test('switch to local persists and needs no key', () => {
    saveSttProvider('local');
    expect(localStorage.getItem(STT_PROVIDER_KEY)).toBe('local');
    expect(readSttProvider()).toBe('local');
    expect(providerNeedsKey()).toBe(false);
  });

  test('local socket config uses ws url + language, no auth protocols', () => {
    saveSttProvider('local');
    saveLocalSttUrl('ws://127.0.0.1:59211/v1/listen');
    const cfg = resolveProviderSocketConfig('multi');
    expect(cfg.provider).toBe('local');
    expect(cfg.url).toContain('ws://127.0.0.1:59211/v1/listen');
    expect(cfg.url).toContain('language=multi');
    expect(cfg.protocols).toBeUndefined();
  });

  test('deepgram socket config uses token subprotocol', () => {
    saveSttProvider('deepgram');
    const cfg = resolveProviderSocketConfig('en');
    expect(cfg.provider).toBe('deepgram');
    expect(Array.isArray(cfg.protocols)).toBe(true);
    expect(cfg.protocols[0]).toBe('token');
  });

  // v4.232.0: groq + assemblyai ride the same gateway (key stays server-side).
  test.each(['groq', 'assemblyai'])('%s is a gateway provider (no browser key)', (p) => {
    saveSttProvider(p);
    expect(readSttProvider()).toBe(p);
    expect(isLocalStt()).toBe(false);
    expect(isGatewayStt()).toBe(true);
    expect(providerNeedsKey()).toBe(false);
    const cfg = resolveProviderSocketConfig('multi');
    expect(cfg.provider).toBe(p);
    expect(cfg.url).toContain('provider=' + p);
    expect(cfg.url).toContain('language=multi');
    expect(cfg.protocols).toBeUndefined();
  });

  test('an unknown provider falls back to assemblyai', () => {
    expect(saveSttProvider('bogus')).toBe('assemblyai');
    expect(readSttProvider()).toBe('assemblyai');
    expect(isGatewayStt()).toBe(true);
  });

  test('deepgram socket config is unchanged (api.deepgram.com + token)', () => {
    saveSttProvider('deepgram');
    const cfg = resolveProviderSocketConfig('en');
    expect(cfg.url).toContain('wss://api.deepgram.com/v1/listen?');
    expect(cfg.protocols[0]).toBe('token');
  });

  // v4.232.1: key pasted in Settings is sent to the local gateway as ?key=.
  test('saved gateway key travels in the socket url; empty save removes it', () => {
    saveSttProvider('groq');
    expect(saveGatewayApiKey('groq', '  gsk_test123  ')).toBe('gsk_test123');
    expect(readGatewayApiKey('groq')).toBe('gsk_test123');
    expect(resolveProviderSocketConfig('multi').url).toContain('key=gsk_test123');
    expect(saveGatewayApiKey('groq', '')).toBeNull();
    expect(readGatewayApiKey('groq')).toBeNull();
    expect(resolveProviderSocketConfig('multi').url).not.toContain('key=');
  });

  test('local provider never carries a gateway key', () => {
    expect(saveGatewayApiKey('local', 'whatever')).toBeNull();
    saveSttProvider('local');
    expect(resolveProviderSocketConfig('multi').url).not.toContain('key=');
  });

  test('a non-ws local url is rejected and falls back to default', () => {
    expect(saveLocalSttUrl('http://nope')).toBe(DEFAULT_LOCAL_STT_URL);
    expect(localStorage.getItem(STT_LOCAL_URL_KEY)).toBeNull();
    expect(readLocalSttUrl()).toBe(DEFAULT_LOCAL_STT_URL);
  });

  // v4.234.0: provider override builds a socket for another provider without
  // touching the saved primary (Local Shadow companion socket).
  test('provider override builds local socket while primary stays groq', () => {
    saveSttProvider('groq');
    const cfg = resolveProviderSocketConfig('multi', undefined, {}, 'local');
    expect(cfg.provider).toBe('local');
    expect(cfg.url).toContain('provider=local');
    expect(cfg.url).not.toContain('key=');
    expect(cfg.protocols).toBeUndefined();
    expect(readSttProvider()).toBe('groq'); // saved setting untouched
  });

  test('provider override groq carries the saved groq key; deepgram override unchanged', () => {
    saveSttProvider('deepgram');
    saveGatewayApiKey('groq', 'gsk_override1');
    const groqCfg = resolveProviderSocketConfig('multi', undefined, {}, 'groq');
    expect(groqCfg.provider).toBe('groq');
    expect(groqCfg.url).toContain('key=gsk_override1');
    const dgCfg = resolveProviderSocketConfig('en', undefined, {}, 'deepgram');
    expect(dgCfg.provider).toBe('deepgram');
    expect(dgCfg.url).toContain('wss://api.deepgram.com/v1/listen?');
    expect(dgCfg.protocols[0]).toBe('token');
  });

  test('local shadow switch defaults off and persists', () => {
    expect(readLocalShadowEnabled()).toBe(false);
    expect(saveLocalShadowEnabled(true)).toBe(true);
    expect(localStorage.getItem(STT_LOCAL_SHADOW_KEY)).toBe('1');
    expect(saveLocalShadowEnabled(false)).toBe(false);
    expect(readLocalShadowEnabled()).toBe(false);
  });
});
