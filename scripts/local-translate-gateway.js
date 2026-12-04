/**
 * Local translation gateway (v4.229.0) — dev only.
 * Runs local Spark-X2.6-4B llama-server first (when SPARK_TRANSLATE_URL is set),
 * then falls back to api/translate.js (the Vercel serverless handler) so `npm start`
 * reaches /api/translate locally without breaking Vercel cloud fallback.
 *
 * Spark-X2.6-4B setup (docs/development/spark-x26-4b-translation-eval-2026-12-02.md):
 * - Model:   Z:\catts\local-coding\data\models\spark26\Spark-X2.6-4B-Q8_0.gguf
 * - Runtime: Z:\models\runtime\llama-vulkan-b10964\llama-server.exe
 * - Env:     SPARK_TRANSLATE_URL=http://127.0.0.1:9105/v1/chat/completions
 *            SPARK_TIMEOUT_MS=4500 (clamped >= 4000 ms)
 *
 * Usage: npm run gateway  →  http://127.0.0.1:59210/api/translate
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const cloudTranslateHandler = require('../api/translate');
const {
  createContextStore,
  resolveSparkTimeoutMs,
  translateWithSpark,
} = require('./sparkTranslateClient');

const PORT = Number(process.env.TRANSLATE_GATEWAY_PORT || 59210);

// Minimal .env loader (no dotenv dependency).
const loadEnvFile = () => {
  const envPath = path.join(__dirname, '..', '.env');
  try {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    }
  } catch (_) { /* no .env — providers without keys are skipped */ }
};

// Express-like res shim for the Vercel handler.
const shim = (res, onJsonSuccess = null) => {
  let statusCode = 200;
  res.status = (code) => {
    statusCode = code;
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (statusCode === 200 && onJsonSuccess) onJsonSuccess(obj);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
};

const createGatewayHandler = ({
  sparkUrl = (process.env.SPARK_TRANSLATE_URL || '').trim(),
  sparkTimeoutMs = resolveSparkTimeoutMs(process.env.SPARK_TIMEOUT_MS),
  cloudHandler = cloudTranslateHandler,
  fetchImpl = global.fetch,
  contextStore = createContextStore(),
  logger = console,
} = {}) => {
  const effectiveSparkUrl = String(sparkUrl || '').trim();
  const effectiveTimeoutMs = resolveSparkTimeoutMs(sparkTimeoutMs);

  return async (req, res) => {
    const wrappedRes = shim(res);
    if (req.method !== 'POST') {
      return wrappedRes.status(405).json({ error: 'method_not_allowed' });
    }

    const { text, sourceLang, targetLang, priorSegments } = req.body || {};
    if (typeof text !== 'string' || !text.trim() || text.length > 5000) {
      return wrappedRes.status(400).json({ error: 'invalid_text' });
    }
    if (
      !['en', 'es'].includes(sourceLang) ||
      !['en', 'es'].includes(targetLang) ||
      sourceLang === targetLang
    ) {
      return wrappedRes.status(400).json({ error: 'invalid_language_pair' });
    }

    const cleanText = text.trim();
    const pairKey = `${sourceLang}->${targetLang}`;

    if (effectiveSparkUrl) {
      try {
        const context = contextStore.getPriorSegments(pairKey, cleanText, priorSegments);
        const result = await translateWithSpark({
          url: effectiveSparkUrl,
          text: cleanText,
          sourceLang,
          targetLang,
          priorSegments: context,
          timeoutMs: effectiveTimeoutMs,
          fetchImpl,
        });
        contextStore.record(pairKey, cleanText, result.translation);
        return wrappedRes.status(200).json(result);
      } catch (err) {
        logger?.warn?.(`[translate-gateway] spark fallback (${err?.message || 'failed'})`);
      }
    }

    // Keep context continuous across cloud fallbacks too.
    const cloudRes = shim(res, (obj) => {
      if (obj && obj.translation) contextStore.record(pairKey, cleanText, obj.translation);
    });
    return cloudHandler(req, cloudRes);
  };
};

const startServer = () => {
  loadEnvFile();
  const sparkUrl = (process.env.SPARK_TRANSLATE_URL || '').trim();
  const sparkTimeoutMs = resolveSparkTimeoutMs(process.env.SPARK_TIMEOUT_MS);
  const handler = createGatewayHandler({ sparkUrl, sparkTimeoutMs });

  const server = http.createServer((req, res) => {
    if (!req.url.startsWith('/api/translate')) {
      return shim(res).status(404).json({ error: 'not_found' });
    }
    if (req.method !== 'POST') {
      return shim(res).status(405).json({ error: 'method_not_allowed' });
    }
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 10000) req.destroy();
    });
    req.on('end', () => {
      try { req.body = JSON.parse(body || '{}'); } catch (_) { req.body = {}; }
      handler(req, res);
    });
  });

  server.listen(PORT, '127.0.0.1', () => {
    // eslint-disable-next-line no-console
    console.log(
      `[translate-gateway] listening on http://127.0.0.1:${PORT}/api/translate` +
        (sparkUrl ? ` (spark=${sparkUrl}, timeout=${sparkTimeoutMs}ms)` : ' (cloud-only)'),
    );
  });
  return server;
};

if (require.main === module) {
  startServer();
}

module.exports = {
  loadEnvFile,
  shim,
  createGatewayHandler,
  startServer,
};
