/**
 * Stateful-pure Deepgram Results → caption engine.
 * Live WS and fixture replay both use this — no React setters.
 */
import {
  dominantLaneSide,
  isLanguageNeutralChunk,
  mergeCaptionsForUi,
  reduceTranscriptEvent,
  splitCaptionRows,
} from "./captionEngine";
import { laneSideForLang } from "./languageConfig";
import { guessEnEs } from "./textLanguage";

/**
 * v4.199.0 — which language is a `language=multi` message in?
 * Was: `languages[0]` — Deepgram's list, NOT a vote, so a Spanish sentence
 * opening with "OK" could land in the English lane (wrong-way translation).
 * Now: each word carries its own `language`; the majority of real words wins
 * (digits don't vote). No word tags → text evidence → detected → languages[0].
 * v4.246.0: `definiteLangOf` returns null when the provider gave NO evidence
 * (so the caller can use its sticky memory instead of pair.left).
 */
export const definiteLangOf = (payload) => {
  const alt = payload?.channel?.alternatives?.[0];
  const votes = {};
  (alt?.words || []).forEach((w) => {
    const lang = String(w?.language || "").toLowerCase().slice(0, 2);
    const word = String(w?.punctuated_word || w?.word || "");
    if (!lang || !/\p{L}/u.test(word)) return;
    votes[lang] = (votes[lang] || 0) + 1;
  });
  const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1]);
  if (ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1])) return ranked[0][0];
  // v4.240.0: providers without per-word language (AssemblyAI before
  // language_detection) used to fall straight back to pair.left = English and
  // flip Spanish bubbles to the wrong column. Clear text evidence wins.
  const textGuess = guessEnEs(alt?.transcript || "");
  if (textGuess) return textGuess;
  return payload?.channel?.detected_language || alt?.languages?.[0] || null;
};

export const multiLangOf = (payload, fallback = "en") =>
  definiteLangOf(payload) || fallback;

