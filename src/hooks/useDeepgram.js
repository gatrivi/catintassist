import { catLog, catWarn, catError } from "../utils/catLog";
import { useState, useRef, useEffect, useCallback } from "react";
import { useSession } from "../contexts/SessionContext";
import {
  getEffectiveDeepgramKey,
  getDeepgramKeyInfo,
} from "../utils/deepgramRuntimeKey";
import { notifyDeepgramKeyNeeded } from "../utils/deepgramSettingsPrompt";
import { testDeepgramKey } from "../utils/deepgramKeyTest";
import {
  buildProviderSocket,
  isGatewayStt,
  readLocalSttUrl,
  readSttProvider,
  readLocalShadowEnabled,
  readGatewayApiKey, // v4.235.5: Groq rate-limit fallback key check
  saveSttProvider,   // v4.235.5: Groq rate-limit provider switch
} from "../utils/sttProvider";
import {
  classifyDeepgramClose,
  buildFailureMessage,
  shouldRetryConnectClose,
  isProviderUnreachableClose,
  FAILURE,
} from "../utils/deepgramDiagnostics";
import {
  AUDIO_SOURCE_MODE_VIRTUAL_CABLE,
  readAudioSourceMode,
  resolveSttSource,
  buildVirtualCableFailureUiState,
  classifyTabCaptureError,
  isTabCaptureUserCancel,
} from "../utils/audioSourceManager";
import {
  acquireInputSource,
  mapLegacySourceToKind,
} from "../utils/inputSource";
import {
  loadLanguagePair,
  isEnEsProtectionMode,
  usesMultiSocket,
  laneSideForLang,
  LANG_PAIR_CHANGED_EVENT,
} from "../utils/languageConfig";
import {
  mergeCaptionsForUi,
  initEngineFromPersisted,
  shouldFlushImmediately,
  createCaptionEngineState,
  captionsSnapshotEqual,
  patchEngineCaption,
  CAPTION_PATCH_EVENT,
} from "../utils/captionEngine";
import { applyDeepgramTranscriptPayload, definiteLangOf } from "../utils/applyDeepgramTranscriptPayload";
import { createReplayCtxRefs } from "../utils/fixtureReplay";
import { createLedger, ledgerApply, bubblesFrom, ledgerLoss } from "../utils/sttLedger";
import { readLedgerShadowSwitch } from "../utils/sttLedgerShadow";
import { readTurnEndSwitch, isUtteranceEndMessage, isTurnBreak } from "../utils/turnEnd";
import {
  STT_LATENCY_CHANGED_EVENT,
  buildListenUrl,
  buildAudioOnlyStream,
  getInterimFlushMs,
  getInterimProcessThrottleMs,
  getMediaRecorderOptions,
  getMediaRecorderTimeslice,
  loadSttLatencyMode,
  readSttBias, // v4.157.0: opt-in provider biasing (both switches OFF by default)
} from "../utils/deepgramListenConfig";
import { writeMicTestMode } from "../utils/micMode";
import {
  isReusableStream,
  buildConnectSummary,
  recordLastConnect,
} from "../utils/connectEvidence";
import { traceCaptionArrayDiff } from "../utils/vanishTrace";
import { updateVadLoudFrames, shouldWakeFromVad, shouldSpeechAutoStart, inRefractory } from "../utils/idleEar";
import { isSoundboardAudioSuppressed } from "../utils/soundboardCallGuard";
import { createUnthrottledInterval } from "../utils/workerInterval";
import {
  RING_TRIGGER_FRAMES,
  RING_LEARN_EVENT,
  RING_SIG_CHANGED_EVENT,
  extractPeakHz,
  buildRingSignature,
  matchRingSignature,
  loadRingSignature,
  saveRingSignature,
} from "../utils/ringSignature";
import {
  matchCallStartPhrase,
  matchCallEndPhrase,
  matchFarewellPhrase,
  loadAutopilotPhrases,
} from "../utils/callAutopilot";
import { matchHoldPhrase } from "../utils/holdPhrases";
import { isEnglishDoctorSentence } from "../utils/holdState";
import {
  connectStallVerdict,
  shouldAutoZap,
  shouldRebuildRecorder,
  sttStallReason,
  CONNECT_STALL_MAX_RETRIES,
  CONNECT_RECORDER_MAX_RETRIES,
  watchdogRearmMs,
  afterSocketsClosed,
  STT_DEAF_HEAL_COOLDOWN_MS,
  STT_DEAF_HEAL_MAX,
} from "../utils/dgStatus";
import { startRun, endRun, noteRunHeal, noteRunLevel, noteRunSignal, describeRun } from "../utils/connectRuns";
import { createCallVadGate, feedCallVad } from "../utils/callVadGate";
import { catKey } from "../utils/catLog";
import { analyzeToneFrame, createToneTracker } from "../utils/toneWatch";
import {
  STT_EVENT_STATUS,
  addSttAudioChunk,
  beginSttSession,
  endSttSession,
  getActiveSttSessionId,
  readSttDiagnosticSettings,
  recordSttEvent,
  setSttAudioRecording,
  updateSttEvent,
} from "../utils/sttDiagnosticTrace";
import {
  shouldRearmEar,
  earSocketAction,
  isOrphanedResume,
  shouldRefillRearmBudget,
  isEarPairDead,
  EAR_ORPHAN_RESUME_MS,
} from "../utils/shiftEar";

const CAPTIONS_CLEARED_EVENT = "catint_captions_cleared";
const STT_TRACE_LIMIT = 300;

/** Opt-in per-chunk/per-message console spam. Buffer (`window.__catintSttTrace`) always runs. */
const STT_VERBOSE_KEY = "catint_stt_verbose";

// v4.199.0: per-packet counters — repainted at most every PROGRESS_PAINT_MS.
const PROGRESS_PAINT_MS = 250;
const HOT_PROGRESS_KEYS = new Set([
  "lastDeepgramMessageAt", "lastSocketEnMessageAt", "lastSocketEsMessageAt",
  "lastSocketEnConfidence", "lastSocketEsConfidence", "lastSocketEnHadText", "lastSocketEsHadText",
  "socketEnWords", "socketEsWords", "socketEnLastTextAt", "socketEsLastTextAt",
  "lastEmptyTranscriptAt", "emptyTranscriptStreak", "lastTranscriptStringAt", "lastTranscriptText",
  "lastTranscriptConfidence", "lastWordConfidenceCount", "lastCaptionCommitAt",
]);

export const isSttVerbose = () => {
  try {
    return localStorage.getItem(STT_VERBOSE_KEY) === "1";
  } catch {
    return false;
  }
};

const TAB_STREAM_READY_KEY = "catint_tab_stream_ok_v1";
const readTabStreamReady = () => {
  try {
    return sessionStorage.getItem(TAB_STREAM_READY_KEY) === "1";
  } catch {
    return false;
  }
};

const deepgramKeyRejectedMessage = () => {
  const { source, masked } = getDeepgramKeyInfo();
  if (source === "runtime") {
    return `Deepgram rejected your saved key (${masked}) — open Settings and check the key.`;
  }
  if (source === "env") {
    return `Deepgram rejected the .env key (${masked}) — fix .env and restart, or save key in Settings.`;
  }
  if (source === "legacy") {
    return `Deepgram rejected stored key (${masked}) — update in Settings.`;
  }
  return "Deepgram API key is missing or invalid — open Settings (gear) and paste your key.";
};

const MIC_DEVICE_KEY = "CATINTASSIST_MIC_ID";
// Work calls are browser audio. A failed Tab capture must fail closed.
const NEVER_AUTO_FALLBACK_TO_PHYSICAL_MIC = true;

const acquireAudioStreamForSource = async (source) => {
  const { stream } = await acquireInputSource(mapLegacySourceToKind(source));
  if (!stream) {
    throw new Error(`InputSource ${source} did not yield a MediaStream`);
  }
  return stream;
};

