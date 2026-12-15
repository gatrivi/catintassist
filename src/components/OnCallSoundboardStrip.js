/**
 * On-call quick-fire soundboard strip — compact thumbnail gallery.
 * Fires pre-recorded clips via passthrough routing during active calls.
 */
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ACTIONS } from './GreetingsPanel';
import { loadFile, SOUNDBOARD_CHANGED_EVENT } from '../utils/storage';
import {
  readGalleryPicks,
  writeGalleryPicks,
  toggleGalleryPick,
  MAX_GALLERY,
} from '../utils/oncallGallery';
import { useAudioSettings } from '../contexts/AudioSettingsContext';
import { bindAudioToSink, primePlaybackElements, rampVolume } from '../utils/audioRoute';
import { readRouteModePreference, ROUTE_MODE } from '../utils/audioRoutePassthrough';
import { readCallerMonitorProfile, writeCallerMonitor } from '../utils/callerMonitor';
import { OPENER_IDS, openerReadiness } from '../utils/openerReadiness';
import { HEARD_RMS, SILENT_AFTER_MS, failReason, finishPhase, levelBars } from '../utils/greetingSend';
import { logRouteEvent, ROUTE_EVENT } from '../utils/routeDiagnostics';
import { catError } from '../utils/catLog';
import { APP_VERSION } from '../constants/version';
import { getWorkSlot, getSlotAuto, getWorkClockLabel, readSlotOverride, writeSlotOverride, nearestSlotOrder, TIME_SLOTS, WORK_TIMEZONE } from '../utils/workTime';
import { beginSoundboardAudioGuard } from '../utils/soundboardCallGuard';
import { readinessForSlot, soundboardProblemCount } from '../utils/soundboardReadiness';
import { createTestToneUrl } from '../utils/audioSelfTest';

const SIZE_KEY = 'catint_oncall_sb_size';
export const SB_COLLAPSED_KEY = 'catint_oncall_sb_collapsed';
const QUICK_FIRE_MAX = 4;

/** High-use slots for on-call strip — keeps UI compact. */
export const ON_CALL_SLOTS = [
  { actionId: 'greeting_en', dynamic: true },
  { actionId: 'greeting_es', dynamic: true },
  { actionId: 'hold_exc_en', label: 'Hold EN' },
  { actionId: 'hold_exc_es', label: 'Hold ES' },
  { actionId: 'sign_off', label: 'Sign Off' },
  { actionId: 'closer_louder', label: 'Louder' },
  { actionId: 'intake', label: 'Intake' },
];

/**
 * v4.171.0: short names for the original seven, so a 36px tile still reads at a
 * glance. Greetings you add yourself fall back to their full ACTIONS label.
 */
export const GALLERY_LABELS = ON_CALL_SLOTS.reduce(
  (acc, s) => (s.label ? { ...acc, [s.actionId]: s.label } : acc),
  {}
);

const QUICK_LABELS = {
  greeting_en: 'EN',
  greeting_es: 'ES',
  sign_off: 'Sign',
};

export const isKnownActionId = (id) => ACTIONS.some((a) => a.id === id);

/** What a tile shows, in one place: the short override, else the real label. */
export const slotLabelFor = (actionId) => GALLERY_LABELS[actionId] || ACTIONS.find((a) => a.id === actionId)?.label || actionId;

const quickLabelFor = (actionId) => QUICK_LABELS[actionId] || slotLabelFor(actionId);

