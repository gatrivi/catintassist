"""
STT gateway — speaks the Deepgram `/v1/listen` WebSocket protocol so the
existing app pipeline (caption engine, VAD, translation) works UNCHANGED,
with three interchangeable backends selected per connection (?provider=)
or by CLI default (--provider):

    Browser ──ws──▶ ws://127.0.0.1:59211/v1/listen?language=multi&provider=groq
                    │
                    ├─ ffmpeg decodes the WebM/Opus mic stream to 16 kHz mono PCM
                    ├─ provider=local      → faster-whisper on this machine (no key)
                    ├─ provider=groq       → Groq Whisper REST, finals only
                    │                        (env GROQ_API_KEY; free ~8h audio/day)
                    └─ provider=assemblyai → AssemblyAI streaming bridge
                                             (env ASSEMBLYAI_API_KEY; billed per
                                              session minute — terminated on close)
                    └─ emits Deepgram-style JSON Results (interim + final)

Run (local):      powershell -ExecutionPolicy Bypass -File scripts\\local-whisper\\run.ps1
Run (groq):       $env:GROQ_API_KEY="..."; ...\\run.ps1 --provider groq
Run (assemblyai): $env:ASSEMBLYAI_API_KEY="..."; ...\\run.ps1 --provider assemblyai
Stop: Ctrl+C
"""

import argparse
import asyncio
import io
import json
import math
import os
import threading
import time
import urllib.error
import urllib.request
import uuid
import wave
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlencode

try:
    import numpy as np
except Exception:  # pragma: no cover - numpy ships with faster-whisper
    print("[gateway] numpy is required. Run the run.ps1 script to install deps.")
    raise

from faster_whisper import WhisperModel

# --- audio constants -------------------------------------------------------
SAMPLE_RATE = 16000
BYTES_PER_SAMPLE = 2  # s16le mono
BYTES_PER_SEC = SAMPLE_RATE * BYTES_PER_SAMPLE

MIN_FINAL_SEC = 0.4      # do not finalize a blip shorter than this (0.6->0.4 v4.233.1: short answers post at first pause)
INTERIM_STEP_SEC = 2.0   # re-draft at most every N seconds of new audio
MAX_BUFFER_SEC = 12.0    # hard finalize so one long turn cannot grow forever
SILENCE_RMS = 260        # int16 RMS below this on the tail = end of utterance
TICK_SEC = 0.15          # how often the transcription loop looks at the buffer (0.4->0.15 v4.233.1: pause seen sooner)
TAIL_SEC = 0.25          # how much recent audio the silence test looks at (0.4->0.25 v4.233.1: pause registers sooner)

PROVIDERS = ("local", "groq", "assemblyai")
DEFAULT_PROVIDER = "assemblyai"  # CLI --provider; per-connection ?provider= wins

MODEL = None                # WhisperModel, loaded eagerly (local) or lazily
MODEL_ARGS = ("large-v3-turbo", "cpu", "int8")
MODEL_LOCK = None           # asyncio.Lock, created inside the running loop
MODEL_LOAD_LOCK = threading.Lock()
EXECUTOR = ThreadPoolExecutor(max_workers=1)    # local whisper: CPU-serial, one at a time
GROQ_EXECUTOR = ThreadPoolExecutor(max_workers=2)  # groq: REST posts — EN/ES sockets in parallel


def executor_for(provider):
    """Local whisper is CPU-bound (serial); Groq posts are network-bound (parallel)."""
    return GROQ_EXECUTOR if provider == "groq" else EXECUTOR


def load_model(size, device, compute):
    try:
        m = WhisperModel(size, device=device, compute_type=compute)
        print(f"[whisper] loaded model '{size}' on {device} ({compute})")
        return m, size
    except Exception as err:
        if size != "small":
            print(f"[whisper] '{size}' failed ({err}); falling back to 'small'")
            m = WhisperModel("small", device=device, compute_type=compute)
            print("[whisper] loaded model 'small'")
            return m, "small"
        raise


def ensure_local_model():
    """Local Whisper model on first use (groq/assemblyai-only runs never load it)."""
    global MODEL
    if MODEL is None:
        with MODEL_LOAD_LOCK:
            if MODEL is None:
                MODEL, _ = load_model(*MODEL_ARGS)
    return MODEL


def tail_rms(buf: bytearray) -> float:
    """RMS of the most recent TAIL_SEC of int16 PCM (0 = silence)."""
    n = len(buf)
    if n < 2:
        return 0.0
    tail_bytes = min(n, int(TAIL_SEC * BYTES_PER_SEC))
    tail_bytes -= tail_bytes % 2
    if tail_bytes < 2:
        return 0.0
    arr = np.frombuffer(bytes(buf[n - tail_bytes:n]), dtype="<i2").astype(np.float32)
    if arr.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(arr * arr)))


