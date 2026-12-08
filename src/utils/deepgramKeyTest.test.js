import { testDeepgramKey } from './deepgramKeyTest';

describe('testDeepgramKey', () => {
  const origFetch = global.fetch;
  afterEach(() => {
    global.fetch = origFetch;
  });

  test('200 = key valid', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    const r = await testDeepgramKey('eb5abc-def_123');
    expect(r.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.deepgram.com/v1/projects',
      expect.objectContaining({ headers: { Authorization: 'Token eb5abc-def_123' } }),
    );
  });

  test('401 = key rejected', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    const r = await testDeepgramKey('bad_key_1234567890');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/rejected/i);
  });

  test('network failure = unknown (null)', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    const r = await testDeepgramKey('eb5abc-def_123');
    expect(r.ok).toBeNull();
  });

  test('empty key short-circuits', async () => {
    const r = await testDeepgramKey('');
    expect(r.ok).toBe(false);
    expect(r.status).toBe(0);
  });
});
