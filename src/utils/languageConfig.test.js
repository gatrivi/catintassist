import {
  DEFAULT_PAIR,
  LANG_PAIR_STORAGE_KEY,
  formatPairShort,
  getOppositeLang,
  isEnEsProtectionMode,
  loadLanguagePair,
  normalizeLang,
  saveLanguagePair,
  shouldReverseBubble,
} from './languageConfig';

describe('languageConfig', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('normalizeLang strips region', () => {
    expect(normalizeLang('en-US')).toBe('en');
    expect(normalizeLang('es-419')).toBe('es');
    expect(normalizeLang('multi')).toBe('en');
  });

  test('isEnEsProtectionMode only for en+es pair', () => {
    expect(isEnEsProtectionMode({ left: 'en', right: 'es' })).toBe(true);
    expect(isEnEsProtectionMode({ left: 'es', right: 'en' })).toBe(true);
    expect(isEnEsProtectionMode({ left: 'en', right: 'fr' })).toBe(false);
    expect(isEnEsProtectionMode({ left: 'fr', right: 'de' })).toBe(false);
  });

  test('shouldReverseBubble follows pair.right', () => {
    expect(shouldReverseBubble('es', { left: 'en', right: 'es' })).toBe(true);
    expect(shouldReverseBubble('en', { left: 'en', right: 'es' })).toBe(false);
    expect(shouldReverseBubble('fr', { left: 'en', right: 'fr' })).toBe(true);
  });

  test('getOppositeLang swaps within pair', () => {
    expect(getOppositeLang('en', { left: 'en', right: 'es' })).toBe('es');
    expect(getOppositeLang('es', { left: 'en', right: 'es' })).toBe('en');
    expect(getOppositeLang('en', { left: 'en', right: 'fr' })).toBe('fr');
  });

  test('save/load round-trip', () => {
    const saved = saveLanguagePair({ left: 'en', right: 'fr' });
    expect(saved).toEqual({ left: 'en', right: 'fr' });
    expect(loadLanguagePair()).toEqual({ left: 'en', right: 'fr' });
    expect(localStorage.getItem(LANG_PAIR_STORAGE_KEY)).toBeTruthy();
  });

  test('load defaults when missing', () => {
    expect(loadLanguagePair()).toEqual(DEFAULT_PAIR);
  });

  test('formatPairShort', () => {
    expect(formatPairShort({ left: 'en', right: 'es' })).toBe('EN | ES');
    expect(formatPairShort({ left: 'en-US', right: 'fr' })).toBe('EN | FR');
  });
});

describe('v4.177.0 one socket EN+ES', () => {
  const { usesMultiSocket, setOneSocketEnabled, ONE_SOCKET_KEY } = require('./languageConfig');
  afterEach(() => {
    localStorage.removeItem(ONE_SOCKET_KEY);
    localStorage.removeItem('catint_stt_provider_v1');
  });
  test('EN/ES pair uses one multi socket by default', () => {
    expect(usesMultiSocket({ left: 'en', right: 'es' })).toBe(true);
  });
  test('switch OFF restores the two-socket path for deepgram', () => {
    localStorage.setItem('catint_stt_provider_v1', 'deepgram');
    setOneSocketEnabled(false);
    expect(usesMultiSocket({ left: 'en', right: 'es' })).toBe(false);
  });
  test('default unset provider (assemblyai) forces one socket even with switch OFF', () => {
    setOneSocketEnabled(false);
    expect(usesMultiSocket({ left: 'en', right: 'es' })).toBe(true);
  });
  test('non EN/ES pair is untouched', () => {
    expect(usesMultiSocket({ left: 'en', right: 'pt' })).toBe(false);
  });
  test('v4.236.0 assemblyai provider forces one socket even with switch OFF', () => {
    setOneSocketEnabled(false);
    localStorage.setItem('catint_stt_provider_v1', 'assemblyai');
    expect(usesMultiSocket({ left: 'en', right: 'es' })).toBe(true);
    localStorage.setItem('catint_stt_provider_v1', 'deepgram');
    expect(usesMultiSocket({ left: 'en', right: 'es' })).toBe(false);
  });
  test('v4.233.0 groq provider forces one socket even with switch OFF', () => {
    setOneSocketEnabled(false);
    localStorage.setItem('catint_stt_provider_v1', 'groq');
    expect(usesMultiSocket({ left: 'en', right: 'es' })).toBe(true);
    localStorage.setItem('catint_stt_provider_v1', 'deepgram');
    expect(usesMultiSocket({ left: 'en', right: 'es' })).toBe(false);
  });
});
