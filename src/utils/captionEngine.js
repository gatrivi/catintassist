/**
 * Caption engine — finals vs live draft, stable Deepgram IDs. v4.72.0
 */
import {
  applyTranscriptFormatting,
  splitLongTextAtCommas,
  peelCompleteSentences,
} from "./transcriptFormat";
import {
  hallucinationGuard,
  removeOverlapPreservingDigitSequences,
  isNumberLike,
} from "./sensitiveDataProtector";
import { armExpectedData } from "./expectedDataContext";
import {
  laneSideForLang,
  langForLaneSide,
} from "./languageConfig";
import { flagVanish } from "./vanishTrace";

export const INTERIM_THROTTLE_MS = 150;
export const CAPTION_ROW_LIMIT = 150;

const sealText = (raw, lang) => applyTranscriptFormatting(raw.trim(), lang);

/** Stable row id: dg channel + utterance start + final/interim. */
export const buildStableCaptionId = (channelKey, startTime, isFinal) =>
  `dg-${channelKey || "unk"}-${startTime ?? 0}-${isFinal ? "f" : "i"}`;

export const createCaptionEngineState = () => ({ finals: [], liveDraft: null });

// v4.136.0: digit runs ("93550", "93 550" ≡ "93550") — a lane flip may never
// drop one; the losing lane is sometimes the only one that heard the zip.
export const digitRunKeys = (text) =>
  (String(text || '').match(/\d[\d\s,.-]*\d|\d/g) || []).map((run) =>
    run.replace(/\D/g, ''),
  );
// v4.199.0: a run that GREW ("4" → "45", "555 12" → "555 123 4567") is kept,
// not lost — the old exact match froze any draft whose number was still being said.
export const lostDigitRuns = (prevText, nextText) => {
  const nextKeys = digitRunKeys(nextText);
  return [...new Set(digitRunKeys(prevText))].filter((key) => !nextKeys.some((n) => n.includes(key)));
};

