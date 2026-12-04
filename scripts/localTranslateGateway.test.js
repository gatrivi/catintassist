const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createGatewayHandler } = require('./local-translate-gateway');
const {
  SPARK_ENGINE_ID,
  SPARK_MODEL_PATH,
  SPARK_RUNTIME_PATH,
  DEFAULT_SPARK_TIMEOUT_MS,
  MIN_SPARK_TIMEOUT_MS,
  resolveSparkTimeoutMs,
  createContextStore,
  buildSparkPayload,
  cleanSparkOutput,
} = require('./sparkTranslateClient');

const makeRes = () => {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    end(raw) {
      this.body = JSON.parse(raw);
    },
  };
  return res;
};

test('Spark config documents model/runtime paths and enforces >= 4000ms timeout', () => {
  assert.match(SPARK_MODEL_PATH, /Spark-X2\.6-4B-Q8_0\.gguf$/);
  assert.match(SPARK_RUNTIME_PATH, /llama-vulkan-b10964\\llama-server\.exe$/);
  assert.equal(DEFAULT_SPARK_TIMEOUT_MS, 4500);
  assert.equal(resolveSparkTimeoutMs(undefined), 4500);
  assert.equal(resolveSparkTimeoutMs(1800), MIN_SPARK_TIMEOUT_MS);
  assert.equal(resolveSparkTimeoutMs(5000), 5000);
});

test('buildSparkPayload sends required decoding params and anti-bracket rules', () => {
  const payload = buildSparkPayload({
    text: 'que se me haga eso para el lunes',
    sourceLang: 'es',
    targetLang: 'en',
    priorSegments: [{ text: 'No, voy a esperar', translation: "No, I'm going to wait" }],
  });

  assert.equal(payload.temperature, 0.2);
  assert.equal(payload.max_tokens, 256);
  assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: false });
  assert.match(payload.messages[0].content, /Never insert \[bracketed\] guesses/i);
  assert.match(payload.messages[0].content, /Translate ONLY the current segment/i);
  assert.match(payload.messages[1].content, /Read-only prior context/);
  assert.match(payload.messages[1].content, /No, voy a esperar => No, I'm going to wait/);
  assert.match(payload.messages[1].content, /que se me haga eso para el lunes/);
});

test('cleanSparkOutput strips stray think blocks and outer quotes', () => {
  assert.equal(cleanSparkOutput('<think>reasoning</think>  "Hola mundo"  ', 'Hello world'), 'Hola mundo');
  assert.equal(cleanSparkOutput('"Exact quote"', '"Exact quote"'), '"Exact quote"');
});

test('context store tracks last 1-2 segments and deduplicates growing-tail prefixes', () => {
  const store = createContextStore({ maxItems: 2, ttlMs: 60000 });
  store.record('es->en', 'No, voy a esperar', "No, I'm going to wait");
  store.record('es->en', 'que se me haga', 'that it gets done');

  // Growing tail should exclude its own earlier draft from prior context
  let prior = store.getPriorSegments('es->en', 'que se me haga eso para el lunes');
  assert.deepEqual(prior, [{ text: 'No, voy a esperar', translation: "No, I'm going to wait" }]);

  // Recording the expanded tail replaces draft in place (still 2 items total)
  store.record('es->en', 'que se me haga eso para el lunes', 'that it gets done for Monday');
  prior = store.getPriorSegments('es->en', 'Mi brazo, y ya que me hagan el diálisis.');
  assert.equal(prior.length, 2);
  assert.equal(prior[0].text, 'No, voy a esperar');
  assert.equal(prior[1].text, 'que se me haga eso para el lunes');

  // Separate language direction stays isolated
  assert.deepEqual(store.getPriorSegments('en->es', 'Hello'), []);
});

test('gateway uses Spark first and returns { translation, engineId: "spark26-local" }', async () => {
  const seenPayloads = [];
  const fetchImpl = async (_url, opts) => {
    seenPayloads.push(JSON.parse(opts.body));
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'My arm, and once they do my dialysis.' } }],
      }),
    };
  };
  let cloudCalled = false;
  const handler = createGatewayHandler({
    sparkUrl: 'http://127.0.0.1:9105/v1/chat/completions',
    sparkTimeoutMs: 4500,
    fetchImpl,
    cloudHandler: () => {
      cloudCalled = true;
    },
    logger: { warn: () => {} },
  });

  const req1 = {
    method: 'POST',
    body: { text: 'No, voy a esperar', sourceLang: 'es', targetLang: 'en' },
  };
  const res1 = makeRes();
  await handler(req1, res1);
  assert.equal(res1.statusCode, 200);
  assert.deepEqual(res1.body, {
    translation: 'My arm, and once they do my dialysis.',
    engineId: SPARK_ENGINE_ID,
  });
  assert.equal(cloudCalled, false);

  // Second request automatically includes prior segment context
  const req2 = {
    method: 'POST',
    body: { text: 'Mi brazo, y ya que me hagan el diálisis.', sourceLang: 'es', targetLang: 'en' },
  };
  const res2 = makeRes();
  await handler(req2, res2);
  assert.equal(seenPayloads.length, 2);
  assert.match(seenPayloads[1].messages[1].content, /No, voy a esperar => My arm, and once they do my dialysis\./);
});

test('gateway falls back to api/translate.js when Spark is unset, errors, or times out', async () => {
  // 1) Unset SPARK_TRANSLATE_URL -> skips Spark directly
  const cloudHandler = (_req, res) => res.status(200).json({ translation: 'Cloud Hola', engineId: 'azure' });
  const noSpark = createGatewayHandler({ sparkUrl: '', cloudHandler });
  const r1 = makeRes();
  await noSpark({ method: 'POST', body: { text: 'Hello', sourceLang: 'en', targetLang: 'es' } }, r1);
  assert.deepEqual(r1.body, { translation: 'Cloud Hola', engineId: 'azure' });

  // 2) Spark connection refused / error -> falls back to cloud
  const warnings = [];
  const brokenSpark = createGatewayHandler({
    sparkUrl: 'http://127.0.0.1:9105/v1/chat/completions',
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
    cloudHandler,
    logger: { warn: (m) => warnings.push(m) },
  });
  const r2 = makeRes();
  await brokenSpark({ method: 'POST', body: { text: 'Hello', sourceLang: 'en', targetLang: 'es' } }, r2);
  assert.deepEqual(r2.body, { translation: 'Cloud Hola', engineId: 'azure' });
  assert.equal(warnings.length, 1);

  // 3) Spark timeout -> aborts at >=4000ms and falls back to cloud
  let abortSeen = false;
  const slowSpark = createGatewayHandler({
    sparkUrl: 'http://127.0.0.1:9105/v1/chat/completions',
    sparkTimeoutMs: 4000,
    fetchImpl: (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          abortSeen = true;
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    cloudHandler,
    logger: { warn: () => {} },
  });
  const r3 = makeRes();
  await slowSpark({ method: 'POST', body: { text: 'Hello there', sourceLang: 'en', targetLang: 'es' } }, r3);
  assert.equal(abortSeen, true);
  assert.deepEqual(r3.body, { translation: 'Cloud Hola', engineId: 'azure' });
});

test('api/translate.js remains Vercel-safe with zero localhost/127.0.0.1 calls', () => {
  const apiSrc = fs.readFileSync(path.join(__dirname, '..', 'api', 'translate.js'), 'utf8');
  assert.equal(/127\.0\.0\.1|localhost/i.test(apiSrc), false);
});