def _conf_from_logprobs(logprobs):
    if not logprobs:
        return 0.0
    return max(0.0, min(1.0, math.exp(sum(logprobs) / len(logprobs))))


def transcribe_local(pcm: bytes, lang):
    """pcm: int16 mono 16 kHz bytes. Returns {text, confidence, language}."""
    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    if audio.size == 0:
        return {"text": "", "confidence": 0.0, "language": None}
    segments, info = ensure_local_model().transcribe(
        audio,
        language=lang,                 # None = auto-detect (multi socket)
        beam_size=1,                   # CPU: greedy is fastest
        vad_filter=True,               # drop silence gaps inside the chunk
        condition_on_previous_text=False,
        without_timestamps=True,
    )
    parts = []
    logprobs = []
    for seg in segments:
        t = (seg.text or "").strip()
        if t:
            parts.append(t)
            if seg.avg_logprob is not None:
                logprobs.append(seg.avg_logprob)
    return {
        "text": " ".join(parts).strip(),
        "confidence": _conf_from_logprobs(logprobs),
        "language": getattr(info, "language", None),
    }


# --- Groq backend (chunked REST; finals only — see ticker) ------------------
GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
GROQ_LANG_NAMES = {"english": "en", "spanish": "es"}  # verbose_json echoes names


def pcm_to_wav(pcm: bytes) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(BYTES_PER_SAMPLE)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(pcm)
    return out.getvalue()


def build_groq_multipart(wav_bytes: bytes, lang, model=None):
    """Hand-built multipart body (stdlib only — no requests dep)."""
    model = model or os.environ.get("GROQ_MODEL", "whisper-large-v3-turbo")
    boundary = "----catint" + uuid.uuid4().hex
    parts = []

    def field(name, value):
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        )

    field("model", model)
    field("response_format", "verbose_json")
    field("timestamp_granularities[]", "segment")
    if lang in ("en", "es"):
        field("language", lang)
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
        f'filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode()
        + wav_bytes
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def is_language_mismatch(forced_lang, detected_lang):
    """Forced socket (en/es) but Groq detected the other language.

    Whisper then returns a TRANSLATION of the audio, duplicating (mirrored)
    what the correct-language socket already produces. The app routes by
    socket lane, so accepting it paints mirror bubbles (\"Thank you.\" /
    \"Gracias.\" pairs). Drop the chunk; the matching socket has the original.
    """
    return bool(forced_lang and detected_lang and detected_lang != forced_lang)


def _rms_of(arr) -> float:
    return float(np.sqrt(np.mean(arr * arr))) if arr.size else 0.0


def pcm_rms(pcm: bytes) -> float:
    """RMS of int16 mono PCM (0 = silence)."""
    if len(pcm) < 2:
        return 0.0
    arr = np.frombuffer(pcm[: len(pcm) - (len(pcm) % 2)], dtype="<i2").astype(np.float32)
    return _rms_of(arr)


