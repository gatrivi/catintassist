/**
 * v4.170.0 — one CONNECT press must end with Deepgram actually transcribing.
 *
 * Live-call failures that each cost the operator a manual ZAP:
 *  1. The idle ear survived a CONNECT press. Its 4s KeepAlive saw "both
 *     sockets dead" (the new pair was still mid-handshake), called
 *     closeConnections() and reset the app to `disconnected` seconds after a
 *     CONNECT press that was about to succeed.
 *  2. Sockets were dropped without CloseStream, so Deepgram kept counting them
 *     as live streams for ~10s. A few presses stacked up to the concurrency
 *     cap and Deepgram answered the NEW sockets with silence.
 *  3. Sockets open + our recorder never emitted a chunk = red TIMEOUT, and a
 *     socket Zap cannot fix a dead MediaRecorder. The 12s watchdog now rebuilds
 *     the recorder on the SAME sockets instead.
 *  4. A recorder that died MID-call: shouldAutoZap() rightly refuses to Zap
 *     (sockets are fine), so nothing recovered it — the app sat 'connected' and
 *     silent for the rest of the call.
 */
import { act, renderHook } from '@testing-library/react';

const mockSession = {
  speechAutoConnect: false,
  isActive: false,
  shiftEarEnabled: true,
  deepgramKey: 'test-key-0123456789',
  trySpeechAutoStart: jest.fn(() => false),
  tryAutopilotStart: jest.fn(() => false),
  updateCaptions: jest.fn(),
};

jest.mock('../contexts/SessionContext', () => ({
  useSession: () => ({
    updateActivity: jest.fn(),
    updateEnglishActivity: jest.fn(),
    isCallDetectionEnabled: false,
    requestHoldIntent: jest.fn(),
    clearHoldIntent: jest.fn(),
    captions: [],
    updateCaptions: (...args) => mockSession.updateCaptions(...args),
    clearCaptions: jest.fn(),
    isCaptionsLoaded: true,
    get isActive() {
      return mockSession.isActive;
    },
    isZombieCall: false,
    isHold: false,
    hipaaGraceActiveRef: { current: false },
    notifySpeechDuringCall: jest.fn(),
    trySpeechAutoStart: (...args) => mockSession.trySpeechAutoStart(...args),
    tryAutopilotStart: (...args) => mockSession.tryAutopilotStart(...args),
    requestAutopilotEnd: jest.fn(),
    armAutopilotFarewell: jest.fn(),
    callAutopilotRef: { current: false },
    get speechAutoConnect() {
      return mockSession.speechAutoConnect;
    },
    get shiftEarEnabled() {
      return mockSession.shiftEarEnabled;
    },
  }),
}));

jest.mock('../utils/deepgramRuntimeKey', () => ({
  getEffectiveDeepgramKey: () => mockSession.deepgramKey,
  getDeepgramKeyInfo: () => ({
    key: mockSession.deepgramKey,
    source: mockSession.deepgramKey ? 'test' : 'none',
    masked: mockSession.deepgramKey ? 'test' : '—',
  }),
  needsUserSuppliedDeepgramKey: () => !mockSession.deepgramKey,
  isValidDeepgramApiKey: (k) => Boolean(k),
}));

import { useDeepgram } from './useDeepgram';
// The shift-ear budget knobs, so the loop test asserts against real numbers.
import { EAR_REARM_MAX, EAR_RELEASE_IDLE_MS } from '../utils/shiftEar';
import { beginSoundboardAudioGuard, resetSoundboardAudioGuard } from '../utils/soundboardCallGuard';

const audioTrack = (over = {}) => ({
  kind: 'audio',
  readyState: 'live',
  muted: false,
  enabled: true,
  stop: jest.fn(),
  addEventListener: jest.fn(),
  removeEventListener: jest.fn(),
  onended: null,
  ...over,
});

const fakeStream = (track = audioTrack()) => ({
  active: true,
  getAudioTracks: () => [track],
  getVideoTracks: () => [],
  getTracks: () => [track],
});

