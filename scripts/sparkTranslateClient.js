/**
 * Local Spark-X2.6-4B llama-server client & context ring buffer (dev only).
 *
 * Eval & setup reference: docs/development/spark-x26-4b-translation-eval-2026-12-02.md
 * - Model:   Z:\catts\local-coding\data\models\spark26\Spark-X2.6-4B-Q8_0.gguf
 * - Runtime: Z:\models\runtime\llama-vulkan-b10964\llama-server.exe (-ngl 99 -c 16384 -fa on --jinja)
 */

const SPARK_MODEL_PATH = 'Z:\\catts\\local-coding\\data\\models\\spark26\\Spark-X2.6-4B-Q8_0.gguf';
const SPARK_RUNTIME_PATH = 'Z:\\models\\runtime\\llama-vulkan-b10964\\llama-server.exe';
const SPARK_ENGINE_ID = 'spark26-local';

const DEFAULT_SPARK_TIMEOUT_MS = 4500;
const MIN_SPARK_TIMEOUT_MS = 4000;
const DEFAULT_CONTEXT_TTL_MS = 90 * 1000;
const MAX_PRIOR_SEGMENTS = 2;

const LANG_NAME = { en: 'English', es: 'Spanish' };

const normalizeForPrefix = (s) =>
  String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** True when `curr` is a repeat or growing-tail expansion of `prev` (or vice versa). */
const isSameOrPrefixUpdate = (prevText, currText) => {
  const prev = normalizeForPrefix(prevText);
  const curr = normalizeForPrefix(currText);
  if (!prev || !curr) return false;
  if (prev === curr) return true;
  if (prev.length >= 8 && curr.startsWith(prev)) return true;
  if (curr.length >= 8 && prev.startsWith(curr)) return true;
  return false;
};

/** Enforce >= 4000 ms local timeout so ~2.1 s Spark segments are never cut off mid-decode. */
const resolveSparkTimeoutMs = (raw) => {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_SPARK_TIMEOUT_MS;
  return Math.max(MIN_SPARK_TIMEOUT_MS, Math.round(parsed));
};

/**
 * Per-language-pair sliding window of the last 1–2 translated segments.
 * Deduplicates live growing-tail re-translations in place so a draft never
 * shows up as "prior context" for its own continuation.
 */
const createContextStore = ({
  maxItems = MAX_PRIOR_SEGMENTS,
  ttlMs = DEFAULT_CONTEXT_TTL_MS,
  nowFn = () => Date.now(),
} = {}) => {
  const byPair = new Map();

  const prune = (pairKey) => {
    const now = nowFn();
    const list = (byPair.get(pairKey) || []).filter((item) => now - item.ts <= ttlMs);
    byPair.set(pairKey, list);
    return list;
  };

  const getPriorSegments = (pairKey, currentText, explicitPrior = null) => {
    if (Array.isArray(explicitPrior) && explicitPrior.length > 0) {
      return explicitPrior
        .map((item) => {
          if (typeof item === 'string') return { text: item.trim(), translation: '' };
          return {
            text: String(item?.text || item?.source || '').trim(),
            translation: String(item?.translation || '').trim(),
          };
        })
        .filter((item) => item.text)
        .slice(-maxItems);
    }

    const list = prune(pairKey);
    if (!list.length) return [];
    const last = list[list.length - 1];
    const effective = isSameOrPrefixUpdate(last.text, currentText) ? list.slice(0, -1) : list;
    return effective.slice(-maxItems).map(({ text, translation }) => ({ text, translation }));
  };

  const record = (pairKey, text, translation) => {
    const cleanText = String(text || '').trim();
    const cleanTrans = String(translation || '').trim();
    if (!cleanText || !cleanTrans) return;
    const now = nowFn();
    const list = prune(pairKey);
    const entry = { text: cleanText, translation: cleanTrans, ts: now };

    if (list.length > 0 && isSameOrPrefixUpdate(list[list.length - 1].text, cleanText)) {
      list[list.length - 1] = entry;
    } else {
      list.push(entry);
    }
    byPair.set(pairKey, list.slice(-maxItems));
  };

  const clear = () => byPair.clear();

  return { getPriorSegments, record, clear };
};

