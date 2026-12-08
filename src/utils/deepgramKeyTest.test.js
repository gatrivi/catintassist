import { testDeepgramKey } from './deepgramKeyTest';

describe('testDeepgramKey', () => {
  const origFetch = global.fetch;
  afterEach(() => {
    global.fetch = origFetch;
  });

  test('200 = key valid, POSTs tiny audio to the CORS-safe listen endpoint', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    const r = await testDeepgramKey('eb5abc-def_123');
    expect(r.ok).toBe(true);
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toMatch(/^https:\/\/api\.deepgram\.com\/v1\/listen\?/);
    expect(opts.method).toBe('POST');
    expect(opts.headers.Authorization).toBe('Token eb5abc-def_123');
    expect(opts.headers['Content-Type']).toBe('audio/wav');
    expect(opts.body).toBeInstanceOf(Uint8Array);
    expect(opts.body.length).toBeGreaterThan(44);
  });

  test('401 = key rejected', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    const r = await testDeepgramKey('bad_key_1234567890');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/rejected/i);
  });

  test('403 = key rejected (scope)', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403 });
    const r = await testDeepgramKey('scoped_key_123456');
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
  });

  test('network failure = unknown (null)', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    const r = await testDeepgramKey('eb5abc-def_123');
    expect(r.ok).toBeNull();
  });

  test('empty key short-circuits without fetching', async () => {
    global.fetch = jest.fn();
    const r = await testDeepgramKey('');
    expect(r.ok).toBe(false);
    expect(r.status).toBe(0);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
