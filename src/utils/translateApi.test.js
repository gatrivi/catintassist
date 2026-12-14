const handler = require('../../api/translate');

describe('api/translate env fallbacks (v4.240.1)', () => {
  const keyNames = ['AZURE_TRANSLATOR_KEY', 'REACT_APP_AZURE_TRANSLATOR_KEY', 'AZURE_TRANSLATOR_REGION', 'REACT_APP_AZURE_TRANSLATOR_REGION'];
  let saved = {};
  beforeEach(() => { keyNames.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; }); });
  afterEach(() => { keyNames.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }); jest.restoreAllMocks(); });

  const call = async (body) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json: jest.fn((obj) => obj),
      end: jest.fn(),
    };
    await handler({ method: 'POST', body }, res);
    return res;
  };

  test('uses REACT_APP_AZURE_* legacy names and returns the translation', async () => {
    process.env.REACT_APP_AZURE_TRANSLATOR_KEY = 'test-key';
    process.env.REACT_APP_AZURE_TRANSLATOR_REGION = 'brazilsouth';
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => [{ translations: [{ text: 'Hola mundo' }] }] });
    const res = await call({ text: 'Hello world', sourceLang: 'en', targetLang: 'es' });
    expect(res.statusCode).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('api.cognitive.microsofttranslator.com'), expect.any(Object));
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ translation: 'Hola mundo', engineId: 'azure' }));
  });

  test('503 lists configured providers without leaking values', async () => {
    process.env.REACT_APP_AZURE_TRANSLATOR_KEY = 'secret-should-not-appear';
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    const res = await call({ text: 'Hello', sourceLang: 'en', targetLang: 'es' });
    expect(res.statusCode).toBe(503);
    const body = res.json.mock.calls[0][0];
    expect(body.configured).toContain('azure');
    expect(JSON.stringify(body)).not.toContain('secret-should-not-appear');
  });
});