const buildSparkMessages = ({ text, sourceLang, targetLang, priorSegments = [] }) => {
  const srcName = LANG_NAME[sourceLang] || sourceLang;
  const tgtName = LANG_NAME[targetLang] || targetLang;

  const systemContent = [
    `You are a real-time medical and general interpreter translating spoken segments from ${srcName} to ${tgtName}.`,
    'Rules:',
    `- Translate ONLY the current segment into ${tgtName}.`,
    '- Output ONLY the translation text — no explanations, no quotes, no prefixes, no notes.',
    '- Never insert [bracketed] guesses or placeholders (such as [thing] or [condition]) on cut-off or trailed-off speech; translate literally up to where the speaker stopped.',
    '- If prior segments are provided, use them strictly as read-only context for continuity and pronouns; never repeat or re-translate them.',
  ].join('\n');

  const prior = Array.isArray(priorSegments) ? priorSegments.slice(-MAX_PRIOR_SEGMENTS) : [];
  let userContent = '';
  if (prior.length > 0) {
    const lines = prior.map((p, idx) =>
      p.translation
        ? `${idx + 1}. ${p.text} => ${p.translation}`
        : `${idx + 1}. ${p.text}`,
    );
    userContent = [
      'Read-only prior context (do NOT repeat or translate):',
      ...lines,
      '',
      `Current segment (${srcName} -> ${tgtName}):`,
      String(text || '').trim(),
    ].join('\n');
  } else {
    userContent = `Current segment (${srcName} -> ${tgtName}):\n${String(text || '').trim()}`;
  }

  return [
    { role: 'system', content: systemContent },
    { role: 'user', content: userContent },
  ];
};

const buildSparkPayload = ({ text, sourceLang, targetLang, priorSegments = [] }) => ({
  messages: buildSparkMessages({ text, sourceLang, targetLang, priorSegments }),
  temperature: 0.2,
  max_tokens: 256,
  chat_template_kwargs: { enable_thinking: false },
});

const cleanSparkOutput = (raw, sourceText = '') => {
  let out = String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  const src = String(sourceText || '').trim();
  if (
    out.length >= 2 &&
    ((out.startsWith('"') && out.endsWith('"') && !(src.startsWith('"') && src.endsWith('"'))) ||
      (out.startsWith("'") && out.endsWith("'") && !(src.startsWith("'") && src.endsWith("'"))))
  ) {
    out = out.slice(1, -1).trim();
  }
  return out;
};

const translateWithSpark = async ({
  url,
  text,
  sourceLang,
  targetLang,
  priorSegments = [],
  timeoutMs = DEFAULT_SPARK_TIMEOUT_MS,
  fetchImpl = global.fetch,
}) => {
  if (!url) throw new Error('spark_url_missing');
  if (typeof fetchImpl !== 'function') throw new Error('fetch_unavailable');

  const effectiveTimeoutMs = resolveSparkTimeoutMs(timeoutMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);

  try {
    const payload = buildSparkPayload({ text, sourceLang, targetLang, priorSegments });
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!resp || !resp.ok) {
      throw new Error(`spark_http_${resp ? resp.status : 'unknown'}`);
    }
    const data = await resp.json();
    const rawContent = data?.choices?.[0]?.message?.content;
    const translation = cleanSparkOutput(rawContent, text);
    if (!translation) throw new Error('spark_empty_output');
    return { translation, engineId: SPARK_ENGINE_ID };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`spark_timeout_${effectiveTimeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

module.exports = {
  SPARK_MODEL_PATH,
  SPARK_RUNTIME_PATH,
  SPARK_ENGINE_ID,
  DEFAULT_SPARK_TIMEOUT_MS,
  MIN_SPARK_TIMEOUT_MS,
  resolveSparkTimeoutMs,
  createContextStore,
  buildSparkMessages,
  buildSparkPayload,
  cleanSparkOutput,
  translateWithSpark,
};