const compareText = (s) => String(s || '')
  .toLowerCase()
  .replace(/[^\p{L}\p{N}\s]/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const mergeByWordSpans = (prevText, prevWords, incomingWords) => {
  const spans = Array.isArray(prevWords) ? prevWords : [];
  const maxEnd = spans.reduce((m, w) => {
    const end = Number(w?.end);
    return Number.isFinite(end) ? Math.max(m, end) : m;
  }, -Infinity);
  if (!Number.isFinite(maxEnd)) return prevText;
  const fresh = (Array.isArray(incomingWords) ? incomingWords : [])
    .filter((w) => Number(w?.start) >= maxEnd - 0.15)
    .map((w) => String(w?.word || w?.punctuated_word || '').trim())
    .filter(Boolean);
  return fresh.length ? `${String(prevText).trim()} ${fresh.join(' ')}`.trim() : prevText;
};

/**
 * @param {object} args
 * @param {{ finals: any[], liveDraft: any }} args.engineState
 * @param {any[]} [args.rows] - optional UI rows; defaults to mergeCaptionsForUi(engineState)
 * @param {object} args.payload - Deepgram Results-like JSON
 * @param {string} args.lane - channel key (e.g. "en" | "es" | "multi")
 * @param {object} args.ctxMeta
 * @returns {{ nextEngineState, nextRows, debug } | null} null if empty / skip
 */
export function applyDeepgramTranscriptPayload({
  engineState,
  rows,
  payload,
  lane,
  ctxMeta,
}) {
  const {
    pair = { left: "en", right: "es" },
    langMode = "auto",
    protectionsOn = false,
    now = Date.now(),
    isSilentBreak = false,
    laneSide: laneSideOverride,
    channelKey: channelKeyOverride,
    turnWordsBaseRef,
    currentTurnIdRef,
    bubbleIdCounterRef,
    lastBubbleStartedRef,
  } = ctxMeta || {};

  const alt = payload?.channel?.alternatives?.[0];
  const transcript = alt?.transcript;
  if (!transcript || !String(transcript).trim()) {
    return null;
  }

  const confidence = alt?.confidence || 0;
  const isFinal = !!payload?.is_final;
  const speechFinal = !!payload?.speech_final;
  const startTime = payload?.start ?? 0;
  const duration = Number(payload?.duration) || 0;
  const words = alt?.words || [];
  const wordConfidenceCount = words.filter((w) => Number.isFinite(w?.confidence)).length;

  const socketLaneLang =
    lane === "multi"
      ? multiLangOf(payload, pair.left)
      : lane;
  const resolvedLaneSide =
    laneSideOverride || laneSideForLang(socketLaneLang, pair);

  const prevRows = Array.isArray(rows)
    ? rows
    : mergeCaptionsForUi(engineState || { finals: [], liveDraft: null });

  const providerTurnOrder = payload?.provider_turn_order ?? null;
  const providerTurnFormatted = !!payload?.provider_turn_formatted;
  const prevLast = prevRows[prevRows.length - 1];

  // v4.243.1: same-turn AssemblyAI events are cumulative/resends. Merge ONLY
  // the duplicated part; never shrink the bubble and never print it again.
  // v4.246.0: a definite language on the final now corrects the row's label
  // (a Spanish draft mislabeled EN by fallback used to keep lang=en forever →
  // translation ran EN→ES and produced a Spanish paraphrase).
  if (providerTurnOrder != null && prevLast && prevLast.providerTurnOrder === providerTurnOrder) {
    const incoming = String(transcript).trim();
    const current = String(prevLast.text || '').trim();
    const currentCmp = compareText(current);
    const incomingCmp = compareText(incoming);
    const done = !!(isFinal || speechFinal);
    const definiteLang = definiteLangOf(payload);
    const rowSide = prevLast.lang
      ? laneSideForLang(prevLast.lang, pair)
      : dominantLaneSide(prevLast);
    const neutral = isLanguageNeutralChunk(incoming);
    const flipSide = definiteLang && !neutral ? laneSideForLang(definiteLang, pair) : null;
    const willFlip = Boolean(flipSide) && rowSide && flipSide !== rowSide;
    // Neutral chunks (digits/email) stay in the lane the bubble already uses;
    // real words in another language may move the bubble.
    const eventSide = flipSide || (neutral && rowSide ? rowSide : resolvedLaneSide);
    const finalLane = `${eventSide}Finalized`;
    const interimLane = `${eventSide}Interim`;
    const finalize = (text) => {
      const cleared = {};
      if (willFlip) {
        const other = eventSide === 'en' ? 'es' : 'en';
        cleared[`${other}Finalized`] = '';
        cleared[`${other}Interim`] = '';
      }
      return {
        ...prevLast,
        ...cleared,
        text,
        [finalLane]: done ? text : '',
        [interimLane]: done ? '' : text,
        isFinal: done,
        isSplit: done ? false : prevLast.isSplit,
        tailPreviewText: null,
        interimStart: done ? undefined : startTime,
        audioEnd: done ? { ...(prevLast.audioEnd || {}), [channelKeyOverride ?? lane]: startTime + duration } : prevLast.audioEnd,
        providerTurnFormatted,
        ...(flipSide ? { lang: definiteLang } : {}),
      };
    };

    const contained = !incomingCmp ||
      (currentCmp && (currentCmp === incomingCmp || currentCmp.includes(incomingCmp)));
    if (contained) {
      if (done && currentCmp) {
        // A shorter/equal final still seals the bubble (never shrink the text).
        const sealed = finalize(current);
        const rewritten = [...prevRows.slice(0, -1), sealed];
        return {
          nextEngineState: splitCaptionRows(rewritten),
          nextRows: rewritten,
          debug: { turnDuplicateDropped: true, turnMerged: true, transcript: incoming.slice(0, 160), isFinal, startTime },
        };
      }
      return {
        nextEngineState: splitCaptionRows(prevRows),
        nextRows: prevRows,
        debug: { turnDuplicateDropped: true, transcript: incoming.slice(0, 160), isFinal, startTime },
      };
    }
    // On a lane flip the final is the complete re-transcription of the same
    // audio: use it directly instead of merging stale words from the old label.
    const mergedText = willFlip
      ? incoming
      : (currentCmp && incomingCmp.includes(currentCmp)
        ? incoming
        : mergeByWordSpans(current, prevLast.words, words));
    const updated = finalize(mergedText);
    const rewritten = [...prevRows.slice(0, -1), updated];
    return {
      nextEngineState: splitCaptionRows(rewritten),
      nextRows: rewritten,
      debug: { turnMerged: true, transcript: mergedText.slice(0, 160), isFinal, startTime },
    };
  }

  const nextRows = reduceTranscriptEvent(
    prevRows,
    {
      transcript,
      words,
      isFinal,
      speechFinal,
      confidence,
      laneSide: resolvedLaneSide,
      channelKey: channelKeyOverride ?? lane,
      startTime,
      duration,
      now,
      isSilentBreak,
      protectionsOn,
      langMode,
      pair,
    },
    {
      turnWordsBaseRef,
      currentTurnIdRef,
      bubbleIdCounterRef,
      lastBubbleStartedRef,
    },
  );

  const lastRow = nextRows[nextRows.length - 1] || null;
  if (lastRow && providerTurnOrder != null) lastRow.providerTurnOrder = providerTurnOrder;
  const nextEngineState = splitCaptionRows(nextRows);

  return {
    nextEngineState,
    nextRows,
    debug: {
      transcript: String(transcript).slice(0, 160),
      isFinal,
      speechFinal,
      confidence,
      lane,
      laneSide: resolvedLaneSide,
      startTime,
      wordConfidenceCount,
      rowCount: nextRows.length,
      lastRowId: lastRow?.id || null,
      lastRowFinal: !!lastRow?.isFinal,
    },
  };
}