/** WebSocket double: open()/close() drive readyState + handlers by hand. */
class FakeSocket {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = 0; // CONNECTING
    this.sent = [];
    this.closedWith = null;
    FakeSocket.instances.push(this);
  }

  open() {
    this.readyState = 1; // OPEN
    this.onopen?.();
  }

  /** A NETWORK drop: no CloseStream was sent — Deepgram decided to go. */
  die() {
    this.readyState = 3; // CLOSED
    this.onclose?.({ code: 1006, reason: 'network' });
  }

  send(data) {
    this.sent.push(data);
  }

  /** Our own teardown: CloseStream first, then a clean code-1000 close. */
  close(code = 1000, reason = '') {
    this.closedWith = code;
    this.readyState = 3; // CLOSED
    this.onclose?.({ code, reason });
  }

  /** Deepgram frees the stream only if we say goodbye. */
  saidGoodbye() {
    return this.sent.some((m) => String(m).includes('"CloseStream"'));
  }

  /** Any message (even Metadata) proves the pipe is alive. */
  deliverMetadata() {
    this.onmessage?.({ data: JSON.stringify({ type: 'Metadata', channels: 1 }) });
  }

  /** Deliver a transcript payload for testing auto-start vs live captions. */
  deliverTranscript(transcript, { isFinal = true, confidence = 0.95 } = {}) {
    this.onmessage?.({
      data: JSON.stringify({
        type: 'Results',
        is_final: isFinal,
        speech_final: isFinal,
        channel: { alternatives: [{ transcript, confidence, words: [] }] },
      }),
    });
  }
}

class FakeRecorder {
  static instances = [];

  static isTypeSupported() {
    return true;
  }

  constructor(stream) {
    this.stream = stream;
    this.state = 'inactive';
    this.listeners = {};
    FakeRecorder.instances.push(this);
  }

  addEventListener(type, fn) {
    this.listeners[type] = fn;
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
  }

  /** Chrome emits chunks through silence too — silence means a DEAD recorder. */
  emitChunk(bytes = 320) {
    this.listeners.dataavailable?.({
      data: {
        size: bytes,
        type: 'audio/webm',
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(bytes)),
      },
    });
  }
}

let getDisplayMedia;
let oldMediaDevices;
let oldWebSocket;
let oldMediaRecorder;
let oldMediaStream;

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  // v4.177.0: these tests pin the two-socket Deepgram path (one-socket switch OFF).
  localStorage.setItem('catint_stt_provider_v1', 'deepgram');
  localStorage.setItem('catint_stt_one_socket_v1', '0');
  sessionStorage.clear();
  FakeSocket.instances = [];
  FakeRecorder.instances = [];
  mockSession.speechAutoConnect = false;
  mockSession.isActive = false;
  // Opt-in per test: the legacy cases above were written against the pre-4.171
  // behaviour (no ear at all unless auto-connect is on).
  mockSession.shiftEarEnabled = false;
  mockSession.deepgramKey = 'test-key-0123456789';
  getDisplayMedia = jest.fn().mockResolvedValue(fakeStream());
  oldMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: jest.fn().mockResolvedValue(fakeStream()),
      getDisplayMedia,
      enumerateDevices: jest
        .fn()
        .mockResolvedValue([{ kind: 'audioinput', deviceId: 'mic-1', label: 'Mic' }]),
    },
  });
  oldWebSocket = global.WebSocket;
  oldMediaRecorder = global.MediaRecorder;
  oldMediaStream = global.MediaStream;
  global.WebSocket = FakeSocket;
  global.MediaRecorder = FakeRecorder;
  // jsdom has no MediaStream — the audio-only stream is what the recorder eats.
  global.MediaStream = class {
    constructor(tracks) {
      this._tracks = tracks;
      this.active = true;
    }
    getAudioTracks() {
      return this._tracks;
    }
  };
});

afterEach(() => {
  if (oldMediaDevices) Object.defineProperty(navigator, 'mediaDevices', oldMediaDevices);
  else delete navigator.mediaDevices;
  global.WebSocket = oldWebSocket;
  global.MediaRecorder = oldMediaRecorder;
  global.MediaStream = oldMediaStream;
  jest.useRealTimers();
});

/** Press CONNECT, then open only the sockets that press created. */
const pressAndOpen = async (result) => {
  const before = FakeSocket.instances.length;
  let ok;
  await act(async () => {
    ok = await result.current.startRecording();
  });
  const fresh = FakeSocket.instances.slice(before);
  await act(async () => {
    fresh.forEach((s) => s.open());
  });
  return { ok, fresh };
};