export const useDeepgram = () => {
  const {
    updateActivity,
    updateEnglishActivity,
    isCallDetectionEnabled,
    requestHoldIntent,
    clearHoldIntent,
    captions,
    updateCaptions,
    clearCaptions,
    isCaptionsLoaded,
    isActive,
    isZombieCall,
    isHold,
    hipaaGraceActiveRef,
    notifySpeechDuringCall,
    trySpeechAutoStart,
    tryAutopilotStart,
    requestAutopilotEnd,
    armAutopilotFarewell,
    callAutopilotRef,
    speechAutoConnect,
    // v4.172.0 SHIFT EAR: one warm pair for the whole shift.
    shiftEarEnabled,
  } = useSession();

  const [connectionState, setConnectionState] = useState("disconnected");
  const [connectionMessage, setConnectionMessage] = useState("Disconnected");
  const [apiKeyRejected, setApiKeyRejected] = useState(false);
  const [connectProgress, setConnectProgress] = useState({
    phase: "idle",
    keyResolved: false,
    keySource: "none",
    keyMasked: "",
    audioStreamReady: false,
    socketsOpen: false,
    socketEn: "pending",
    socketEs: "pending",
    socketEnClose: "",
    socketEsClose: "",
    audioChunksSent: false,
    lastAudioChunkAt: 0,
    lastAudioChunkSize: 0,
    lastDeepgramMessageAt: 0,
    lastEmptyTranscriptAt: 0,
    emptyTranscriptStreak: 0,
    lastTranscriptStringAt: 0,
    lastCaptionCommitAt: 0,
    captureBlockedAt: 0,
    lastTranscriptText: "",
    lastTranscriptConfidence: null,
    lastWordConfidenceCount: 0,
    lastSocketEnMessageAt: 0,
    lastSocketEsMessageAt: 0,
    lastSocketEnConfidence: null,
    lastSocketEsConfidence: null,
    lastSocketEnHadText: false,
    lastSocketEsHadText: false,
    // v4.169.0: cumulative per-socket counters (see socketHealth.js). These
    // answer "is this socket actually working?" across the call, which the
    // last-message confidence cannot: one Zap resets it to null.
    socketEnWords: 0,
    socketEsWords: 0,
    socketEnLastTextAt: 0,
    socketEsLastTextAt: 0,
    transcriptReceived: false,
    lastCloseCode: null,
    lastCloseReason: null,
    failureCategory: null,
    lastUpdatedAt: 0,
    lastError: null,
  });
  const [sttLanguage, setSttLanguage] = useState("auto");
  const [lastDataTime, setLastDataTime] = useState(0);
  // v4.179.0: why transcription stopped (null = fine). Drives the red banner.
  const [sttStall, setSttStall] = useState(null);
  const sttStallRef = useRef(null);
  // v4.244.0: gateway provider unreachable (upstream DNS/outage) — drives the
  // honest banner with Retry + Switch provider (no silent auto-fallback).
  const [providerDown, setProviderDown] = useState(null);
  const providerDownRef = useRef(null);
  const lastTextAtRef = useRef(0); // ref twin of lastDataTime for the 5s watchdog
  const lastDataPaintAtRef = useRef(0); // v4.199.0: last setLastDataTime repaint
  // Work calls must always start on Tab STT. A past mic test may never hijack
  // the next call after refresh.
  const [micTestMode, setMicTestModeState] = useState(false);
  const [tabStreamReady, setTabStreamReady] = useState(readTabStreamReady);
  const [cableStreamReady, setCableStreamReady] = useState(false);
  const [attachedAudioSourceMode, setAttachedAudioSourceMode] = useState("tab"); // 'tab' | 'mic' | 'virtualCable'
  // v4.153.0: the ONE truth about "Deepgram is really running". True only when
  // the sockets are open AND a MediaRecorder is actually feeding them. The old
  // gate (connectionState === 'connected') lied: idle-ear sets 'connected' with
  // no recorder, so CONNECT went to start-the-call and never started audio.
  const [sttLive, setSttLiveState] = useState(false);
  // v4.235.0: shadow rows merge into the main captions at flush (no separate state).
  const sttLiveRef = useRef(false);
  const setSttLive = useCallback((v) => {
    sttLiveRef.current = v;
    setSttLiveState(v);
  }, []);
  const [virtualCableFailure, setVirtualCableFailure] = useState(null); // { message, suggestedActionLabel }

  // v4.244.0: gateway/provider outage state (one place for banner + close logic).
  const markProviderDown = useCallback((provider, message) => {
    const clean = String(message || "Provider unreachable upstream").slice(0, 240);
    const next = { provider: provider || readSttProvider(), message: clean, at: Date.now() };
    providerDownRef.current = next;
    setProviderDown(next);
    return next;
  }, []);
  const clearProviderDown = useCallback(() => {
    if (!providerDownRef.current) return;
    providerDownRef.current = null;
    setProviderDown(null);
  }, []);
  // Switching STT source in Settings clears the outage banner immediately.
  useEffect(() => {
    const onProviderChanged = () => clearProviderDown();
    window.addEventListener("catint_stt_provider_changed", onProviderChanged);
    return () => window.removeEventListener("catint_stt_provider_changed", onProviderChanged);
  }, [clearProviderDown]);

  const langModeRef = useRef("auto");
  const languagePairRef = useRef(loadLanguagePair());
  // v4.246.0: last language the provider actually reported per socket. A
  // partial with no language_code inherits it instead of pair.left (English),
  // so short Spanish drafts are not labelled EN and translated the wrong way.
  const stickyLaneLangRef = useRef({});
  const reconnectStreamRef = useRef(null);
  const providerFallbackRef = useRef(null); // v4.235.5: one automatic provider fallback per call/connect
  const micTestModeRef = useRef(false);
  const streamSourceRef = useRef(null); // 'mic' | 'tab'
  const socketRefEn = useRef(null);
  const socketRefEs = useRef(null);
  const mediaRecorderRef = useRef(null);
  const streamRef = useRef(null);
  const isActiveRef = useRef(false);
  const captionEngineRef = useRef(createCaptionEngineState());
  const shadowLedgerRef = useRef(createLedger());
  // v4.234.0: Local Shadow (compare) — second socket (provider=local) feeding
  // its own caption engine in a ref only. NEVER flushed to display; exists to
  // measure local-vs-primary latency/overlap on real calls before any UI.
  const socketRefShadow = useRef(null);
  const shadowEngineRef = useRef(createCaptionEngineState());
  const shadowCtxRefsRef = useRef(null);
  const shadowStatsRef = useRef(null); // {connectAt, openedAt, firstTextAt, primaryFirstTextAt, finals, interims, words, errors, samples[], skipped, logged}
  const shadowDeadlineRef = useRef(0);
  const shadowGateTimerRef = useRef(null);
  // v4.235.0: merged-stream ordering — first-seen seq per row (provider:id).
  const mergedSeqRef = useRef({ seq: 0, seen: new Map() });
  const primaryProviderRef = useRef('deepgram'); // v4.235.0: row provider tag source
  const interimFlushTimerRef = useRef(null);
  const lastInterimAtRef = useRef(0);
  const lastAudioProgressAtRef = useRef(0);
  // v4.148.0: fast stall recovery — Deepgram accepted the socket but never
  // sent a single message (not even startup Metadata). The old 12s watchdog
  // stood down once audio was sent, leaving a dead pipe 'connected' until the
  // 60s red chip + manual Zap (first minute of intake lost).
  const dgMessageSeenRef = useRef(false);
  const connectStallRetriesRef = useRef(0);
  // v4.170.0: mirror-failure budget — the recorder never emitted a chunk, so
  // the fix is a new MediaRecorder, not a new socket. Both stall budgets are
  // refilled only on an EXPLICIT press (startRecording / startRecordingFresh),
  // never in reconnectStream: the watchdog's auto-recovery also calls that,
  // and a reset there lets it re-spawn itself every 12s for the whole call.
  // What was missing: the REUSE path (CONNECT on a live stream) never got a
  // fresh budget either, so a stall burned early left the app refusing to
  // self-heal again — "ZAP it five times every call".
  const connectRecorderRetriesRef = useRef(0);
  // Bridges startRecorderOnSockets (defined below startDeepgram) into the
  // connect watchdog, which must be able to rebuild a silent recorder.
  const startRecorderOnSocketsRef = useRef(null);
  const startDeepgramRef = useRef(null); // v4.203.0
  const lastRecorderRebuildAtRef = useRef(0);
  const recorderRebuildsRef = useRef(0);
  // v4.172.0 SHIFT EAR: the warm pair is now expected to outlive a call, so it
  // needs its own bookkeeping.
  //   openedAt   → when the CURRENT pair was opened (rotation clock)
  //   lastBusyAt → when a call ended or speech was last heard (release clock)
  //   rearms     → silent re-arms spent during this idle stretch
  const earSocketsOpenedAtRef = useRef(0);
  const earLastBusyAtRef = useRef(0);
  const earRearmsRef = useRef(0);
  const earLastRearmAtRef = useRef(0);
  // The wake resumed the recorder. If no call ever activates, audio must go back
  // to KeepAlive-only — never an uncounted stream to Deepgram.
  const earWakeAtRef = useRef(0);
  const earWakeTimerRef = useRef(null);
  // Guards the re-arm path against re-entering itself through onclose.
  const earRearmingRef = useRef(false);
  const earReturnHandlerRef = useRef(null); // v4.235.3: warm-on-return handler (window focus / visibility)
  // enterIdleEar is defined below the wake path; bridged for the orphan timer.
  const enterIdleEarRef = useRef(null);
  // A live call on EITHER truth — the hook's own stream flag or the session's.
  // Ear housekeeping (rotate / release / re-arm) must never touch a pair that
  // is carrying a call, and the two flags flip at slightly different moments.
  const isCallLive = () => !!(isActiveRef.current || isActiveLiveRef.current);
  // v4.149.0: outgoing-audio speech evidence — last time the stream was
  // actually LOUD locally (RMS). Separates a dead Deepgram pipe (Zap fixes)
  // from a silent mic/tab/headset route (Zap useless). Local-only analyser.
  const lastLoudAudioAtRef = useRef(0);
  const lastLoudSyncAtRef = useRef(0); // v4.195.1: UI copy, max ~1 render/0.7s
  // v4.195.0: open connect run (call start -> first word), utils/connectRuns.js
  const connectRunRef = useRef(null);
  const callVadCtxRef = useRef(null);
  const callVadIntervalRef = useRef(null);
  const stopCallVadRef = useRef(null);
  const lastDiagnosticAudioChunkAtRef = useRef(0);
  const sttLatencyModeRef = useRef(loadSttLatencyMode());
  const captionsHydratedRef = useRef(false);

  // After refresh there is no live MediaStream — clear stale tab-ready flag.
  useEffect(() => {
    if (!streamRef.current?.active) {
      setTabStreamReady(false);
      setCableStreamReady(false);
      setAttachedAudioSourceMode("tab");
      setVirtualCableFailure(null);
      try {
        sessionStorage.removeItem(TAB_STREAM_READY_KEY);
      } catch (_) {}
    }
  }, []);

  const shouldCaptureCaptionsRef = useRef(false);
  const didLogCaptureGateWhileNotActiveRef = useRef(false);
  const lastTranscriptTimeRef = useRef(Date.now());
  const utteranceEndedRef = useRef({}); // v4.197.0: per socket lang → saw UtteranceEnd
  const utteranceEndArmedRef = useRef({}); // v4.197.0: per socket lang → opened with utterance_end_ms
  const lastEnglishActivityPulseRef = useRef(0);
  const turnWordsBaseRef = useRef(0); // words already sealed in the current silence-to-silence turn
  const currentTurnIdRef = useRef(null);
  const bubbleIdCounterRef = useRef(0);
  const lastBubbleStartedRef = useRef(0);
  const overrideTimeoutRef = useRef(null);
  const reconnectAttemptsRef = useRef(0);
  const connectAttemptIdRef = useRef(0);
  const watchdogTimeoutRef = useRef(null);
  const keepaliveIntervalRef = useRef(null);
  // ── IDLE EAR (v4.92.0): always-on speech detection between calls ──
  const idleEarActiveRef = useRef(false);
  const lastStopAtRef = useRef(0); // v4.235.3: 10s refractory after STOP (call-end chimes can't restart)
  const idleKeepAliveRef = useRef(null);
  const vadIntervalRef = useRef(null);
  const vadCtxRef = useRef(null);
  const vadLoudFramesRef = useRef(0);
  // v4.136.0: closeConnections must tear the ear down too — stopIdleEar is
  // defined further down, so a ref bridges the order (same pattern as the
  // other *Ref bridges in this hook).
  const stopIdleEarRef = useRef(null);
  const startRecordingRef = useRef(null);
  const speechAutoConnectRef = useRef(speechAutoConnect);
  useEffect(() => { speechAutoConnectRef.current = speechAutoConnect; }, [speechAutoConnect]);
  // Ref mirror: the idle KeepAlive tick runs inside a worker-backed interval
  // that must not be rebuilt every time a Settings toggle flips.
  const shiftEarEnabledRef = useRef(shiftEarEnabled);
  useEffect(() => { shiftEarEnabledRef.current = shiftEarEnabled; }, [shiftEarEnabled]);
  const connectFailTimerRef = useRef(null);
  const connectFlagsRef = useRef({
    phase: "idle",
    keyResolved: false,
    keySource: "none",
    keyMasked: "",
    audioStreamReady: false,
    socketsOpen: false,
    socketEn: "pending",
    socketEs: "pending",
    socketEnClose: "",
    socketEsClose: "",
    audioChunksSent: false,
    lastAudioChunkAt: 0,
    lastAudioChunkSize: 0,
    lastDeepgramMessageAt: 0,
    lastEmptyTranscriptAt: 0,
    emptyTranscriptStreak: 0,
    lastTranscriptStringAt: 0,
    lastCaptionCommitAt: 0,
    captureBlockedAt: 0,
    lastTranscriptText: "",
    lastTranscriptConfidence: null,
    lastWordConfidenceCount: 0,
    lastSocketEnMessageAt: 0,
    lastSocketEsMessageAt: 0,
    lastSocketEnConfidence: null,
    lastSocketEsConfidence: null,
    lastSocketEnHadText: false,
    lastSocketEsHadText: false,
    // v4.169.0: cumulative per-socket counters (see socketHealth.js). These
    // answer "is this socket actually working?" across the call, which the
    // last-message confidence cannot: one Zap resets it to null.
    socketEnWords: 0,
    socketEsWords: 0,
    socketEnLastTextAt: 0,
    socketEsLastTextAt: 0,
    transcriptReceived: false,
    lastCloseCode: null,
    lastCloseReason: null,
    failureCategory: null,
    lastUpdatedAt: 0,
    lastError: null,
  });

  // v4.199.0 lag fix: every Deepgram packet called this 2-3x, and each call
  // re-rendered the whole app (~30 renders/s mid-sentence). The ref (what the
  // logic reads) still updates at once; the React state only repaints every
  // 250 ms for per-packet counters. Anything else (phase, socket state,
  // errors, first word) repaints immediately, as before.
  const progressPaintTimerRef = useRef(null);
  const syncConnectProgress = (patch) => {
    connectFlagsRef.current = { ...connectFlagsRef.current, ...patch, lastUpdatedAt: Date.now() };
    const hotOnly = Object.keys(patch || {}).every((k) => HOT_PROGRESS_KEYS.has(k));
    if (!hotOnly) {
      if (progressPaintTimerRef.current) clearTimeout(progressPaintTimerRef.current);
      progressPaintTimerRef.current = null;
      setConnectProgress(connectFlagsRef.current);
      return;
    }
    if (progressPaintTimerRef.current) return;
    progressPaintTimerRef.current = setTimeout(() => {
      progressPaintTimerRef.current = null;
      setConnectProgress(connectFlagsRef.current);
    }, PROGRESS_PAINT_MS);
  };

  // Critical-only console logs for outage hotfixing.
  // Ponytail: time gate prevents reconnect loops from flooding logs.
  const lastCritLogAtRef = useRef(0);
  const critLog = useCallback((level, message, extra = {}) => {
    try {
      const now = Date.now();
      // Connection failures must always leave one DevTools breadcrumb. Only
      // rate-limit info/warn chatter; no transcript or audio data is logged.
      if (level !== "error" && now - lastCritLogAtRef.current < 5000) return;
      lastCritLogAtRef.current = now;
      const phase = connectFlagsRef.current?.phase;
      const attemptId = connectAttemptIdRef.current;
      const logFn = level === "error" ? catError : level === "warn" ? catWarn : catLog;
      logFn(`[CAT STT CRIT] ${message}`, {
        phase,
        attemptId,
        isActive: isActiveRef.current,
        ...extra,
      });
    } catch (_) {}
  }, []);

  const sttTrace = useCallback((stage, data = {}) => {
    if (typeof window === "undefined") return;
    const entry = {
      at: new Date().toISOString(),
      ms: Math.round(performance.now()),
      stage,
      ...data,
    };
    const trace = (window.__catintSttTrace ??= []);
    trace.push(entry);
    if (trace.length > STT_TRACE_LIMIT) trace.splice(0, trace.length - STT_TRACE_LIMIT);
    // v4.91.0: console.info per audio chunk + per Results msg was a CPU sink
    // with DevTools open. Buffer always; print only when verbose opted in.
    if (isSttVerbose()) console.info(`[CAT STT] ${stage}`, entry);
  }, []);

  const patchKeyProgress = useCallback(() => {
    const keyInfo = getDeepgramKeyInfo();
    syncConnectProgress({
      keyResolved: !!keyInfo.key,
      keySource: keyInfo.source,
      keyMasked: keyInfo.masked,
    });
  }, []);

  const resetCaptionEngine = useCallback(() => {
    captionEngineRef.current = createCaptionEngineState();
    shadowLedgerRef.current = createLedger();
    shadowEngineRef.current = createCaptionEngineState(); // v4.234.0
    shadowCtxRefsRef.current = null;
    mergedSeqRef.current = { seq: 0, seen: new Map() }; // v4.235.0
    turnWordsBaseRef.current = 0;
    currentTurnIdRef.current = null;
    lastBubbleStartedRef.current = 0;
    if (interimFlushTimerRef.current) {
      clearTimeout(interimFlushTimerRef.current);
      interimFlushTimerRef.current = null;
    }
    captionsHydratedRef.current = false;
  }, []);

  // v4.235.0: shadow flush merged into flushCaptionsToSession below (single stream).

  const flushCaptionsToSession = useCallback(() => {
    // v4.235.0: ONE merged stream — primary + Local Shadow rows interleaved
    // by first-seen order (local drafts during speech, API/python finals at
    // pause land as consecutive bubbles). Both persist. Shadow rows are
    // id-namespaced (local:…) + provider-tagged so pins/corrections routing
    // never collides with primary rows.
    const primaryRows = mergeCaptionsForUi(captionEngineRef.current).map((r) => ({ ...r, provider: r.provider || primaryProviderRef.current || 'deepgram' }));
    const shadowRows = mergeCaptionsForUi(shadowEngineRef.current).map((r) => ({ ...r, id: `local:${r.id}`, provider: 'local' }));
    const seen = mergedSeqRef.current;
    const withSeq = [...primaryRows, ...shadowRows].map((r) => {
      const key = `${r.provider}:${r.id}`;
      if (!seen.seen.has(key)) seen.seen.set(key, seen.seq++);
      return { r, seq: seen.seen.get(key) };
    });
    withSeq.sort((x, y) => x.seq - y.seq);
    const next = withSeq.map((x) => x.r);

    updateCaptions((prev) => {
      if (captionsSnapshotEqual(prev, next)) return prev;
      traceCaptionArrayDiff(prev, next, 'useDeepgram.flushCaptions');
      return next;
    });
  }, [updateCaptions]);

  const scheduleInterimFlush = useCallback(() => {
    if (interimFlushTimerRef.current) return;
    const flushMs = getInterimFlushMs(sttLatencyModeRef.current);
    interimFlushTimerRef.current = setTimeout(() => {
      interimFlushTimerRef.current = null;
      flushCaptionsToSession();
    }, flushMs);
  }, [flushCaptionsToSession]);

  // Hydrate engine once after IDB load — never re-sync on every flush (caused desync loops).
  useEffect(() => {
    if (!isCaptionsLoaded || captionsHydratedRef.current) return;
    if (captions.length === 0) return;
    captionsHydratedRef.current = true;
    captionEngineRef.current = initEngineFromPersisted(captions);
  }, [isCaptionsLoaded, captions]);

  // v4.196.0: a ✎ fix patches the engine too — every flush rebuilds the board
  // from captionEngineRef, so a fix that lived only in React state was undone.
  useEffect(() => {
    const onPatch = (e) => {
      const { id, patch } = e?.detail || {};
      // v4.235.0: local rows (ids namespaced at flush) patch the shadow engine.
      if (typeof id === 'string' && id.startsWith('local:')) {
        shadowEngineRef.current = patchEngineCaption(shadowEngineRef.current, id.slice('local:'.length), patch);
        flushCaptionsToSession();
      } else {
        captionEngineRef.current = patchEngineCaption(captionEngineRef.current, id, patch);
      }
    };
    window.addEventListener(CAPTION_PATCH_EVENT, onPatch);
    return () => window.removeEventListener(CAPTION_PATCH_EVENT, onPatch);
  }, []);

  useEffect(() => {
    const onCleared = () => resetCaptionEngine();
    window.addEventListener(CAPTIONS_CLEARED_EVENT, onCleared);
    return () => window.removeEventListener(CAPTIONS_CLEARED_EVENT, onCleared);
  }, [resetCaptionEngine]);

  // v4.201.0: expose __CAT_LEDGER_SHADOW in console for on-call inspection.
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.__CAT_LEDGER_SHADOW = () => {
      const ledger = shadowLedgerRef.current;
      const v1Rows = captionEngineRef.current?.finals || [];
      const v1Loss = ledgerLoss(ledger, v1Rows);
      const v2Rows = bubblesFrom(ledger, { pair: languagePairRef.current });
      const v2Loss = ledgerLoss(ledger, v2Rows);
      return {
        enabled: readLedgerShadowSwitch(),
        segmentsCount: ledger?.segments?.length || 0,
        v1RowsCount: v1Rows.length,
        v2RowsCount: v2Rows.length,
        v1LossCount: v1Loss.length,
        v1LostWords: v1Loss,
        v2LossCount: v2Loss.length,
        v2LostWords: v2Loss,
        ledger,
        v2Rows,
      };
    };
    return () => {
      try {
        delete window.__CAT_LEDGER_SHADOW;
      } catch (_) {}
    };
  }, []);

  // v4.234.0: __CAT_LOCAL_SHADOW() — local-vs-primary compare on demand.
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.__CAT_LOCAL_SHADOW = () => {
      const st = shadowStatsRef.current;
      const shadowRows = shadowEngineRef.current?.finals || [];
      const primaryRows = captionEngineRef.current?.finals || [];
      const toks = (rows) => new Set(rows.flatMap((r) => String(r.text || r.enFinalized || r.sourceText || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1)));
      const a = toks(shadowRows);
      const b = toks(primaryRows);
      let inter = 0;
      a.forEach((w) => { if (b.has(w)) inter++; });
      const union = new Set([...a, ...b]).size;
      const out = {
        enabled: readLocalShadowEnabled(),
        stats: st,
        firstTextDeltaMs: st?.firstTextAt && st?.primaryFirstTextAt ? st.primaryFirstTextAt - st.firstTextAt : null, // + = local heard first
        shadowRows: shadowRows.length,
        primaryRows: primaryRows.length,
        wordOverlapPct: union ? Math.round((100 * inter) / union) : null,
        shadowSamples: st?.samples || [],
      };
      console.log('[LocalShadow]', out);
      return out;
    };
    return () => {
      try {
        delete window.__CAT_LOCAL_SHADOW;
      } catch (_) {}
    };
  }, []);

  const resetConnectProgress = useCallback(() => {
    didLogCaptureGateWhileNotActiveRef.current = false;
    const keyInfo = getDeepgramKeyInfo();
    syncConnectProgress({
      phase: "connecting",
      keyResolved: !!keyInfo.key,
      keySource: keyInfo.source,
      keyMasked: keyInfo.masked,
      audioStreamReady: false,
      socketsOpen: false,
      socketEn: "connecting",
      socketEs: "pending",
      socketEnClose: "",
      socketEsClose: "",
      audioChunksSent: false,
      lastAudioChunkAt: 0,
      lastAudioChunkSize: 0,
      lastDeepgramMessageAt: 0,
      lastEmptyTranscriptAt: 0,
      emptyTranscriptStreak: 0,
      lastTranscriptStringAt: 0,
      lastCaptionCommitAt: 0,
      captureBlockedAt: 0,
      lastTranscriptText: "",
      lastTranscriptConfidence: null,
      lastWordConfidenceCount: 0,
      lastSocketEnMessageAt: 0,
      lastSocketEsMessageAt: 0,
      lastSocketEnConfidence: null,
      lastSocketEsConfidence: null,
      lastSocketEnHadText: false,
      lastSocketEsHadText: false,
      // v4.169.0: a reconnect clears the cumulative counters too, because
      // "is this socket working" is a question about the CURRENT stream. Word
      // counts from a dead socket would otherwise keep the health line green.
      socketEnWords: 0,
      socketEsWords: 0,
      socketEnLastTextAt: 0,
      socketEsLastTextAt: 0,
      transcriptReceived: false,
      lastCloseCode: null,
      lastCloseReason: null,
      failureCategory: null,
      lastError: null,
    });
  }, []);

  const hasSelectedMicDevice = () => {
    try {
      return !!localStorage.getItem(MIC_DEVICE_KEY);
    } catch {
      return false;
    }
  };
  /**
   * v4.170.0: Deepgram counts a stream as ALIVE for ~10s after the browser
   * drops the socket. Every CONNECT press opens 2 streams (EN+ES), so a few
   * presses on a flaky network stack up to the account's concurrent-stream cap
   * — Deepgram then answers the NEW sockets with silence or a 1008 close.
   * That is the "press CONNECT → stuck/quiet → ZAP again" loop: it only
   * cleared once the orphan streams expired on their own.
   * Say goodbye properly. One JSON frame, then close.
   */
  const CLOSE_STREAM_FRAME = JSON.stringify({ type: "CloseStream" });
  const closeSocket = useCallback((ws) => {
    if (!ws) return;
    try {
      if (ws.readyState === 1) ws.send(CLOSE_STREAM_FRAME);
    } catch (_) {}
    try {
      ws.close(1000, "client shutdown");
    } catch (_) {}
  }, []);

  const clearKeepalive = useCallback(() => {
    if (keepaliveIntervalRef.current) {
      clearInterval(keepaliveIntervalRef.current);
      keepaliveIntervalRef.current = null;
    }
  }, []);


  const startKeepalive = useCallback(() => {
    clearKeepalive();
    keepaliveIntervalRef.current = setInterval(() => {
      if (connectFlagsRef.current.audioChunksSent) {
        clearKeepalive();
        return;
      }
      const payload = JSON.stringify({ type: "KeepAlive" });
      try {
        if (socketRefEn.current?.readyState === 1) socketRefEn.current.send(payload);
        if (socketRefEs.current?.readyState === 1) socketRefEs.current.send(payload);
      } catch (_) {}
    }, 4000);
  }, [clearKeepalive]);

  const clearWatchdog = useCallback(() => {
    if (watchdogTimeoutRef.current) clearTimeout(watchdogTimeoutRef.current);
    watchdogTimeoutRef.current = null;
  }, []);

  /** User cancelled tab picker — calm reset, not a Deepgram error. */
  const abortConnectAttempt = useCallback((message) => {
    isActiveRef.current = false;
    setSttLive(false);
    reconnectAttemptsRef.current = 0;
    clearWatchdog();
    clearKeepalive();
    if (connectFailTimerRef.current) {
      clearTimeout(connectFailTimerRef.current);
      connectFailTimerRef.current = null;
    }
    setConnectionState("disconnected");
    setConnectionMessage(message || "Tab share cancelled — press Connect when ready.");
    const keyInfo = getDeepgramKeyInfo();
    syncConnectProgress({
      phase: "idle",
      lastError: null,
      keyResolved: !!keyInfo.key,
      keySource: keyInfo.source,
      keyMasked: keyInfo.masked,
      audioStreamReady: false,
      socketsOpen: false,
      socketEn: "pending",
      socketEs: "pending",
    });
  }, [clearWatchdog, clearKeepalive, setSttLive]);

  // Only store transcript bubbles during an active or zombie-resumed call.
  // Armed sync before React paints (Connect auto-starts call) — beginStream can
  // receive Deepgram text before isActive state commits (v4.84.28).
  // v4.87.2: live refs for socket handlers. ws.onmessage closures are frozen at
  // connect time; reading state directly made speech auto-start re-fire
  // startSession on EVERY transcript (call timer reset to 0, spam events).
  const isActiveLiveRef = useRef(isActive);
  const isZombieCallLiveRef = useRef(isZombieCall);
  const isHoldLiveRef = useRef(isHold);
  useEffect(() => {
    isActiveLiveRef.current = isActive;
    isZombieCallLiveRef.current = isZombieCall;
    isHoldLiveRef.current = isHold;
    shouldCaptureCaptionsRef.current = !!(isActive || isZombieCall);
  }, [isActive, isZombieCall, isHold]);

  const armCaptionCapture = useCallback((on = true) => {
    shouldCaptureCaptionsRef.current = !!on;
  }, []);

  useEffect(() => {
    const onKeyChange = () => {
      const keyInfo = getDeepgramKeyInfo();
      syncConnectProgress({
        keyResolved: !!keyInfo.key,
        keySource: keyInfo.source,
        keyMasked: keyInfo.masked,
      });
      if (keyInfo.key) setApiKeyRejected(false);
    };
    window.addEventListener("cat_deepgram_runtime_key_changed", onKeyChange);
    patchKeyProgress();
    return () => window.removeEventListener("cat_deepgram_runtime_key_changed", onKeyChange);
  }, [patchKeyProgress]);

  // ── TONE WATCH (v4.98.0) — EXPERIMENTAL, LOG-ONLY ──────────────────────
  // While autopilot is armed, sample the preserved platform stream's FFT and
  // record narrow-band bursts (ring / end-bell candidates). Nothing acts on
  // this yet — Settings shows what it hears so thresholds can be tuned
  // against the real sounds first. Declared before closeConnections (deps).

  const toneMonitorRef = useRef(null);

  const stopToneMonitor = useCallback(() => {
    const m = toneMonitorRef.current;
    if (!m) return;
    toneMonitorRef.current = null;
    clearInterval(m.interval);
    try { m.ctx.close(); } catch (_) {}
    try { delete window.__catintTone; } catch (_) {}
  }, []);

  const ensureToneMonitor = useCallback((stream) => {
    if (!callAutopilotRef?.current) return;
    if (!stream?.active || stream.getAudioTracks().length === 0) return;
    if (toneMonitorRef.current) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      if (ctx.state === "suspended" && ctx.resume) ctx.resume();
      const srcNode = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      srcNode.connect(analyser);
      const freqBuf = new Uint8Array(analyser.frequencyBinCount);
      const tracker = createToneTracker();
      window.__catintTone = tracker; // inspect: __catintTone.summary()
      const interval = setInterval(() => {
        try {
          analyser.getByteFrequencyData(freqBuf);
          tracker.push(analyzeToneFrame(freqBuf, ctx.sampleRate), Date.now());
        } catch (_) {}
      }, 200);
      toneMonitorRef.current = { ctx, interval };
      critLog("info", "tone watch: listening (log-only)", {});
    } catch (e) {
      critLog("warn", "tone watch unavailable", { err: String(e) });
    }
  }, [callAutopilotRef, critLog]);

  // ── v4.149.0: call-time outgoing-audio RMS ──────────────────────────────
  // "Is anyone audibly speaking into the pipe right now?" Worker-timed (a
  // hidden tab can't starve it) and local-only: no audio leaves the machine.
  const stopCallVad = useCallback(() => {
    if (callVadIntervalRef.current) {
      callVadIntervalRef.current();
      callVadIntervalRef.current = null;
    }
    if (callVadCtxRef.current) {
      try { callVadCtxRef.current.close(); } catch (_) {}
      callVadCtxRef.current = null;
    }
  }, []);
  stopCallVadRef.current = stopCallVad;

  const startCallVad = useCallback((stream) => {
    stopCallVad();
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      if (ctx.state === "suspended" && ctx.resume) ctx.resume();
      callVadCtxRef.current = ctx;
      const srcNode = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      srcNode.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const gate = createCallVadGate(); // v4.205.0: learns this line's floor
      const tick = () => {
        try {
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const v = (buf[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / buf.length);
          const speaking = feedCallVad(gate, rms);
          noteRunLevel(connectRunRef.current, gate); // measure for __CAT_CONNECTS
          if (speaking) {
            noteRunSignal(connectRunRef.current, "speech"); // v4.207.0
            const now = Date.now();
            lastLoudAudioAtRef.current = now;
            // v4.195.1: soundwave + "In" dot follow real loudness, not packets
            // (MediaRecorder sends chunks of pure silence too).
            if (now - lastLoudSyncAtRef.current > 700) {
              lastLoudSyncAtRef.current = now;
              connectFlagsRef.current = { ...connectFlagsRef.current, lastLoudAudioAt: now };
              setConnectProgress(connectFlagsRef.current);
            }
          }
        } catch (_) {}
      };
      callVadIntervalRef.current = createUnthrottledInterval(tick, 250);
    } catch (e) {
      catWarn(`[callVAD] unavailable: ${String(e)}`);
    }
  }, [stopCallVad]);

  const closeConnections = useCallback(() => {
    // v4.136.0: closing sockets must also close the idle ear. A Zap used to
    // leave VAD + idle KeepAlive running into whatever sockets open next —
    // the ear could then wake and build a SECOND recorder mid-reconnect.
    try {
      stopIdleEarRef.current?.();
    } catch (_) {}
    try {
      stopCallVadRef.current?.();
    } catch (_) {}
    stopToneMonitor();
    clearKeepalive();
    if (connectFailTimerRef.current) {
      clearTimeout(connectFailTimerRef.current);
      connectFailTimerRef.current = null;
    }
    try {
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
    } catch (e) {
      catWarn("[STT:recorder] Failed to stop recorder:", e);
    }
    mediaRecorderRef.current = null;
    setSttAudioRecording(false);
    setSttLive(false); // v4.153.0: sockets are gone — nothing is live.

    closeSocket(socketRefEn.current);
    socketRefEn.current = null;
    closeSocket(socketRefEs.current);
    socketRefEs.current = null;
    // v4.234.0: shadow socket dies with the primary; log compare summary once.
    if (shadowGateTimerRef.current) { clearTimeout(shadowGateTimerRef.current); shadowGateTimerRef.current = null; }
    if (socketRefShadow.current) { closeSocket(socketRefShadow.current); socketRefShadow.current = null; }
    if (shadowStatsRef.current && !shadowStatsRef.current.logged) {
      shadowStatsRef.current.logged = true;
      catLog('[LocalShadow] summary', { ...shadowStatsRef.current });
    }
    setConnectionState("disconnected");
    setConnectionMessage("Disconnected");
    setApiKeyRejected(false);
    clearProviderDown();
    const keyInfo = getDeepgramKeyInfo();
    syncConnectProgress({
      phase: "idle",
      keyResolved: !!keyInfo.key,
      keySource: keyInfo.source,
      keyMasked: keyInfo.masked,
      audioStreamReady: false,
      socketsOpen: false,
      socketEn: "pending",
      socketEs: "pending",
      socketEnClose: "",
      socketEsClose: "",
      audioChunksSent: false,
      lastAudioChunkAt: 0,
      transcriptReceived: false,
      lastCloseCode: null,
      lastCloseReason: null,
      failureCategory: null,
      lastError: null,
    });
  }, [clearKeepalive, stopToneMonitor, setSttLive, closeSocket, clearProviderDown]);

  const isLikelyApiKeyRejected = useCallback((text) => {
    const s = (text || "").toString().toLowerCase();
    // Deepgram typically returns auth-ish errors mentioning token/key.
    return (
      s.includes("unauthorized") ||
      s.includes("forbidden") ||
      (s.includes("missing") && s.includes("token")) ||
      (s.includes("invalid") && s.includes("token")) ||
      (s.includes("api key") &&
        (s.includes("reject") ||
          s.includes("invalid") ||
          s.includes("missing")))
    );
  }, []);

  const failConnection = useCallback(
    (message, extra = {}) => {
      catError("[Deepgram:connect] CONNECTION FAILED", { message, ...extra });
      critLog("warn", "failConnection", {
        message,
        failureCategory: extra?.failureCategory,
        lastCloseCode: extra?.lastCloseCode,
        lastCloseReason: extra?.lastCloseReason,
        socketEnClose: extra?.socketEnClose,
        socketEsClose: extra?.socketEsClose,
      });
      isActiveRef.current = false;
      reconnectAttemptsRef.current = 0;
      clearWatchdog();
      clearKeepalive();
      if (connectFailTimerRef.current) {
        clearTimeout(connectFailTimerRef.current);
        connectFailTimerRef.current = null;
      }
      closeSocket(socketRefEn.current);
      socketRefEn.current = null;
      closeSocket(socketRefEs.current);
      socketRefEs.current = null;
      setSttLive(false); // v4.153.0: rebuilding — not live until audio flows.

      setConnectionState("error");
      setConnectionMessage(message);
      const keyInfo = getDeepgramKeyInfo();
      const cat = extra.failureCategory;
      critLog("error", "connection failed", {
        category: cat || FAILURE.UNKNOWN,
        message: String(message || "").slice(0, 220),
        closeCode: extra.lastCloseCode ?? null,
        source: streamSourceRef.current || "none",
      });
      syncConnectProgress({
        phase: "error",
        lastError: message,
        keyResolved: cat === FAILURE.AUTH ? false : !!keyInfo.key,
        keySource: keyInfo.source,
        keyMasked: keyInfo.masked,
        ...extra,
      });
      if (cat === FAILURE.AUTH || isLikelyApiKeyRejected(message)) setApiKeyRejected(true);

      // v4.230.1: a 1006 handshake failure is ambiguous — bad key OR blocked
      // network. Probe the key with a free REST call so the banner says which.
      //   200 → key fine, WebSocket was blocked (VPN/firewall) or transient
      //   401 → Deepgram rejected the key → regenerate it
      //   403 → key exists but lacks scopes
      //   else → couldn't reach Deepgram (network/CORS)
      // v4.231.0: gateway providers (local/groq/assemblyai) have no browser
      // key — a failure here just means the gateway process is not running.
      if (cat === FAILURE.AUTH && isGatewayStt()) {
        setConnectionMessage(
          `${readSttProvider()} gateway not reachable at ${readLocalSttUrl()} — start scripts\\local-whisper\\run.ps1 --provider ${readSttProvider()}, then press CONNECT.`,
        );
      } else if (cat === FAILURE.AUTH) {
        const probeKey = getEffectiveDeepgramKey();
        if (probeKey) {
          testDeepgramKey(probeKey)
            .then((r) => {
              if (connectFlagsRef.current.phase !== "error") return; // newer attempt owns UI
              const masked = keyInfo.masked;
              const verdict =
                r.status === 200
                  ? `✅ Key ${masked} is VALID (200) — the WebSocket handshake was blocked (VPN/firewall) or transient. Retry CONNECT.`
                  : r.status === 401
                    ? `❌ Deepgram REJECTED key ${masked} (401). Regenerate it (copy the secret + keep scopes) and paste in Settings → Deepgram.`
                    : r.status === 403
                      ? `⚠️ Key ${masked} lacks permission (403). Regenerate it with full scopes.`
                      : `⚠️ Could not verify key ${masked} (network/CORS). Check VPN/firewall to api.deepgram.com.`;
              setConnectionMessage(`${message} — ${verdict}`);
              catWarn("[Deepgram:key-probe]", verdict);
              critLog("info", "key probe", { status: r.status, ok: r.ok });
            })
            .catch(() => {});
        }
      }
    },
    [clearWatchdog, clearKeepalive, isLikelyApiKeyRejected, critLog, setSttLive, closeSocket],
  );

  const scheduleConnectFail = useCallback(
    (lang, code, reason, socketSide = "En") => {
      if (connectFailTimerRef.current) return;
      // v4.170.0: attempt-scoped. The timer is a single global slot and the
      // reuse path (CONNECT on a live stream) does not run closeConnections(),
      // so a close from press N could fail press N+1 120ms into a handshake
      // that was about to succeed — a red error while the sockets were fine.
      const attemptId = connectAttemptIdRef.current;
      connectFailTimerRef.current = setTimeout(() => {
        connectFailTimerRef.current = null;
        if (attemptId !== connectAttemptIdRef.current) return;
        if (connectFlagsRef.current.phase !== "connecting") return;
        const keyInfo = getDeepgramKeyInfo();
        // v4.233.0: gateway providers never touch Deepgram — a dead local
        // gateway is NETWORK (not AUTH), and the message names the fix.
        const gateway = isGatewayStt();
        const provider = readSttProvider();
        const upstreamClose = gateway && isProviderUnreachableClose(reason);
        const diag = gateway ? { category: FAILURE.NETWORK } : classifyDeepgramClose(code, reason);

        // v4.244.0: gateway answered and said the UPSTREAM provider is down.
        // Say that instead of blaming the local gateway / run.ps1.
        const upstreamDetail = String(reason || "")
          .replace(/^.*?provider_unreachable\s*\(?/i, "")
          .replace(/\)\s*$/, "")
          .trim();
        const upstreamMsg = providerDownRef.current?.message
          || `${provider} unreachable upstream${upstreamDetail ? ` (${upstreamDetail})` : ""} — not your gateway. Retry or switch provider.`;

        const msg = gateway
          ? (providerDownRef.current?.message
              ? providerDownRef.current.message
              : upstreamClose
                ? upstreamMsg
                : `${provider} gateway not reachable at ${readLocalSttUrl()} — start scripts\\local-whisper\\run.ps1 --provider ${provider}, then press CONNECT.`)
          : buildFailureMessage({
              category: diag.category || FAILURE.UNKNOWN,
              hint: diag.hint,
              keySource: keyInfo.source,
              keyMasked: keyInfo.masked,
              socketLang: lang,
            });
        if (upstreamClose && !providerDownRef.current) {
          markProviderDown(provider, upstreamMsg);
        }
        failConnection(msg, {
          failureCategory: diag.category || FAILURE.UNKNOWN,
          lastCloseCode: code,
          lastCloseReason: reason,
          [`socket${socketSide}`]: "error",
          [`socket${socketSide}Close`]: `${code}${reason ? `: ${reason}` : ""}`,
        });
      }, 120);
    },
    [failConnection, markProviderDown],
  );

  const stopStreamTracks = useCallback(() => {
    try {
      const s = streamRef.current;
      if (!s) return;
      s.getTracks?.().forEach((t) => {
        try {
          t.stop();
        } catch (_) {}
      });
    } catch (_) {}
    streamRef.current = null;
    streamSourceRef.current = null;
    setTabStreamReady(false);
    setCableStreamReady(false);
    setAttachedAudioSourceMode("tab");
    try {
      sessionStorage.setItem(TAB_STREAM_READY_KEY, "0");
    } catch {}
  }, []);

  const setMicTestMode = useCallback(
    (enabled) => {
      const on = !!enabled;
      micTestModeRef.current = on;
      setMicTestModeState(on);
      writeMicTestMode(on);
      // Drop cached stream if source type would change on next connect.
      if (
        streamRef.current &&
        streamSourceRef.current !== (on ? "mic" : "tab")
      ) {
        stopStreamTracks();
      }
    },
    [stopStreamTracks],
  );

  // A saved mic flag wins during source selection. Keep the three route
  // choices exclusive so Tab/VB cannot silently reconnect the microphone.
  useEffect(() => {
    const onAudioSourceModeChanged = (event) => {
      const mode = event?.detail?.mode;
      if (
        (mode === "tab" || mode === AUDIO_SOURCE_MODE_VIRTUAL_CABLE) &&
        micTestModeRef.current
      ) {
        setMicTestMode(false);
      }
    };
    window.addEventListener("catint_audio_source_mode_changed", onAudioSourceModeChanged);
    return () => window.removeEventListener("catint_audio_source_mode_changed", onAudioSourceModeChanged);
  }, [setMicTestMode]);

  const startDeepgram = useCallback(
    (stream) => {
      const API_KEY = getEffectiveDeepgramKey();
      const localProvider = isGatewayStt(); // v4.232.0: any gateway provider needs no browser key
      if (!localProvider && !API_KEY) {
        catError("[Deepgram:key] API KEY MISSING");
        critLog("error", "credential unavailable", {
          reason: "browser_key_missing",
          source: streamSourceRef.current || "none",
        });
        setConnectionState("error");
        const msg =
          "Deepgram API key is missing. Open Settings (gear) → Deepgram, or set REACT_APP_DEEPGRAM_API_KEY on Vercel and redeploy.";
        setConnectionMessage(msg);
        notifyDeepgramKeyNeeded("connect");
        syncConnectProgress({
          phase: "error",
          lastError: msg,
          failureCategory: FAILURE.AUTH,
          keyResolved: false,
        });
        return false;
      }
      const diagnosticSettings = readSttDiagnosticSettings();
      if ((diagnosticSettings.traceEnabled || diagnosticSettings.audioRingEnabled) && !getActiveSttSessionId()) {
        beginSttSession();
      }
      setSttAudioRecording(false);
      lastDiagnosticAudioChunkAtRef.current = 0;

      // v4.195.0: old sockets (warm pair / previous call) -> wait the reopen
      // gap before opening new ones, exactly like ZAP. Checked before the
      // ear teardown below, which may null the refs itself.
      // A socket already CLOSED (readyState 3) holds no Deepgram slot.
      const holdsSlot = (ws) => !!ws && ws.readyState !== 3;
      const hadSockets = holdsSlot(socketRefEn.current) || holdsSlot(socketRefEs.current);

      // v4.170.0: this reuse path used to close the warm idle-ear sockets and
      // leave the ear itself alive. Its 4s KeepAlive then saw "both sockets
      // dead", called closeConnections() and reset the whole app to
      // `disconnected` while these brand-new sockets were mid-handshake — the
      // chip saying DISCONNECTED seconds after a CONNECT press. Tear the ear
      // down first, and say CloseStream so Deepgram frees the old streams
      // instead of counting them against the concurrency cap for ~10s.
      try {
        stopIdleEarRef.current?.();
      } catch (_) {}
      try {
        stopCallVadRef.current?.();
      } catch (_) {}
      clearKeepalive();
      try {
        if (mediaRecorderRef.current?.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch (_) {}
      mediaRecorderRef.current = null;
      const oldSockets = [socketRefEn.current, socketRefEs.current]; // v4.206.0
      closeSocket(socketRefEn.current);
      socketRefEn.current = null;
      closeSocket(socketRefEs.current);
      socketRefEs.current = null;
      if (shadowGateTimerRef.current) { clearTimeout(shadowGateTimerRef.current); shadowGateTimerRef.current = null; } // v4.234.0
      if (socketRefShadow.current) { closeSocket(socketRefShadow.current); socketRefShadow.current = null; }
      setSttLive(false); // v4.153.0: nothing is live until the recorder runs.

      // v4.244.0: a fresh CONNECT/Retry clears the old outage banner; if the
      // provider is still down it reappears with the new error.
      clearProviderDown();
      setConnectionState("connecting");
      setConnectionMessage("Initializing Sockets...");

      const pair = languagePairRef.current;
      const multiMode = usesMultiSocket(pair);
      const protectionsOn = isEnEsProtectionMode(pair);
      catLog("[Deepgram:start] STARTING", {
        source: streamSourceRef.current,
        pair,
        multiMode,
        latencyMode: sttLatencyModeRef.current,
        audioTracks: stream?.getAudioTracks?.().length,
      });

      const tryStartStreaming = (stream) => {
        const socketsReady = multiMode
          ? socketRefEn.current?.readyState === 1
          : socketRefEn.current?.readyState === 1 &&
            socketRefEs.current?.readyState === 1;
        if (!socketsReady) return;
        // v4.234.0 shadow: the recorder must not start before the shadow
        // socket opens (WebM header rule) — but never block CONNECT on it:
        // wait up to 3s, then proceed and drop the shadow for this call.
        if (socketRefShadow.current && socketRefShadow.current.readyState !== 1) {
          if (Date.now() < (shadowDeadlineRef.current || 0)) {
            if (!shadowGateTimerRef.current) {
              shadowGateTimerRef.current = setTimeout(() => {
                shadowGateTimerRef.current = null;
                tryStartStreaming(stream);
              }, Math.max(50, shadowDeadlineRef.current - Date.now()));
            }
            return;
          }
          if (shadowStatsRef.current && !shadowStatsRef.current.skipped) {
            shadowStatsRef.current.skipped = 'connect-timeout';
            catWarn('[LocalShadow] skipped: local socket not open within 3s (primary unaffected)');
          }
          closeSocket(socketRefShadow.current);
          socketRefShadow.current = null;
        }
        syncConnectProgress({
          socketsOpen: true,
          socketEn: "open",
          socketEs: multiMode ? "skipped" : "open",
          phase: "connecting",
          // v4.136.0: seed the DG-message clock with a fresh epoch at every
          // connect — after a Zap, stall is measured from NOW, never from the
          // pre-stall transcript (the old stale age kept the chip red).
          lastDeepgramMessageAt: Date.now(),
        });
        // v4.148.0: fresh "has Deepgram answered at all?" probe per attempt.
        dgMessageSeenRef.current = false;
        startKeepalive();
        const attemptId = connectAttemptIdRef.current;
        const streamingStartedAt = Date.now();
        clearWatchdog();
        // v4.170.0: the watchdog is now re-armable, because a stall can have
        // two different causes with two different fixes:
        //   audio flowing, Deepgram mute  → rebuild the SOCKETS
        //   sockets open, no audio at all → rebuild the RECORDER (Chrome's
        //     getDisplayMedia track often yields a MediaRecorder that starts
        //     and never emits; a socket Zap cannot fix that, and this is the
        //     case that used to end in a red TIMEOUT the operator cleared by
        //     pressing ZAP repeatedly).
        const evaluateStall = () => {
          if (connectAttemptIdRef.current !== attemptId) return;
          const flags = connectFlagsRef.current;
          const verdict = connectStallVerdict({
            audioChunksSent: flags.audioChunksSent,
            transcriptReceived: flags.transcriptReceived,
            gotDgMessage: dgMessageSeenRef.current,
            // v4.195.0: caller audibly spoke since these sockets went live.
            heardSpeech: lastLoudAudioAtRef.current > streamingStartedAt,
            retriesLeft: CONNECT_STALL_MAX_RETRIES - connectStallRetriesRef.current,
            recorderRetriesLeft:
              CONNECT_RECORDER_MAX_RETRIES - connectRecorderRetriesRef.current,
          });
          if (verdict === "ok") {
            // v4.204.0: keep watching until the first real word.
            const again = watchdogRearmMs({
              verdict,
              transcriptReceived: connectFlagsRef.current.transcriptReceived,
            });
            if (again) {
              clearWatchdog();
              watchdogTimeoutRef.current = setTimeout(evaluateStall, again);
            }
            return;
          }
          if (verdict === "stall-reconnect") {
            // Audio IS flowing but no words came back (dead or deaf pipe).
            // Rebuild sockets NOW instead of aging to the 60s red chip.
            connectStallRetriesRef.current += 1;
            setConnectionMessage("No words from Deepgram — reconnecting…");
            catWarn(
              `[Deepgram:stall] audio sent, no words (dgMsg=${dgMessageSeenRef.current}) — auto reconnect (try ${connectStallRetriesRef.current}/${CONNECT_STALL_MAX_RETRIES})`,
            );
            reconnectStreamRef.current?.("auto");
            return;
          }
          if (verdict === "recorder-rebuild") {
            connectRecorderRetriesRef.current += 1;
            setConnectionMessage("No audio from the share — restarting audio…");
            catWarn(
              "[Deepgram:stall] sockets open, zero audio chunks — rebuilding MediaRecorder on the live sockets",
            );
            const rebuilt = startRecorderOnSocketsRef.current?.(stream);
            if (rebuilt) {
              setSttLive(true);
              setSttAudioRecording(true);
              // Give the rebuilt recorder the same window, then fail for real.
              armWatchdog();
              return;
            }
            failConnection(
              "TIMEOUT: Sockets open but no audio reached Deepgram. Check Share audio on tab, unmute call, or try mic mode.",
              { failureCategory: FAILURE.AUDIO },
            );
            return;
          }
          failConnection(
            verdict === "fail-silent"
              ? "TIMEOUT: Deepgram never responded to audio. Check network/VPN, then press CONNECT."
              : "TIMEOUT: Sockets open but no audio reached Deepgram. Check Share audio on tab, unmute call, or try mic mode.",
            { failureCategory: FAILURE.TIMEOUT },
          );
        };
        function armWatchdog() {
          clearWatchdog();
          watchdogTimeoutRef.current = setTimeout(evaluateStall, 12000);
        }
        armWatchdog();

        setConnectionState("connected");
        setConnectionMessage("Live");
        // v4.149.0: start watching outgoing loudness for speech evidence.
        startCallVad(stream);
        try {
          const needsRecorder =
            !mediaRecorderRef.current ||
            mediaRecorderRef.current.state === "inactive";
          if (needsRecorder) {
            if (mediaRecorderRef.current) {
              try {
                mediaRecorderRef.current.stop();
              } catch (_) {}
              mediaRecorderRef.current = null;
            }
            const audioStream = buildAudioOnlyStream(stream);
            if (!audioStream) {
              failConnection(
                "No audio track on stream — enable Share audio on tab or try mic mode.",
                { failureCategory: FAILURE.AUDIO },
              );
              return;
            }
            const audioTrack = audioStream.getAudioTracks()[0];
            const mrOpts = getMediaRecorderOptions();
            mediaRecorderRef.current = mrOpts
              ? new MediaRecorder(audioStream, mrOpts)
              : new MediaRecorder(audioStream);
            mediaRecorderRef.current.addEventListener("dataavailable", (e) => {
              if (e.data.size > 0) {
                const audioNow = Date.now();
                if (readSttDiagnosticSettings().audioRingEnabled) {
                  const previousChunkAt = lastDiagnosticAudioChunkAtRef.current;
                  const durationMs = previousChunkAt
                    ? Math.min(2000, Math.max(50, audioNow - previousChunkAt))
                    : getMediaRecorderTimeslice(sttLatencyModeRef.current);
                  lastDiagnosticAudioChunkAtRef.current = audioNow;
                  setSttAudioRecording(true);
                  const diagnosticSessionId = getActiveSttSessionId();
                  e.data.arrayBuffer().then((buffer) => {
                    if (diagnosticSessionId === getActiveSttSessionId()) {
                      addSttAudioChunk(buffer, {
                        durationMs,
                        mimeType: e.data.type || mediaRecorderRef.current?.mimeType || "audio/webm",
                        wallClockMs: audioNow,
                      });
                    }
                  }).catch(() => {});
                }
                let sentAny = false;
                const lanes = [];
                if (socketRefEn.current?.readyState === 1) {
                  sentAny = true;
                  lanes.push("En");
                  socketRefEn.current.send(e.data);
                  socketRefEn.current.__catCarriedAudio = true; // v4.203.0
                }
                if (!multiMode && socketRefEs.current?.readyState === 1) {
                  sentAny = true;
                  lanes.push("Es");
                  socketRefEs.current.send(e.data);
                  socketRefEs.current.__catCarriedAudio = true; // v4.203.0
                }
                if (socketRefShadow.current?.readyState === 1) { // v4.234.0 shadow fan-out
                  lanes.push("Shadow");
                  socketRefShadow.current.send(e.data);
                }
                const firstAudioChunk = sentAny && !connectFlagsRef.current.audioChunksSent;
                if (sentAny) {
                  if (
                    firstAudioChunk ||
                    audioNow - lastAudioProgressAtRef.current > 500
                  ) {
                    lastAudioProgressAtRef.current = audioNow;
                    sttTrace("1 sound received + 2 sound sent", {
                      bytes: e.data.size,
                      type: e.data.type,
                      mimeType: mediaRecorderRef.current?.mimeType || null,
                      lanes,
                      firstAudioChunk,
                      trackMuted: audioTrack?.muted,
                      trackEnabled: audioTrack?.enabled,
                      trackReadyState: audioTrack?.readyState,
                    });
                    syncConnectProgress({
                      audioChunksSent: true,
                      lastAudioChunkAt: audioNow,
                      lastAudioChunkSize: e.data.size,
                    });
                  }
                }
                if (firstAudioChunk) {
                  if (audioTrack?.muted || !audioTrack?.enabled) {
                    critLog("warn", "audio track muted/disabled — DG may return empty", {
                      muted: audioTrack?.muted,
                      enabled: audioTrack?.enabled,
                      readyState: audioTrack?.readyState,
                    });
                  }
                  clearKeepalive();
                  // v4.195.0: watchdog stays armed until the first WORD
                  // (it used to die here, 100-250 ms in, and never ran).
                }
              }
            });
            mediaRecorderRef.current.start(
              getMediaRecorderTimeslice(sttLatencyModeRef.current),
            );
            // v4.153.0: sockets open + recorder running = the ONE truth that
            // Deepgram is really transcribing. This is what CONNECT gates on.
            setSttLive(true);
            recordLastConnect(
              buildConnectSummary({
                source: streamSourceRef.current || "none",
                ok: true,
                reason: "recorder streaming",
                socketEn: "open",
                socketEs: multiMode ? "skipped" : "open",
                audioChunksSent: true,
              }),
            );

          }
        } catch (err) {
          catError("[STT:recorder] MediaRecorder start error:", err);
          failConnection(`MediaRecorder failed: ${err.message}`, {
            failureCategory: FAILURE.AUDIO,
          });
        }
      };

      // ── v4.103.2 CONNECT auto-retry ─────────────────────────────────────
      // A transient DG failure during the initial CONNECT (1006 handshake
      // drop, network blip) used to hard-fail the attempt and cost a manual
      // ZAP — crucial seconds on a live call. Quick socket re-opens (3 max)
      // fix it silently; auth/quota closes still fail fast (retry is futile).
      const myAttemptId = connectAttemptIdRef.current;
      const CONNECT_MAX_RETRIES = 3;
      let connectRetries = 0;
      let retryPending = false;
      let openStallTimer = null;
      const clearOpenStall = () => {
        if (openStallTimer) {
          clearTimeout(openStallTimer);
          openStallTimer = null;
        }
      };
      /** Handshake hang: sockets never opened (covers En-open/Es-hang too). */
      const armOpenStall = () => {
        clearOpenStall();
        openStallTimer = setTimeout(() => {
          openStallTimer = null;
          if (connectAttemptIdRef.current !== myAttemptId) return;
          if (connectFlagsRef.current.phase !== "connecting") return;
          const socketsReady = multiMode
            ? socketRefEn.current?.readyState === 1
            : socketRefEn.current?.readyState === 1 &&
              socketRefEs.current?.readyState === 1;
          if (socketsReady) return; // open-but-silent → 12s audio watchdog owns it
          if (!retryOpenSockets("socket-open-stall", 0)) {
            failConnection(
              "TIMEOUT: Deepgram did not open after retries. Check network/VPN, then press ZAP.",
              { failureCategory: FAILURE.TIMEOUT },
            );
          }
        }, 8000);
      };
      /** Re-open sockets after a connecting-phase failure. Returns true if a
       * retry is scheduled; false when out of budget (caller should fail). */
      const retryOpenSockets = (why, delayMs) => {
        if (retryPending || connectRetries >= CONNECT_MAX_RETRIES) return false;
        retryPending = true;
        connectRetries += 1;
        syncConnectProgress({ connectRetries, lastRetryReason: why });
        critLog("warn", "connect auto-retry", { why, attempt: connectRetries, delayMs });
        setConnectionMessage(
          `Deepgram hiccup — retrying (${connectRetries}/${CONNECT_MAX_RETRIES})...`,
        );
        setTimeout(() => {
          retryPending = false;
          if (connectAttemptIdRef.current !== myAttemptId) return;
          if (connectFlagsRef.current.phase !== "connecting") return;
          closeSocket(socketRefEn.current);
          socketRefEn.current = null;
          closeSocket(socketRefEs.current);
          socketRefEs.current = null;
          clearOpenStall();
          socketRefEn.current = createSocket(
            multiMode ? "multi" : pair.left,
            stream,
            { socketSide: "En", isFirst: !multiMode },
          );
          // v4.153.0: a retry must rebuild BOTH sockets. Re-opening only EN
          // left the ES lane dead, so the both-open gate never fired.
          if (!multiMode) {
            syncConnectProgress({ socketEs: "connecting" });
            socketRefEs.current = createSocket(pair.right, stream, {
              socketSide: "Es",
              isFirst: false,
            });
          }
          armOpenStall();
        }, delayMs);
        return true;
      };

      // v4.234.0: Local Shadow socket — provider=local companion, invisible.
      // Own engine + ctx refs; results NEVER flush to session/display and
      // never touch primary progress/watchdogs. Dies with the primary pair;
      // no auto-reconnect (a dead shadow just ends the compare for this call).
      const createShadowSocket = (stream) => {
        const ws = buildProviderSocket("multi", sttLatencyModeRef.current, {}, "local");
        socketRefShadow.current = ws;
        catLog("[LocalShadow] OPENING (provider=local, invisible)", { url: ws.url });
        ws.onopen = () => {
          if (shadowStatsRef.current) shadowStatsRef.current.openedAt = Date.now();
          tryStartStreaming(stream); // release the recorder gate
        };
        ws.onmessage = (message) => {
          const st = shadowStatsRef.current;
          if (!st) return;
          let received;
          try { received = JSON.parse(message.data); } catch (_) { return; }
          if (received?.type === "Error") {
            st.errors++;
            catWarn("[LocalShadow] gateway error (primary unaffected)", received?.error?.message || received);
            return;
          }
          const alt = received.channel?.alternatives?.[0];
          const text = (alt?.transcript || "").trim();
          if (!text) return;
          if (!st.firstTextAt) st.firstTextAt = Date.now();
          st.words += text.split(/\s+/).filter(Boolean).length;
          if (received.is_final) {
            st.finals++;
            st.samples.push(text);
            if (st.samples.length > 8) st.samples.shift();
          } else {
            st.interims++;
          }
          try {
            const applied = applyDeepgramTranscriptPayload({
              engineState: shadowEngineRef.current,
              payload: received,
              lane: "multi",
              ctxMeta: {
                pair: languagePairRef.current,
                langMode: langModeRef.current,
                protectionsOn: isEnEsProtectionMode(languagePairRef.current),
                now: Date.now(),
                isSilentBreak: false,
                laneSide: "En",
                channelKey: "multi",
                ...(shadowCtxRefsRef.current || createReplayCtxRefs()),
              },
            });
            if (applied) {
              shadowEngineRef.current = applied.nextEngineState;
              flushCaptionsToSession(); // v4.235.0: merged stream (local row lands beside primary)
            }
          } catch (err) {
            catWarn("[LocalShadow] apply error", err);
          }
        };
        ws.onerror = () => { if (shadowStatsRef.current) shadowStatsRef.current.errors++; };
        ws.onclose = () => { if (socketRefShadow.current === ws) socketRefShadow.current = null; };
        return ws;
      };

      const createSocket = (lang, stream, { socketSide = "En", isFirst = false } = {}) => {
        // v4.157.0: provider biasing is opt-in and read at CONNECT time, so the
        // switch in Settings applies to the next call without a reload. With
        // both switches off this returns {} and the URL is byte-identical to
        // v4.154.0 (locked by a test in deepgramListenConfig.test.js).
        const sttBias = { ...readSttBias(), utteranceEnd: readTurnEndSwitch() };
        utteranceEndArmedRef.current[lang] = sttBias.utteranceEnd; // what THIS socket was opened with
        const provider = readSttProvider(); // v4.232.0: deepgram | local | groq | assemblyai
        primaryProviderRef.current = provider; // v4.235.0: row provider tag at flush
        const ws = buildProviderSocket(lang, sttLatencyModeRef.current, sttBias);
        catLog("[Deepgram:open] OPENING SOCKET", { lang, socketSide, url: ws.url, sttBias, provider });
        const sk = socketSide === "En" ? "socketEn" : "socketEs";
        const skClose = socketSide === "En" ? "socketEnClose" : "socketEsClose";

        ws.onopen = () => {
          catLog("[Deepgram:open] SOCKET OPEN", { lang, socketSide });
          reconnectAttemptsRef.current = 0;
          syncConnectProgress({ [sk]: "open" });
          critLog("info", `socket open (${lang}/${socketSide})`, {
            multiMode,
            latencyMode: sttLatencyModeRef.current,
          });
          // v4.153.0: ES is NOT chained off EN's onopen any more. A single
          // hung socket used to leave us with "no recorder, no audio, no
          // error" until the 8s stall timer. Both sockets now open in parallel
          // (bottom of startDeepgram) and tryStartStreaming waits for both.
          tryStartStreaming(stream);
        };

        ws.onmessage = (message) => {
          // v4.148.0: ANY traffic (Metadata, empty Results, …) proves the pipe
          // is open. v4.195.0: it no longer refills the stall budget — a deaf
          // socket sends empty Results, so the refill made an endless 12s
          // rebuild loop. Only real words refill it (first-transcript block).
          if (!dgMessageSeenRef.current) {
            dgMessageSeenRef.current = true;
            noteRunSignal(connectRunRef.current, "dg"); // v4.207.0
          }
          let received;
          try {
            received = JSON.parse(message.data);
          } catch (_) {
            return;
          }
          const dgMessageAt = Date.now();
          const socketMsgPatch = socketSide === "En"
            ? { lastSocketEnMessageAt: dgMessageAt }
            : { lastSocketEsMessageAt: dgMessageAt };
          const receivedAlt = received.channel?.alternatives?.[0];
          const receivedTranscript = receivedAlt?.transcript;
          const diagnosticEvent = recordSttEvent({
            text: receivedTranscript || "",
            wallClockMs: dgMessageAt,
            providerStart: received.start ?? null,
            providerDuration: received.duration ?? null,
            lane: lang,
            socket: socketSide,
            confidence: receivedAlt?.confidence ?? null,
            final: !!received.is_final,
            metadata: {
              messageType: received.type || "transcript",
              speechFinal: !!received.speech_final,
              wordCount: receivedAlt?.words?.length || 0,
            },
          });
          sttTrace("3 Deepgram websocket message received", {
            diagnosticEventId: diagnosticEvent?.id || null,
            lang,
            type: received?.type || "transcript",
            isFinal: !!received?.is_final,
            speechFinal: !!received?.speech_final,
          });
          syncConnectProgress({ lastDeepgramMessageAt: dgMessageAt, ...socketMsgPatch });
          const errType = (received?.type || "").toString().toLowerCase();
          if (errType === "error" || received?.error) {
            updateSttEvent(diagnosticEvent?.id, { status: STT_EVENT_STATUS.BLOCKED });
            const errText =
              received?.error?.message ||
              received?.error?.code ||
              received?.description ||
              JSON.stringify(received?.error || received);
            // v4.235.5: Groq daily/RPM quota exhausted. Auto-switch to
            // AssemblyAI when its key is saved; otherwise say exactly what
            // unblocks transcription. Never kill the call just for this.
            const groqRateLimit =
              received?.error?.code === "groq_rate_limit" ||
              /Groq HTTP 429|Rate limit reached/i.test(String(errText || ""));
            if (groqRateLimit && readSttProvider() === "groq") {
              if (!providerFallbackRef.current) {
                const aaiKey = readGatewayApiKey("assemblyai");
                if (aaiKey) {
                  providerFallbackRef.current = "assemblyai";
                  saveSttProvider("assemblyai");
                  reconnectStreamRef.current?.("groq-rate-limit-fallback");
                  setConnectionMessage("Groq quota exhausted — switched to AssemblyAI.");
                } else {
                  providerFallbackRef.current = "no-provider";
                  setConnectionMessage("Groq quota exhausted (2000/day). Paste an AssemblyAI key in Settings → STT source, then reconnect.");
                }
                syncConnectProgress({ lastError: String(errText || "").slice(0, 220) });
              }
              return;
            }
            if (isLikelyApiKeyRejected(errText)) {
              catError("[Deepgram:key] API KEY REJECTED", received);
              const msg = deepgramKeyRejectedMessage();
              failConnection(msg, {
                failureCategory: FAILURE.AUTH,
                [sk]: "error",
              });
              return;
            }
            // v4.244.0: any other gateway Error = provider outage (upstream DNS/
            // outage or missing key). Surface the REAL text + 1-tap switch;
            // never fall through and treat it as an empty transcript.
            if (isGatewayStt()) {
              const provider = readSttProvider();
              catError(`[${provider}:err] provider error`, { message: errText });
              const down = markProviderDown(provider, errText);
              setConnectionMessage(down.message);
              if (connectFlagsRef.current.phase === "connecting") {
                syncConnectProgress({ lastError: down.message.slice(0, 220), [sk]: "error" });
              }
              return;
            }
          }
          // v4.197.0: Deepgram says the audio went silent → the next words on
          // THIS socket start a new turn. Not a transcript: never counts as an
          // empty Result (stall logic) and never reaches the caption engine.
          if (isUtteranceEndMessage(received)) {
            utteranceEndedRef.current[lang] = true;
            return;
          }
          const alt = receivedAlt;
          const transcript = alt?.transcript;
          // v4.234.0: primary first-text stamp for Local Shadow compare (no-op when shadow off).
          if (transcript?.trim() && shadowStatsRef.current && !shadowStatsRef.current.primaryFirstTextAt) {
            shadowStatsRef.current.primaryFirstTextAt = Date.now();
          }
          // v4.169.0: count words and stamp "last text at" per socket, so the
          // health line can say "ES silent 2m" instead of leaving the operator
          // to read two bare confidence percentages and guess. Counted from
          // the provider's own word list when present, else from the text.
          const socketWords = Array.isArray(alt?.words) && alt.words.length
            ? alt.words.length
            : (transcript?.trim() ? transcript.trim().split(/\s+/).length : 0);
          const socketLastTextAt = transcript?.trim() ? dgMessageAt : 0;
          const socketConfidencePatch = socketSide === "En"
            ? {
                lastSocketEnConfidence: alt?.confidence ?? 0,
                lastSocketEnHadText: Boolean(transcript?.trim()),
                socketEnWords: (connectFlagsRef.current.socketEnWords || 0) + socketWords,
                socketEnLastTextAt: socketLastTextAt || (connectFlagsRef.current.socketEnLastTextAt || 0),
              }
            : {
                lastSocketEsConfidence: alt?.confidence ?? 0,
                lastSocketEsHadText: Boolean(transcript?.trim()),
                socketEsWords: (connectFlagsRef.current.socketEsWords || 0) + socketWords,
                socketEsLastTextAt: socketLastTextAt || (connectFlagsRef.current.socketEsLastTextAt || 0),
              };
          if (!transcript || transcript.trim().length === 0) {
            updateSttEvent(diagnosticEvent?.id, { status: STT_EVENT_STATUS.EMPTY });
            syncConnectProgress({
              ...socketConfidencePatch,
              lastEmptyTranscriptAt: dgMessageAt,
              emptyTranscriptStreak: (connectFlagsRef.current.emptyTranscriptStreak || 0) + 1,
            });
            // Empty interim Results are normal DG keepalive — only log finals to reduce noise.
            if (received.is_final || received.speech_final) {
              sttTrace("4 Deepgram processed empty transcript", {
                lang,
                confidence: alt?.confidence ?? null,
                words: alt?.words?.length || 0,
                isFinal: !!received.is_final,
                speechFinal: !!received.speech_final,
              });
            }
            return;
          }

          // CPU triage counters for the STT caption hot path. Expose via `window.__ciaPerf`.
          const perf =
            typeof window !== "undefined"
              ? (window.__ciaPerf ??= {
                  deepgramMessages: 0,
                  captionMs: 0,
                  captionSlow: 0,
                })
              : null;
          if (perf) perf.deepgramMessages += 1;

          const confidence = alt?.confidence || 0;
          const isFinal = received.is_final;
          const speechFinal = received.speech_final;
          const wordConfidenceCount = (alt?.words || []).filter((w) => Number.isFinite(w?.confidence)).length;
          updateSttEvent(diagnosticEvent?.id, { status: STT_EVENT_STATUS.PROCESSED });
          sttTrace("4 Deepgram processed + 5 returned string", {
            diagnosticEventId: diagnosticEvent?.id || null,
            lang,
            chars: transcript.length,
            text: transcript.slice(0, 160),
            confidence,
            wordConfidenceCount,
            isFinal: !!isFinal,
            speechFinal: !!speechFinal,
          });

          let socketLaneLang = lang;
          if (lang === "multi") {
            const definite = definiteLangOf(received);
            if (definite) stickyLaneLangRef.current[lang] = definite;
            socketLaneLang =
              definite || stickyLaneLangRef.current[lang] || pair.left; // v4.246.0: sticky fallback
          }
          const laneSide = laneSideForLang(socketLaneLang, pair);

      // v4.87.2: live refs — this closure may predate the auto-start it
      // triggers, so state reads here are stale by one call.
          // v4.123.0 fix B: ANY audible transcript starts the call — a mumbled
          // low-confidence opener is still intake. Confidence >0.4 stays the
          // gate for billing/activity signals only.
          if (isActiveLiveRef.current) {
            if (confidence > 0.4) notifySpeechDuringCall();
          } else if (
          !isSoundboardAudioSuppressed() &&
          !inRefractory(lastStopAtRef.current) && // v4.235.3
          shouldSpeechAutoStart({
            transcript,
            isActive: isActiveLiveRef.current,
            isZombie: isZombieCallLiveRef.current,
          })
          ) {
            if (trySpeechAutoStart()) {
              shouldCaptureCaptionsRef.current = true;
              if (confidence > 0.4) notifySpeechDuringCall();
            }
          }

          if (!connectFlagsRef.current.transcriptReceived) {
            syncConnectProgress({ transcriptReceived: true, phase: "ready" });
            // v4.195.0: first real word = proof of life -> watchdog done,
            // stall budget refilled, connect run recorded.
            clearWatchdog();
            connectStallRetriesRef.current = 0;
            const run = endRun(connectRunRef, { word: true });
            if (run) catKey(describeRun(run));
          }
          syncConnectProgress({
            lastTranscriptStringAt: Date.now(),
            emptyTranscriptStreak: 0,
            lastTranscriptText: transcript.slice(0, 120),
            lastTranscriptConfidence: confidence,
            lastWordConfidenceCount: wordConfidenceCount,
            ...socketConfidencePatch,
          });

          // v4.125.0: hold-phrase matcher (EN+ES, STT-tolerant). Computed once,
          // used twice: arming the intent below, and guarding the silence
          // clock above so hold music can't break hold.
          const holdPhrase = matchHoldPhrase(transcript);
          // v4.136.0: the health clock ticks on ANY non-empty transcript. The
          // old confidence>0.4 gate froze it during mumbled stretches, so the
          // status chip aged to DG STUCK while text still flowed to the board.
          // Confidence>0.4 stays the gate for activity/billing signals only.
          // v4.199.0: repaint the silence clock at most every 500 ms (was per
          // packet = an App-wide re-render each time). The ref stays exact.
          if (Date.now() - lastDataPaintAtRef.current >= 500) {
            lastDataPaintAtRef.current = Date.now();
            setLastDataTime(lastDataPaintAtRef.current);
          }
          lastTextAtRef.current = Date.now();
          // v4.235.4: call-end silence tracking must run whenever STT hears
          // speech; it must NOT depend on the separate call-detection switch.
          if (confidence > 0.4) {
            // Hold music/announcements heard WHILE holding are more of the
            // same hold — not the provider returning. Only the silence clock
            // is shielded so auto-resume can't fire on music.
            if (!(isHoldLiveRef.current && holdPhrase)) {
              updateActivity();
            }
          }

          if (holdPhrase) {
            requestHoldIntent();
          } else if (
            isCallDetectionEnabled &&
            confidence > 0.4 &&
            // v4.150.0: only a FULL English sentence proves "the doctor is
            // back". Spanish / background chatter must not disarm hold intent
            // — that was why auto-hold never armed while nurses talked.
            isEnglishDoctorSentence(socketLaneLang, transcript)
          ) {
            clearHoldIntent();
          }

          // v4.98.0: call autopilot — the platform's own announcements drive
          // the session. Runs BEFORE the capture gate so phrases land between
          // calls too (idle ear wakes on the announcement's speech energy).
          const lowTrans = transcript.toLowerCase();
          if (!isSoundboardAudioSuppressed() && matchCallStartPhrase(lowTrans, loadAutopilotPhrases())) {
            if (tryAutopilotStart()) {
              shouldCaptureCaptionsRef.current = true;
              notifySpeechDuringCall();
            }
          } else if (isFinal || speechFinal) {
            const phrases = loadAutopilotPhrases();
            if (matchCallEndPhrase(lowTrans, phrases)) {
              requestAutopilotEnd();
            } else if (matchFarewellPhrase(lowTrans, phrases)) {
              // v4.146.0: human farewell ("have a good day") arms the
              // silence-gated auto-end — 120s of no speech → the same 10s
              // cancellable banner. Any speech in the window cancels it.
              armAutopilotFarewell();
            }
          }

          const now = Date.now();
          const timeSinceLast = now - lastTranscriptTimeRef.current;
          lastTranscriptTimeRef.current = now;
          // v4.197.0: switch OFF = the old 2.5 s wall-clock rule, unchanged.
          const isSilentBreak = isTurnBreak({
            gapMs: timeSinceLast,
            // the socket's OWN setting: a switch flipped mid-shift on a warm
            // socket opened without utterance_end_ms must not wait 8 s per turn.
            switchOn: utteranceEndArmedRef.current[lang] === true,
            utteranceEndedSinceLast: utteranceEndedRef.current[lang] === true,
          });
          utteranceEndedRef.current[lang] = false;

          if (!shouldCaptureCaptionsRef.current) {
            updateSttEvent(diagnosticEvent?.id, { status: STT_EVENT_STATUS.BLOCKED });
            if (!didLogCaptureGateWhileNotActiveRef.current && typeof window !== "undefined") {
              didLogCaptureGateWhileNotActiveRef.current = true;
              sttTrace("blocked before render: capture gate off", {
                isActive,
                isZombieCall,
                text: transcript.slice(0, 120),
              });
              if (isActive || isZombieCall) {
                syncConnectProgress({ captureBlockedAt: Date.now() });
              }
            }
            return;
          }

          // v4.201.0: Engine v2 Shadow Mode — feed ledger in background if switch is ON
          if (readLedgerShadowSwitch()) {
            try {
              shadowLedgerRef.current = ledgerApply(shadowLedgerRef.current, received, {
                socket: lang,
                pair,
                now,
                epoch: connectAttemptIdRef.current || 0,
              });
            } catch (err) {
              catWarn('[Ledger:shadow] apply error', err);
            }
          }

          // Throttle interim transcript processing: final/speech-final always processed.
          const isFinalish = !!isFinal || !!speechFinal;
          if (!isFinalish) {
            const nowPerf = performance.now();
            const interimGate = getInterimProcessThrottleMs(sttLatencyModeRef.current);
            if (nowPerf - lastInterimAtRef.current < interimGate) {
              updateSttEvent(diagnosticEvent?.id, { status: STT_EVENT_STATUS.THROTTLED });
              return;
            }
            lastInterimAtRef.current = nowPerf;
          }

          const t0 = performance.now();
          const applied = applyDeepgramTranscriptPayload({
            engineState: captionEngineRef.current,
            payload: received,
            lane: lang,
            ctxMeta: {
              pair,
              langMode: langModeRef.current,
              protectionsOn,
              now,
              isSilentBreak,
              laneSide,
              channelKey: lang,
              turnWordsBaseRef,
              currentTurnIdRef,
              bubbleIdCounterRef,
              lastBubbleStartedRef,
            },
          });
          if (!applied) return;
          captionEngineRef.current = applied.nextEngineState;
          const newArr = applied.nextRows;
          const appliedLastRow = newArr[newArr.length - 1];
          if (diagnosticEvent?.id && appliedLastRow) appliedLastRow.sttEventId = diagnosticEvent.id;
          updateSttEvent(diagnosticEvent?.id, {
            status: STT_EVENT_STATUS.COMMITTED,
            metadata: {
              captionId: appliedLastRow?.id || null,
              rowCount: newArr.length,
              protectionMode: protectionsOn ? "on" : "off",
            },
          });
          const dt = performance.now() - t0;
          sttTrace("6 caption engine committed", {
            diagnosticEventId: diagnosticEvent?.id || null,
            ms: Number(dt.toFixed(2)),
            rows: newArr.length,
            lastRowId: applied.debug?.lastRowId || null,
            wordConfidenceCount,
          });
          syncConnectProgress({ lastCaptionCommitAt: Date.now() });
          if (perf) {
            perf.captionMs += dt;
            if (dt > 8 && process.env.NODE_ENV !== "production") {
              perf.captionSlow += 1;
              catWarn("[captionEngine slow]", {
                ms: dt.toFixed(2),
                transcriptLength: transcript.length,
                isFinal,
              });
            }
          }

          if (shouldFlushImmediately(isFinal, speechFinal)) {
            if (interimFlushTimerRef.current) {
              clearTimeout(interimFlushTimerRef.current);
              interimFlushTimerRef.current = null;
            }
            flushCaptionsToSession();
          } else {
            scheduleInterimFlush();
          }

          // v4.150.0: the English clock ticks ONLY on a full English sentence
          // from this message's own lane (socketLaneLang, not lastRow.lang —
          // the last row may belong to the ES lane). Interims lack terminal
          // punctuation and fail the gate, so fragments/background chatter
          // never look like the doctor is back. Feeds hold auto-resume and
          // the header "non-doctor hold" micro-bar.
          if (
            isCallDetectionEnabled &&
            confidence > 0.4 &&
            isEnglishDoctorSentence(socketLaneLang, transcript) &&
            now - lastEnglishActivityPulseRef.current > 500
          ) {
            updateEnglishActivity();
            lastEnglishActivityPulseRef.current = now;
          }
        };

        ws.onclose = (event) => {
          // v4.103.2: stale sockets (torn down by a retry/teardown) must not
          // trigger retries or failures — only the CURRENT socket speaks.
          if (ws !== socketRefEn.current && ws !== socketRefEs.current) return;
          const code = event?.code;
          const reason = event?.reason || "";
          if (code === 1000 || code === 1005) {
            catLog("[Deepgram:close] SOCKET CLOSED (clean)", { lang, socketSide, code, reason });
          } else {
            catError("[Deepgram:close] SOCKET CLOSED", { lang, socketSide, code, reason });
          }
          syncConnectProgress({
            [sk]: "error",
            [skClose]: `${code}${reason ? `: ${reason}` : ""}`,
            lastCloseCode: code,
            lastCloseReason: reason,
          });

          if (code !== 1000) {
            critLog("warn", `socket close (${lang}/${socketSide})`, {
              code,
              reason: (reason || "").slice(0, 140),
            });
          }

          if (connectFlagsRef.current.phase === "connecting") {
            // v4.103.2: auto-retry transient closes before hard-failing.
            // v4.224.0: an active socket closing with 1000 mid-handshake must
            // never hang silently either — retry or fail cleanly.
            if (!retryPending) {
              if (
                (!shouldRetryConnectClose(code, reason) && code !== 1000) ||
                !retryOpenSockets(`close-${code}`, 600 * (connectRetries + 1))
              ) {
                scheduleConnectFail(lang, code, reason, socketSide);
              }
            }
            return;
          }

          // v4.244.0: upstream provider died mid-call — do not run the blind
          // reconnect ladder against a down provider. Show the truthful banner
          // with Retry + Switch provider and stop here.
          if (isGatewayStt() && isProviderUnreachableClose(reason)) {
            const provider = readSttProvider();
            const down = providerDownRef.current || markProviderDown(provider, `${provider} unreachable upstream`);
            setConnectionState("error");
            setConnectionMessage(down.message);
            setSttLive(false);
            return;
          }

          if (isActiveRef.current && reconnectAttemptsRef.current < 5) {
            reconnectAttemptsRef.current++;
            const delay = Math.pow(2, reconnectAttemptsRef.current) * 1000;
            critLog("info", "auto reconnect scheduled", {
              reconnectAttempts: reconnectAttemptsRef.current,
              delayMs: delay,
              socketSide,
            });
            const livePair = languagePairRef.current;
            const liveMulti = usesMultiSocket(livePair);
            setTimeout(() => {
              if (!isActiveRef.current) return;
              if (socketSide === "En") {
                socketRefEn.current = createSocket(
                  liveMulti ? "multi" : livePair.left,
                  streamRef.current,
                  { socketSide: "En", isFirst: !liveMulti },
                );
              } else {
                socketRefEs.current = createSocket(
                  livePair.right,
                  streamRef.current,
                  { socketSide: "Es", isFirst: false },
                );
              }
            }, delay);
          }
        };

        ws.onerror = (event) => {
          // v4.233.0: gateway sockets log under their own provider, not Deepgram.
          const errTag = isGatewayStt() ? `[${readSttProvider()}:err]` : "[Deepgram:err]";
          catError(`${errTag} WEBSOCKET ERROR`, { lang, socketSide, event });
          if (connectFlagsRef.current.phase === "ready") return;
          if (connectFlagsRef.current.phase !== "connecting") return;
          syncConnectProgress({ [sk]: "error" });
          catWarn(`${errTag} ${lang} WebSocket error (awaiting close code…)`);
          critLog("error", `socket error (${lang}/${socketSide})`);
        };
        return ws;
      };

      const openSockets = () => {
        const firstLang = multiMode ? "multi" : pair.left;
        socketRefEn.current = createSocket(firstLang, stream, {
          socketSide: "En",
          isFirst: true,
        });
        if (!multiMode) {
          // v4.153.0: parallel ES open (see the note in ws.onopen).
          syncConnectProgress({ socketEs: "connecting" });
          socketRefEs.current = createSocket(pair.right, stream, {
            socketSide: "Es",
            isFirst: false,
          });
        }
        // v4.234.0: Local Shadow companion — opened BEFORE the recorder can
        // start (tryStartStreaming gates on it, max 3s). Same gateway process
        // serves provider=local on this second connection.
        if (readLocalShadowEnabled()) {
          shadowEngineRef.current = createCaptionEngineState();
          shadowCtxRefsRef.current = createReplayCtxRefs();
          shadowStatsRef.current = {
            connectAt: Date.now(), openedAt: null, firstTextAt: null, primaryFirstTextAt: null,
            finals: 0, interims: 0, words: 0, errors: 0, samples: [], skipped: null, logged: false,
          };
          shadowDeadlineRef.current = Date.now() + 3000;
          createShadowSocket(stream);
        }
        armOpenStall(); // v4.103.2: hang = sockets never open → auto-retry
      };
      if (!hadSockets) {
        openSockets();
      } else {
        // v4.195.0: same-tick close+open was CONNECT's deaf-socket bug.
        // v4.206.0: wait for the old pair to really close (0.4–1.5 s).
        afterSocketsClosed(oldSockets, ({ waitedMs, closed }) => {
          if (connectAttemptIdRef.current !== myAttemptId) return; // superseded
          if (socketRefEn.current || socketRefEs.current) return; // someone else opened
          catLog(`[Deepgram:reopen] after ${waitedMs}ms (old pair ${closed ? "closed" : "still closing"})`);
          openSockets();
        });
      }
      return true;
    },
    [
      isCallDetectionEnabled,
      updateActivity,
      flushCaptionsToSession,
      scheduleInterimFlush,
      updateEnglishActivity,
      requestHoldIntent,
      clearHoldIntent,
      notifySpeechDuringCall,
      trySpeechAutoStart,
      speechAutoConnect,
      isActive,
      isZombieCall,
      failConnection,
      scheduleConnectFail,
      startKeepalive,
      clearWatchdog,
      clearKeepalive,
      isLikelyApiKeyRejected,
      sttTrace,
      critLog,
      startCallVad,
      setSttLive,
      closeSocket,
      markProviderDown,
      clearProviderDown,
    ],
  );
  startDeepgramRef.current = startDeepgram; // v4.203.0: fresh-pair path

  // ── IDLE EAR ENGINE (v4.92.0) ───────────────────────────────────────────
  // After STOP: sockets stay OPEN (KeepAlive pings only — zero audio sent to
  // Deepgram = zero usage) and a local VAD watches the preserved stream.
  // Speech → resume recorder → transcript → trySpeechAutoStart starts the
  // call by itself. First attach still needs one CONNECT press (browser rule).

  /** Tear down VAD + idle keepalive. Refs hold stop-fns (worker-backed). */
  const stopIdleEar = useCallback(() => {
    idleEarActiveRef.current = false;
    if (vadIntervalRef.current) { vadIntervalRef.current(); vadIntervalRef.current = null; }
    if (idleKeepAliveRef.current) { idleKeepAliveRef.current(); idleKeepAliveRef.current = null; }
    clearTimeout(earWakeTimerRef.current);
    earWakeTimerRef.current = null;
    try { vadCtxRef.current?.close(); } catch (_) {}
    vadCtxRef.current = null;
    // v4.235.3: tear down warm-on-return listeners
    if (earReturnHandlerRef.current) {
      try { window.removeEventListener('focus', earReturnHandlerRef.current); } catch (_) {}
      try { document.removeEventListener('visibilitychange', earReturnHandlerRef.current); } catch (_) {}
      earReturnHandlerRef.current = null;
    }
  }, []);
  stopIdleEarRef.current = stopIdleEar;

  // ── SHIFT EAR (v4.172.0) ───────────────────────────────────────────────
  // The pair the ear keeps warm is NOT a call pair: it pings and it never
  // carries audio. tryStartStreaming (the call path's socket handler) builds a
  // MediaRecorder the moment both sockets report open, so the ear cannot reuse
  // it — off-call audio reaching Deepgram means clinic chatter leaves the
  // machine, a transcript can auto-start a phantom call, and minutes get banked
  // for time nobody worked (v4.99.2: 893 of them). The ear pair therefore has
  // no transcript handler at all, and `isEarPair` marks it so a wake knows it
  // must upgrade to a real pair instead of streaming into a dead-end socket.

  /**
   * The ear's socket handlers, shared by a pair the ear OPENS and by the CALL
   * pair it inherits at STOP.
   *
   * The rebinding matters: after STOP the warm sockets are still the call's, with
   * the call's `onclose` (reconnect ladder / `disconnected`) and the call's
   * transcript handler. An off-call drop then reset the whole app instead of
   * quietly re-arming, and any late transcript off-call could paint text and
   * start a phantom call. In the ear both are inert-by-design.
   */
  const earSocketHandlers = useCallback(
    (side, ws, multiMode) => ({
      onopen: () => {
        earRearmingRef.current = false;
        // `socketsOpen` is the both-lanes-open gate. A patch must only SET it:
        // syncConnectProgress merges by spread, so an `undefined` value would
        // write the key as undefined and every truthiness read would flip.
        const bothOpen =
          socketRefEn.current?.readyState === 1 &&
          (multiMode || socketRefEs.current?.readyState === 1);
        syncConnectProgress({
          [side === "En" ? "socketEn" : "socketEs"]: "open",
          ...(bothOpen ? { socketsOpen: true } : null),
        });
      },
      // Deliberately inert: with no recorder there is nothing to transcribe, and
      // any real transcript handler here could paint text or start a phantom call
      // while nobody is working.
      onmessage: () => {},
      onerror: () => {},
      onclose: () => {
        const mine = side === "En" ? socketRefEn.current : socketRefEs.current;
        if (mine && mine !== ws) return; // rotated/replaced — stay quiet
        if (side === "En") socketRefEn.current = null;
        else socketRefEs.current = null;
        if (!idleEarActiveRef.current || earRearmingRef.current) return;
        // openedAt === 0 means WE let the pair go on purpose (release). Without
        // this the CloseStream's own onclose re-arms it one frame later.
        if (!earSocketsOpenedAtRef.current) return;
        // A press owns this pair now: startDeepgram closed it to open a call
        // pair. Re-arming here would fight the call handshake.
        if (isCallLive()) return;
        earRearmRef.current?.();
      },
    }),
    [syncConnectProgress],
  );

  /**
   * The CALL pair just stopped becomes the warm pair. It KEEPS its transcript
   * handler and `isEarPair === false` (it really can carry audio, so a wake
   * streams straight back into it instead of rebuilding), but its DEATH NOTICE
   * changes: the call's `onclose` runs the reconnect ladder and lands on
   * `disconnected`, which off-call means the ear went deaf, the chip went red and
   * the next call needed a CONNECT press — the "it never detects my speech"
   * report. Here a death quietly re-arms.
   */
  const handPairToEar = useCallback(() => {
    const multiMode = usesMultiSocket(languagePairRef.current);
    [["En", socketRefEn], ["Es", socketRefEs]].forEach(([side, ref]) => {
      const ws = ref.current;
      if (!ws || ws.isEarPair) return;
      Object.assign(ws, {
        onclose: earSocketHandlers(side, ws, multiMode).onclose,
      });
    });
  }, [earSocketHandlers]);

  /** Open a KeepAlive-only pair on the preserved stream. Never starts audio. */
  const openEarPair = useCallback(() => {
    // v4.235.3: gateway providers (local/groq/assemblyai) can hold a warm
    // KeepAlive pair too. KeepAlive pings are NOT audio; no billing anywhere;
    // AssemblyAI bills session TIME while sockets are open though — holding a
    // warm AssemblyAI socket idle still bills. v4.232.0 said no warm pair for
    // AssemblyAI; for AssemblyAI we keep that rule. Groq/local warm = $0.
    const provider = readSttProvider();
    if (provider === 'assemblyai') return false;
    const gateway = isGatewayStt();
    const API_KEY = gateway ? null : getEffectiveDeepgramKey();
    if (!gateway && !API_KEY) return false;
    const stream = streamRef.current;
    if (!stream?.active || stream.getAudioTracks().length === 0) return false;

    const pair = languagePairRef.current;
    const multiMode = usesMultiSocket(pair);
    const bias = { ...readSttBias(), utteranceEnd: readTurnEndSwitch() };

    // WE are replacing this pair (re-arm or rotation). The old pair's CloseStream
    // fires its own onclose, which would otherwise read as "the sockets died" and
    // re-arm again — an endless replace loop that also throws away the pair just
    // opened. Cleared by the new pair's onopen; if it never opens, the KeepAlive
    // tick's death branch retries (bounded by the re-arm budget).
    earRearmingRef.current = true;
    closeSocket(socketRefEn.current);
    socketRefEn.current = null;
    closeSocket(socketRefEs.current);
    socketRefEs.current = null;

    const lanes = multiMode
      ? [{ side: "En", lang: "multi" }]
      : [{ side: "En", lang: pair.left }, { side: "Es", lang: pair.right }];

    lanes.forEach(({ side, lang }) => {
      utteranceEndArmedRef.current[lang] = bias.utteranceEnd; // v4.197.0
      const ws = gateway
        ? buildProviderSocket(lang, sttLatencyModeRef.current, bias) // v4.235.3: gateway warm pair
        : new WebSocket(
            buildListenUrl(lang, sttLatencyModeRef.current, bias),
            ["token", API_KEY],
          );
      ws.isEarPair = true;
      Object.assign(ws, earSocketHandlers(side, ws, multiMode));
      if (side === "En") socketRefEn.current = ws;
      else socketRefEs.current = ws;
    });

    earSocketsOpenedAtRef.current = Date.now();
    syncConnectProgress({
      socketEn: "connecting",
      socketEs: multiMode ? "skipped" : "connecting",
      audioChunksSent: false,
    });
    return true;
  }, [closeSocket, syncConnectProgress]);

  /** Sockets died off-call: re-open quietly. Last resort is an honest message. */
  const rearmEar = useCallback(() => {
    if (connectFlagsRef.current.phase === "connecting") return;
    const stream = streamRef.current;
    if (
      !shouldRearmEar({
        rearms: earRearmsRef.current,
        streamAlive: !!stream?.active && stream.getAudioTracks().length > 0,
        inCall: isCallLive(),
      })
    ) {
      critLog("warn", "shift ear: giving up on re-arm", {
        rearms: earRearmsRef.current,
        inCall: isCallLive(),
      });
      stopIdleEar();
      closeConnections();
      setConnectionMessage("Deepgram link lost — press CONNECT.");
      return;
    }
    earRearmsRef.current += 1;
    earLastRearmAtRef.current = Date.now();
    critLog("warn", "shift ear: sockets died off-call — re-arming with no press", {
      attempt: earRearmsRef.current,
    });
    // openEarPair raises earRearmingRef itself, BEFORE closing the old pair: the
    // CloseStream fires that pair's onclose synchronously, and it must not read
    // as "the sockets died".
    if (!openEarPair()) {
      stopIdleEar();
      closeConnections();
      setConnectionMessage("Deepgram link lost — press CONNECT.");
    }
  }, [openEarPair, stopIdleEar, closeConnections, setConnectionMessage, critLog]);
  const earRearmRef = useRef(rearmEar);
  earRearmRef.current = rearmEar;

  /**
   * Hand the warm pair back: no socket held, the ear itself (VAD) stays armed.
   * Idempotent — the keepalive tick re-evaluates every 4s and a released pair
   * still reads `release`, so logging each pass would spam the console.
   */
  const releaseEarPair = useCallback(
    (why) => {
      if (!socketRefEn.current && !socketRefEs.current) return;
      critLog("info", "shift ear: releasing warm pair", { why });
      // Clocks FIRST. `closeSocket` fires that socket's `onclose`, and the ear's
      // onclose reads `earSocketsOpenedAtRef` to tell "we let it go" from "it
      // died" — if the close lands before the zeroing (it is synchronous for a
      // real close on some engines, and always synchronous in tests) the release
      // re-arms the pair it is deliberately dropping, then the null below throws
      // away the replacement: churn, budget burned, "press CONNECT".
      earSocketsOpenedAtRef.current = 0;
      earRearmsRef.current = 0;
      earLastRearmAtRef.current = 0;
      closeSocket(socketRefEn.current);
      socketRefEn.current = null;
      closeSocket(socketRefEs.current);
      socketRefEs.current = null;
      // 'skipped' is the existing "intentionally not opened" state (isSocketHealthy)
      // so the chip reads idle-quiet, not broken.
      syncConnectProgress({
        socketsOpen: false,
        socketEn: "skipped",
        socketEs: "skipped",
      });
    },
    [closeSocket, critLog, syncConnectProgress],
  );
  const openEarPairRef = useRef(openEarPair);
  openEarPairRef.current = openEarPair;
  const releaseEarPairRef = useRef(releaseEarPair);
  releaseEarPairRef.current = releaseEarPair;

  /** Rebuild just the MediaRecorder and stream into the already-open sockets. */
  const startRecorderOnSockets = useCallback((stream) => {
    // v4.203.0 — THE "CONNECT needs ZAP" BUG. Audio is WebM/Opus: every new
    // MediaRecorder starts with a fresh WebM file header. A socket that already
    // carried audio from an OLD recorder (last call's pair kept warm by the
    // shift ear, or a mid-call rebuild) then receives a SECOND header mid-
    // stream — Deepgram cannot decode past it and goes silent: sockets open,
    // audio flowing, zero words. ZAP "fixed" it only because ZAP opens fresh
    // sockets. Rule: one recorder per socket, ever. Carried audio → new pair.
    const carried =
      socketRefEn.current?.__catCarriedAudio || socketRefEs.current?.__catCarriedAudio;
    if (carried) {
      catKey("connect: old sockets already got audio → opening FRESH sockets (no ZAP needed)");
      startDeepgramRef.current?.(stream);
      return "fresh";
    }
    try {
      if (mediaRecorderRef.current) {
        try { mediaRecorderRef.current.stop(); } catch (_) {}
        mediaRecorderRef.current = null;
      }
      const audioStream = buildAudioOnlyStream(stream);
      if (!audioStream) return false;
      const multiMode = usesMultiSocket(languagePairRef.current);
      const mrOpts = getMediaRecorderOptions();
      mediaRecorderRef.current = mrOpts
        ? new MediaRecorder(audioStream, mrOpts)
        : new MediaRecorder(audioStream);
      mediaRecorderRef.current.addEventListener("dataavailable", (e) => {
        if (e.data.size > 0) {
          const audioNow = Date.now();
          if (readSttDiagnosticSettings().audioRingEnabled) {
            const previousChunkAt = lastDiagnosticAudioChunkAtRef.current;
            const durationMs = previousChunkAt
              ? Math.min(2000, Math.max(50, audioNow - previousChunkAt))
              : getMediaRecorderTimeslice(sttLatencyModeRef.current);
            lastDiagnosticAudioChunkAtRef.current = audioNow;
            setSttAudioRecording(true);
            const diagnosticSessionId = getActiveSttSessionId();
            e.data.arrayBuffer().then((buffer) => {
              if (diagnosticSessionId === getActiveSttSessionId()) {
                addSttAudioChunk(buffer, {
                  durationMs,
                  mimeType: e.data.type || mediaRecorderRef.current?.mimeType || "audio/webm",
                  wallClockMs: audioNow,
                });
              }
            }).catch(() => {});
          }
          try {
            if (socketRefEn.current?.readyState === 1) {
              socketRefEn.current.send(e.data);
              socketRefEn.current.__catCarriedAudio = true; // v4.203.0
            }
            if (!multiMode && socketRefEs.current?.readyState === 1) {
              socketRefEs.current.send(e.data);
              socketRefEs.current.__catCarriedAudio = true;
            }
            if (socketRefShadow.current?.readyState === 1) { // v4.234.0 shadow fan-out (ear path)
              socketRefShadow.current.send(e.data);
            }
          } catch (_) {}
          lastAudioProgressAtRef.current = audioNow;
          syncConnectProgress({ audioChunksSent: true, lastAudioChunkAt: Date.now() });
        }
      });
      mediaRecorderRef.current.start(getMediaRecorderTimeslice(sttLatencyModeRef.current));
      return true;
    } catch (err) {
      catError("[IdleEar] recorder resume failed:", err);
      return false;
    }
  }, [syncConnectProgress]);
  startRecorderOnSocketsRef.current = startRecorderOnSockets;

  /** VAD heard speech → audio again, on the right kind of socket. */
  const wakeFromIdleEar = useCallback(() => {
    if (!idleEarActiveRef.current) return;
    if (isSoundboardAudioSuppressed()) {
      sttTrace("idle ear: speech heard during soundboard audio guard — suppressed");
      return;
    }
    // Waking the recorder means audio leaves the machine. That is only allowed
    // under the two flags the operator actually switched on: auto-connect (the
    // wake IS the call start) or autopilot (it needs transcripts to spot the
    // bridge phrase). Otherwise the warm pair stays warm at $0 and audio waits
    // for a press — otherwise a cough in the clinic would bill Deepgram and a
    // whole break would be transcribed for nobody.
    if (!speechAutoConnectRef.current && !callAutopilotRef.current) {
      sttTrace("idle ear: speech heard, audio stays off (no auto-start flag)");
      // Speech proves the shift is still running. If a long idle stretch released
      // the pair, re-warm it so the next press starts from an open socket. No
      // recorder starts here — nothing leaves the machine.
      if (shiftEarEnabledRef.current && !earSocketsOpenedAtRef.current) {
        earLastBusyAtRef.current = Date.now();
        openEarPairRef.current?.();
      }
      return;
    }
    stopIdleEar();
    const stream = streamRef.current;
    const multiMode = usesMultiSocket(languagePairRef.current);
    const enOpen = socketRefEn.current?.readyState === 1;
    const esOk = multiMode || socketRefEs.current?.readyState === 1;
    // An ear pair has NO transcript handler by design (it exists only to keep
    // the stream warm). Streaming into it would bill audio and throw the text
    // away, so it must be upgraded to a real call pair first.
    const warmIsCallPair =
      socketRefEn.current && !socketRefEn.current.isEarPair &&
      (multiMode || (socketRefEs.current && !socketRefEs.current.isEarPair));
    if (
      stream?.active &&
      stream.getAudioTracks().length > 0 &&
      enOpen &&
      esOk &&
      warmIsCallPair
    ) {
      const resumed = startRecorderOnSockets(stream);
      if (resumed) {
        // v4.203.0: "fresh" = the warm pair already carried last call's audio,
        // so a NEW pair is handshaking — startDeepgram owns the state/chips.
        const fresh = resumed === "fresh";
        earWakeAtRef.current = Date.now();
        earLastBusyAtRef.current = Date.now();
        earSocketsOpenedAtRef.current = fresh
          ? Date.now()
          : earSocketsOpenedAtRef.current || Date.now();
        if (!fresh) {
          setConnectionState("connected");
          setSttLive(true); // v4.153.0: audio is flowing again.
        }
        setConnectionMessage("Speech detected — reconnecting…");
        sttTrace(fresh ? "idle ear wake: fresh pair" : "idle ear wake: warm recorder resume");
        // Orphan guard: the recorder is streaming, but a call only becomes
        // active if something starts one (auto-detect / autopilot / a press). If
        // nothing ever does, clinic audio is being billed and transcribed while
        // the scoreboard records NO minutes — exactly the v4.99.2 phantom-time
        // bug, only self-inflicted. After 30s of that, go back to KeepAlive-only.
        clearTimeout(earWakeTimerRef.current);
        earWakeTimerRef.current = setTimeout(() => {
          earWakeTimerRef.current = null;
          if (
            !isOrphanedResume({
              isActive: !!(isActiveRef.current || isActiveLiveRef.current),
              resumeAgeMs: Date.now() - earWakeAtRef.current,
            })
          )
            return;
          critLog("warn", "shift ear: woke for speech but no call started — audio back to idle");
          try {
            if (mediaRecorderRef.current?.state !== "inactive") {
              mediaRecorderRef.current.stop();
            }
          } catch (_) {}
          mediaRecorderRef.current = null;
          setSttAudioRecording(false);
          setSttLive(false);
          setConnectionMessage("No call started — ear listening again");
          enterIdleEarRef.current?.();
        }, EAR_ORPHAN_RESUME_MS);
        return;
      }
    }
    // Cold path: sockets died or were rotated into an ear pair — full rebuild
    // from the preserved stream (reuse path, no tab picker, no user gesture).
    // v4.136.0: the wake is visible and logged. If the rebuild then fails (e.g.
    // the share died in a background tab and the picker needs a gesture), the
    // user still knows speech WAS heard and CONNECT is the fix.
    sttTrace("idle ear wake: cold rebuild");
    setSttLive(false);
    setConnectionMessage("Speech detected — press CONNECT if text doesn't resume");
    startRecordingRef.current?.();
  }, [
    stopIdleEar,
    startRecorderOnSockets,
    setSttLive,
    sttTrace,
    speechAutoConnectRef,
    callAutopilotRef,
  ]);

  const wakeFromIdleEarRef = useRef(wakeFromIdleEar);
  wakeFromIdleEarRef.current = wakeFromIdleEar;

  /** Enter idle-ear from stopRecording. Returns false → full disconnect. */
  const enterIdleEar = useCallback(() => {
    // v4.235.3: service stays CONNECTED while the app is open — always keep
    // the socket pair warm after a call (KeepAlive pings only; no recorder;
    // no audio; no billing). Auto-START on speech still needs its own
    // speechAutoConnect / autopilot flag (see wakeFromIdleEar). Stopping
    // start/stop only stops tracking + transcription capture, not the pipe.
    // AssemblyAI exception: it bills session time, so don't hold it idle
    // (original v4.232.0 rule); it reconnects on the next press/speech.
    if (readSttProvider() === 'assemblyai') return false;
    const stream = streamRef.current;
    if (!stream?.active || stream.getAudioTracks().length === 0) return false;
    ensureToneMonitor(stream);
    // A call just ended: start the release clock and hand this idle stretch a
    // fresh re-arm budget (the old one is spent, not carried over).
    earLastBusyAtRef.current = Date.now();
    earRearmsRef.current = 0;
    earLastRearmAtRef.current = 0;
    earSocketsOpenedAtRef.current =
      earSocketsOpenedAtRef.current || Date.now();
    // The pair we are inheriting is the CALL's: its onclose runs the reconnect
    // ladder and lands on `disconnected`, which off-call = the ear went deaf.
    handPairToEar();
    // Stop ONLY the recorder — sockets stay open, no audio leaves the machine.
    try {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
    } catch (_) {}
    mediaRecorderRef.current = null;
    // v4.172.0: the CONNECT watchdog MUST die with the call. It is armed 12s
    // before audio is expected at all, so it routinely outlives a short call —
    // and its verdict on an idle pair ("sockets open, zero audio chunks") is
    // `recorder-rebuild`: it would start streaming clinic audio into the warm
    // pair with NO call running (billed, transcribed, banked as ZERO minutes —
    // the v4.99.2 phantom-time bug self-inflicted) and end in a red TIMEOUT that
    // only a CONNECT press clears. Bumping the attempt id is the existing
    // (v4.170.0) way to make every in-flight connect timer inert at once.
    connectAttemptIdRef.current += 1;
    clearWatchdog();
    // The call path's own 4s pinger has nothing to keep alive either; the idle
    // KeepAlive below owns the sockets from here.
    clearKeepalive();
    setSttAudioRecording(false);
    idleEarActiveRef.current = true;
    setConnectionState("connected");
    // v4.153.0: warm sockets + NO recorder = not live. Without this, CONNECT
    // saw "connected" and started a call that could never transcribe.
    setSttLive(false);
    // Truthful chip text: with neither auto-start flag on, the ear keeps the
    // socket warm but audio waits for a press — it is NOT auto-connecting.
    setConnectionMessage(
      speechAutoConnectRef.current || callAutopilotRef.current
        ? "Idle ear — listening for speech (auto-connect on)"
        : "Shift ear — ready (press CONNECT when the call starts)",
    );
    syncConnectProgress({
      phase: "ready",
      audioStreamReady: true,
      socketsOpen: true,
      socketEn: "open",
      socketEs: usesMultiSocket(languagePairRef.current) ? "skipped" : "open",
      audioChunksSent: false,
    });

    // Deepgram closes a socket after ~10s without audio — KeepAlive every 4s.
    // v4.136.0: worker-backed interval. A hidden tab throttles page timers to
    // ~1/min, which starved the KeepAlive (socket died) AND the VAD (ear
    // went deaf) — the main "fails to detect speech" cause.
    idleKeepAliveRef.current = createUnthrottledInterval(() => {
      if (!idleEarActiveRef.current || connectFlagsRef.current.phase === "connecting") return;
      const multiMode = usesMultiSocket(languagePairRef.current);
      const payload = JSON.stringify({ type: "KeepAlive" });
      // The lanes we actually own. In multi mode there is only one, so a missing
      // second socket must never count as a death.
      const owned = multiMode
        ? [socketRefEn.current]
        : [socketRefEn.current, socketRefEs.current];
      const openCount = owned.filter((ws) => ws?.readyState === 1).length;
      // CONNECTING is NOT dead. A pair mid-handshake used to read as "both
      // sockets gone" — on a slow network (>4s TLS+upgrade) the ear replaced the
      // pair it had just opened, burned the re-arm budget, and gave up with
      // "press CONNECT". Exactly the thing the shift ear exists to avoid.
      const pendingCount = owned.filter((ws) => ws?.readyState === 0).length;
      try {
        owned.forEach((ws) => {
          if (ws?.readyState === 1) ws.send(payload);
        });
      } catch (_) {}
      const now = Date.now();
      const pairAgeMs = now - (earSocketsOpenedAtRef.current || now);
      if (isEarPairDead({ openCount, pendingCount, pairAgeMs })) {
        // Sockets died while idle.
        // v4.172.0 SHIFT EAR: this used to be `stopIdleEar(); closeConnections()`
        // — an off-call socket death, which is NORMAL, reset the whole app to
        // `disconnected`: the ear went deaf (no VAD left), the chip went red, and
        // the only way back was a CONNECT press. That is the "it never detects my
        // speech, I press CONNECT every call" report.
        // Re-opening is free: the re-armed pair never carries audio, so there is
        // no billing and no phantom minutes; a real call pair still gets opened
        // fresh by the press (or by the wake's cold rebuild).
        if (!shiftEarEnabledRef.current) {
          stopIdleEar();
          closeConnections();
          return;
        }
        // Zeroed by releaseEarPair = "we let the pair go on purpose". VAD stays
        // armed; the next wake re-opens. Without this the release would be
        // undone one tick later by its own death branch.
        if (!earSocketsOpenedAtRef.current) return;
        earRearmRef.current?.();
        return;
      }
      if (!shiftEarEnabledRef.current) return;
      const socketAgeMs = pairAgeMs;
      // A pair that has lived a minute proved the network is fine, so the re-arm
      // budget is handed back. Deepgram drops long sessions, and a cap that only
      // empties would leave the ear deaf by mid-afternoon.
      if (shouldRefillRearmBudget({ socketAgeMs, rearms: earRearmsRef.current })) {
        earRearmsRef.current = 0;
      }
      // Release clock runs from the last CALL/speech, not from this tick: an hour
      // of nothing is a shift that is over, and holding a Deepgram stream slot
      // overnight helps nobody. Deepgram documents no ceiling for streaming
      // sessions — what it documents is that sessions get dropped and must be
      // re-initialised, without saying when. So the pair is replaced on a
      // schedule we choose rather than at the moment the load balancer picks.
      // Off-call only: housekeeping never interrupts a live call.
      const action = earSocketAction({
        earActive: true,
        inCall: isCallLive(),
        socketAgeMs,
        idleSinceMs: now - (earLastBusyAtRef.current || now),
      });
      if (action === "rotate") {
        earSocketsOpenedAtRef.current = now;
        openEarPairRef.current?.();
        sttTrace("shift ear: warm pair rotated before it could be dropped");
      } else if (action === "release") {
        releaseEarPairRef.current?.("idle");
      }
    }, 4000);

    // Local VAD (WebAudio RMS) — speech energy never leaves the machine.
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      if (ctx.state === "suspended" && ctx.resume) ctx.resume();
      vadCtxRef.current = ctx;
      const srcNode = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      srcNode.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      vadLoudFramesRef.current = 0;
      const vadTick = () => {
        if (!idleEarActiveRef.current) return;
        if (isSoundboardAudioSuppressed()) {
          vadLoudFramesRef.current = 0;
          return;
        }
        try {
          // v4.136.0 self-checks: a suspended AudioContext yields silence
          // forever, and a dead track makes the ear deaf — surface both
          // instead of silently never firing.
          if (ctx.state === "suspended") {
            ctx.resume?.();
            setConnectionMessage("Idle ear — audio blocked, click the app once");
            return;
          }
          const liveTrack = stream.getAudioTracks()[0];
          if (!liveTrack || liveTrack.readyState !== "live") {
            critLog("warn", "idle ear: audio track ended — closing ear");
            stopIdleEar();
            closeConnections();
            setConnectionMessage("Ear lost — audio share ended. Press CONNECT.");
            return;
          }
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const v = (buf[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / buf.length);
          vadLoudFramesRef.current = updateVadLoudFrames({ rms, prevLoudFrames: vadLoudFramesRef.current });
          if (shouldWakeFromVad(vadLoudFramesRef.current)) wakeFromIdleEarRef.current();
        } catch (_) {}
      };
      vadIntervalRef.current = createUnthrottledInterval(vadTick, 100);
    } catch (e) {
      critLog("warn", "idle ear VAD unavailable", { err: String(e) });
    }

    // v4.235.3: WARM-ON-RETURN. You left >idle-release, or just came back;
    // when the operator returns to the app (window focus / tab visible),
    // re-open the warm pair if it was released. No recorder; no audio;
    // no call start. No-op mid-call or while the sockets are fine.
    const rewarmOnReturn = () => {
      if (!idleEarActiveRef.current || isCallLive()) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const anyOpen = socketRefEn.current?.readyState === 1 || socketRefEs.current?.readyState === 1;
      const anyConnecting = socketRefEn.current?.readyState === 0 || socketRefEs.current?.readyState === 0;
      if (anyOpen || anyConnecting) return;
      if (!earSocketsOpenedAtRef.current) {
        earLastBusyAtRef.current = Date.now();
        earRearmsRef.current = 0;
        openEarPairRef.current?.();
        return;
      }
      // sockets died but flag still set: trigger re-arm
      openEarPairRef.current?.();
    };
    if (earReturnHandlerRef.current) {
      try { window.removeEventListener("focus", earReturnHandlerRef.current); } catch (_) {}
      try { document.removeEventListener("visibilitychange", earReturnHandlerRef.current); } catch (_) {}
    }
    earReturnHandlerRef.current = rewarmOnReturn;
    window.addEventListener("focus", rewarmOnReturn);
    document.addEventListener("visibilitychange", rewarmOnReturn);
    return true;
  }, [speechAutoConnectRef, callAutopilotRef, ensureToneMonitor, stopIdleEar, syncConnectProgress, closeConnections, critLog, setSttLive, clearWatchdog, clearKeepalive, handPairToEar]);
  enterIdleEarRef.current = enterIdleEar;
  // ────────────────────────────────────────────────────────────────────────

  const stopRecording = useCallback(() => {
    // v4.92.0: idle ear — between calls keep Deepgram sockets warm (KeepAlive
    // only, NO audio sent = no tokens) and listen locally for speech to
    // auto-start the next call. Falls back to full disconnect when idle-ear
    // is off or the stream is gone. Stream tracks stay preserved either way.
    isActiveRef.current = false;
    lastStopAtRef.current = Date.now(); // v4.235.3: 10s refractory — call-end chimes can't restart
    providerFallbackRef.current = null; // v4.235.5: next call can choose provider again
    turnWordsBaseRef.current = 0;
    currentTurnIdRef.current = null;
    endSttSession();
    // v4.201.0: compare v1 vs v2 loss if shadow mode is enabled
    if (readLedgerShadowSwitch() && shadowLedgerRef.current?.segments?.length > 0) {
      try {
        const v1Rows = captionEngineRef.current?.finals || [];
        const lostWords = ledgerLoss(shadowLedgerRef.current, v1Rows);
        const v2Rows = bubblesFrom(shadowLedgerRef.current, { pair: languagePairRef.current });
        const v2Loss = ledgerLoss(shadowLedgerRef.current, v2Rows);
        catLog('[Ledger:shadow] call end summary', {
          segments: shadowLedgerRef.current.segments.length,
          v1FinalRows: v1Rows.length,
          v2Rows: v2Rows.length,
          v1LostWords: lostWords.length,
          v1LostList: lostWords.slice(0, 20),
          v2LostWords: v2Loss.length,
        });
      } catch (err) {
        catWarn('[Ledger:shadow] summary error', err);
      }
    }
    if (!enterIdleEar()) {
      closeConnections();
    }
    // v4.133.0 SAFETY (ER incident 2026-09-19): this used to call
    // resetCaptionEngine() + clearCaptions(). It runs on stream-end, stuck
    // audio and guard stops — i.e. BEFORE SessionContext seals the last-call
    // archive — so the transcript was wiped with nothing to recover.
    // Stopping audio must never destroy text: SessionContext.stopSession seals
    // first (and HIPAA grace decides when to actually clear).
  }, [enterIdleEar, closeConnections]);

  const stopRecordingRef = useRef(stopRecording);
  stopRecordingRef.current = stopRecording;

  const bindStreamLifecycle = useCallback((stream, source) => {
    streamSourceRef.current = source;
    const onStreamEnded = () => {
      // Safe-switch guard: only stop the active Deepgram pipeline
      // if the ended tracks belong to the current MediaStream.
      if (streamRef.current !== stream) return;
      const wasActive = isActiveRef.current || connectFlagsRef.current.phase === "connecting";
      streamRef.current = null;
      streamSourceRef.current = null;
      stopToneMonitor();
      stopRecordingRef.current();
      if (wasActive) {
        setConnectionState("error");
        setConnectionMessage("Audio share ended — press ZAP or Connect to re-attach.");
      }
    };
    if (source === "tab") {
      const vt = stream.getVideoTracks()[0];
      if (vt) vt.onended = onStreamEnded;
    }
    stream.getAudioTracks().forEach((track) => {
      track.onended = onStreamEnded;
    });
  }, [stopToneMonitor]);

  const beginStream = useCallback(
    (stream, source) => {
      // v4.148.0: a brand-new session (fresh stream acquired) starts with a
      // full stall-retry budget. Deliberately NOT reset in startRecording /
      // resetConnectProgress — reconnectStream reaches those, and a reset
      // there would turn the 3-try budget into a 12s Zap loop.
      connectStallRetriesRef.current = 0;
      const audioTrackCount = stream.getAudioTracks().length;

      const audioTracks = stream.getAudioTracks();
      // v4.153.0: a track that is present but already ended is NOT audio.
      // Opening sockets onto it produced "connected" + zero sound, forever.
      const deadTrack = audioTracks.find((t) => t.readyState && t.readyState !== "live");
      if (audioTrackCount === 0 || deadTrack) {
        const msg = deadTrack
          ? "The audio share ended before Deepgram could start. Press CONNECT and share the tab again."
          : "No audio track was detected. Make sure your selected tab or microphone includes audio, then press Connect again.";
        critLog("error", "beginStream: no usable audio track", { source, deadTrack: !!deadTrack });
        setConnectionState("error");
        setConnectionMessage(msg);
        syncConnectProgress({ phase: "error", lastError: msg });
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch (_) {}
        });
        return false;
      }
      streamRef.current = stream;
      isActiveRef.current = true;
      ensureToneMonitor(stream); // v4.98.0: log-only ring/bell listener (autopilot)
      setAttachedAudioSourceMode(source);
      bindStreamLifecycle(stream, source);
      syncConnectProgress({ audioStreamReady: true, phase: "connecting" });
      if (!startDeepgram(stream)) {
        isActiveRef.current = false;
        return false;
      }
      // Source-specific “audio attached” flags (used by UI).
      if (source === "tab") {
        setTabStreamReady(true);
        setCableStreamReady(false);
        try {
          sessionStorage.setItem(TAB_STREAM_READY_KEY, "1");
        } catch {}
      } else if (source === "virtualCable") {
        setTabStreamReady(false);
        setCableStreamReady(true);
      } else {
        // Physical mic: keep this legacy behavior.
        setTabStreamReady(false);
        setCableStreamReady(false);
      }
      setVirtualCableFailure(null);
      return true;
    },
    [bindStreamLifecycle, startDeepgram, critLog, ensureToneMonitor],
  );

  const startRecording = useCallback(async () => {
    try {
      connectAttemptIdRef.current += 1;
      // v4.170.0: an explicit press always gets a FULL self-heal budget. The
      // budgets used to be refilled only in beginStream (brand-new stream), so
      // reusing a live tab — the normal second CONNECT of a session — kept a
      // budget burned by the first attempt and silently refused to recover.
      connectStallRetriesRef.current = 0;
      connectRecorderRetriesRef.current = 0;
      resetConnectProgress();
      clearWatchdog();
      setConnectionState("connecting");
      // v4.224.0: stop the idle ear BEFORE awaiting stream capture so its 4s
      // KeepAlive / 100ms VAD tick cannot reset connectionState to disconnected
      // while the browser tab-share picker is open.
      try {
        stopIdleEarRef.current?.();
      } catch (_) {}
      // Mic mode wins over persisted VB-Cable — UI 🎤 must match STT path.
      // v4.151.1: ONE resolver decides the route for every connect attempt.
      // Mic mode must win here (v4.84 regression: it did not, so CONNECT
      // opened a tab picker / VB and Deepgram never started).
      const source = resolveSttSource({
        micTestMode: micTestModeRef.current,
        audioSourceMode: readAudioSourceMode(),
      });
      const useMic = source === "mic";


      // REUSE EXISTING STREAM IF AVAILABLE AND ACTIVE (same source type)
      // v4.153.0: the old check trusted `active && tracks>0`. A stream can be
      // alive and silent (share ended, all tracks muted) — reusing it opened
      // sockets to nothing, which is how "I pressed CONNECT and got no text"
      // used to happen silently. isReusableStream is now the only judge.
      const reusable = isReusableStream(streamRef.current, source, streamSourceRef.current);
      if (reusable.ok) {
        setConnectionMessage(
          source === "virtualCable"
            ? "Reusing Virtual Cable..."
            : useMic
              ? "Reusing Microphone..."
              : "Reusing Tab Audio...",
        );
        isActiveRef.current = true;
        setAttachedAudioSourceMode(source);
        if (source === "virtualCable") {
          setTabStreamReady(false);
          setCableStreamReady(true);
        } else if (source === "tab") {
          setCableStreamReady(false);
          setTabStreamReady(true);
          try {
            sessionStorage.setItem(TAB_STREAM_READY_KEY, "1");
          } catch {}
        } else {
          // Mic: neither tab nor cable attached (audioAttached reads micTestMode).
          setTabStreamReady(false);
          setCableStreamReady(false);
        }
        if (!startDeepgram(streamRef.current)) {
          isActiveRef.current = false;
          return false;
        }
        return true;
      }
      if (streamRef.current) {
        // v4.153.0: log + drop the dead stream so nothing can reuse it again.
        critLog("warn", "stale stream discarded", {
          why: reusable.why,
          wanted: source,
          had: streamSourceRef.current,
        });
        streamRef.current = null;
        streamSourceRef.current = null;
      }

      setConnectionMessage(
        source === "virtualCable"
          ? "Requesting Virtual Cable..."
          : useMic
            ? "Requesting Microphone..."
            : "Requesting Tab Audio...",
      );
      const stream = await acquireAudioStreamForSource(source);
      const ok = beginStream(stream, source);
      if (!NEVER_AUTO_FALLBACK_TO_PHYSICAL_MIC && !ok && source === "tab" && !micTestModeRef.current && hasSelectedMicDevice()) {
        // Tab capture didn't yield usable audio — switch to mic mode so `audioAttached` can unblock STT.
        setConnectionState("connecting");
        setConnectionMessage("No tab audio detected — falling back to microphone...");
        resetConnectProgress();
        clearWatchdog();
        setMicTestMode(true);
        const micStream = await acquireAudioStreamForSource("mic");
        return beginStream(micStream, "mic");
      }
      return ok;
    } catch (err) {
      catError("[STT:stream] Capture error:", err);
      const attemptedSource = resolveSttSource({
        micTestMode: micTestModeRef.current,
        audioSourceMode: readAudioSourceMode(),
      });

      if (attemptedSource === "tab") {
        const tabErr = classifyTabCaptureError(err);
        // v4.153.0: every failed tab connect leaves a one-step way out. A dead
        // end mid-call is how you end up with NO transcription and no idea.
        const withExit = (m) => `${m} — no tab? press M (mic) then CONNECT.`;
        if (isTabCaptureUserCancel(err)) {
          const msg = withExit(tabErr.message);
          // Clean the attempt up (timers, isActive) then SHOW the state — the
          // old path reset to "disconnected", which rendered nothing at all.
          abortConnectAttempt(msg);
          setConnectionState("error");
          critLog("warn", "tab capture cancelled by user", { source: attemptedSource });
          recordLastConnect(
            buildConnectSummary({ source: attemptedSource, ok: false, reason: msg }),
          );
          return false;
        }
        if (!NEVER_AUTO_FALLBACK_TO_PHYSICAL_MIC && tabErr.suggestMicFallback) {
          try {
            setConnectionState("connecting");
            setConnectionMessage("Tab capture unavailable — trying microphone...");
            resetConnectProgress();
            clearWatchdog();
            setMicTestMode(true);
            const micStream = await acquireAudioStreamForSource("mic");
            const ok = beginStream(micStream, "mic");
            return ok;
          } catch (_) {
            // Fall through to tab-specific message below.
          }
        }
        const tabMsg = withExit(tabErr.message);
        setConnectionState("error");
        setConnectionMessage(tabMsg);
        syncConnectProgress({ phase: "error", lastError: tabMsg });
        recordLastConnect(
          buildConnectSummary({
            source: attemptedSource,
            ok: false,
            reason: tabMsg,
            closeCode: err?.name || null,
          }),
        );
        return false;
      }

      if (attemptedSource === "virtualCable") {
        const ui = buildVirtualCableFailureUiState(err);
        setVirtualCableFailure(ui);
        setConnectionState("error");
        setConnectionMessage(ui.message);
        syncConnectProgress({ phase: "error", lastError: ui.message });
        return false;
      }

      const msg = attemptedSource === "mic"
        ? "Microphone capture failed. Allow mic access in the browser, then press CONNECT."
        : classifyTabCaptureError(err).message;
      setConnectionState("error");
      setConnectionMessage(msg);
      syncConnectProgress({ phase: "error", lastError: msg });
      return false;
    }
  }, [beginStream, startDeepgram, clearWatchdog, setMicTestMode, resetConnectProgress, abortConnectAttempt]);

  startRecordingRef.current = startRecording; // idle-ear wake path (v4.92.0)

  // Force re-open picker (tab) or re-request mic (double-tap connect).
  const startRecordingFresh = useCallback(async () => {
    try {
      connectAttemptIdRef.current += 1;
      connectStallRetriesRef.current = 0;
      connectRecorderRetriesRef.current = 0;
      clearWatchdog();
      // v4.151.1: ONE resolver decides the route for every connect attempt.
      // Mic mode must win here (v4.84 regression: it did not, so CONNECT
      // opened a tab picker / VB and Deepgram never started).
      const source = resolveSttSource({
        micTestMode: micTestModeRef.current,
        audioSourceMode: readAudioSourceMode(),
      });
      const useMic = source === "mic";
      closeConnections();
      stopStreamTracks();
      resetConnectProgress();
      setConnectionState("connecting");
      try {
        stopIdleEarRef.current?.();
      } catch (_) {}
      setConnectionMessage(
        useMic
          ? "Requesting Microphone (fresh)..."
          : source === "virtualCable"
            ? "Requesting Virtual Cable (fresh)..."
            : "Requesting Tab Audio (fresh)...",
      );
      if (source === "tab") {
        // Force "tab needs reconnect" UX until we successfully reacquire a stream.
        setTabStreamReady(false);
        try {
          sessionStorage.setItem(TAB_STREAM_READY_KEY, "0");
        } catch {}
      } else if (source === "virtualCable") {
        setCableStreamReady(false);
      }

      setConnectionMessage(
        source === "virtualCable"
          ? "Requesting Virtual Cable..."
          : useMic
            ? "Requesting Microphone..."
            : "Requesting Tab Audio...",
      );
      const stream = await acquireAudioStreamForSource(source);
      const ok = beginStream(stream, source);
      if (!NEVER_AUTO_FALLBACK_TO_PHYSICAL_MIC && !ok && source === "tab" && !micTestModeRef.current && hasSelectedMicDevice()) {
        // Tab capture didn't yield usable audio — switch to mic mode so `audioAttached` can unblock STT.
        setConnectionState("connecting");
        setConnectionMessage("No tab audio detected — falling back to microphone...");
        resetConnectProgress();
        clearWatchdog();
        setMicTestMode(true);
        const micStream = await acquireAudioStreamForSource("mic");
        return beginStream(micStream, "mic");
      }
      return ok;
    } catch (err) {
      catError("[STT:stream] Capture error:", err);
      const attemptedSource = resolveSttSource({
        micTestMode: micTestModeRef.current,
        audioSourceMode: readAudioSourceMode(),
      });

      if (attemptedSource === "tab") {
        const tabErr = classifyTabCaptureError(err);
        // v4.153.0: every failed tab connect leaves a one-step way out. A dead
        // end mid-call is how you end up with NO transcription and no idea.
        const withExit = (m) => `${m} — no tab? press M (mic) then CONNECT.`;
        if (isTabCaptureUserCancel(err)) {
          const msg = withExit(tabErr.message);
          // Clean the attempt up (timers, isActive) then SHOW the state — the
          // old path reset to "disconnected", which rendered nothing at all.
          abortConnectAttempt(msg);
          setConnectionState("error");
          critLog("warn", "tab capture cancelled by user", { source: attemptedSource });
          recordLastConnect(
            buildConnectSummary({ source: attemptedSource, ok: false, reason: msg }),
          );
          return false;
        }
        if (!NEVER_AUTO_FALLBACK_TO_PHYSICAL_MIC && tabErr.suggestMicFallback) {
          try {
            setConnectionState("connecting");
            setConnectionMessage("Tab capture unavailable — trying microphone...");
            resetConnectProgress();
            clearWatchdog();
            setMicTestMode(true);
            const micStream = await acquireAudioStreamForSource("mic");
            const ok = beginStream(micStream, "mic");
            return ok;
          } catch (_) {
            // Fall through to tab-specific message below.
          }
        }
        const tabMsg = withExit(tabErr.message);
        setConnectionState("error");
        setConnectionMessage(tabMsg);
        syncConnectProgress({ phase: "error", lastError: tabMsg });
        recordLastConnect(
          buildConnectSummary({
            source: attemptedSource,
            ok: false,
            reason: tabMsg,
            closeCode: err?.name || null,
          }),
        );
        return false;
      }
      if (attemptedSource === "virtualCable") {
        const ui = buildVirtualCableFailureUiState(err);
        setVirtualCableFailure(ui);
        setConnectionState("error");
        setConnectionMessage(ui.message);
        syncConnectProgress({ phase: "error", lastError: ui.message });
        return false;
      }

      const msg = attemptedSource === "mic"
        ? "Microphone capture failed. Allow mic access in the browser, then press CONNECT."
        : classifyTabCaptureError(err).message;
      setConnectionState("error");
      setConnectionMessage(msg);
      syncConnectProgress({ phase: "error", lastError: msg });
      return false;
    }
  }, [beginStream, closeConnections, stopStreamTracks, clearWatchdog, setMicTestMode, resetConnectProgress, abortConnectAttempt]);

  /**
   * Safe in-call audio source switching:
   * - Acquire the NEW stream first.
   * - Only if acquisition succeeds do we swap deepgram sockets/MediaRecorder.
   * - If virtual cable fails, the old working stream keeps running.
   *
   * This avoids the “stop audio first, then fail” transcript loss risk.
   */
  const switchAudioSourceModeSafely = useCallback(
    async (requestedMode) => {
      const targetSource =
        requestedMode === AUDIO_SOURCE_MODE_VIRTUAL_CABLE
          ? "virtualCable"
          : "tab";

      const oldStream = streamRef.current;
      const oldSource = streamSourceRef.current;

      if (oldStream?.active && oldSource === targetSource) return true;

      // Clear warning only if we’re trying another route.
      if (targetSource !== "virtualCable") setVirtualCableFailure(null);

      let newStream;
      try {
        newStream = await acquireAudioStreamForSource(targetSource);
      } catch (err) {
        if (targetSource === "virtualCable") {
          setVirtualCableFailure(buildVirtualCableFailureUiState(err));
        }
        return false;
      }

      // Validate audio tracks exist before swapping deepgram.
      const audioTrackCount = newStream.getAudioTracks?.().length ?? 0;
      if (audioTrackCount === 0) {
        try {
          newStream.getTracks?.().forEach((t) => t.stop());
        } catch (_) {}
        if (targetSource === "virtualCable") {
          setVirtualCableFailure(
            buildVirtualCableFailureUiState(new Error("No audio tracks detected")),
          );
        }
        return false;
      }

      // Swap: close old deepgram pipeline and start the new one.
      // Then stop the old MediaStream tracks after the new pipeline is running.
      closeConnections();
      const ok = beginStream(newStream, targetSource);
      if (!ok) return false;

      try {
        oldStream?.getTracks?.().forEach((t) => {
          try {
            t.stop();
          } catch (_) {}
        });
      } catch (_) {}

      return true;
    },
    [beginStream, closeConnections],
  );

  const reconnectStream = useCallback((why) => {
    // v4.195.0: auto heals pass "auto"; the ZAP button passes a click event.
    const auto = why === "auto";
    critLog("warn", auto ? "auto reconnectStream()" : "manual reconnectStream()");
    noteRunHeal(connectRunRef.current, auto ? "auto" : "zap");
    connectAttemptIdRef.current += 1;
    clearWatchdog();
    reconnectAttemptsRef.current = 0; // Reset manual attempts
    // v4.170.0: a rebuilt pipeline owns a brand-new recorder, so the mid-call
    // rebuild cap (3 per connection) restarts here — otherwise one long day of
    // calls would exhaust it and a later dead recorder would go unrecovered.
    recorderRebuildsRef.current = 0;
    lastRecorderRebuildAtRef.current = 0;
    const oldSockets = [socketRefEn.current, socketRefEs.current]; // v4.206.0
    closeConnections();
    resetConnectProgress();
    setConnectionState("connecting");
    setConnectionMessage("Reconnecting to Deepgram...");
    // v4.195.1: no text yet on the new sockets → no TEXT ✓. Faking "now"
    // painted TEXT ✓ for 30s on a deaf reconnect. QUIET/STUCK run on the
    // message clock, so a zero here can't turn the chip red.
    setLastDataTime(0);
    // v4.206.0: wait for the old pair to really close (0.4–1.5 s), not a fixed 400 ms.
    afterSocketsClosed(oldSockets, () => {
      if (streamRef.current && isActiveRef.current)
        startDeepgram(streamRef.current);
      else {
        // If stream is dead, we need a full restart
        startRecording();
      }
    });
  }, [closeConnections, startDeepgram, startRecording, clearWatchdog, resetConnectProgress, critLog]);

  const toggleLanguage = useCallback(() => {
    setSttLanguage((prev) => {
      const next = prev === "auto" ? "left" : prev === "left" ? "right" : "auto";
      langModeRef.current = next;
      if (overrideTimeoutRef.current) clearTimeout(overrideTimeoutRef.current);
      if (next !== "auto") {
        overrideTimeoutRef.current = setTimeout(() => {
          setSttLanguage("auto");
          langModeRef.current = "auto";
        }, 30000);
      }
      return next;
    });
  }, []);

  reconnectStreamRef.current = reconnectStream;

  // v4.100.2: auto-Zap — a silent Deepgram stall (connected, audio flowing,
  // but no data) used to leave the app dead until manual ZAP.
  // v4.136.0: "silent" means Deepgram sent NOTHING — empty keepalive Results
  // during dead air count as life, so a quiet stretch can't trigger reconnects.
  // v4.148.1: 65s → 35s. The clock is trustworthy now and the recorder-must-
  // still-be-sending + 120s-cooldown guards stay, so the loop risk that sized
  // the old 65s wait is gone. Rules are the pure, tested shouldAutoZap().
  // v4.195.0: connect reliability — a run opens at call start and closes at
  // the first word (closed in ws.onmessage) or when the call ends wordless.
  useEffect(() => {
    if (isActive) {
      connectRunRef.current = startRun();
      // Speech auto-start: the first word can arrive before isActive commits.
      if (connectFlagsRef.current.transcriptReceived) {
        const run = endRun(connectRunRef, { word: true });
        if (run) catKey(describeRun(run));
      }
      return;
    }
    const run = endRun(connectRunRef);
    if (run) catKey(describeRun(run));
  }, [isActive]);

  const lastAutoZapAtRef = useRef(0);
  const lastDeafHealAtRef = useRef(0);
  const deafHealsRef = useRef(0);
  useEffect(() => {
    if (!isActive) deafHealsRef.current = 0; // new call = fresh heal budget
    if (!isActive || connectionState !== "connected") {
      sttStallRef.current = null;
      setSttStall(null);
      return undefined;
    }
    const connectedAt = Date.now();
    lastTextAtRef.current = Math.max(lastTextAtRef.current, connectedAt);
    const t = setInterval(() => {
      const now = Date.now();
      const flags = connectFlagsRef.current;
      // v4.179.0: say it out loud when transcription is stopped.
      const speakingAgeMs = lastLoudAudioAtRef.current ? now - lastLoudAudioAtRef.current : Infinity;
      const stall = sttStallReason({
        sinceConnectMs: now - connectedAt,
        audioProgressAgeMs: lastAudioProgressAtRef.current ? now - lastAudioProgressAtRef.current : Infinity,
        msgAgeMs: flags.lastDeepgramMessageAt ? now - flags.lastDeepgramMessageAt : Infinity,
        textAgeMs: now - lastTextAtRef.current,
        speakingAgeMs,
      });
      if (sttStallRef.current !== stall) {
        critLog(stall ? "warn" : "info", `stt stall: ${sttStallRef.current || "ok"} -> ${stall || "ok"}`);
        sttStallRef.current = stall;
        setSttStall(stall);
      }
      // 'deaf' = Deepgram answers with empty Results while we talk. A fresh
      // socket is the only self-heal. v4.195.0: own 30s cooldown, max 3 per
      // call (was one per 2 min — a deaf start stayed deaf for minutes).
      if (
        stall === "deaf" &&
        deafHealsRef.current < STT_DEAF_HEAL_MAX &&
        now - lastDeafHealAtRef.current >= STT_DEAF_HEAL_COOLDOWN_MS
      ) {
        deafHealsRef.current += 1;
        lastDeafHealAtRef.current = now;
        lastAutoZapAtRef.current = now; // keep the silent-Zap below from doubling up
        critLog("warn", `auto reconnectStream: speech heard, no words 10s+ (${deafHealsRef.current}/${STT_DEAF_HEAL_MAX})`);
        lastTextAtRef.current = now;
        reconnectStream("auto");
        return;
      }
      const lastMsgAt = flags.lastDeepgramMessageAt || 0;
      const audioProgressAgeMs = now - (lastAudioProgressAtRef.current || 0);
      // v4.170.0: the recorder died mid-call. shouldAutoZap() below correctly
      // refuses to Zap (a socket rebuild cannot fix it), so this case used to
      // sit 'connected' and silent until the operator ZAPed by hand. A
      // MediaRecorder encodes silence too, so 10s with no chunk while we
      // believe we are live = dead recorder. Rebuild it onto the SAME sockets.
      if (
        flags.audioChunksSent &&
        lastAudioProgressAtRef.current > 0 &&
        shouldRebuildRecorder({
          audioProgressAgeMs,
          sinceLastRebuildMs: now - lastRecorderRebuildAtRef.current,
          rebuilds: recorderRebuildsRef.current,
        })
      ) {
        lastRecorderRebuildAtRef.current = now;
        recorderRebuildsRef.current += 1;
        critLog("warn", "rebuilding MediaRecorder: no audio chunk 10s+ mid-call", {
          attempt: recorderRebuildsRef.current,
          audioProgressAgeMs,
        });
        const rebuilt =
          streamRef.current && startRecorderOnSocketsRef.current?.(streamRef.current);
        // v4.203.0: "fresh" = new sockets handshaking; they set their own state.
        if (rebuilt && rebuilt !== "fresh") {
          lastAudioProgressAtRef.current = now;
          setSttLive(true);
          setSttAudioRecording(true);
          setConnectionMessage("Audio capture restarted — keep talking");
        }
      }
      if (
        !shouldAutoZap({
          msgAgeMs: lastMsgAt ? now - lastMsgAt : Infinity,
          audioProgressAgeMs,
          sinceLastZapMs: now - lastAutoZapAtRef.current,
          speakingAgeMs: lastLoudAudioAtRef.current
            ? now - lastLoudAudioAtRef.current
            : Infinity,
        })
      ) {
        return;
      }
      lastAutoZapAtRef.current = now;
      critLog("warn", "auto reconnectStream: Deepgram silent 15s+ while speaking (or 35s+ total)");
      reconnectStream("auto");
    }, 5000);
    return () => clearInterval(t);
  }, [isActive, connectionState, reconnectStream, critLog]);

  useEffect(() => {
    const onPairChange = (e) => {
      languagePairRef.current = e.detail || loadLanguagePair();
      if (isActiveRef.current && streamRef.current) {
        reconnectStreamRef.current?.();
      }
    };
    window.addEventListener(LANG_PAIR_CHANGED_EVENT, onPairChange);
    return () => window.removeEventListener(LANG_PAIR_CHANGED_EVENT, onPairChange);
  }, []);

  useEffect(() => {
    const onLatencyChange = (e) => {
      sttLatencyModeRef.current = e.detail || loadSttLatencyMode();
      if (isActiveRef.current && streamRef.current) {
        reconnectStreamRef.current?.();
      }
    };
    window.addEventListener(STT_LATENCY_CHANGED_EVENT, onLatencyChange);
    return () => window.removeEventListener(STT_LATENCY_CHANGED_EVENT, onLatencyChange);
  }, []);

  // v4.92.0: unmount — release idle-ear resources (VAD context + intervals).
  useEffect(() => () => {
    endSttSession();
    idleEarActiveRef.current = false;
    if (vadIntervalRef.current) clearInterval(vadIntervalRef.current);
    if (idleKeepAliveRef.current) clearInterval(idleKeepAliveRef.current);
    try { vadCtxRef.current?.close(); } catch (_) {}
  }, []);

  return {
    startRecording,
    startRecordingFresh,
    switchAudioSourceModeSafely,
    stopRecording,
    reconnectStream,
    armCaptionCapture,
    captions,
    clearCaptions,
    sttLanguage,
    toggleLanguage,
    connectionState,
    connectionMessage,
    sttLive, // v4.153.0: sockets open AND audio flowing — the only real truth.
    apiKeyRejected,
    connectProgress,
    lastDataTime,
    sttStall, // v4.179.0: null | 'no-audio' | 'no-reply' | 'deaf'
    providerDown, // v4.244.0: null | { provider, message, at } — upstream outage banner
    micTestMode,
    setMicTestMode,
    tabStreamReady,
    cableStreamReady,
    attachedAudioSourceMode,
    virtualCableFailure,
  };
};