def pcm_loudest_window_rms(pcm: bytes, win_sec=1.0) -> float:
    """RMS of the loudest `win_sec` window (0.25s hop).

    v4.233.0: the Groq quiet-gate used the WHOLE-chunk average, so a soft
    word inside a mostly-quiet chunk averaged out and was deleted — live
    log 09-12: 109 quiet-drops vs 18 finals. Judge the loudest window.
    """
    if len(pcm) < 2:
        return 0.0
    arr = np.frombuffer(pcm[: len(pcm) - (len(pcm) % 2)], dtype="<i2").astype(np.float32)
    win = int(SAMPLE_RATE * win_sec)
    if arr.size <= win:
        return _rms_of(arr)
    step = max(1, win // 4)
    return max(_rms_of(arr[i:i + win]) for i in range(0, arr.size - win + 1, step))


def is_soft_speech_drop(win_rms: float) -> bool:
    """True when a dropped chunk MIGHT have held soft speech (worth logging).

    v4.233.2: pure room silence (win_rms < SILENCE_RMS) clears silently —
    the ticker proposes a finalize every ~0.6s of silence, and logging
    each one buried the signal (317 lines, all win_rms 0-38, live log).
    Soft speech lives between SILENCE_RMS and the GROQ gate.
    """
    return SILENCE_RMS <= win_rms < GROQ_MIN_RMS


# Below this RMS the chunk is room noise / near-silence — Whisper/Groq REST
# hallucinates the classic subtitle phrases there (\"Thank you\" / \"Gracias\").
# Real phone speech sits far above it; Groq has no VAD param to do this for us.
GROQ_MIN_RMS = 350.0

# v4.235.3: drop segments Whisper itself flags as likely no-speech. On beeps /
# music / silence Groq hallucinates stock phrases ("Thank you.", "Gracias.");
# those usually arrive with high no_speech_prob — don't forward them at all.
GROQ_NO_SPEECH_DROP = 0.6


def filter_no_speech(data):
    """Remove verbose_json segments whose no_speech_prob >= threshold, rebuild
    top-level `text`. No-op when `segments` is missing/empty."""
    segs = data.get("segments")
    if not isinstance(segs, list) or not segs:
        return data
    kept = [s for s in segs if float(s.get("no_speech_prob") or 0.0) < GROQ_NO_SPEECH_DROP]
    if len(kept) == len(segs):
        return data
    out = dict(data)
    out["segments"] = kept
    out["text"] = "".join(str(s.get("text") or "") for s in kept).strip()
    return out


def parse_groq_response(data):
    """Groq verbose_json → the {text, confidence, language} shape the ticker uses."""
    text = (data.get("text") or "").strip()
    raw_lang = data.get("language")
    language = GROQ_LANG_NAMES.get(str(raw_lang).lower(), raw_lang) if raw_lang else None
    logprobs = [
        seg.get("avg_logprob")
        for seg in (data.get("segments") or [])
        if seg.get("avg_logprob") is not None
    ]
    return {"text": text, "confidence": _conf_from_logprobs(logprobs), "language": language}


def resolve_provider_key(query_key, env_name):
    """Key precedence: Settings-pasted (?key=, v4.232.1) → gateway env var."""
    clean = (query_key or "").strip()
    if clean:
        return clean
    return (os.environ.get(env_name) or "").strip() or None


def groq_headers(key, content_type):
    # Groq sits behind Cloudflare, which rejects Python-urllib's default
    # User-Agent with HTTP 403 error 1010 (verified live: a plain product
    # UA gets 401 for a bad key = auth actually reached).
    return {
        "Authorization": f"Bearer {key}",
        "Content-Type": content_type,
        "User-Agent": "catintassist-gateway/1.0",
        "Accept": "application/json",
    }


def post_with_dns_retry(send_once, retries=1, delay_sec=0.7, sleep=time.sleep):
    """Retry once on URLError only.

    Windows DNS fails in bursts (`getaddrinfo failed`); those requests never
    reached Groq, so a retry costs no quota. HTTPError (401/429/403) is a
    real answer — propagate immediately.
    """
    attempt = 0
    while True:
        try:
            return send_once()
        except urllib.error.HTTPError:
            raise
        except urllib.error.URLError:
            attempt += 1
            if attempt > retries:
                raise
            sleep(delay_sec)


def transcribe_groq(pcm: bytes, lang, key=None):
    key = (key or "").strip() or resolve_provider_key(None, "GROQ_API_KEY")
    if not key:
        raise RuntimeError("Groq gateway: no key — paste it in app Settings or set GROQ_API_KEY")
    body, ctype = build_groq_multipart(pcm_to_wav(pcm), lang)

    def send_once():
        req = urllib.request.Request(
            GROQ_URL,
            data=body,
            method="POST",
            headers=groq_headers(key, ctype),
        )
        t0 = time.time()
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8")), round((time.time() - t0) * 1000)

    try:
        data, ms = post_with_dns_retry(send_once)
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")[:300]
        raise RuntimeError(f"Groq HTTP {err.code}: {detail}") from err
    res = parse_groq_response(filter_no_speech(data))
    res["ms"] = ms
    if is_language_mismatch(lang, res.get("language")):
        return {"text": "", "confidence": 0.0, "language": res["language"],
                "dropped_mismatch": True, "ms": ms}
    return res


def transcribe_any(pcm: bytes, lang, provider, key=None):
    if provider == "groq":
        return transcribe_groq(pcm, lang, key)
    return transcribe_local(pcm, lang)


# Groq free tier: 20 requests/min per model. Token bucket (v4.233.1):
# burst 2 posts immediately (back-to-back short turns in conversation),
# then one per GROQ_MIN_INTERVAL_SEC — sustained <=17.6/min, under the cap.
# (Was: rigid 3.4s spacing — the 2nd rapid turn always ate a full wait.)
GROQ_MIN_INTERVAL_SEC = 3.4
GROQ_POST_LOCK = None  # asyncio.Lock, created in main_async
_groq_tokens = 2.0     # bucket starts full: first posts never wait
_groq_last_at = 0.0


def groq_token_step(now, tokens, last_at, interval=GROQ_MIN_INTERVAL_SEC, capacity=2):
    """Pure token-bucket step -> (wait_sec, tokens, last_at). A wait of 0
    spends one token; otherwise tokens keep refilling and the caller
    re-asks after sleeping `wait_sec`."""
    tokens = min(capacity, tokens + max(0.0, now - last_at) / interval)
    if tokens >= 1.0:
        return 0.0, tokens - 1.0, now
    return (1.0 - tokens) * interval, tokens, last_at


async def _pace_groq_post():
    global _groq_tokens, _groq_last_at
    async with GROQ_POST_LOCK:
        while True:
            wait, _groq_tokens, _groq_last_at = groq_token_step(time.time(), _groq_tokens, _groq_last_at)
            if wait <= 0:
                break
            await asyncio.sleep(wait)


async def run_transcribe(pcm: bytes, lang, provider="local", key=None):
    loop = asyncio.get_running_loop()
    if provider == "groq":  # network-bound: parallel posts, paced starts (RPM)
        await _pace_groq_post()
        return await loop.run_in_executor(executor_for(provider), transcribe_any, pcm, lang, provider, key)
    async with MODEL_LOCK:  # CPU whisper: serialize or thrash
        return await loop.run_in_executor(executor_for(provider), transcribe_any, pcm, lang, provider, key)


# --- AssemblyAI streaming bridge -------------------------------------------
AAI_URL = "wss://streaming.assemblyai.com/v3/ws"


def build_aai_url(lang) -> str:
    # v4.246.0: turn silence was provider-default (128 / 1280 ms on the realtime
    # model) — a 1.3s mid-sentence pause ended the turn and opened a new bubble.
    # 300 / 900 ms: snappy endings without chopping short mid-word pauses.
    # v4.247.0: min_end_of_turn_silence_when_confident commits confident turns
    # faster (words sooner) while max_turn_silence still bounds hesitation.
    # Env-overridable per machine.
    params = {
        "speech_model": os.environ.get("ASSEMBLYAI_MODEL", "assemblyai-stt-3-7-realtime"),
        "sample_rate": "16000",
        "encoding": "pcm_s16le",
        "format_turns": "false",
        "language_detection": "true",
        "min_end_of_turn_silence_when_confident": os.environ.get(
            "ASSEMBLYAI_MIN_END_SILENCE_CONFIDENT", "160"
        ),
        "min_turn_silence": os.environ.get("ASSEMBLYAI_MIN_TURN_SILENCE", "300"),
        "max_turn_silence": os.environ.get("ASSEMBLYAI_MAX_TURN_SILENCE", "900"),
    }
    if lang in ("en", "es"):  # single-language steering; multi = native code-switch
        params["language_codes"] = json.dumps([lang])
    return AAI_URL + "?" + urlencode(params)


AAI_CONNECT_ATTEMPTS = 3
AAI_CONNECT_RETRY_SEC = 0.4
PROVIDER_CLOSE_CODE = 1011


async def _aai_open(url, key):
    import websockets
    try:
        return await websockets.connect(url, additional_headers={"Authorization": key})
    except TypeError:  # websockets <14 spells it extra_headers
        return await websockets.connect(url, extra_headers={"Authorization": key})


async def aai_connect(lang, key=None, attempts=AAI_CONNECT_ATTEMPTS, delay=AAI_CONNECT_RETRY_SEC):
    """Connect upstream; retry brief DNS/network blips before giving up."""
    key = (key or "").strip() or resolve_provider_key(None, "ASSEMBLYAI_API_KEY")
    if not key:
        raise RuntimeError("AssemblyAI gateway: no key — paste it in app Settings or set ASSEMBLYAI_API_KEY")
    url = build_aai_url(lang)
    last_err = None
    for i in range(max(1, int(attempts))):
        try:
            return await _aai_open(url, key)
        except Exception as err:
            last_err = err
            print(f"[gateway] AssemblyAI connect attempt {i + 1}/{attempts} failed: {err}")
            if i + 1 < attempts:
                await asyncio.sleep(delay)
    raise last_err


def provider_close_reason(provider, err=""):
    """Short close reason the app can recognise (<=123 bytes, close frame limit)."""
    msg = " ".join(str(err or "unreachable").split())[:70]
    return f"{provider} unreachable: provider_unreachable ({msg})"[:120]


async def flush_and_close(websocket, reason="", code=PROVIDER_CLOSE_CODE, grace=0.06):
    """Let the Error frame reach the browser before the close frame."""
    try:
        await asyncio.sleep(grace)
    except Exception:
        pass
    try:
        await websocket.close(code, reason[:120])
    except Exception:
        pass


def aai_turn_lang(msg):
    """Language reported on this Turn frame, if any (AAI omits it on partials)."""
    return msg.get("language_code") or msg.get("language") or None


def aai_turn_to_result(msg, make_result_fn=None, fallback_lang=None):
    """AssemblyAI Turn message → Deepgram-shaped Results JSON string.

    Word timings arrive in milliseconds; the app expects seconds.
    v4.246.0: `fallback_lang` = last language seen on this socket, so a partial
    without language_code is not labelled English by the app's pair.left default.
    """
    make_result_fn = make_result_fn or make_result
    lang = aai_turn_lang(msg) or fallback_lang
    words = []
    for w in msg.get("words") or []:
        words.append({
            "word": w.get("text", ""),
            "start": (w.get("start") or 0) / 1000,
            "end": (w.get("end") or 0) / 1000,
            "confidence": w.get("confidence") or 0,
            **({"language": lang} if lang else {}),
        })
    confs = [w["confidence"] for w in words if w["confidence"]]
    conf = sum(confs) / len(confs) if confs else 0.0
    start = words[0]["start"] if words else 0
    duration = (words[-1]["end"] - start) if words else 0
    eot = bool(msg.get("end_of_turn"))
    transcript = (msg.get("utterance") if eot and msg.get("utterance") else msg.get("transcript")) or ""
    return make_result_fn(
        transcript, conf, lang,
        is_final=eot, speech_final=eot, start=start, duration=duration, words=words,
        turn_order=msg.get("turn_order"),
        turn_formatted=bool(msg.get("turn_is_formatted")),
    )


def aai_error_text(msg):
    """Extract an error message from an AssemblyAI upstream frame, or None."""
    if not isinstance(msg, dict):
        return None
    if str(msg.get("type") or "").lower() == "error":
        err = msg.get("error")
        if isinstance(err, dict):
            return str(err.get("message") or err).strip() or "AssemblyAI error"
        return str(err or msg.get("message") or "AssemblyAI error").strip()
    if msg.get("error"):
        return str(msg.get("error")).strip()
    return None


def aai_turn_should_forward(msg, last_final_order, last_final_formatted):
    """Drop late cumulative interims / duplicate finals for one turn_order."""
    order = msg.get("turn_order")
    eot = bool(msg.get("end_of_turn"))
    formatted = bool(msg.get("turn_is_formatted"))
    if order is not None and last_final_order == order:
        if not eot:
            return False, last_final_order, last_final_formatted
        if last_final_formatted and not formatted:
            return False, last_final_order, last_final_formatted
        if last_final_formatted and formatted:
            return False, last_final_order, last_final_formatted
    if eot:
        return True, order, formatted
    return True, last_final_order, last_final_formatted


def aai_text_covered(text, last_text, formatted=False, same_turn=False):
    """A non-formatted cumulative Turn already covered by the last send is a resend.

    v4.246.0: only within the SAME turn_order. Comparing against the previous
    turn's final dropped a new turn that opened with a word from it ("No," /
    "Sí." / "Bueno") until it grew longer than the old sentence.
    """
    if formatted or not same_turn:
        return False
    a = " ".join(str(text or "").lower().split())
    b = " ".join(str(last_text or "").lower().split())
    return bool(a) and bool(b) and (a == b or a in b)


# --- protocol helpers --------------------------------------------------------


def make_result(text, confidence, language, is_final, speech_final, start, duration, words=(), turn_order=None, turn_formatted=False):
    """Deepgram Results shape the app already parses."""
    out = {
        "type": "Results",
        "channel": {
            "alternatives": [{
                "transcript": text,
                "confidence": round(float(confidence), 4),
                "words": list(words),
                "languages": [language] if language else [],
            }],
            "detected_language": language,
        },
        "is_final": bool(is_final),
        "speech_final": bool(speech_final),
        "start": round(float(start), 3),
        "duration": round(float(duration), 3),
    }
    if turn_order is not None:
        out["provider_turn_order"] = turn_order
        out["provider_turn_formatted"] = bool(turn_formatted)
    return json.dumps(out)


def parse_query(path):
    """'?language=multi&provider=groq' → {'language': 'multi', 'provider': 'groq'}."""
    out = {}
    if "?" in (path or ""):
        for pair in path.split("?", 1)[1].split("&"):
            if "=" in pair:
                k, v = pair.split("=", 1)
                out[k.strip().lower()] = v.strip()
    return out


def gateway_health(path, default_provider=None):
    """Pure /health payload for plain HTTP GET (v4.245.0). None = not /health."""
    if (path or "").split("?", 1)[0].rstrip("/") != "/health":
        return None
    return {
        "ok": True,
        "service": "catint-stt-gateway",
        "provider": default_provider or DEFAULT_PROVIDER,
        "pid": os.getpid(),
    }


async def process_http_request(connection, request):
    """Answer HTTP GET /health; every other path is a WebSocket upgrade."""
    payload = gateway_health(getattr(request, "path", ""))
    if payload is None:
        return None
    from websockets.datastructures import Headers
    from websockets.http11 import Response
    body = json.dumps(payload).encode("utf-8")
    headers = Headers({
        "Content-Type": "application/json",
        "Content-Length": str(len(body)),
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
    })
    return Response(200, "OK", headers, body)


def max_buffer_for(provider):
    """Hard-finalize cap per provider.

    Groq is finals-only, so its FIRST text waits for this cap (or a silence
    pause). The app's stall watchdog reconnects at ~12s with no words — a
    12s cap + REST latency loses that race every time during continuous
    speech (zero words, reconnect loop). 5s landed the first final at ~6s;
    v4.233.0: 2s — first text at ~3s worst case (pacing permitting).
    """
    return 2.0 if provider == "groq" else MAX_BUFFER_SEC


async def send_error(websocket, message, code=None):
    print(f"[gateway] {message}")
    error = {"message": message}
    if code:
        error["code"] = code
    try:
        await websocket.send(json.dumps({"type": "Error", "error": error}))
    except Exception:
        pass


async def handle(websocket, path_arg=None):
    # --- which language + provider did the app ask for? -----------------------
    path = (path_arg
            or getattr(getattr(websocket, "request", None), "path", None)
            or getattr(websocket, "path", "") or "")
    q = parse_query(path)
    lang_param = (q.get("language") or "multi").lower()
    provider = (q.get("provider") or DEFAULT_PROVIDER or "local").lower()
    if provider not in PROVIDERS:
        provider = "local"
    whisper_lang = lang_param if lang_param in ("en", "es") else None  # multi/auto -> detect
    # v4.232.1: key may arrive from Settings (?key=). Never log the raw path —
    # it can carry the key. Log provider/language/presence only.
    env_name = {"groq": "GROQ_API_KEY", "assemblyai": "ASSEMBLYAI_API_KEY"}.get(provider, "")
    conn_key = resolve_provider_key(q.get("key"), env_name) if env_name else None
    print(f"[conn] open provider={provider} language={whisper_lang or 'auto'} key={'yes' if conn_key else 'no'}")

    if provider == "groq" and not conn_key:
        await send_error(websocket, "Groq gateway: no key — paste it in app Settings (STT source) or set GROQ_API_KEY on the gateway.", "provider_no_key")
        await flush_and_close(websocket, "groq unreachable: provider_unreachable (no key)")
        return
    if provider == "assemblyai" and not conn_key:
        await send_error(websocket, "AssemblyAI gateway: no key — paste it in app Settings (STT source) or set ASSEMBLYAI_API_KEY on the gateway.", "provider_no_key")
        await flush_and_close(websocket, "assemblyai unreachable: provider_unreachable (no key)")
        return

    aai_ws = None
    if provider == "assemblyai":
        try:
            aai_ws = await aai_connect(whisper_lang, conn_key)
        except Exception as err:
            await send_error(websocket, f"AssemblyAI unreachable (upstream): {err}", "provider_unreachable")
            await flush_and_close(websocket, provider_close_reason("assemblyai", err))
            return

    # --- decode the live WebM/Opus stream with ffmpeg -----------------------
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-i", "pipe:0",
        "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", str(SAMPLE_RATE),
        "pipe:1",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )

    buf = bytearray()
    audio_seconds = 0.0            # committed speech seconds (for start/duration)
    last_interim_len = 0
    closed = asyncio.Event()

    async def feed():
        try:
            async for msg in websocket:
                if isinstance(msg, (bytes, bytearray)):
                    try:
                        proc.stdin.write(bytes(msg))
                        await proc.stdin.drain()
                    except Exception as err:
                        # v4.246.0: never die silently — the app needs the Error
                        # + close to show the banner and reconnect.
                        print(f"[gateway] ffmpeg stdin write failed: {err}")
                        if not closed.is_set():
                            await send_error(websocket, f"{provider} audio feed failed: {err}", "provider_unreachable")
                            await flush_and_close(websocket, provider_close_reason(provider, err))
                        break
                else:
                    try:
                        data = json.loads(msg)
                    except Exception:
                        continue
                    if str(data.get("type", "")).lower() == "closestream":
                        # v4.244.1: AssemblyAI streams directly upstream and
                        # finalizes via {"type": "Terminate"} in `finally:`.
                        # Never fall through to run_transcribe (which loaded
                        # local Whisper on CPU on every call STOP).
                        if aai_ws is not None or provider == "assemblyai":
                            break
                        # Flush whatever is still buffered as one final so the
                        # last words before STOP are not lost.
                        if len(buf) >= int(MIN_FINAL_SEC * BYTES_PER_SEC):
                            try:
                                res = await run_transcribe(bytes(buf), whisper_lang, provider, conn_key)
                                if res.get("dropped_mismatch"):
                                    print(f"[groq] dropped mismatch chunk (detected={res.get('language')} socket={whisper_lang or 'auto'})")
                                elif res["text"]:
                                    await websocket.send(make_result(
                                        res["text"], res["confidence"], res["language"],
                                        True, True, audio_seconds, len(buf) / BYTES_PER_SEC,
                                    ))
                            except Exception as err:
                                print(f"[{provider}] close flush error: {err}")
                        break
        except Exception:
            pass
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass

    async def drain_pcm():
        try:
            while True:
                chunk = await proc.stdout.read(8192)
                if not chunk:
                    rc = None
                    try:
                        rc = await asyncio.wait_for(proc.wait(), timeout=1.0)
                    except Exception:
                        pass
                    print(f"[gateway] ffmpeg stdout ended rc={rc} provider={provider}")
                    if aai_ws is not None and not closed.is_set():
                        await send_error(websocket, f"Audio decode ended unexpectedly (ffmpeg rc={rc}). Reconnect.", "provider_unreachable")
                        await flush_and_close(websocket, provider_close_reason(provider, f"ffmpeg ended rc={rc}"))
                    break
                if aai_ws is not None:  # assemblyai: stream straight upstream (no unbounded buf)
                    try:
                        await aai_ws.send(chunk)
                    except Exception as err:
                        # v4.246.0: a dead upstream send used to `break` here and
                        # the call kept running with no audio reaching the provider
                        # (half the speech missing, no banner). Surface + close.
                        print(f"[assemblyai] audio relay failed: {err}")
                        if not closed.is_set():
                            await send_error(websocket, f"AssemblyAI audio relay failed: {err}", "provider_unreachable")
                            await flush_and_close(websocket, provider_close_reason("assemblyai", err))
                        break
                else:
                    buf.extend(chunk)
        except Exception as err:
            print(f"[gateway] drain_pcm error: {err}")

    async def aai_recv():
        if aai_ws is None:
            return
        last_final_order = None
        last_final_formatted = False
        last_text = ""
        last_text_order = None
        last_lang = None  # v4.246.0: sticky language for partials without language_code
        try:
            async for raw in aai_ws:
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                err_text = aai_error_text(msg)
                if err_text:
                    await send_error(websocket, f"AssemblyAI error: {err_text}", "provider_unreachable")
                    await flush_and_close(websocket, provider_close_reason("assemblyai", err_text))
                    return
                if msg.get("type") == "Turn":
                    transcript_text = (msg.get("transcript") or "").strip()
                    utterance_text = (msg.get("utterance") or "").strip()
                    turn_text = transcript_text or utterance_text
                    # v4.247.0: log Turn shape (no audio). Catches dropped utterance-only finals.
                    print(
                        f"[assemblyai] turn order={msg.get('turn_order')} eot={bool(msg.get('end_of_turn'))} "
                        f"fmt={bool(msg.get('turn_is_formatted'))} lang={aai_turn_lang(msg)} "
                        f"tx={len(transcript_text)} utt={len(utterance_text)}"
                    )
                    if not turn_text:
                        continue
                    turn_lang = aai_turn_lang(msg)
                    if turn_lang:
                        last_lang = turn_lang
                    order = msg.get("turn_order")
                    forward, last_final_order, last_final_formatted = aai_turn_should_forward(
                        msg, last_final_order, last_final_formatted)
                    if not forward:
                        print(f"[assemblyai] drop turn order={order} eot={bool(msg.get('end_of_turn'))} reason=stale")
                        continue
                    same_turn = order is not None and order == last_text_order
                    compare_text = transcript_text or utterance_text
                    # An end_of_turn final is NEVER dropped as a "resend": the app
                    # needs it to seal the bubble (even if the text matches a draft).
                    if not msg.get("end_of_turn") and aai_text_covered(
                            compare_text, last_text,
                            bool(msg.get("turn_is_formatted")), same_turn=same_turn):
                        print(f"[assemblyai] drop turn order={order} reason=covered same_turn={same_turn}")
                        continue
                    last_text = compare_text
                    last_text_order = order
                    try:
                        await websocket.send(aai_turn_to_result(msg, fallback_lang=last_lang))
                    except Exception:
                        return
                elif msg.get("type") == "Termination":
                    print("[assemblyai] termination received")
                    break
        except Exception as err:
            print(f"[assemblyai] recv ended: {err}")
            if not closed.is_set():
                await send_error(websocket, f"AssemblyAI stream ended: {err}", "provider_unreachable")
                await flush_and_close(websocket, provider_close_reason("assemblyai", err))

    async def ticker():
        nonlocal audio_seconds, last_interim_len
        try:
            await websocket.send(json.dumps({"type": "Metadata"}))  # "pipe is open"
        except Exception:
            return
        if provider == "assemblyai":
            return  # results arrive via aai_recv, not the buffer ticker
        while not closed.is_set():
            await asyncio.sleep(TICK_SEC)
            if len(buf) < int(MIN_FINAL_SEC * BYTES_PER_SEC):
                continue
            silence = tail_rms(buf) < SILENCE_RMS
            buf_secs = len(buf) / BYTES_PER_SEC
            # groq: finals ONLY. An interim re-POSTs the growing buffer, which
            # burns the free-tier audio-seconds quota several times over.
            grew = (len(buf) - last_interim_len) >= int(INTERIM_STEP_SEC * BYTES_PER_SEC)
            should_final = (silence and buf_secs >= MIN_FINAL_SEC) or buf_secs >= max_buffer_for(provider)
            if not (should_final or (grew and provider != "groq")):
                continue
            snapshot = bytes(buf)
            # v4.233.0: gate on the loudest 1s window, NOT the chunk average.
            win_rms = pcm_loudest_window_rms(snapshot) if provider == "groq" else 0.0
            if provider == "groq" and win_rms < GROQ_MIN_RMS:
                # Skip the POST (quota + hallucination fuel). v4.233.2: log
                # only SOFT-speech drops; pure room silence clears quietly.
                if is_soft_speech_drop(win_rms):
                    print(f"[groq] dropped SOFT chunk secs={len(snapshot) / BYTES_PER_SEC:.1f} win_rms={win_rms:.0f}")
                del buf[:len(snapshot)]
                audio_seconds += len(snapshot) / BYTES_PER_SEC
                last_interim_len = 0
                continue
            try:
                res = await run_transcribe(snapshot, whisper_lang, provider, conn_key)
            except Exception as err:
                # Drop this chunk. Retrying the same snapshot every tick
                # (0.4s) spams the provider (403/429 log flood) and starves
                # the other socket behind the executor lock.
                print(f"[{provider}] transcribe error (chunk dropped): {err}")
                # v4.235.5: tell the app Groq's quota is exhausted; it can
                # auto-switch providers. One event per failed chunk is fine —
                # app switches on first. No silent dead air.
                err_text = str(err)
                if provider == "groq" and ("Groq HTTP 429" in err_text or "Rate limit reached" in err_text):
                    try:
                        await send_error(websocket, err_text[:300], "groq_rate_limit")
                    except Exception:
                        pass
                del buf[:len(snapshot)]
                audio_seconds += len(snapshot) / BYTES_PER_SEC
                last_interim_len = 0
                continue
            if res.get("dropped_mismatch"):
                print(f"[groq] dropped mismatch chunk (detected={res.get('language')} socket={whisper_lang or 'auto'})")
            if provider == "groq" and res.get("ms") is not None:
                print(f"[groq] chunk post_ms={res['ms']} trigger={'silence' if silence else 'cap'}")
            if res["text"]:
                dur = len(snapshot) / BYTES_PER_SEC
                payload = make_result(
                    res["text"], res["confidence"], res["language"],
                    is_final=should_final, speech_final=should_final,
                    start=audio_seconds, duration=dur,
                )
                try:
                    await websocket.send(payload)
                except Exception:
                    return
            if should_final:
                del buf[:len(snapshot)]
                audio_seconds += len(snapshot) / BYTES_PER_SEC
                last_interim_len = 0
            else:
                last_interim_len = len(buf)
        print("[conn] close")

    tasks = [asyncio.create_task(feed()), asyncio.create_task(drain_pcm())]
    if aai_ws is not None:
        tasks.append(asyncio.create_task(aai_recv()))
    tick = asyncio.create_task(ticker())
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        closed.set()
        if aai_ws is not None:
            # Terminate finalizes the open turn; give the last Turn ~1s to land.
            # AssemblyAI bills by session duration, so never linger.
            try:
                await aai_ws.send(json.dumps({"type": "Terminate"}))
            except Exception:
                pass
            await asyncio.sleep(1.2)
            try:
                await aai_ws.close()
            except Exception:
                pass
        tick.cancel()
        for t in tasks:
            t.cancel()
        try:
            proc.kill()
        except Exception:
            pass