describe('CONNECT press vs the idle ear (v4.170.0)', () => {
  it('the ear a press replaces can no longer reset the app to disconnected', async () => {
    mockSession.speechAutoConnect = true;
    const { result } = renderHook(() => useDeepgram());
    await pressAndOpen(result);
    expect(result.current.sttLive).toBe(true);

    // STOP keeps the sockets warm and opens the ear (KeepAlive only = $0).
    await act(async () => {
      result.current.stopRecording();
    });
    expect(result.current.connectionState).toBe('connected');
    expect(result.current.sttLive).toBe(false);

    // CONNECT again, and this time let the OLD ear's 4s KeepAlive fire while
    // the new pair is still mid-handshake (readyState 0). The ear used to see
    // "both sockets dead", call closeConnections() and stamp `disconnected`
    // over an attempt that was about to succeed — the chip lied, and the fix
    // operators learned was press ZAP.
    const before = FakeSocket.instances.length;
    await act(async () => {
      await result.current.startRecording();
    });
    await act(async () => {
      jest.advanceTimersByTime(4500);
    });
    expect(result.current.connectionState).not.toBe('disconnected');

    await act(async () => {
      FakeSocket.instances.slice(before).forEach((s) => s.open());
    });
    expect(result.current.sttLive).toBe(true);
    expect(result.current.connectionState).toBe('connected');
  });

  it('a press leaves only a warm KeepAlive pair on stop (v4.235.3 always connected)', async () => {
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);
    await act(async () => {
      result.current.stopRecording();
    });
    // Each press opens 2 streams. On stop, recorder stops but sockets stay
    // warm (KeepAlive only, no audio, no billing); releasing to the account
    // happens at idle-release / app close / provider that can't hold idle.
    expect(fresh.length).toBe(2);
    expect(fresh.every((s) => !s.saidGoodbye())).toBe(true);
    expect(fresh.every((s) => s.closedWith === null)).toBe(true);
    expect(result.current.sttLive).toBe(false);
  });
});

describe('CONNECT watchdog when our audio never starts (v4.170.0)', () => {
  it('rebuilds the recorder on the live sockets instead of failing red', async () => {
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);
    expect(FakeRecorder.instances).toHaveLength(1);

    await act(async () => {
      jest.advanceTimersByTime(12_000);
    });

    expect(result.current.connectionState).not.toBe('error');
    expect(FakeRecorder.instances).toHaveLength(2);
    // Same sockets: a silent recorder is not a socket fault, so no churn.
    expect(fresh.every((s) => s.readyState === 1)).toBe(true);
  });

  // v4.203.0: a socket that already carried audio must NEVER get a 2nd
  // recorder — its new WebM header mid-stream makes Deepgram deaf (the
  // "every call needs ZAP" bug). A dead recorder mid-call → a FRESH pair.
  it('a recorder that dies mid-call gets a FRESH socket pair (never a 2nd WebM header)', async () => {
    mockSession.isActive = true;
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);
    await act(async () => {
      FakeRecorder.instances[0].emitChunk();
      fresh.forEach((s) => s.deliverMetadata());
    });
    expect(result.current.sttLive).toBe(true);

    // 15s of zero chunks while "connected" — a live recorder encodes silence.
    await act(async () => {
      jest.advanceTimersByTime(15_000);
    });

    // Old pair: closed politely (CloseStream frees the Deepgram slot).
    expect(fresh.every((s) => s.readyState === 3 && s.saidGoodbye())).toBe(true);
    // New pair opens after the reopen gap; the new recorder rides ONLY on it.
    await act(async () => {
      jest.advanceTimersByTime(500);
    });
    const next = FakeSocket.instances.slice(fresh.length).filter((s) => s.readyState === 0);
    expect(next.length).toBeGreaterThan(0);
    await act(async () => {
      next.forEach((s) => s.open());
    });
    expect(FakeRecorder.instances.length).toBeGreaterThan(1);
    const oldSentBefore = fresh.map((s) => s.sent.length);
    await act(async () => {
      FakeRecorder.instances[FakeRecorder.instances.length - 1].emitChunk();
    });
    expect(fresh.map((s) => s.sent.length)).toEqual(oldSentBefore);
    expect(next.some((s) => s.sent.length > 0)).toBe(true);
  });
});

