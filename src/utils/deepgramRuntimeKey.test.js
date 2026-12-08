import {
  getEffectiveDeepgramKey,
  getDeepgramKeySource,
  getDeepgramKeyInfo,
  getRuntimeDeepgramKey,
  hasConflictingDeepgramKeys,
  isValidDeepgramApiKey,
  setRuntimeDeepgramKey,
  clearRememberedKey,
  clearSavedKey,
  maskDeepgramKey,
} from './deepgramRuntimeKey';

describe('getEffectiveDeepgramKey', () => {
  const origEnv = process.env.REACT_APP_DEEPGRAM_API_KEY;

  afterEach(() => {
    process.env.REACT_APP_DEEPGRAM_API_KEY = origEnv;
    clearRememberedKey();
  });

  test('prefers runtime key over REACT_APP_DEEPGRAM_API_KEY', () => {
    process.env.REACT_APP_DEEPGRAM_API_KEY = 'env_key_1234567890';
    setRuntimeDeepgramKey('runtime_key_1234567890');
    expect(getEffectiveDeepgramKey()).toBe('runtime_key_1234567890');
    expect(getDeepgramKeySource()).toBe('runtime');
  });

  test('falls back to env when no runtime', () => {
    process.env.REACT_APP_DEEPGRAM_API_KEY = 'env_key_1234567890';
    clearRememberedKey();
    expect(getEffectiveDeepgramKey()).toBe('env_key_1234567890');
    expect(getDeepgramKeySource()).toBe('env');
  });

  test('hasConflictingDeepgramKeys when both differ', () => {
    process.env.REACT_APP_DEEPGRAM_API_KEY = 'env_key_1234567890';
    setRuntimeDeepgramKey('runtime_key_1234567890');
    expect(hasConflictingDeepgramKeys()).toBe(true);
  });

  test('maskDeepgramKey shows last four chars', () => {
    expect(maskDeepgramKey('sk-abc1234567890')).toBe('...7890');
  });

  test('isValidDeepgramApiKey rejects placeholders', () => {
    expect(isValidDeepgramApiKey('your_deepgram_api_key_here')).toBe(false);
    expect(isValidDeepgramApiKey('short')).toBe(false);
  });

  test('rejects pasted code / whitespace / json (the subprotocol crash)', () => {
    expect(
      isValidDeepgramApiKey("['dg_cipher'].forEach(k=>localStorage.removeItem(k))"),
    ).toBe(false);
    expect(isValidDeepgramApiKey('dg_ key with spaces')).toBe(false);
    expect(isValidDeepgramApiKey('{"a":1}')).toBe(false);
    expect(isValidDeepgramApiKey('eb5abc-def_123')).toBe(true);
  });

  test('clearSavedKey wipes remembered, vault and legacy copies', () => {
    setRuntimeDeepgramKey('runtime_key_1234567890');
    localStorage.setItem('dg_cipher', 'cipher');
    localStorage.setItem('dg_salt', 'salt');
    localStorage.setItem('dg_iv', 'iv');
    localStorage.setItem('DEEPGRAM_API_KEY', 'legacy_key_1234567890');
    clearSavedKey();
    expect(localStorage.getItem('dg_remember_key')).toBeNull();
    expect(localStorage.getItem('dg_cipher')).toBeNull();
    expect(localStorage.getItem('DEEPGRAM_API_KEY')).toBeNull();
    expect(getRuntimeDeepgramKey()).toBeNull();
  });

  test('getDeepgramKeyInfo returns masked active key', () => {
    setRuntimeDeepgramKey('runtime_key_1234567890');
    const info = getDeepgramKeyInfo();
    expect(info.source).toBe('runtime');
    expect(info.masked).toBe('...7890');
  });
});