async def main_async(host, port, model_size, device, compute, default_provider):
    global MODEL, MODEL_LOCK, MODEL_ARGS, DEFAULT_PROVIDER, GROQ_POST_LOCK
    DEFAULT_PROVIDER = default_provider
    MODEL_ARGS = (model_size, device, compute)
    MODEL_LOCK = asyncio.Lock()
    GROQ_POST_LOCK = asyncio.Lock()
    used = model_size
    if default_provider == "local":
        MODEL, used = load_model(model_size, device, compute)
    import websockets
    print(f"[gateway] ready  ws://{host}:{port}/v1/listen  (default_provider={default_provider}, whisper={used})")
    async with websockets.serve(
        handle, host, port, max_size=16 * 1024 * 1024,
        process_request=process_http_request,
    ):
        await asyncio.Future()  # run forever


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=59211)
    ap.add_argument("--model", default="large-v3-turbo")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--compute-type", default="int8")
    ap.add_argument("--provider", choices=PROVIDERS, default=DEFAULT_PROVIDER,
                    help="default backend when the browser sends no ?provider=")
    args = ap.parse_args()
    try:
        asyncio.run(main_async(args.host, args.port, args.model, args.device, args.compute_type, args.provider))
    except KeyboardInterrupt:
        print("\n[gateway] stopped")


if __name__ == "__main__":
    main()
