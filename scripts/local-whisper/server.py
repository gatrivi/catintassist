"""
Local Whisper STT gateway — speaks the Deepgram `/v1/listen` WebSocket protocol
so the existing app pipeline (caption engine, VAD, translation) works UNCHANGED.

    Browser ──ws──▶ ws://127.0.0.1:59211/v1/listen?language=multi
                    │
                    ├─ ffmpeg decodes the WebM/Opus mic stream to 16 kHz mono PCM
                    ├─ faster-whisper transcribes on the CPU (GPU stays free for
                    │  the Spark translation model)
                    └─ emits Deepgram-style JSON Results (interim + final)

No API key, no cloud, no per-minute cost. Everything stays on this machine.

Run:  powershell -ExecutionPolicy Bypass -File scripts\\local-whisper\\run.ps1
Stop: Ctrl+C
"""

import argparse
import asyncio
import json
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor

try:
    import numpy as np
except Exception:  # pragma: no cover - numpy ships with faster-whisper
    print("[whisper] numpy is required. Run the run.ps1 script to install deps.")
    raise

from faster_whisper import WhisperModel

# --- audio constants -------------------------------------------------------
SAMPLE_RATE = 16000
BYTES_PER_SAMPLE = 2  # s16le mono
BYTES_PER_SEC = SAMPLE_RATE * BYTES_PER_SAMPLE

MIN_FINAL_SEC = 0.6      # do not finalize a blip shorter than this
INTERIM_STEP_SEC = 2.0   # re-draft at most every N seconds of new audio
MAX_BUFFER_SEC = 12.0    # hard finalize so one long turn cannot grow forever
SILENCE_RMS = 260        # int16 RMS below this on the tail = end of utterance
TICK_SEC = 0.4           # how often the transcription loop looks at the buffer
TAIL_SEC = 0.4           # how much recent audio the silence test looks at

MODEL = None          # WhisperModel, loaded once in main
MODEL_LOCK = None     # asyncio.Lock, created inside the running loop
EXECUTOR = ThreadPoolExecutor(max_workers=1)    # one CPU transcribe at a time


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


def transcribe(pcm: bytes, lang):
    """pcm: int16 mono 16 kHz bytes. Returns {text, confidence, language}."""
    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    if audio.size == 0:
        return {"text": "", "confidence": 0.0, "language": None}
    segments, info = MODEL.transcribe(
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
    text = " ".join(parts).strip()
    conf = 0.0
    if logprobs:
        conf = max(0.0, min(1.0, math.exp(sum(logprobs) / len(logprobs))))
    return {"text": text, "confidence": conf, "language": getattr(info, "language", None)}


async def run_transcribe(pcm: bytes, lang):
    loop = asyncio.get_running_loop()
    async with MODEL_LOCK:
        return await loop.run_in_executor(EXECUTOR, transcribe, pcm, lang)


def make_result(text, confidence, language, is_final, speech_final, start, duration):
    """Deepgram Results shape the app already parses."""
    return json.dumps({
        "type": "Results",
        "channel": {
            "alternatives": [{
                "transcript": text,
                "confidence": round(float(confidence), 4),
                "words": [],
                "languages": [language] if language else [],
            }],
            "detected_language": language,
        },
        "is_final": bool(is_final),
        "speech_final": bool(speech_final),
        "start": round(float(start), 3),
        "duration": round(float(duration), 3),
    })


async def handle(websocket, path_arg=None):
    # --- which language did the app ask for? --------------------------------
    path = (path_arg
            or getattr(getattr(websocket, "request", None), "path", None)
            or getattr(websocket, "path", "") or "")
    lang_param = "multi"
    if "language=" in (path or ""):
        try:
            lang_param = path.split("language=", 1)[1].split("&", 1)[0]
        except Exception:
            pass
    lang_param = (lang_param or "multi").lower()
    whisper_lang = lang_param if lang_param in ("en", "es") else None  # multi/auto -> detect
    print(f"[conn] open path={path} whisper_language={whisper_lang or 'auto'}")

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
                    except Exception:
                        break
                else:
                    try:
                        data = json.loads(msg)
                    except Exception:
                        continue
                    if str(data.get("type", "")).lower() == "closestream":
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
                    break
                buf.extend(chunk)
        except Exception:
            pass

    async def ticker():
        nonlocal audio_seconds, last_interim_len
        try:
            await websocket.send(json.dumps({"type": "Metadata"}))  # "pipe is open"
        except Exception:
            return
        while not closed.is_set():
            await asyncio.sleep(TICK_SEC)
            if len(buf) < int(MIN_FINAL_SEC * BYTES_PER_SEC):
                continue
            silence = tail_rms(buf) < SILENCE_RMS
            buf_secs = len(buf) / BYTES_PER_SEC
            grew = (len(buf) - last_interim_len) >= int(INTERIM_STEP_SEC * BYTES_PER_SEC)
            should_final = (silence and buf_secs >= MIN_FINAL_SEC) or buf_secs >= MAX_BUFFER_SEC
            if not (should_final or grew):
                continue
            snapshot = bytes(buf)
            try:
                res = await run_transcribe(snapshot, whisper_lang)
            except Exception as err:
                print(f"[whisper] transcribe error: {err}")
                continue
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
    tick = asyncio.create_task(ticker())
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        closed.set()
        tick.cancel()
        for t in tasks:
            t.cancel()
        try:
            proc.kill()
        except Exception:
            pass


async def main_async(host, port, model_size, device, compute):
    global MODEL, MODEL_LOCK
    MODEL, used = load_model(model_size, device, compute)
    MODEL_LOCK = asyncio.Lock()
    import websockets
    print(f"[whisper] ready  ws://{host}:{port}/v1/listen  (model={used})")
    async with websockets.serve(handle, host, port, max_size=16 * 1024 * 1024):
        await asyncio.Future()  # run forever


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=59211)
    ap.add_argument("--model", default="large-v3-turbo")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--compute-type", default="int8")
    args = ap.parse_args()
    try:
        asyncio.run(main_async(args.host, args.port, args.model, args.device, args.compute_type))
    except KeyboardInterrupt:
        print("\n[whisper] stopped")


if __name__ == "__main__":
    main()