describe('a failing press cannot fail the NEXT press (v4.170.0)', () => {
  it('a close from the previous attempt does not paint an error over a live one', async () => {
    const { result } = renderHook(() => useDeepgram());
    const before = FakeSocket.instances.length;
    await act(async () => {
      await result.current.startRecording();
    });
    // Attempt 1 never handshakes; Deepgram rejects it. onclose schedules the
    // failure on a single global 120ms timer.
    await act(async () => {
      FakeSocket.instances.slice(before).forEach((s) => s.close(1008, 'Unauthorized'));
    });

    // The operator presses CONNECT again BEFORE that timer fires. The old
    // timer did not know which attempt it belonged to, so it failed attempt 2
    // 120ms into a handshake that was about to succeed.
    const second = FakeSocket.instances.length;
    await act(async () => {
      await result.current.startRecording();
    });
    await act(async () => {
      jest.advanceTimersByTime(200);
    });
    expect(result.current.connectionState).not.toBe('error');

    await act(async () => {
      FakeSocket.instances.slice(second).forEach((s) => {
        s.open();
        s.deliverMetadata();
      });
    });
    expect(result.current.sttLive).toBe(true);
    expect(result.current.connectionState).toBe('connected');
  });
});

/**
 * v4.172.0 SHIFT EAR. The claim under test is narrow and cheap to hold: keeping
 * a pair warm off-call must never start the recorder (no audio leaves the
 * machine = $0, no phantom minutes), and an off-call socket death must stop
 * resetting the app to DISCONNECTED.
 */