const normalizeNameKey = (word) =>
  String(word || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

const HONORIFIC_END_RX = /^(?:dr|mr|mrs|ms|sr|sra|dra|prof|st)\.$/i;

/**
 * v4.227.0: proper-name words already visible in `prevText` that are absent
 * from `nextText`. Guards non-sentence-initial capitalized words (>=2 letters)
 * so a 2-socket lane flip cannot erase an LEP full name while normal prose
 * ("hello there friend" -> "buenos dias...") still switches languages.
 */
export const lostCapitalizedNames = (prevText, nextText) => {
  const prevTokens = String(prevText || '').trim().split(/\s+/).filter(Boolean);
  if (prevTokens.length < 2) return [];
  const nextKeys = new Set(
    String(nextText || '').trim().split(/\s+/).map(normalizeNameKey).filter(Boolean),
  );
  const lost = [];
  for (let i = 1; i < prevTokens.length; i += 1) {
    const clean = prevTokens[i].replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    if (clean.length < 2 || !/^\p{Lu}/u.test(clean)) continue;
    const prevTok = prevTokens[i - 1];
    if (/[.!?…]["')\]]*$/.test(prevTok) && !HONORIFIC_END_RX.test(prevTok)) continue;
    const key = normalizeNameKey(clean);
    if (key && !nextKeys.has(key)) lost.push(clean);
  }
  return lost;
};

// v4.181.0 — the digit rule, refined. Old: a digit run may never leave the
// screen (a weak-model-era workaround: reflows deleted the only copy). New: it
// may leave a row only if the SAME run is still visible in one of the last 5
// OTHER rows. A duplicate can go; the only copy never does.
export const digitsShownElsewhere = (rows, excludeId, runs) => {
  if (!runs || !runs.length) return true;
  const seen = new Set(
    (rows || []).slice(-5).filter((r) => r && r.id !== excludeId).flatMap((r) => digitRunKeys(r.text)),
  );
  return runs.every((key) => seen.has(key));
};

const normalizeWord = (word) =>
  (word || "").toString().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * v4.141.0 — restarted-segment detection.
 *
 * Deepgram sometimes re-delivers a segment it has already finalized on the same
 * lane: an audio re-cut, a socket/reconnect replay, a re-segmentation. The
 * overlap guard (`removeOverlapPreservingDigitSequences`) only cleans a repeat
 * that starts at the base's TAIL — its comparison is "addition prefix ≡ base
 * suffix". So a restart that re-states a phrase from the HEAD or MIDDLE of the
 * base was appended verbatim as a second copy *inside one line*
 * (`laneFinalized + " " + cleaned`), then sealed, persisted and translated.
 *
 * This helper only LOOKS: it returns the length (in words) of the longest run of
 * LEADING words of `addition` that also occurs somewhere in `base` — 0 when the
 * leading words never repeat. Nothing is removed here; the caller routes such a
 * segment into its own bubble instead (see `reduceTranscriptEvent`).
 *
 * Words are compared case- and punctuation-insensitively, the same way the
 * overlap guard normalizes ("names," ≡ "names").
 */
export const RESTART_MIN_WORDS = 4;
/** v4.186.0: Deepgram start (s) within this = the same draft segment. */
const DRAFT_START_EPSILON_S = 0.05;
/** A restart re-states a phrase; checking more than this only burns CPU. */
const RESTART_HEAD_MAX_WORDS = 24;

const captionWords = (text) =>
  (String(text || "").match(/\S+/g) || [])
    .map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter(Boolean);

export const restatedHeadWindow = (base, addition) => {
  const b = captionWords(base);
  const a = captionWords(addition);
  if (b.length < RESTART_MIN_WORDS || a.length < RESTART_MIN_WORDS) return 0;
  const maxLen = Math.min(a.length, b.length, RESTART_HEAD_MAX_WORDS);
  for (let len = maxLen; len >= RESTART_MIN_WORDS; len -= 1) {
    const head = a.slice(0, len).join(" ");
    for (let start = 0; start + len <= b.length; start += 1) {
      if (b.slice(start, start + len).join(" ") === head) return len;
    }
  }
  return 0;
};

/** v4.151.0 - drop the first n words (the restated head we consume). */
const dropLeadingWords = (text, n) =>
  String(text || '').trim().split(/\s+/).filter(Boolean).slice(n).join(' ');

/** v4.151.0 - comparison key: the normalization the overlap guard uses. */
const dupKey = (text) =>
  String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Deepgram segment start encoded in a caption id ("dg-<lane>-<start>-f"). */
const startFromCaptionId = (id) => {
  const m = /^dg-[^-]+-([\d.]+)-[fi]/.exec(String(id || ''));
  return m ? Number(m[1]) : null;
};

/**
 * v4.151.0 - true when this event is the SAME audio segment a recent row already
 * holds (a stale-socket replay or a re-cut that kept the same Deepgram start).
 * Exact text + same span only: a speaker genuinely repeating a sentence arrives
 * with a later start, and is always kept.
 */
// v4.180.0 — repeated sentences across a split. After a sentence-boundary split
// Deepgram often re-sends sentences the previous bubble already shows, so one
// question printed 2-3 times in a row (live call 10-16). Drop only WHOLE
// sentences, only from the HEAD of the new final, only when the exact same
// sentence (case/punctuation-insensitive, >= RESTART_MIN_WORDS words) is
// already visible in the last few bubbles (finals are peeled one sentence
// per bubble, so "the bubble above" alone misses them). Short ones ("Okay.") always stay;
// nothing already on screen is ever removed.
const LEAD_SENTENCE_RX = /^.+?[.!?…]+["')\]]?(?=\s|$)/;
const normSentence = (s) =>
  String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
const sentencesOf = (text) => {
  const out = [];
  let rest = String(text || '').trim();
  for (let m = rest.match(LEAD_SENTENCE_RX); m; m = rest.match(LEAD_SENTENCE_RX)) {
    out.push(m[0]);
    rest = rest.slice(m[0].length).trim();
  }
  return out;
};
export const dropRepeatedLeadSentences = (prevText, incoming) => {
  const seen = new Set(sentencesOf(prevText).map(normSentence));
  let rest = String(incoming || '').trim();
  for (let m = rest.match(LEAD_SENTENCE_RX); m; m = rest.match(LEAD_SENTENCE_RX)) {
    const n = normSentence(m[0]);
    if (wordCount(n) < RESTART_MIN_WORDS || !seen.has(n)) break;
    rest = rest.slice(m[0].length).trim();
  }
  return rest;
};

const isVerbatimRedelivery = (rows, laneSide, text, startTime) => {
  const key = dupKey(text);
  if (!key) return false;
  const laneKey = laneSide === 'en' ? 'enFinalized' : 'esFinalized';
  const recent = (rows || []).slice(-6);
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const row = recent[i];
    if (!row) continue;
    const laneText = dupKey(row[laneKey] || '') || dupKey(row.text || '');
    if (laneText !== key) continue;
    const rowStart = Number.isFinite(row.startTime) ? row.startTime : startFromCaptionId(row.id);
    if (rowStart === null || rowStart === undefined) continue;
    if (Number(rowStart) === Number(startTime == null ? 0 : startTime)) return true;
  }
  return false;
};

/**
 * v4.151.1 - where (and how long) the addition re-states a run of the base.
 * Same scan as restatedHeadWindow, but it also returns the position so that run
 * can be spliced out instead of replacing the whole lane.
 */
const restatedRunMatch = (base, addition) => {
  const b = captionWords(base);
  const a = captionWords(addition);
  if (b.length < RESTART_MIN_WORDS || a.length < RESTART_MIN_WORDS) return null;
  const maxLen = Math.min(a.length, b.length, RESTART_HEAD_MAX_WORDS);
  for (let len = maxLen; len >= RESTART_MIN_WORDS; len -= 1) {
    const head = a.slice(0, len).join(' ');
    for (let start = 0; start + len <= b.length; start += 1) {
      if (b.slice(start, start + len).join(' ') === head) return { len, start };
    }
  }
  return null;
};

/**
 * v4.151.2 - the part of the base that the newer wording does NOT restate: everything
 * before the re-stated run. The run and everything after it belong to the audio the
 * addition re-covers, so the row keeps its earlier content and takes the new wording
 * ("It can take a whole week to have a poop. Okay." + the corrected sentence).
 */
const restatedPrefix = (base, addition) => {
  const match = restatedRunMatch(base, addition);
  if (!match) return base;
  const words = String(base || '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, match.start).join(' ');
};

/** v4.151.2 - the part of the base the addition supersedes (from the run on). */
const supersededTail = (base, addition) => {
  const match = restatedRunMatch(base, addition);
  if (!match) return '';
  const words = String(base || '').trim().split(/\s+/).filter(Boolean);
  return words.slice(match.start).join(' ');
};

/** v4.151.1 - normalized token list (same normalization as the overlap guard). */
const dupTokens = (text) => {
  const key = dupKey(text);
  return key ? key.split(' ').filter(Boolean) : [];
};

/** v4.151.1 - is `inner` a contiguous run of `outer` tokens? */
const isRunInside = (inner, outer) => {
  if (!inner.length || inner.length > outer.length) return false;
  const needle = inner.join(' ');
  for (let i = 0; i + inner.length <= outer.length; i += 1) {
    if (outer.slice(i, i + inner.length).join(' ') === needle) return true;
  }
  return false;
};

export const normalizeWordConfidence = (words = []) =>
  (Array.isArray(words) ? words : [])
    .map((w) => ({
      word: normalizeWord(w.word ?? w.punctuated_word ?? ""),
      confidence: Number.isFinite(w.confidence) ? w.confidence : null,
    }))
    .filter((w) => w.word);

const wordCount = (text) => (text || "").trim().split(/\s+/).filter(Boolean).length;

// v4.146.0 — digit veto for the restart split. Phone/ID dictation is
// constantly re-cut by Deepgram (a pause mid-number finalizes, then the next
// segment re-states the first digits). Splitting there scatters the run
// across bubbles, and the display stitch (per-bubble) can never group it into
// XXX-XXX-XXXX — the "phone number protector is not working" report. Mirrors
// the overlap guard's rule: digits (or a run of ≥2 number-words) at the
// boundary keep everything in ONE line; `collapseAdjacentDigitRepeats` +
// stitch heal the straddle dupe at display time. Nothing is deleted either
// way — this only decides routing.
const restartBoundaryHasNumbers = (base, addition) => {
  const window = `${(base || "").split(/\s+/).slice(-10).join(" ")} ${(addition || "")
    .split(/\s+/)
    .slice(0, 10)
    .join(" ")}`;
  // A digit RUN (>=2 digits, separators ok) — single ordinals like "1st" are
  // prose and must NOT veto the split (they ride along in normal restarts).
  if (/\d[\d\s.,/-]*\d/.test(window)) return true;
  let run = 0;
  for (const w of window.split(/\s+/).filter(Boolean)) {
    run = isNumberLike(w) ? run + 1 : 0;
    if (run >= 2) return true;
  }
  return false;
};

const sliceWordConfidenceForText = (wordConfidence, text, offset = 0) => {
  if (!wordConfidence?.length || !text?.trim()) return [];
  return wordConfidence.slice(offset, offset + wordCount(text));
};

const wordConfidenceKey = (words) =>
  words?.length ? words.map((w) => `${w.word}:${Math.round((w.confidence ?? -1) * 100)}`).join("|") : "";

const ensureUniqueCaptionIds = (rows) => {
  const seen = new Map();
  return (rows || []).map((row, idx) => {
    const base = row?.id || `caption-${idx}`;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    if (count === 0 && row?.id) return row;
    return { ...row, id: `${base}-dup${count}` };
  });
};

export const mergeCaptionsForUi = (state) => {
  const { finals, liveDraft } = state || createCaptionEngineState();
  // v4.93.2 CPU fix: never merge a blank live draft — a textless row can never
  // seal and spams ui_blank_caption_skipped on every board render.
  const merged = liveDraft?.text?.trim() ? [...finals, liveDraft] : [...finals];
  return ensureUniqueCaptionIds(merged.slice(-CAPTION_ROW_LIMIT));
};

/** Cheap equality — skip React flush when live row unchanged. */
export const captionsSnapshotEqual = (a, b) => {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x?.id !== y?.id) return false;
    if (x?.text !== y?.text) return false;
    if (x?.isFinal !== y?.isFinal) return false;
    if (x?.tailPreviewText !== y?.tailPreviewText) return false;
    if (x?.sttEventId !== y?.sttEventId) return false;
    if (wordConfidenceKey(x?.wordConfidence) !== wordConfidenceKey(y?.wordConfidence)) return false;
  }
  return true;
};

export const splitCaptionRows = (rows) => {
  if (!rows?.length) return createCaptionEngineState();
  const last = rows[rows.length - 1];
  if (last?.isFinal === false) {
    return { finals: rows.slice(0, -1), liveDraft: last };
  }
  return { finals: rows, liveDraft: null };
};

export const initEngineFromPersisted = (captions) => splitCaptionRows(captions || []);

const buildSealedBubble = (
  sentence,
  template,
  bubbleIdCounterRef,
  turnWordCount,
  pair,
  channelKey,
  startTime,
  sealIndex,
) => {
  const lang = template.lang || pair.left;
  const text = sealText(sentence, lang);
  const wordConfidence = sliceWordConfidenceForText(
    template.wordConfidence,
    sentence,
    template.wordConfidenceOffset || 0,
  );
  const side = laneSideForLang(lang, pair);
  const id =
    sealIndex === 0 && template.id
      ? template.id
      : `${buildStableCaptionId(channelKey, startTime, true)}-s${sealIndex}-${++bubbleIdCounterRef.current}`;
  return {
    ...template,
    id,
    text,
    wordConfidence,
    wordConfidenceOffset: 0,
    turnId: template.turnId,
    turnWordCount,
    enFinalized: side === "en" ? text : "",
    esFinalized: side === "es" ? text : "",
    enInterim: "",
    esInterim: "",
    enFull: side === "en" ? text : template.enFull,
    esFull: side === "es" ? text : template.esFull,
    isFinal: true,
  };
};

const peelCommaChunks = (
  text,
  template,
  bubbleIdCounterRef,
  turnWordsBase,
  pair,
  channelKey,
  startTime,
) => {
  const chunks = splitLongTextAtCommas(text, 40);
  if (!chunks.length) return { sealed: [], remainder: text };

  let acc = turnWordsBase;
  let confidenceOffset = template.wordConfidenceOffset || 0;
  const sealed = chunks.map((chunk, idx) => {
    const w = wordCount(chunk);
    const chunkTemplate = { ...template, wordConfidenceOffset: confidenceOffset };
    acc += w;
    const sealedChunk = buildSealedBubble(
      chunk,
      chunkTemplate,
      bubbleIdCounterRef,
      acc,
      pair,
      channelKey,
      startTime,
      idx + 1,
    );
    confidenceOffset += w;
    return sealedChunk;
  });
  return { sealed, remainder: "" };
};

/**
 * Deepgram transcript event → caption row array (finals + optional live draft).
 * Preserves existing caption object fields and sealing behavior.
 */
export const reduceTranscriptEvent = (prev, event, ctx) => {
  const {
    transcript: rawTranscript,
    isFinal,
    speechFinal,
    confidence,
    laneSide: eventLaneSide,
    channelKey,
    startTime,
    duration,
    now,
    isSilentBreak: wallClockSilentBreak,
    protectionsOn,
    langMode,
    pair,
    words,
  } = event;
  const { turnWordsBaseRef, currentTurnIdRef, bubbleIdCounterRef, lastBubbleStartedRef } = ctx;
  let transcript = rawTranscript;

  const shouldFinalize = isFinal || speechFinal;
  const eventWordConfidence = normalizeWordConfidence(words);

  let last = prev[prev.length - 1];
  // v4.186.0 — a draft and its final are the SAME audio. The silent break is a
  // wall-clock gap (>2.5 s with no Deepgram event), so a speaker pausing
  // mid-sentence used to start a new bubble when the final finally came: the
  // draft was frozen in the old bubble and the final printed again below it
  // (live calls 10-19: "...schedule the next" + "I'll give you to the front
  // desk... next appointment."). Same Deepgram start = rewrite, never a break.
  const rewritesDraft =
    !!last &&
    last.isFinal === false &&
    Number.isFinite(last.interimStart) &&
    Number.isFinite(startTime) &&
    Math.abs(startTime - last.interimStart) < DRAFT_START_EPSILON_S;
  const isSilentBreak = wallClockSilentBreak && !rewritesDraft;
  // v4.182.0 — one multi socket: lanes are NOT two copies of the same audio
  // any more, they are consecutive pieces. A bubble shows ONE lane (winner by
  // word count), so a Spanish "Mi número es" + an English-tagged
  // "555 123 4567" in the same bubble HID the number completely — same for
  // emails and SSNs (live call 10-16). Inside a bubble that already has text
  // in the other lane, multi text joins that lane. A NEW bubble keeps the
  // detected language (reset below), so speaker switches still translate.
  // v4.246.0: only NEUTRAL chunks (digits/email/"ok"/"sí") join the other
  // lane. Real words in the other language may flip the bubble — otherwise a
  // mislabeled draft pinned the whole bubble to the wrong language forever.
  const multiLaneFor = (row) => {
    if (channelKey !== 'multi' || !row || isSilentBreak) return eventLaneSide;
    const other = eventLaneSide === 'en' ? 'es' : 'en';
    const hasThis = String(row[`${eventLaneSide}Finalized`] || '').trim();
    const hasOther =
      String(row[`${other}Finalized`] || '').trim() || String(row[`${other}Interim`] || '').trim();
    return !hasThis && hasOther && isLanguageNeutralChunk(transcript) ? other : eventLaneSide;
  };
  let laneSide = multiLaneFor(last);
  // v4.123.0: previous bubble already ended in sentence-final punctuation and a
  // new final arrived → start a fresh bubble. Prevents "wall of text" when a
  // speaker (nurse tirade) talks continuously without a silence break.
  // v4.141.0: only SEALED lane text may trigger this split. A live draft
  // (`isFinal === false`, still being rewritten) must not: the arriving final is
  // a rewrite of that same speech, so splitting there left the draft row
  // unsealed next to a sealed copy of itself — the same sentence twice.
  // Repro: interim "How are you feeling today?" + its final → 2 identical rows.
  const prevLaneFinal = last
    ? (laneSide === "en" ? last.enFinalized : last.esFinalized) ||
      (last.isFinal === false ? "" : last.text || "")
    : "";
  // v4.186.0: a DRAFT after a sealed sentence opens its own bubble too. It
  // used to join the sealed row, so when its final arrived (and split here)
  // the old row kept the draft words = the same words twice. Now the draft
  // lives in the new bubble and its final replaces it IN PLACE (morph, no move).
  const startsAfterPeriod =
    (shouldFinalize || (!!last && last.isFinal !== false)) &&
    /[.!?…]["')\]]?\s*$/.test(prevLaneFinal.trim()) &&
    Boolean(transcript && String(transcript).trim());
  const isNewTurn = isSilentBreak || !last || startsAfterPeriod;
  // v4.180.0: skip sentences the bubble above already shows (see helper).
  if (startsAfterPeriod) {
    const recentText = [...prev.slice(-4, -1).map((r) => r.text || ''), prevLaneFinal].join(' ');
    const rest = dropRepeatedLeadSentences(recentText, transcript);
    if (rest !== String(transcript).trim()) {
      flagVanish('caption_repeat_sentence_drop', {
        id: last.id,
        turnId: last.turnId,
        before: String(transcript),
        after: rest,
        stage: 'captionEngine.repeatLead',
        force: true,
        extra: { laneSide, startTime },
      });
      if (!rest) {
        // same exit as a verbatim redelivery: seal a live draft, add nothing.
        const lastRow = prev[prev.length - 1];
        if (lastRow && lastRow.isFinal === false && (lastRow.text || '').trim()) {
          return [...prev.slice(0, -1), { ...lastRow, isFinal: true, tailPreviewText: null }];
        }
        return prev;
      }
      transcript = rest;
    }
  }
  // v4.151.0: the SAME segment delivered twice (stale-socket replay, re-cut with
  // an unchanged start) must not print a second identical message. Gated on exact
  // normalized text + the same Deepgram span, so a repeated sentence (later start)
  // is still kept.
  // v4.151.2: a segment re-delivered IDENTICALLY on the same audio span must not
  // print a second message. Deliberately strict (exact normalized text + same
  // Deepgram start): a genuinely repeated sentence, or a word the fixture suite
  // requires to be re-shown (medication repeats), is NOT a duplicate. Suppressing
  // by text containment alone broke that contract - do not reintroduce it without
  // an audio-span overlap check.
  if (isNewTurn && last && isVerbatimRedelivery(prev, laneSide, transcript, startTime)) {
    const lastRow = prev[prev.length - 1];
    if (shouldFinalize && lastRow && lastRow.isFinal === false && (lastRow.text || '').trim()) {
      // freeze the row that already holds those words (v4.141.0 primitive) so the
      // turn still seals, without a duplicate bubble.
      return [...prev.slice(0, -1), { ...lastRow, isFinal: true, tailPreviewText: null }];
    }
    return prev;
  }

  if (isNewTurn) {
    const lastStarted = lastBubbleStartedRef?.current || 0;
    // Never skip the first bubble — empty prev left `last` undefined and broke STT.
    const debounceNewBubble =
      last && now - lastStarted < 400 && !isSilentBreak && !startsAfterPeriod;
    if (!debounceNewBubble) {
      if (lastBubbleStartedRef) lastBubbleStartedRef.current = now;
      // v4.160.0: a live tail (the remainder after a sentence split) is sealed
      // HERE, when the turn moves on. Without this, a turn that ended mid
      // sentence left its last words live forever: never in the sealed
      // transcript, never translated, and the app's own trace reported them as
      // lost ("lost: ['Yeah.']"). Found with a real call: the nurse's question and
      // the patient's answer arrived as one payload and "Yeah. That he has"
      // dangled at the end of the bubble. Silence after a final IS an ending.
      if (last && last.isFinal === false && (last.text || '').trim()) {
        const sealedPrev = { ...last, isFinal: true, tailPreviewText: null };
        prev = [...prev.slice(0, -1), sealedPrev];
        last = sealedPrev;
      }
      if (isSilentBreak || !last) {
        turnWordsBaseRef.current = 0;
        currentTurnIdRef.current = `turn-${now}`;
      } else if (!currentTurnIdRef.current) {
        currentTurnIdRef.current = last.turnId || `turn-${now}`;
      }

      const prevBubbleSide = dominantLaneSide(last); // v4.198.0
      last = {
        id: buildStableCaptionId(channelKey, startTime, false),
        // v4.150.0: wall-clock ms this bubble started — powers the hover
        // timestamp (debug: correlate messages with __CAT_DUMP console logs).
        // Sealed copies inherit it via the template spread.
        createdAt: now,
        enFinalized: "",
        enInterim: "",
        esFinalized: "",
        esInterim: "",
        turnId: currentTurnIdRef.current,
        turnWordCount: turnWordsBaseRef.current,
        isSplit: !isSilentBreak,
        tailPreviewText: null,
        wordConfidence: [],
        wordConfidenceOffset: 0,
        isFinal: false,
      };
      prev = [...prev, last];
      laneSide = eventLaneSide; // v4.182.0: a fresh bubble speaks its own language
      // v4.198.0 lane hysteresis: a SENTENCE split (no silence = same turn)
      // whose chunk carries no language evidence ("OK.", "555 123 4567",
      // "sí", an email) keeps the previous bubble's language. Multi tags such
      // chunks at random; a flipped bubble is translated the wrong way round
      // = blank translation. Real words ("Me llamo Juan") still flip.
      if (channelKey === 'multi' && !isSilentBreak && prevBubbleSide && prevBubbleSide !== laneSide &&
          isLanguageNeutralChunk(transcript)) {
        laneSide = prevBubbleSide;
      }
    }
  }

  if (!last && prev.length > 0) {
    last = prev[prev.length - 1];
  }
  if (!last) return prev;

  // The lane text this event would be APPENDED to (`merged = finalized + cleaned`
  // for finals, `enFull = finalized + interim` for drafts). Strictly the lane's
  // finalized text: an earlier interim is replaced, not appended, so it can never
  // duplicate itself and must never trigger a split.
  const laneFinalized = (laneSide === "en" ? last.enFinalized : last.esFinalized) || "";

  // After a sentence-boundary split the new bubble stands alone: its first
  // transcript often repeats words of the previous sentence ("the the…").
  // Skip overlap removal so nothing is eaten; the sealed previous bubble
  // already owns that text.
  const historyText = startsAfterPeriod
    ? ""
    : prev
        .slice(-4, -1)
        .map((c) => c.text || "")
        .join(" ");
  const baseContext = (historyText + " " + laneFinalized).trim();

  // One guard call per event. The split below only fires when this guard removed
  // NOTHING (`guardStripped === false`), and a brand-new bubble has no base text
  // to strip against anyway — so `cleaned` is valid in both branches.
  // v4.199.0: Deepgram never re-sends audio it already finalized — a final
  // whose start is at/after the end of the audio already shown is NEW speech,
  // so a repeated phrase ("see the doctor… the doctor said") is real and must
  // stay. The overlap guard used to eat it (words missing on every short
  // pause). Unknown timing / a reconnect (clock restarts at 0) = old guard.
  const shownAudioEnd = Math.max(
    -1,
    ...prev.slice(-4).map((r) => Number(r?.audioEnd?.[channelKey])).filter(Number.isFinite),
  );
  const isNewAudio =
    Number.isFinite(startTime) && shownAudioEnd >= 0 && startTime >= shownAudioEnd - 0.05;
  let cleaned = isNewAudio ? String(transcript).trim() : removeOverlapPreservingDigitSequences(baseContext, transcript);
  const guardStripped = wordCount(cleaned) < wordCount(transcript);

  // v4.151.0 - a restated segment SUPERSEDES the row it repeats instead of
  // becoming a second bubble. v4.141.0 routed it into its own bubble to stop the
  // phrase printing twice inside ONE line; the booth then read one utterance as two
  // nearly identical messages ("super hard to tell"). The row is now rewritten in
  // place: the newest wording owns it, the row keeps its id/turn/position, and text
  // is never removed down to nothing (v4.133.0 "ER incident: never delete a tirade").
  // Digits may never leave the screen (v4.136.0), so when the re-cut would drop a
  // digit run the row is kept and only the repeated head is consumed (splice) -
  // nothing is lost either way.
  // The v4.141.0 detector, unchanged: the incoming text re-states a phrase that is
  // already finalized on this lane (head or middle - the guard above cleans tails).
  // A number at the boundary still vetoes it (v4.146.0 phone protector).
  const restatedWords =
    !isNewAudio && !startsAfterPeriod && !guardStripped && !restartBoundaryHasNumbers(laneFinalized, transcript)
      ? restatedHeadWindow(laneFinalized, transcript)
      : 0;
  let supersedeInPlace = false;
  let supersedeReplacesLane = false;
  if (restatedWords > 0 && cleaned.trim()) {
    if (!digitsShownElsewhere(prev, last.id, lostDigitRuns(laneFinalized, transcript))) {
      // the only copy of a digit run may never leave the screen (v4.136.0,
      // refined v4.181.0): keep the row, consume the
      // repeated head and splice the rest in.
      cleaned = dropLeadingWords(cleaned, restatedWords);
    } else if (wordCount(cleaned) >= wordCount(supersededTail(laneFinalized, transcript))) {
      // The newer wording covers at least as much as the part it restates: the row
      // keeps everything before that part and takes the new wording in its place.
      supersedeInPlace = true;
    } else {
      // The arriving wording adds nothing (it is shorter): keep the row untouched.
      cleaned = '';
    }
  } else if (
    !isNewAudio &&
    cleaned.trim() &&
    dupTokens(laneFinalized).length >= RESTART_MIN_WORDS &&
    !restartBoundaryHasNumbers(laneFinalized, cleaned) &&
    digitsShownElsewhere(prev, last.id, lostDigitRuns(laneFinalized, cleaned)) &&
    isRunInside(dupTokens(laneFinalized), dupTokens(cleaned))
  ) {
    // Reworded re-cut ("Do you need some" -> "Do you have some, or do you need
    // some?"): every word the row already shows is inside the new wording, so the
    // row BECOMES that wording - appending it would print the phrase twice.
    supersedeInPlace = true;
    supersedeReplacesLane = true;
  }
  const current = { ...last };
  if (supersedeInPlace) {
    // Rewrite in place. `cleaned` already holds the replacement wording, so this
    // is a swap, never a delete-then-restore (v4.133.0). The turn badge stays
    // monotonic: words the newer wording no longer shows are banked.
    const prevVisibleWords = wordCount(current.text) || wordCount(laneFinalized);
    // v4.151.1: only the re-stated run is replaced. Anything else the row already
    // showed stays exactly where it was - the supersede must never shrink a row.
    const laneBase = supersedeReplacesLane ? '' : restatedPrefix(laneFinalized, transcript);
    if (laneSide === 'en') {
      current.enFinalized = laneBase;
      current.enInterim = '';
    } else {
      current.esFinalized = laneBase;
      current.esInterim = '';
    }
    if (turnWordsBaseRef) {
      turnWordsBaseRef.current =
        (turnWordsBaseRef.current || 0) + Math.max(0, prevVisibleWords - wordCount(cleaned));
    }
    flagVanish('caption_restart_supersede', {
      id: current.id,
      turnId: current.turnId,
      before: (laneFinalized + ' ' + transcript).trim(),
      after: String(transcript),
      stage: 'captionEngine.restartSupersede',
      force: true,
      extra: {
        restatedWords,
        laneSide,
        startTime,
        supersededWords: wordCount(laneFinalized),
      },
    });
  }
  if (!cleaned.trim() && !shouldFinalize) {
    flagVanish('overlap_empty_freeze', {
      id: current.id,
      turnId: current.turnId,
      before: current.text,
      after: current.text,
      stage: 'captionEngine.interim',
      force: true,
      extra: { note: 'cleaned empty — keep prev bubble', transcriptPreview: String(transcript).slice(0, 80) },
    });
    // v4.93.2: if the last row is the freshly appended blank draft (all lanes
    // empty), drop it instead of keeping a permanent blank row in state.
    const lanesEmpty =
      !current.text?.trim() &&
      !current.enFinalized?.trim() && !current.enInterim?.trim() &&
      !current.esFinalized?.trim() && !current.esInterim?.trim();
    if (lanesEmpty && prev.length && prev[prev.length - 1].id === current.id) {
      return prev.slice(0, -1);
    }
    return prev;
  }

  const textBeforeLane = current.text || '';

  if (shouldFinalize) {
    const baseFinalized = (laneSide === "en" ? current.enFinalized : current.esFinalized) || "";
    const prevLaneInterim = (laneSide === "en" ? current.enInterim : current.esInterim) || "";
    // v4.227.0: if an arriving final was stripped to empty (e.g. overlap/restart)
    // while the row only held an interim, promote the visible interim instead
    // of wiping it to "" and leaving a blank bubble (ui_blank_caption_skipped).
    const effectiveCleaned = cleaned.trim()
      ? cleaned
      : (!baseFinalized.trim() ? prevLaneInterim : "");
    const merged = (baseFinalized + " " + effectiveCleaned).trim();
    const finalized = protectionsOn ? hallucinationGuard(merged) : merged;
    if (laneSide === "en") {
      current.enFinalized = finalized;
      current.enInterim = "";
    } else {
      current.esFinalized = finalized;
      current.esInterim = "";
    }
  } else if (laneSide === "en") {
    current.enInterim = cleaned;
  } else {
    current.esInterim = cleaned;
  }

  const enFull = (current.enFinalized + " " + current.enInterim).trim();
  const esFull = (current.esFinalized + " " + current.esInterim).trim();
  // v4.227.0: never leave an all-empty row in state (e.g. single filler word
  // wiped by hallucinationGuard on finalize); drop the tail draft cleanly.
  if (!enFull && !esFull) {
    if (prev.length && prev[prev.length - 1].id === current.id) {
      return prev.slice(0, -1);
    }
    return prev;
  }
  const leftW = enFull.split(/\s+/).filter(Boolean).length;
  const rightW = esFull.split(/\s+/).filter(Boolean).length;

  let winnerLang = langForLaneSide("en", pair);
  if (rightW >= leftW + 2) winnerLang = langForLaneSide("es", pair);
  else if (leftW >= rightW + 2) winnerLang = langForLaneSide("en", pair);
  else if (rightW > leftW) winnerLang = langForLaneSide("es", pair);
  else if (leftW > rightW) winnerLang = langForLaneSide("en", pair);
  else {
    winnerLang =
      confidence > 0.8 && rightW > 0
        ? langForLaneSide("es", pair)
        : langForLaneSide("en", pair);
  }

  if (langMode === "left") winnerLang = pair.left;
  else if (langMode === "right") winnerLang = pair.right;

  let winSide = laneSideForLang(winnerLang, pair);
  // v4.136.0: a lane flip that would drop a digit run (zip/phone) keeps the
  // visible text — digits already shown must never vanish on a lane switch.
  let nextText = winSide === "en" ? enFull : esFull;
  // v4.181.0: a run still visible in another recent row may go.
  const lostDigits = lostDigitRuns(textBeforeLane, nextText).filter(
    (key) => !digitsShownElsewhere(prev, current.id, [key]),
  );
  // v4.227.0: a lane flip may not erase capitalized proper names either.
  const lostNames = lostCapitalizedNames(textBeforeLane, nextText);
  // v4.199.0: the guard used to FREEZE the bubble for good, so every later
  // word of the paragraph was dropped. Now:
  //  - a number that GREW is not lost (see lostDigitRuns);
  //  - a lane flip that would drop digits stays on the lane already shown,
  //    and that lane keeps growing;
  //  - a changed number (4567 → 4568) still holds the old text, but only
  //    while no real speech follows: 4+ new words = the newer text wins.
  const prevSide = current.lang ? laneSideForLang(current.lang, pair) : null;
  if ((lostDigits.length || lostNames.length) && prevSide && prevSide !== winSide) {
    const keepText = prevSide === "en" ? enFull : esFull;
    if (
      keepText.trim() &&
      (!lostDigits.length || !lostDigitRuns(textBeforeLane, keepText).length) &&
      (!lostNames.length || !lostCapitalizedNames(textBeforeLane, keepText).length)
    ) {
      winSide = prevSide;
      winnerLang = current.lang;
      nextText = keepText;
    }
  }
  const stillLost = lostDigits.length > 0 && lostDigitRuns(textBeforeLane, nextText).length > 0;
  const speechMovedOn = wordCount(nextText) - wordCount(textBeforeLane) >= 4;
  if (stillLost && !speechMovedOn) {
    flagVanish('caption_lane_digit_guard', {
      id: current.id,
      turnId: current.turnId,
      before: textBeforeLane,
      after: nextText,
      stage: 'captionEngine.assignText',
      force: true,
      extra: { lostDigits, winnerLang },
    });
  } else {
    current.lang = winnerLang;
    current.text = nextText;
  }
  // v4.117.0: remember WHAT was just asked ("can I have your phone number?")
  // so digits arriving in later bubbles still format. Miss = keep prior arm.
  if (current.text?.trim()) {
    armExpectedData(current.text, { turnId: current.turnId });
  }
  if (current.text !== textBeforeLane && textBeforeLane) {
    const lost = textBeforeLane.split(/\s+/).filter(Boolean).length
      - (current.text || '').split(/\s+/).filter(Boolean).length;
    if (lost > 0 || (textBeforeLane.length > 8 && !(current.text || '').includes(textBeforeLane.slice(0, Math.min(12, textBeforeLane.length))))) {
      flagVanish('caption_lane_text_rewrite', {
        id: current.id,
        turnId: current.turnId,
        before: textBeforeLane,
        after: current.text,
        stage: 'captionEngine.assignText',
        extra: { winnerLang, shouldFinalize, enLen: enFull.length, esLen: esFull.length },
      });
    }
  }
  if (eventWordConfidence.length) {
    current.wordConfidence = eventWordConfidence;
  }
  current.wordConfidenceOffset = 0;
  current.enFull = enFull;
  current.esFull = esFull;
  current.isFinal = shouldFinalize;
  // v4.199.0: end of the FINAL audio this row shows, per socket (see isNewAudio).
  if (shouldFinalize && Number.isFinite(startTime) && Number(duration) > 0) {
    const end = startTime + Number(duration);
    const prevEnd = Number(current.audioEnd?.[channelKey]);
    current.audioEnd = { ...(current.audioEnd || {}), [channelKey]: Number.isFinite(prevEnd) ? Math.max(prevEnd, end) : end };
  }
  // v4.186.0: remember which audio the draft covers (see rewritesDraft).
  current.interimStart = shouldFinalize ? null : startTime;
  if (!shouldFinalize) {
    current.tailPreviewText = null;
  }
  const currentWords = current.text.split(/\s+/).filter(Boolean).length;
  current.turnId = current.turnId || currentTurnIdRef.current || `turn-${now}`;
  current.turnWordCount = turnWordsBaseRef.current + currentWords;

  let newArr = [...prev];
  newArr[newArr.length - 1] = current;

  if (shouldFinalize && current.text?.trim()) {
    const originalLastId = last?.id;
    const { sentences, remainder: sentRemainder } = peelCompleteSentences(current.text);
    let sealedAll = [];
    let tailText = sentRemainder;
    const sourceWordBase = turnWordsBaseRef.current;

    if (sentences.length > 0) {
      let acc = turnWordsBaseRef.current;
      sealedAll = sentences.map((sent, idx) => {
        const w = wordCount(sent);
        const sentenceTemplate = { ...current, wordConfidenceOffset: acc - turnWordsBaseRef.current };
        acc += w;
        return buildSealedBubble(
          sent,
          sentenceTemplate,
          bubbleIdCounterRef,
          acc,
          pair,
          channelKey,
          startTime,
          idx,
        );
      });
      turnWordsBaseRef.current = acc;
    }

    if (tailText?.trim()) {
      const { sealed: commaSealed, remainder: commaRemainder } = peelCommaChunks(
        tailText,
        { ...current, wordConfidenceOffset: turnWordsBaseRef.current - sourceWordBase },
        bubbleIdCounterRef,
        turnWordsBaseRef.current,
        pair,
        channelKey,
        startTime,
      );
      if (commaSealed.length) {
        sealedAll = [...sealedAll, ...commaSealed];
        turnWordsBaseRef.current = commaSealed[commaSealed.length - 1].turnWordCount;
        tailText = commaRemainder;
      }
    }

    if (!sentences.length && !sealedAll.length && current.text?.trim()) {
      const { sealed: commaOnly, remainder: commaRemainder } = peelCommaChunks(
        current.text,
        { ...current, wordConfidenceOffset: 0 },
        bubbleIdCounterRef,
        turnWordsBaseRef.current,
        pair,
        channelKey,
        startTime,
      );
      if (commaOnly.length) {
        sealedAll = commaOnly;
        turnWordsBaseRef.current = commaOnly[commaOnly.length - 1].turnWordCount;
        tailText = commaRemainder;
      }
    }

    if (sealedAll.length > 0) {
      // The tail is NOT lost — it becomes its own bubble below. Say so here, or
      // the trace cries "lost: ['Yeah.']" on every turn that ends mid-sentence
      // and the alarm that must catch a vanishing phone number gets ignored.
      flagVanish('caption_bubble_split', {
        id: originalLastId,
        turnId: current.turnId,
        before: current.text,
        after: [...sealedAll.map((s) => s.text), tailText || ''].filter(Boolean).join(' || '),
        remount: true,
        force: true,
        stage: 'captionEngine.sealSplit',
        extra: {
          sealedCount: sealedAll.length,
          hasTail: Boolean(tailText?.trim()),
          sealedIds: sealedAll.map((s) => s.id),
        },
      });
      const hasTail = Boolean(tailText?.trim());
      // v4.188.0: the bubble you are READING keeps its mount — the first
      // sentence stays in it (morphs in place). Only later sentences + the
      // tail open new bubbles BELOW. Was: sentences moved up into a new bubble
      // and the reading bubble shrank to the tail (eyes lost their place).
      if (sealedAll[0] && originalLastId) {
        sealedAll[0] = { ...sealedAll[0], id: originalLastId };
      }
      const tailId = originalLastId
        ? `${buildStableCaptionId(channelKey, startTime, false)}-t-${++bubbleIdCounterRef.current}`
        : originalLastId;
      newArr = [...prev.slice(0, -1), ...sealedAll];
      if (hasTail) {
        const winLang = current.lang || pair.left;
        const tailSide = laneSideForLang(winLang, pair);
        const formatted = sealText(tailText, winLang);
        const tailWordConfidence = sliceWordConfidenceForText(
          current.wordConfidence,
          tailText,
          turnWordsBaseRef.current - sourceWordBase,
        );
        newArr.push({
          ...current,
          id: tailId,
          turnId: current.turnId,
          turnWordCount: turnWordsBaseRef.current,
          text: formatted,
          wordConfidence: tailWordConfidence,
          wordConfidenceOffset: 0,
          tailPreviewText: tailText.trim(),
          enFinalized: tailSide === "en" ? formatted : "",
          esFinalized: tailSide === "es" ? formatted : "",
          enInterim: tailSide === "en" ? current.enInterim : "",
          esInterim: tailSide === "es" ? current.esInterim : "",
          enFull:
            tailSide === "en"
              ? `${formatted} ${current.enInterim || ""}`.trim()
              : current.enFull,
          esFull:
            tailSide === "es"
              ? `${formatted} ${current.esInterim || ""}`.trim()
              : current.esFull,
          // The tail stays a LIVE row on purpose (v4.188.0: its own new id,
          // kept while it grows — no remount per word). It is
          // sealed by the turn-transition path below, which is what stops its
          // words from being stranded when the speaker simply stops talking.
          isFinal: false,
        });
      }
    }
  }

  return ensureUniqueCaptionIds(newArr.slice(-CAPTION_ROW_LIMIT));
};

/**
 * v4.196.0 — apply a ✎ source correction to a bubble so it STICKS.
 * The live bubble is rebuilt from its lane buffers (`enFinalized + enInterim`)
 * on every Deepgram event, so writing only `text` was reverted by the next
 * packet. The fix writes the corrected text into the bubble's own lane as
 * finalized and clears both drafts; later speech appends AFTER the fix.
 * The other lane is cleared: the human vouches for the whole visible text.
 */
export const applyUserCorrectionToCaption = (cap, corrected, sttHeard, pair) => ({
  ...cap,
  ...userCorrectionPatch(cap, corrected, sttHeard, pair),
});

/** The fields a ✎ source fix changes (also sent to the engine, see below). */
export const userCorrectionPatch = (cap, corrected, sttHeard, pair) => {
  const side = laneSideForLang(cap.lang, pair);
  return {
    text: corrected,
    enFinalized: side === "en" ? corrected : "",
    esFinalized: side === "es" ? corrected : "",
    enInterim: "",
    esInterim: "",
    userCorrected: true,
    sttHeard,
    userTranslationOverride: null,
  };
};

/**
 * v4.196.0 — THE real reason ✎ fixes vanished: useDeepgram owns the rows
 * (`captionEngineRef`) and every flush rebuilds the whole board from it, so a
 * fix written only to React `captions` was gone on the next packet — any
 * bubble, source or translation. A fix must ALSO patch the engine.
 * Pure: returns a new state; unknown id → same state.
 */
export const CAPTION_PATCH_EVENT = "catint_caption_patch";

export const patchEngineCaption = (state, id, patch) => {
  if (!state || !id || !patch) return state;
  const finals = state.finals || [];
  const idx = finals.findIndex((c) => c.id === id);
  if (idx >= 0) {
    const next = finals.slice();
    next[idx] = { ...next[idx], ...patch };
    return { ...state, finals: next };
  }
  if (state.liveDraft?.id === id) {
    return { ...state, liveDraft: { ...state.liveDraft, ...patch } };
  }
  return state;
};

/**
 * v4.198.0 — words that say nothing about EN vs ES. A chunk made ONLY of
 * these (plus digits, emails, punctuation) is language-neutral.
 */
const NEUTRAL_WORDS = new Set([
  'ok', 'okay', 'oka', 'si', 'sí', 'no', 'yes', 'yeah', 'ya', 'mhm', 'mm', 'hmm',
  'uh', 'um', 'eh', 'ah', 'oh', 'aja', 'ajá', 'aha', 'huh', 'bye', 'hello', 'hola',
]);

export const isLanguageNeutralChunk = (text) => {
  const tokens = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  return tokens.every((t) => {
    if (/@/.test(t) || /\d/.test(t)) return true; // digits, emails, "4567."
    const w = t.toLowerCase().replace(/[^\p{L}]/gu, '');
    return !w || NEUTRAL_WORDS.has(w);
  });
};

/** Which lane a row mostly shows ('en' | 'es' | null). */
export const dominantLaneSide = (row) => {
  if (!row) return null;
  const n = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;
  const en = n(row.enFinalized) + n(row.enInterim);
  const es = n(row.esFinalized) + n(row.esInterim);
  if (!en && !es) return null;
  return es > en ? 'es' : 'en';
};

/** Whether UI should flush immediately (final) vs throttle (interim only). */
export const shouldFlushImmediately = (isFinal, speechFinal) =>
  Boolean(isFinal || speechFinal);