const readCollapsedPref = (collapsedProp) => {
  if (collapsedProp !== undefined) return collapsedProp;
  try {
    const raw = localStorage.getItem(SB_COLLAPSED_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch { /* ignore */ }
  return true;
};

/** v4.131.0: the slot name shown in the collapsed pill. */
export const SLOT_LABEL = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening' };

/** v4.131.1: the manual picker row — three slots plus "A" (auto/clock). */
export const SLOT_PICKS = [
  { value: 'morning', short: 'AM' },
  { value: 'afternoon', short: 'PM' },
  { value: 'evening', short: 'Eve' },
  { value: null, short: 'A' },
];

const resolveClipKey = (slot, timeOfDay) =>
  slot.dynamic ? `${slot.actionId}_${timeOfDay}` : slot.actionId;

/** v4.171.0: a pick becomes a slot — only `dynamic` differs per greeting. */
const slotFromActionId = (actionId) => ({
  actionId,
  dynamic: !!ACTIONS.find((a) => a.id === actionId)?.dynamic,
});

/**
 * Every clip key the strip holds in memory. ALL greetings, not just the picked
 * ones — the picker has to tell a recorded greeting from an unrecorded one
 * before you add it. ~84 IndexedDB reads once per scan: local, sub-millisecond.
 */
export const galleryScanKeys = () => ACTIONS.flatMap((a) =>
  a.dynamic ? TIME_SLOTS.map((t) => `${a.id}_${t}`) : [a.id]);

export const GALLERY_THUMB_KEYS = () => ACTIONS.map((a) => `thumb_${a.id}`);

/** v4.95.3: preferred slot key, else any saved variant — same rule for tiles and firing. */
const resolveFireKey = (slot, timeOfDay, blobs) => {
  const preferred = resolveClipKey(slot, timeOfDay);
  if (blobs[preferred]) return preferred;
  if (!slot.dynamic) return preferred;
  return nearestSlotOrder(timeOfDay).map((t) => `${slot.actionId}_${t}`).find((k) => blobs[k]) || preferred;
};

/** v4.110.0: icon shown when a non-preferred time-of-day recording fires. */
const VARIANT_ICON = { morning: '☀', afternoon: '🌤', evening: '🌙' };

const readThumbSize = () => {
  try {
    const n = parseInt(localStorage.getItem(SIZE_KEY), 10);
    return Number.isFinite(n) ? Math.min(56, Math.max(28, n)) : 36;
  } catch {
    return 36;
  }
};

export function OnCallSoundboardStrip({ micTestMode = false, collapsed: collapsedProp, onToggleCollapse, onOpenGreetingEditor }) {
  const {
    selectedSinkId,
    outputDevices = [],
    changeSinkId,
    localVolume,
    sinkVolume,
    playClipToSink,
    stopClipToSink,
  } = useAudioSettings();

  const [collapsed, setCollapsed] = useState(() => readCollapsedPref(collapsedProp));
  const [blobs, setBlobs] = useState({});
  // v4.131.0: gates the pill's "missing recording" cue — without it the warning
  // would flash for a frame before the IndexedDB load resolves.
  const [clipsLoaded, setClipsLoaded] = useState(false);
  const [thumbs, setThumbs] = useState({});
  // v4.131.1: the slot in use. Seeded from getWorkSlot(), so a saved manual
  // pick survives a reload and the tiles show the right recording at once.
  const [timeOfDay, setTimeOfDay] = useState(getWorkSlot);
  // v4.131.1: the manual pick (`null` = follow the clock), the pick the clock
  // alone would make (shown in the "A" tooltip) and the shift clock itself.
  const [slotPick, setSlotPick] = useState(readSlotOverride);
  const [autoSlot, setAutoSlot] = useState(getSlotAuto);
  const [workClock, setWorkClock] = useState(getWorkClockLabel);
  const [playingKey, setPlayingKey] = useState(null);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [notice, setNotice] = useState('');
  const [thumbSize, setThumbSize] = useState(readThumbSize);
  // v4.128.0: caller fires are sink-only by default — a parallel local copy
  // plus the old A1→cable loop made every greeting sound twice.
  const [monitorProfile, setMonitorProfile] = useState(readCallerMonitorProfile);
  const monitor = monitorProfile.enabled;
  const monitorVolume = monitorProfile.volume;
  const monitorSinkId = monitorProfile.sinkId;
  const monitorEchoRisk = monitor && !!monitorSinkId && !!selectedSinkId && monitorSinkId === selectedSinkId;
  // v4.171.0: your gallery, your order. The picker edits this in place, so the
  // seven that used to be hardcoded are only a first-run default.
  const [picks, setPicks] = useState(() => readGalleryPicks(isKnownActionId));
  const [pickMode, setPickMode] = useState(false);
  // v4.190.0: what happened to the last press — { phase, label, text, bars }.
  // Shown on the pill itself so it is visible even while collapsed.
  const [send, setSend] = useState(null);
  const [clipResults, setClipResults] = useState({});
  const [problemsOnly, setProblemsOnly] = useState(() => {
    try { return localStorage.getItem('catint_sb_problems_only_v1') === '1'; } catch { return false; }
  });
  const [outputTestPhase, setOutputTestPhase] = useState('idle');
  const sendTimerRef = useRef(null);
  const currentKeyRef = useRef(null);
  const currentSlotRef = useRef(null);
  // v4.171.0: bumped whenever a clip is recorded or deleted anywhere, so the
  // in-memory copy the tiles fire from can never lag the audio.
  const [scanTick, setScanTick] = useState(0);

  const gallerySlots = useMemo(() => picks.map(slotFromActionId), [picks]);
  const outputReady = micTestMode || !!selectedSinkId;
  const problemStates = new Set(['no-file', 'no-output', 'failed']);
  const slotReadiness = gallerySlots.map((slot) => {
    const key = resolveFireKey(slot, timeOfDay, blobs);
    const has = !!blobs[key];
    return { key, readiness: readinessForSlot({ has, outputReady, result: clipResults[key] || null }) };
  });
  const problemCount = slotReadiness.filter((x) => problemStates.has(x.readiness.state)).length;

  const audioRefLocal = useRef(new Audio());
  const audioRefSink = useRef(new Audio());
  const playbackAttemptRef = useRef(0);
  const rampCancelRef = useRef(null);
  const progressRafRef = useRef(null);
  const thumbUrlsRef = useRef([]);
  const playGuardReleaseRef = useRef(null);

  useEffect(() => {
    const tick = () => {
      setTimeOfDay(getWorkSlot());
      setAutoSlot(getSlotAuto());
      setWorkClock(getWorkClockLabel());
    };
    tick();
    const id = setInterval(tick, 60000);
    return () => clearInterval(id);
  }, []);

  // v4.171.0: any recording or delete anywhere in the app re-scans the gallery.
  useEffect(() => {
    const bump = () => setScanTick((n) => n + 1);
    window.addEventListener(SOUNDBOARD_CHANGED_EVENT, bump);
    return () => window.removeEventListener(SOUNDBOARD_CHANGED_EVENT, bump);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const state = {};
      const thumbState = {};
      const urls = [];
      // v4.131.0: dynamic greetings load every time-of-day variant, so the
      // nearest-slot fallback and its pill cue work off their own slot too.
      for (const key of galleryScanKeys()) {
        const b = await loadFile(key);
        if (b && !cancelled) state[key] = b;
      }
      for (const key of GALLERY_THUMB_KEYS()) {
        const thumbBlob = await loadFile(key);
        if (thumbBlob && !cancelled) {
          const url = URL.createObjectURL(thumbBlob);
          urls.push(url);
          thumbState[key.slice('thumb_'.length)] = url;
        }
      }
      if (!cancelled) {
        thumbUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
        thumbUrlsRef.current = urls;
        setBlobs(state);
        setThumbs(thumbState);
        setClipsLoaded(true);
      } else {
        urls.forEach((u) => URL.revokeObjectURL(u));
      }
    })();
    return () => {
      cancelled = true;
      thumbUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      thumbUrlsRef.current = [];
    };
  }, [timeOfDay, scanTick]);

  const flashNotice = (msg) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(''), 3500);
  };

  const testOutput = async () => {
    if (!selectedSinkId || micTestMode || outputTestPhase === 'testing') return;
    clearPlay();
    setOutputTestPhase('testing');
    let known = false;
    let heard = false;
    try {
      const toneUrl = createTestToneUrl(600, 440);
      const toneResp = await fetch(toneUrl);
      const toneBlob = await toneResp.blob();
      const result = await playClipToSink(toneBlob, sinkVolume, {
        clipKey: '__output_test',
        onLevel: (rms) => { known = true; if (rms > HEARD_RMS) heard = true; },
      });
      if (result?.cancelled) setOutputTestPhase('idle');
      else if (!result?.ok) setOutputTestPhase('silent');
      else if (!known) setOutputTestPhase('unmeasured');
      else setOutputTestPhase(heard ? 'heard' : 'silent');
    } catch {
      setOutputTestPhase('silent');
    }
  };

  const stopProgress = () => {
    if (progressRafRef.current) cancelAnimationFrame(progressRafRef.current);
    progressRafRef.current = null;
    setPlaybackProgress(0);
  };

  const trackProgress = useCallback(() => {
    // v4.128.0: clock whichever element is actually playing (sink-only fires
    // leave the local element parked with no src).
    const l = audioRefLocal.current;
    const s = audioRefSink.current;
    const a = (l && l.duration && !l.paused) ? l : s;
    if (a && a.duration) {
      setPlaybackProgress(a.currentTime / a.duration);
    }
    progressRafRef.current = requestAnimationFrame(trackProgress);
  }, []);

  const clearPlay = useCallback((stopSink = true) => {
    playbackAttemptRef.current += 1;
    setPlayingKey(null);
    stopProgress();
    if (playGuardReleaseRef.current) {
      playGuardReleaseRef.current();
      playGuardReleaseRef.current = null;
    }
    if (stopSink) stopClipToSink();
    audioRefLocal.current.pause();
    audioRefSink.current.pause();
    window.__CAT_AUDIO_VOL = 0;
    if (rampCancelRef.current) rampCancelRef.current();
    rampCancelRef.current = null;
  }, [stopClipToSink]);

  useEffect(() => () => {
    playbackAttemptRef.current += 1;
    if (progressRafRef.current) cancelAnimationFrame(progressRafRef.current);
    progressRafRef.current = null;
    if (playGuardReleaseRef.current) {
      playGuardReleaseRef.current();
      playGuardReleaseRef.current = null;
    }
    stopClipToSink();
    audioRefLocal.current.pause?.();
    audioRefSink.current.pause?.();
    window.__CAT_AUDIO_VOL = 0;
    if (rampCancelRef.current) rampCancelRef.current();
    rampCancelRef.current = null;
  }, [stopClipToSink]);

  // v4.190.0: one writer for the press status. SENT clears itself after 5 s;
  // a failure stays until tapped (a 3.5 s flash is missed mid-sentence).
  const recordClipResult = (key, status, reason = '', fix = null) => {
    if (!key) return;
    setClipResults((prev) => ({ ...prev, [key]: { status, reason, fix, at: Date.now() } }));
  };
  const showSend = (next) => {
    window.clearTimeout(sendTimerRef.current);
    setSend(next);
    if (next?.phase === 'sent' && next.key) recordClipResult(next.key, 'sent');
    if (next?.phase === 'failed' && next.key) recordClipResult(next.key, 'failed', String(next.reason || next.text || ''), next.fix || 'retry');
    if (next?.phase === 'sent') sendTimerRef.current = window.setTimeout(() => setSend(null), 5000);
  };
  const failSend = (label, text, key = currentKeyRef.current, slot = currentSlotRef.current, fix = 'retry') =>
    showSend({ phase: 'failed', label, key, slot, fix, reason: text, text: `NOT SENT · ${text}` });

  const fireClip = async (slot) => {
    const key = resolveFireKey(slot, timeOfDay, blobs);
    currentKeyRef.current = key;
    currentSlotRef.current = slot;
    const blob = blobs[key];
    if (!blob) {
      // v4.171.0: this tile used to be `disabled`, so a tap did nothing at all.
      // Say which slot is empty instead — it never reaches a play path.
      const label = slotLabelFor(slot.actionId);
      showSend({
        phase: 'failed',
        key,
        slot,
        label,
        fix: 'record',
        reason: 'No recording for this slot.',
        text: slot.dynamic
          ? `NOT SENT · No ${label} recording for the ${SLOT_LABEL[timeOfDay]} slot`
          : `NOT SENT · No ${label} recording yet`,
      });
      return;
    }

    if (playingKey === key) {
      clearPlay();
      return;
    }
    clearPlay();

    const attempt = ++playbackAttemptRef.current;
    const label = slotLabelFor(slot.actionId);
    if (micTestMode) {
      const url = URL.createObjectURL(blob);
      logRouteEvent(ROUTE_EVENT.PLAY_START, { clipKey: key, routeMode: 'local_speakers', onCall: true, micTestMode: true });
      playGuardReleaseRef.current = beginSoundboardAudioGuard('oncall_strip_local');
      setPlayingKey(key);
      progressRafRef.current = requestAnimationFrame(trackProgress);
      primePlaybackElements(audioRefLocal.current, audioRefSink.current);
      audioRefLocal.current.src = url;
      const onEnd = () => {
        URL.revokeObjectURL(url);
        clearPlay();
        logRouteEvent(ROUTE_EVENT.PLAY_END, { clipKey: key, onCall: true, micTestMode: true });
      };
      audioRefLocal.current.onended = () => {
        onEnd();
        showSend({ phase: 'sent', key, slot, label, text: 'PLAYED locally ✓ (mic test)' });
      };
      audioRefLocal.current.onerror = () => {
        URL.revokeObjectURL(url);
        clearPlay();
        failSend(label, 'local audio playback failed', key, slot, 'retry');
      };
      try {
        await audioRefLocal.current.play();
        rampCancelRef.current = rampVolume(audioRefLocal.current, null, localVolume, 0);
        showSend({ phase: 'onair', key, slot, label, text: 'LOCAL (mic test)' });
      } catch (e) {
        catError('[Soundboard] Local play error:', e);
        logRouteEvent(ROUTE_EVENT.PLAY_FAIL, { clipKey: key, reason: e?.message, micTestMode: true });
        URL.revokeObjectURL(url);
        clearPlay();
        failSend(label, failReason(e), key, slot, /browser blocked audio/i.test(failReason(e)) ? 'click' : 'retry');
      }
      return;
    }

    if (!selectedSinkId) {
      failSend(label, 'no caller output picked — pick VB out (CABLE Input)', key, slot, 'output');
      return;
    }

    const url = URL.createObjectURL(blob);
    const routeMode = readRouteModePreference();
    const usePassthrough = routeMode === ROUTE_MODE.PASSTHROUGH;
    // v4.128.0: sink-only caller fire. The old always-on local copy is what
    // the interpreter heard as greeting #1 (greeting #2 was the A1→cable loop).
    const currentProfile = readCallerMonitorProfile();
    const echoRisk = !!currentProfile.sinkId && !!selectedSinkId && currentProfile.sinkId === selectedSinkId;
    const withMonitor = currentProfile.enabled && !echoRisk;

    logRouteEvent(ROUTE_EVENT.PLAY_START, { clipKey: key, routeMode, onCall: true, withMonitor });
    playGuardReleaseRef.current = beginSoundboardAudioGuard('oncall_strip_sink');
    setPlayingKey(key);
    // v4.190.0 press proof: SENDING until the output meter hears sound.
    const t0 = performance.now();
    let levelKnown = false;
    let heard = false;
    let silentFlagged = false;
    let lastBars = -1;
      showSend({ phase: 'sending', key, slot, label, text: 'SENDING' });
    const onLevel = (rms) => {
      if (attempt !== playbackAttemptRef.current) return;
      levelKnown = true;
      if (rms > HEARD_RMS) heard = true;
      if (!heard && !silentFlagged && performance.now() - t0 > SILENT_AFTER_MS) {
        silentFlagged = true;
          failSend(label, 'SILENT — no sound is reaching the output', key, slot, 'output');
          return;
      }
      const bars = levelBars(rms);
      // A clip with a long silent lead-in recovers from SILENT once sound shows.
      if (heard && bars !== lastBars) {
        lastBars = bars;
          setSend({ phase: 'onair', key, slot, label, text: 'ON AIR', bars });
      }
    };
    progressRafRef.current = requestAnimationFrame(trackProgress);
    primePlaybackElements(withMonitor ? audioRefLocal.current : null, audioRefSink.current);
    if (withMonitor) audioRefLocal.current.src = url;

    let ended = false;
    const onEnd = () => {
      if (ended) return;
      ended = true;
      URL.revokeObjectURL(url);
      clearPlay();
      logRouteEvent(ROUTE_EVENT.PLAY_END, { clipKey: key, onCall: true });
      const done = finishPhase({ levelKnown, heard, secs: (performance.now() - t0) / 1000 });
      if (done.phase === 'failed') failSend(label, done.text, key, slot, 'output');
      else showSend({ label, key, slot, ...done });
    };
    audioRefLocal.current.onended = onEnd;
    audioRefSink.current.onended = onEnd;
    const onPlayErr = () => {
      if (ended) return;
      ended = true;
      URL.revokeObjectURL(url);
      clearPlay();
      failSend(label, 'audio playback failed — check Speaker (CABLE Input)', key, slot, 'output');
    };
    audioRefLocal.current.onerror = onPlayErr;
    audioRefSink.current.onerror = onPlayErr;

    try {
      if (withMonitor) {
        if (currentProfile.sinkId) {
          try { await bindAudioToSink(audioRefLocal.current, currentProfile.sinkId); } catch { /* use default output */ }
        }
        await audioRefLocal.current.play();
        rampCancelRef.current = rampVolume(audioRefLocal.current, null, currentProfile.volume, 0);
      }

      if (usePassthrough) {
        const pt = await playClipToSink(blob, sinkVolume, {
          clipKey: key,
          onProgress: (p) => { if (!withMonitor) setPlaybackProgress(p); },
          onLevel,
        });
        if (pt.cancelled) {
          if (attempt !== playbackAttemptRef.current) return;
          clearPlay(false); // Cancellation must not stop the shared sink's replacement clip.
          if (pt.reason === 'sink_changed') {
            failSend(label, 'output changed mid-clip — press again', key, slot, 'retry');
          } else {
            showSend(null); // you pressed Stop or another greeting
          }
          return;
        }
        if (!pt.ok) {
          if (pt.reason === 'sink_bind_failed') {
            clearPlay();
              failSend(label, 'caller output unavailable (may have changed after reboot) — re-pick Speaker', key, slot, 'output');
              return;
          }
          logRouteEvent(ROUTE_EVENT.FALLBACK_DUAL, { clipKey: key, reason: pt.reason });
          const bound = await bindAudioToSink(audioRefSink.current, selectedSinkId);
          if (bound) {
            audioRefSink.current.src = url;
            await audioRefSink.current.play();
            rampCancelRef.current = rampVolume(withMonitor ? audioRefLocal.current : null, audioRefSink.current, currentProfile.volume, sinkVolume);
          } else {
              clearPlay();
              failSend(label, 'route failed — check Speaker (CABLE Input)', key, slot, 'output');
          }
        } else {
          // Passthrough owns the sink element; close from its completion even
          // when the local monitor copy is also playing (onEnd is idempotent).
          onEnd();
        }
      } else {
        const bound = await bindAudioToSink(audioRefSink.current, selectedSinkId);
        if (!bound) {
            clearPlay();
            failSend(label, 'output device refused — re-pick Speaker (CABLE Input)', key, slot, 'output');
            return;
        }
        audioRefSink.current.src = url;
        await audioRefSink.current.play();
        rampCancelRef.current = rampVolume(withMonitor ? audioRefLocal.current : null, audioRefSink.current, currentProfile.volume, sinkVolume);
      }
    } catch (e) {
      catError('[Soundboard] Play error:', e);
      logRouteEvent(ROUTE_EVENT.PLAY_FAIL, { clipKey: key, reason: e?.message });
      clearPlay();
      const reason = failReason(e);
      failSend(label, reason, key, slot, /browser blocked audio/i.test(reason) ? 'click' : 'retry');
    }
  };

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    if (collapsedProp === undefined) {
      try { localStorage.setItem(SB_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
    }
    onToggleCollapse?.(next);
  };

  // v4.228.0: Alt+1..8 fires strip slots 1..8 anywhere; Escape stops playback.
  const hotkeyRef = useRef({});
  hotkeyRef.current = { gallerySlots, fireClip, playingKey, clearPlay, showSend };
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key >= '1' && e.key <= '8') {
        const slot = hotkeyRef.current.gallerySlots[Number(e.key) - 1];
        if (!slot) return;
        e.preventDefault();
        hotkeyRef.current.fireClip(slot);
      } else if (e.key === 'Escape' && hotkeyRef.current.playingKey) {
        e.preventDefault();
        hotkeyRef.current.clearPlay();
        hotkeyRef.current.showSend(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // v4.131.0: one writer for the caller-monitor pref — the pill control and the
  // expanded checkbox can never drift. fireClip still re-reads it at fire time.
  const applyMonitor = (next, patch = {}) => setMonitorProfile(writeCallerMonitor(next, patch));

  // v4.171.0: one writer for the gallery list — the picker edits the state, the
  // persistence, the re-scan and the notice all hang off this single call.
  const togglePick = (actionId) => {
    const result = toggleGalleryPick(picks, actionId, isKnownActionId);
    if (result.full) {
      flashNotice(`Max ${MAX_GALLERY} greetings on the strip — drop one first`);
      return;
    }
    setPicks(result.picks);
    writeGalleryPicks(result.picks, isKnownActionId);
    if (result.added) setNotice('');
  };

  // v4.131.1: manual slot pick. Persist first (so every caller of workTime obeys
  // it), then switch this strip on the SAME click — tiles and pill move together.
  // `null` clears the key and hands control back to the work clock.
  const pickSlot = (slot) => {
    writeSlotOverride(slot);
    const saved = readSlotOverride(); // junk input normalises to "auto"
    setSlotPick(saved);
    setTimeOfDay(saved || getWorkSlot());
  };

  const playingSlot = playingKey
    ? gallerySlots.find((s) => resolveClipKey(s, timeOfDay) === playingKey)
    : null;
  const playingLabel = playingSlot ? slotLabelFor(playingSlot.actionId) : null;

  // v4.131.0 pill cue: which recording the two dynamic greetings would fire.
  const greetingSlots = gallerySlots.filter((s) => s.dynamic);
  const greetingCues = greetingSlots.map((slot) => {
    const key = resolveFireKey(slot, timeOfDay, blobs);
    return { slot, has: !!blobs[key], variant: key.slice(slot.actionId.length + 1) };
  });
  const fallbackVariants = [...new Set(
    greetingCues.filter((c) => c.has && c.variant !== timeOfDay).map((c) => c.variant)
  )];
  // v4.189.0: one chip per opener (EN/ES), always visible — answers "am I
  // missing an opener?" before you press it, not after the patient yells.
  const openerChips = OPENER_IDS.map((id) => ({
    id,
    ...openerReadiness(id, blobs),
  }));
  // Off-call: open the editor on the first missing slot. Mid-call: just say it.
  const onOpenerChip = (chip) => {
    if (onOpenGreetingEditor) onOpenGreetingEditor(`${chip.id}_${chip.missing[0] || timeOfDay}`);
    else flashNotice(`${chip.text} · fix off-call`);
  };

  return (
    <div
      className={`on-call-soundboard-strip${collapsed ? '' : ' is-expanded'}${playingKey ? ' is-playing-strip' : ''}`}
      data-guide="on-call-soundboard"
      style={{ '--oncall-thumb': `${thumbSize}px` }}
    >
      <button
        type="button"
        className="on-call-sb-toggle"
        onClick={toggle}
        title={`Quick greetings [v${APP_VERSION}]`}
      >
        {collapsed ? '▸' : '▾'} Greetings
        <span className="on-call-sb-slot">· {SLOT_LABEL[timeOfDay]}</span>
        {playingKey && (
          <span className="on-call-sb-live" role="status">
            ▶ {micTestMode ? 'local' : 'LIVE'}{playingLabel ? ` · ${playingLabel}` : ''}
          </span>
        )}
      </button>
      {collapsed && (
        <span className="on-call-sb-quick-group" role="group" aria-label="Quick fire greetings">
          {gallerySlots.slice(0, QUICK_FIRE_MAX).map((slot, idx) => {
            const key = resolveFireKey(slot, timeOfDay, blobs);
            const has = !!blobs[key];
            const action = ACTIONS.find((a) => a.id === slot.actionId);
            const qLabel = quickLabelFor(slot.actionId);
            const isPlaying = playingKey === key;
            return (
              <button
                key={`quick-${slot.actionId}`}
                type="button"
                className={`on-call-sb-quick${action?.lang ? ` lang-${action.lang}` : ''}${isPlaying ? ' is-playing' : ''}${!has ? ' is-missing' : ''}`}
                aria-disabled={!has}
                onClick={() => fireClip(slot)}
                title={`${has ? 'Play' : 'Missing'} ${qLabel} (Alt+${idx + 1})`}
              >
                {isPlaying ? '⏹' : '▶'} {qLabel}
              </button>
            );
          })}
        </span>
      )}
      {(send || notice) && (
        <div
          className={`on-call-sb-send on-call-sb-status${send ? ` is-${send.phase}` : ' is-notice'}`}
          data-guide="on-call-send-status"
          aria-live="polite"
          title={send ? `${send.text} · ${send.label}` : notice}
        >
          <button type="button" className={`on-call-sb-status-text${send ? ` is-${send.phase}` : ' is-notice'}`} onClick={() => { showSend(null); setNotice(''); }}>
            {send ? send.text : notice}
            {send && (send.phase === 'sent' || send.phase === 'failed') && ` · ${send.label}`}
            {send?.phase === 'onair' && (
              <span className="on-call-sb-meter" aria-hidden="true">
                {'▮'.repeat(send.bars || 0)}{'▯'.repeat(5 - (send.bars || 0))}
              </span>
            )}
          </button>
          {send?.phase === 'failed' && send.fix === 'record' && (
            onOpenGreetingEditor ? (
              <button type="button" className="on-call-sb-status-fix" onClick={() => onOpenGreetingEditor(send.key)}>Record</button>
            ) : <span className="on-call-sb-status-hint">Record off-call</span>
          )}
          {send?.phase === 'failed' && send.fix === 'retry' && (
            <button type="button" className="on-call-sb-status-fix" onClick={() => { const slot = send.slot || currentSlotRef.current; if (slot) { showSend(null); fireClip(slot); } }}>Retry</button>
          )}
          {send?.phase === 'failed' && send.fix === 'click' && <span className="on-call-sb-status-hint">Click anywhere, then Retry</span>}
          {send?.phase === 'failed' && send.fix === 'click' && (
            <button type="button" className="on-call-sb-status-fix" onClick={() => { const slot = send.slot || currentSlotRef.current; if (slot) { showSend(null); fireClip(slot); } }}>Retry</button>
          )}
          {send?.phase === 'failed' && send.fix === 'output' && (
            <>
              <button type="button" className="on-call-sb-status-fix" onClick={() => { const slot = send.slot || currentSlotRef.current; if (slot) { showSend(null); fireClip(slot); } }} disabled={!selectedSinkId}>
                Retry
              </button>
              {outputDevices.length > 0 ? (
                <select
                  className="on-call-sb-status-output"
                  value={selectedSinkId || ''}
                  onChange={(e) => changeSinkId?.(e.target.value)}
                  aria-label="Pick caller output"
                >
                  <option value="">Pick output…</option>
                  {outputDevices.map((d, i) => (
                    <option key={d.deviceId || `out-${i}`} value={d.deviceId}>{d.label || `Output ${i + 1}`}</option>
                  ))}
                </select>
              ) : <span className="on-call-sb-status-hint">No outputs found</span>}
            </>
          )}
          <button type="button" className="on-call-sb-status-dismiss" onClick={() => { showSend(null); setNotice(''); }} aria-label="Dismiss">✕</button>
        </div>
      )}
      {/* v4.131.1: manual time-of-day pick — the interpreter's choice beats the
          work clock. A sibling of the pill controls, never inside a button. */}
      <span
        className="on-call-sb-picks"
        data-guide="on-call-slot-pick"
        role="group"
        aria-label="Greeting time of day"
      >
        {SLOT_PICKS.map(({ value, short }) => {
          const active = slotPick === value;
          return (
            <button
              key={short}
              type="button"
              className={`on-call-sb-pick${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => pickSlot(value)}
              title={value
                ? `Play the ${SLOT_LABEL[value]} recording`
                : `Automatic - follows the work clock (${SLOT_LABEL[autoSlot].toLowerCase()} now, ${workClock} ${WORK_TIMEZONE})`}
            >
              {short}
            </button>
          );
        })}
      </span>
      {collapsed && fallbackVariants.map((v) => (
        <span
          key={`variant-${v}`}
          className="on-call-sb-slot-variant"
          title={`No ${SLOT_LABEL[timeOfDay]} recording — this fires the ${SLOT_LABEL[v]} clip`}
        >
          {VARIANT_ICON[v]} using {SLOT_LABEL[v]}
        </span>
      ))}
      {clipsLoaded && openerChips.map((chip) => (
        <button
          key={`opener-${chip.id}`}
          id={`opener-ready-${chip.lang.toLowerCase()}`}
          type="button"
          className={`on-call-sb-opener is-${chip.state}`}
          data-guide="on-call-opener-ready"
          onClick={() => onOpenerChip(chip)}
          title={`${chip.text} [v${APP_VERSION}]`}
          aria-label={chip.text}
        >
          {chip.lang} {chip.glyph}
        </button>
      ))}
      <button
        type="button"
        className={`on-call-sb-hear${monitor ? ' is-on' : ''}`}
        aria-pressed={monitor}
        onClick={() => applyMonitor(!monitor)}
        title={monitor ? `You also hear greetings at ${Math.round(monitorVolume * 100)}%. OFF: caller only.` : 'Hear a quiet local copy of greetings (caller still hears them).'}
      >
        {monitor ? `🔊 ${Math.round(monitorVolume * 100)}%` : '🔇'} Hear
      </button>
      {playingKey && (
        <button
          type="button"
          className="on-call-sb-stop"
          onClick={() => { clearPlay(); showSend(null); }}
          title="Stop the greeting now — patient path goes silent"
        >
          ⏹ Stop
        </button>
      )}
      {!collapsed && (
        <>
          <button
            type="button"
            className={`on-call-sb-problems${problemsOnly ? ' is-on' : ''}`}
            aria-pressed={problemsOnly}
            onClick={() => {
              const nv = !problemsOnly;
              setProblemsOnly(nv);
              try { localStorage.setItem('catint_sb_problems_only_v1', nv ? '1' : '0'); } catch { /* ignore */ }
            }}
            title="Show only greetings that need fixing"
          >
            Problems {problemCount}
          </button>
          <button
            type="button"
            className="on-call-sb-test-output"
            onClick={testOutput}
            disabled={!selectedSinkId || micTestMode || outputTestPhase === 'testing'}
            title="Play a test tone through caller output and check output level"
          >
            {outputTestPhase === 'testing' ? 'Testing output…' : 'Test output'}
          </button>
          {outputTestPhase !== 'idle' && outputTestPhase !== 'testing' && (
            <span className={`on-call-sb-output-test is-${outputTestPhase}`}>
              {outputTestPhase === 'heard' ? 'HEARD ✓' : outputTestPhase === 'silent' ? 'SILENT ✗' : 'UNMEASURED'}
            </span>
          )}
          {!selectedSinkId && <span className="on-call-sb-status-hint">Pick output first</span>}
          {monitor && (
            <span className="on-call-sb-monitor-controls">
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={monitorVolume}
                aria-label="Monitor volume"
                title="Your local copy volume (quiet by default)"
                onChange={(e) => applyMonitor(true, { volume: parseFloat(e.target.value) })}
              />
              <select
                value={monitorSinkId}
                aria-label="Monitor output"
                title="Where you hear the local copy — use headphones, not the caller path"
                onChange={(e) => applyMonitor(true, { sinkId: e.target.value })}
              >
                <option value="">Default speakers</option>
                {outputDevices.map((d, i) => (
                  <option key={d.deviceId || `mon-${i}`} value={d.deviceId}>{d.label || `Output ${i + 1}`}</option>
                ))}
              </select>
              {monitorEchoRisk && (
                <span className="on-call-sb-monitor-warning" title="Same device as caller output — local copy suppressed to avoid echo">
                  ⚠ Same as caller output — local copy off
                </span>
              )}
            </span>
          )}
          <label className="on-call-sb-size" title="Thumbnail size">
            <input
              type="range"
              min="28"
              max="56"
              step="4"
              value={thumbSize}
              onChange={(e) => {
                const n = parseInt(e.target.value, 10);
                setThumbSize(n);
                try { localStorage.setItem(SIZE_KEY, String(n)); } catch { /* ignore */ }
              }}
            />
          </label>
          {!pickMode && (
            <div className="on-call-sb-gallery">
              {gallerySlots.map((slot, idx) => {
                const key = resolveFireKey(slot, timeOfDay, blobs);
                const has = !!blobs[key];
                const action = ACTIONS.find((a) => a.id === slot.actionId);
                const label = slotLabelFor(slot.actionId);
                const lang = action?.lang;
                const thumbUrl = thumbs[slot.actionId];
                const isPlaying = playingKey === key;
                const readiness = readinessForSlot({ has, outputReady, result: clipResults[key] || null });
                if (problemsOnly && !problemStates.has(readiness.state)) return null;
                // v4.110.0: cue when a fallback time-of-day recording is used
                const variantUsed = slot.dynamic && key !== resolveClipKey(slot, timeOfDay)
                  ? key.slice(slot.actionId.length + 1)
                  : null;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`on-call-sb-tile${isPlaying ? ' is-playing' : ''}${!has ? ' is-missing' : ''}${thumbUrl ? ' has-thumb' : ''}`}
                    // v4.171.0: aria-disabled, not disabled — the tap still
                    // explains itself instead of vanishing. No play path here.
                    aria-disabled={!has}
                    onClick={() => fireClip(slot)}
                    style={thumbUrl ? { backgroundImage: `url(${thumbUrl})` } : undefined}
                    title={
                      !has
                        ? `No ${label} recording for the ${SLOT_LABEL[timeOfDay]} slot — tap for options`
                        : micTestMode
                          ? `Play on your speakers/headphones (Alt+${idx + 1})`
                          : `Fire ${label} to patient path (Alt+${idx + 1})`
                    }
                  >
                    {isPlaying && (
                      <span className="on-call-sb-tile-progress" style={{ width: `${playbackProgress * 100}%` }} />
                    )}
                    {lang && <span className={`on-call-sb-lang lang-${lang}`}>{lang.toUpperCase()}</span>}
                    <span className="on-call-sb-kbd" aria-hidden="true">{idx + 1}</span>
                    {!has && <span className="on-call-sb-tile-empty" title="Not recorded for this slot">○</span>}
                    <span
                      className={`on-call-sb-readiness is-${readiness.state}`}
                      title={`${label}: ${readiness.label} — ${readiness.reason}${readiness.fix ? ` Fix: ${readiness.fix}` : ''}`}
                      aria-label={`${readiness.label}: ${label}`}
                    >
                      ●
                    </span>
                    {variantUsed && (
                      <span className="on-call-sb-variant" title={`Using the ${variantUsed} recording`}>
                        {VARIANT_ICON[variantUsed]}
                      </span>
                    )}
                    <span className="on-call-sb-tile-chrome">
                      <span className="on-call-sb-tile-label">{isPlaying ? '⏹' : label}</span>
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                className="on-call-sb-tile on-call-sb-pick-btn"
                onClick={() => setPickMode(true)}
                title="Choose which greetings sit here (up to 8)"
              >
                <span className="on-call-sb-tile-chrome">
                  <span className="on-call-sb-tile-label">⚙</span>
                </span>
              </button>
            </div>
          )}
          {/* v4.171.0: the picker. All 24 greetings, not the seven that used to
              be hardcoded. Lives inside the strip so it is reachable mid-call
              without leaving the call UI. */}
          {pickMode && (
            <div className="on-call-sb-picker" role="dialog" aria-label="Choose on-call greetings">
              <div className="on-call-sb-picker-head">
                <span title="Tap to add or drop. To move one, drop it and add it again in the spot you want.">
                  {picks.length}/{MAX_GALLERY} on the strip
                </span>
                <button type="button" onClick={() => setPickMode(false)}>Done</button>
              </div>
              <div className="on-call-sb-picker-grid">
                {ACTIONS.map((action) => {
                  const on = picks.includes(action.id);
                  // The scan loaded every greeting, so "recorded" is knowable
                  // before you add it — not only for what is already on the row.
                  const recorded = !!blobs[resolveFireKey(slotFromActionId(action.id), timeOfDay, blobs)];
                  return (
                    <button
                      key={action.id}
                      type="button"
                      className={`on-call-sb-chip${on ? ' is-on' : ''}${recorded ? '' : ' is-unrecorded'}`}
                      aria-pressed={on}
                      onClick={() => togglePick(action.id)}
                      title={recorded ? action.label : `${action.label} — nothing recorded for ${SLOT_LABEL[timeOfDay]}`}
                    >
                      {on ? `${picks.indexOf(action.id) + 1}. ` : ''}{slotLabelFor(action.id)}
                      {action.lang && <span className={`on-call-sb-lang lang-${action.lang}`}>{action.lang.toUpperCase()}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default OnCallSoundboardStrip;