describe('shift ear keeps one pair warm all shift (v4.172.0)', () => {
  const openFrom = async (from) => {
    await act(async () => {
      FakeSocket.instances.slice(from).forEach((s) => s.open());
    });
  };

  /**
   * Advance real time on a network that ANSWERS: every KeepAlive tick, any socket
   * still mid-handshake completes. Without this a rotated pair sits in
   * CONNECTING forever, which is a different (and separately tested) failure.
   */
  const liveNetworkFor = async (ms) => {
    for (let t = 0; t < ms; t += 4000) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        jest.advanceTimersByTime(4000);
      });
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        FakeSocket.instances.filter((s) => s.readyState === 0).forEach((s) => s.open());
      });
    }
  };

  it('stays connected after STOP with no auto-start flag — and sends no audio', async () => {
    mockSession.shiftEarEnabled = true;
    const { result } = renderHook(() => useDeepgram());
    await pressAndOpen(result);
    expect(result.current.sttLive).toBe(true);
    const recordersAfterConnect = FakeRecorder.instances.length;

    await act(async () => {
      result.current.stopRecording();
    });

    // The pair survives, so the next call starts from an open socket.
    expect(result.current.connectionState).toBe('connected');
    // Nothing is streaming: a warm pair has NO recorder, or clinic chatter would
    // be billed and banked as work that never happened (v4.99.2: 893 minutes).
    expect(FakeRecorder.instances).toHaveLength(recordersAfterConnect);
    expect(result.current.sttLive).toBe(false);
    expect(result.current.connectProgress.audioChunksSent).toBe(false);
  });

  it('re-arms a pair that dies off-call with no operator press', async () => {
    mockSession.shiftEarEnabled = true;
    const { result } = renderHook(() => useDeepgram());
    await pressAndOpen(result);
    await act(async () => {
      result.current.stopRecording();
    });

    const before = FakeSocket.instances.length;
    // A network drop (1006), not our CloseStream: Deepgram decided to go.
    await act(async () => {
      FakeSocket.instances.slice(-2).forEach((s) => s.die());
    });

    expect(FakeSocket.instances.length).toBeGreaterThan(before);
    // The bug this fixes: off-call, the app fell to `disconnected` and went
    // deaf, so the next call needed a CONNECT press.
    expect(result.current.connectionState).toBe('connected');

    // The re-armed pair is a KEEPALIVE pair: opening it must not start audio.
    const recordersBefore = FakeRecorder.instances.length;
    await openFrom(before);
    expect(FakeRecorder.instances).toHaveLength(recordersBefore);
    expect(result.current.sttLive).toBe(false);
  });

  it('gives up honestly after the re-arm budget instead of looping forever', async () => {
    mockSession.shiftEarEnabled = true;
    const { result } = renderHook(() => useDeepgram());
    await pressAndOpen(result);
    await act(async () => {
      result.current.stopRecording();
    });

    const before = FakeSocket.instances.length;
    // Every re-arm leaves a pair that never handshakes (network down), so the
    // next tick dies on it too.
    for (let i = 0; i < EAR_REARM_MAX + 4; i += 1) {
      const live = FakeSocket.instances.slice(before).filter((s) => s.readyState !== 3);
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        live.forEach((s) => s.die());
      });
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        jest.advanceTimersByTime(4000);
      });
    }

    const attempts = FakeSocket.instances.length - before;
    expect(attempts).toBeLessThanOrEqual(EAR_REARM_MAX * 2 + 2);
    expect(result.current.connectionMessage).toMatch(/press CONNECT/i);
  });

  it('hands the pair back after an hour of silence but keeps listening', async () => {
    mockSession.shiftEarEnabled = true;
    const { result } = renderHook(() => useDeepgram());
    await pressAndOpen(result);
    await act(async () => {
      result.current.stopRecording();
    });

    // A healthy network: the pair rotated at 45min handshakes properly, so what
    // is released at the hour is a live socket, not a half-open one.
    await liveNetworkFor(EAR_RELEASE_IDLE_MS + 8000);

    // Socket given back (nothing held overnight) and freed properly: Deepgram
    // stops counting the stream now, not ~10s later.
    expect(FakeSocket.instances.every((s) => s.readyState === 3)).toBe(true);
    expect(FakeSocket.instances.some((s) => s.saidGoodbye())).toBe(true);
    // The EAR is still armed: the next call is a press, not a cold reconnect.
    expect(result.current.connectionState).toBe('connected');
    expect(result.current.connectProgress.socketEn).toBe('skipped');
    expect(result.current.sttLive).toBe(false);
    // And it never streamed: an hour of idle must not bill Deepgram or bank
    // minutes that were not worked (v4.99.2: 893 phantom minutes).
    expect(result.current.connectProgress.audioChunksSent).toBe(false);
  });

  it('a press after a release still gets a working call pair', async () => {
    mockSession.shiftEarEnabled = true;
    const { result } = renderHook(() => useDeepgram());
    await pressAndOpen(result);
    await act(async () => {
      result.current.stopRecording();
    });
    await act(async () => {
      jest.advanceTimersByTime(EAR_RELEASE_IDLE_MS + 8000);
    });

    const { ok } = await pressAndOpen(result);
    expect(ok).toBe(true);
    expect(result.current.sttLive).toBe(true);
    expect(FakeRecorder.instances).toHaveLength(2);
  });
});

describe('CONNECT waits for Deepgram to free the old pair (v4.195.0)', () => {
  it('a press over live sockets opens the new pair only after the 400 ms gap, like ZAP', async () => {
    const { result } = renderHook(() => useDeepgram());
    const { fresh: first } = await pressAndOpen(result);
    const before = FakeSocket.instances.length;
    await act(async () => {
      await result.current.startRecording();
    });
    // Old pair told goodbye, new pair NOT opened in the same tick.
    expect(first.every((s) => s.saidGoodbye())).toBe(true);
    expect(FakeSocket.instances.length).toBe(before);
    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    expect(FakeSocket.instances.length).toBe(before + 2);
  });
});

