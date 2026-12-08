import {
  readSttProvider,
  saveSttProvider,
  isLocalStt,
  providerNeedsKey,
  resolveProviderSocketConfig,
  saveLocalSttUrl,
  readLocalSttUrl,
  DEFAULT_LOCAL_STT_URL,
  STT_LOCAL_URL_KEY,
  STT_PROVIDER_KEY,
} from './sttProvider';

describe('sttProvider', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('default provider is deepgram and needs a key', () => {
    expect(readSttProvider()).toBe('deepgram');
    expect(isLocalStt()).toBe(false);
    expect(providerNeedsKey()).toBe(true);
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

  test('a non-ws local url is rejected and falls back to default', () => {
    expect(saveLocalSttUrl('http://nope')).toBe(DEFAULT_LOCAL_STT_URL);
    expect(localStorage.getItem(STT_LOCAL_URL_KEY)).toBeNull();
    expect(readLocalSttUrl()).toBe(DEFAULT_LOCAL_STT_URL);
  });
});