describe('soundboard playback call guard (v4.223.0)', () => {
  beforeEach(() => {
    resetSoundboardAudioGuard();
    mockSession.isActive = false;
    mockSession.speechAutoConnect = true;
    mockSession.trySpeechAutoStart = jest.fn(() => false);
    mockSession.tryAutopilotStart = jest.fn(() => false);
    mockSession.updateCaptions = jest.fn();
  });

  afterEach(() => {
    resetSoundboardAudioGuard();
  });

  it('suppresses trySpeechAutoStart and tryAutopilotStart off-call while soundboard audio is guarded', async () => {
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);
    const release = beginSoundboardAudioGuard('studio_sink');

    await act(async () => {
      fresh[0].deliverTranscript('Buenos días, soy su intérprete');
    });
    expect(mockSession.trySpeechAutoStart).not.toHaveBeenCalled();
    expect(mockSession.tryAutopilotStart).not.toHaveBeenCalled();

    // Still suppressed during 3s tail cooldown after release
    release();
    await act(async () => {
      fresh[0].deliverTranscript('call is being bridged');
    });
    expect(mockSession.trySpeechAutoStart).not.toHaveBeenCalled();
    expect(mockSession.tryAutopilotStart).not.toHaveBeenCalled();

    // After cooldown expires, incoming speech and autopilot call-start phrases work normally
    await act(async () => {
      jest.advanceTimersByTime(3100);
      fresh[0].deliverTranscript('call is being bridged');
    });
    expect(mockSession.trySpeechAutoStart).toHaveBeenCalledTimes(1);
    expect(mockSession.tryAutopilotStart).toHaveBeenCalledTimes(1);
  });

  it('does NOT drop live-call captions when a greeting is played mid-call (isActive === true)', async () => {
    mockSession.isActive = true;
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);
    const release = beginSoundboardAudioGuard('oncall_strip_sink');

    await act(async () => {
      fresh[0].deliverTranscript('patient speaks during greeting');
      jest.advanceTimersByTime(500);
    });
    release();
    expect(mockSession.updateCaptions).toHaveBeenCalled();
  });
});

describe('CONNECT never gets stuck in DG disconnected (v4.224.0)', () => {
  it('stops idle ear BEFORE awaiting tab picker so expiring ear ticks cannot reset to disconnected', async () => {
    mockSession.shiftEarEnabled = true;
    const { result } = renderHook(() => useDeepgram());
    await pressAndOpen(result);

    // End call -> enters idle/shift ear.
    await act(async () => {
      result.current.stopRecording();
    });
    expect(result.current.connectionState).toBe('connected');

    // Simulate dead previous stream + pending tab picker on next Connect.
    let resolvePicker;
    getDisplayMedia.mockImplementationOnce(
      () => new Promise((res) => { resolvePicker = res; }),
    );
    // Kill the current sockets so if the ear tick still ran it would rearm/close.
    await act(async () => {
      FakeSocket.instances.slice(-2).forEach((s) => s.die());
    });

    // Make the cached stream non-reusable (muted) by pressing startRecordingFresh or ending track.
    const freshPromise = result.current.startRecordingFresh();
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(result.current.connectionState).toBe('connecting');

    await act(async () => {
      resolvePicker(fakeStream());
      await freshPromise;
    });
    const newest = FakeSocket.instances.slice(-2);
    await act(async () => {
      newest.forEach((s) => s.open());
    });
    expect(result.current.connectionState).toBe('connected');
    expect(result.current.sttLive).toBe(true);
  });

  it('startRecording returns false (does not start an active call) when API key is missing', async () => {
    mockSession.deepgramKey = null;
    const { result } = renderHook(() => useDeepgram());
    let ok = true;
    await act(async () => {
      ok = await result.current.startRecording();
    });
    expect(ok).toBe(false);
    expect(result.current.connectionState).toBe('error');
  });

  it('clean code-1000 close during handshake retries instead of hanging silently', async () => {
    const { result } = renderHook(() => useDeepgram());
    const before = FakeSocket.instances.length;
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.connectionState).toBe('connecting');

    // Server closes with 1000 mid-handshake before opening.
    await act(async () => {
      FakeSocket.instances[before].close(1000, '');
    });
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(FakeSocket.instances.length).toBeGreaterThan(before + 2);
  });

  it('mid-call tab stream end transitions to error instead of silent disconnected', async () => {
    const track = audioTrack();
    const stream = fakeStream(track);
    getDisplayMedia.mockResolvedValueOnce(stream);
    const { result } = renderHook(() => useDeepgram());
    await pressAndOpen(result);
    expect(result.current.sttLive).toBe(true);

    await act(async () => {
      track.onended?.();
    });
    expect(result.current.connectionState).toBe('error');
    expect(result.current.connectionMessage).toMatch(/ended/i);
  });
});

describe('Groq quota exhausted auto-fallback (v4.235.5)', () => {
  const groqRateLimit = {
    type: 'Error',
    error: { code: 'groq_rate_limit', message: 'Groq HTTP 429: Rate limit reached... requests per day (RPD): Limit 2000, Used 2000' },
  };

  it('auto-switches Groq → AssemblyAI when key saved; no retry storm', async () => {
    localStorage.setItem('catint_stt_provider_v1', 'groq');
    localStorage.setItem('catint_assemblyai_api_key_v1', 'aai_test_key');
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);
    const groqSocket = fresh.find((s) => s.url.includes('provider=groq'));
    expect(groqSocket).toBeTruthy();
    await act(async () => { groqSocket.onmessage?.({ data: JSON.stringify(groqRateLimit) }); });
    expect(localStorage.getItem('catint_stt_provider_v1')).toBe('assemblyai');
    expect(result.current.connectionMessage).toMatch(/Groq quota exhausted.*AssemblyAI/);
    expect(result.current.connectionState).not.toBe('error'); // call not killed
  });

  it('without an AssemblyAI key it says exactly what unblocks; provider unchanged', async () => {
    localStorage.setItem('catint_stt_provider_v1', 'groq');
    localStorage.removeItem('catint_assemblyai_api_key_v1');
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);
    const groqSocket = fresh.find((s) => s.url.includes('provider=groq'));
    await act(async () => { groqSocket.onmessage?.({ data: JSON.stringify(groqRateLimit) }); });
    expect(localStorage.getItem('catint_stt_provider_v1')).toBe('groq');
    expect(result.current.connectionMessage).toMatch(/AssemblyAI key/);
  });
});

describe('Local Shadow compare (v4.234.0)', () => {
  const shownTexts = () =>
    mockSession.updateCaptions.mock.calls
      .flatMap(([fn]) => {
        try { return (typeof fn === 'function' ? fn([]) || [] : []).map((r) => r.text || ''); } catch (_) { return []; }
      })
      .join(' ');

  it('opens a provider=local companion merged beside primary (v4.235.0)', async () => {
    mockSession.updateCaptions.mockClear();
    mockSession.isActive = true; // capture gate reads isActive via ref synced at mount
    localStorage.setItem('catint_stt_local_shadow_v1', '1');
    localStorage.setItem('catint_stt_provider_v1', 'groq');
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);

    const locals = fresh.filter((s) => s.url.includes('provider=local'));
    const groqs = fresh.filter((s) => s.url.includes('provider=groq'));
    expect(locals).toHaveLength(1);
    expect(groqs.length).toBeGreaterThanOrEqual(1);
    expect(fresh.length).toBe(groqs.length + 1);
    expect(result.current.sttLive).toBe(true);

    // v4.235.0: shadow transcript lands in the SAME merged stream.
    await act(async () => { locals[0].deliverTranscript('hello from local shadow'); });
    expect(shownTexts()).toContain('hello from local shadow');
    const snap = window.__CAT_LOCAL_SHADOW();
    expect(snap.stats.finals).toBe(1);
    expect(snap.shadowSamples).toContain('hello from local shadow');
    // (merged-stream assertions below, after the primary lands)

    // Recorder fan-out reaches the shadow socket too.
    const rec = FakeRecorder.instances[FakeRecorder.instances.length - 1];
    await act(async () => { rec.emitChunk(); });
    expect(locals[0].sent.length).toBeGreaterThan(0);

    // Primary transcript lands right after the local one (consecutive pair).
    await act(async () => { groqs[0].deliverTranscript('hello from groq primary'); });
    const shown = shownTexts();
    expect(shown).toContain('hello from groq primary');
    expect(shown.indexOf('hello from local shadow')).toBeLessThan(shown.indexOf('hello from groq primary'));
    const rows = mockSession.updateCaptions.mock.calls.flatMap(([fn]) => { try { return typeof fn === 'function' ? fn([]) || [] : []; } catch (_) { return []; } });
    const localRow = rows.find((r) => r.text?.includes('local shadow'));
    const groqRow = rows.find((r) => r.text?.includes('groq primary'));
    expect(localRow.provider).toBe('local');
    expect(localRow.id).toMatch(/^local:/);
    expect(groqRow.provider).toBe('groq');
  });

  it('with the switch off there is no companion socket', async () => {
    localStorage.setItem('catint_stt_provider_v1', 'groq');
    const { result } = renderHook(() => useDeepgram());
    const { fresh } = await pressAndOpen(result);
    expect(fresh.some((s) => s.url.includes('provider=local'))).toBe(false);
  });
});
