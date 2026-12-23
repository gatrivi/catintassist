"""Pure-function tests for the STT gateway (no network, no model load).

Run:  .venv\\Scripts\\python.exe test_gateway.py   (from scripts\\local-whisper)
Exits non-zero on the first failed assert.
"""

import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server  # noqa: E402


def test_parse_query():
    q = server.parse_query("/v1/listen?language=multi&provider=groq")
    assert q == {"language": "multi", "provider": "groq"}, q
    assert server.parse_query("/v1/listen") == {}
    assert server.parse_query("") == {}


def test_pcm_to_wav():
    wav = server.pcm_to_wav(b"\x00\x00" * 16000)  # 1s of silence
    assert wav[:4] == b"RIFF" and wav[8:12] == b"WAVE"
    assert len(wav) == 44 + 32000, len(wav)


def test_build_groq_multipart():
    body, ctype = server.build_groq_multipart(b"FAKEWAV", "es", model="whisper-large-v3-turbo")
    assert ctype.startswith("multipart/form-data; boundary=")
    text = body.decode("utf-8", "replace")
    assert 'name="model"' in text and "whisper-large-v3-turbo" in text
    assert 'name="language"' in text and "es" in text
    assert 'filename="audio.wav"' in text and "FAKEWAV" in text
    # auto-detect: language field omitted for multi
    body2, _ = server.build_groq_multipart(b"X", None)
    assert b'name="language"' not in body2


def test_parse_groq_response():
    r = server.parse_groq_response({
        "text": " hola mundo ",
        "language": "spanish",
        "segments": [{"avg_logprob": -0.2}, {"avg_logprob": -0.4}],
    })
    assert r["text"] == "hola mundo", r
    assert r["language"] == "es", r
    assert 0.7 < r["confidence"] < 0.8, r  # exp(mean(-0.2,-0.4)) = exp(-0.3) ≈ 0.741
    r2 = server.parse_groq_response({"text": "hi", "language": "english", "segments": []})
    assert r2["language"] == "en" and r2["confidence"] == 0.0


def test_groq_missing_key_raises():
    os.environ.pop("GROQ_API_KEY", None)
    try:
        server.transcribe_groq(b"\x00\x00" * 8000, "en")
        raise AssertionError("expected RuntimeError")
    except RuntimeError as err:
        assert "GROQ_API_KEY" in str(err)


def test_aai_url():
    url = server.build_aai_url("es")
    assert url.startswith("wss://streaming.assemblyai.com/v3/ws?")
    assert "sample_rate=16000" in url and "pcm_s16le" in url
    assert "language_codes" in url  # single-lang steering
    assert "language_codes" not in server.build_aai_url(None)  # multi = native code-switch
    assert "language_detection=true" in server.build_aai_url(None)
    assert "language_detection=true" in url  # keep on: catches mislabeled ES/EN segments
    assert "speech_model=assemblyai-stt-3-7-realtime" in url
    assert "format_turns=false" in url
    assert "min_end_of_turn_silence_when_confident=160" in url
    assert "language_detection=true" in url
    # v4.246.0: snappy turn ending without chopping short pauses (env-overridable).
    assert "min_turn_silence=300" in url and "max_turn_silence=900" in url
    os.environ["ASSEMBLYAI_MAX_TURN_SILENCE"] = "1500"
    try:
        assert "max_turn_silence=1500" in server.build_aai_url("multi")
    finally:
        os.environ.pop("ASSEMBLYAI_MAX_TURN_SILENCE", None)


def test_aai_turn_to_result():
    payload = server.aai_turn_to_result({
        "type": "Turn",
        "transcript": "hello world",
        "end_of_turn": True,
        "words": [
            {"text": "hello", "start": 0, "end": 400, "confidence": 0.9},
            {"text": "world", "start": 450, "end": 900, "confidence": 0.8},
        ],
    })
    msg = json.loads(payload)
    assert msg["type"] == "Results" and msg["is_final"] is True and msg["speech_final"] is True
    alt = msg["channel"]["alternatives"][0]
    assert alt["transcript"] == "hello world"
    assert alt["words"][1]["word"] == "world"
    assert alt["words"][1]["start"] == 0.45 and alt["words"][1]["end"] == 0.9  # ms -> s
    assert abs(alt["confidence"] - 0.85) < 1e-9
    assert msg["duration"] == 0.9

    interim = json.loads(server.aai_turn_to_result({"type": "Turn", "transcript": "hel", "end_of_turn": False}))
    assert interim["is_final"] is False  # interim turn stays a draft

    # v4.246.0: partial without language_code inherits the socket's last language,
    # so the app does not label Spanish as English via its pair.left default.
    sticky = json.loads(server.aai_turn_to_result({
        "type": "Turn", "transcript": "no se tal vez", "end_of_turn": False,
        "words": [{"text": "no", "start": 0, "end": 200, "confidence": 0.9}],
    }, fallback_lang="es"))
    assert sticky["channel"]["detected_language"] == "es"
    assert sticky["channel"]["alternatives"][0]["words"][0]["language"] == "es"
    assert server.aai_turn_lang({"type": "Turn", "transcript": "x"}) is None
    assert server.aai_turn_lang({"type": "Turn", "language_code": "en"}) == "en"

    # v4.240.0: detected language reaches every word + utterance is the final text.
    es = json.loads(server.aai_turn_to_result({
        "type": "Turn", "language_code": "es", "transcript": "hola mundo",
        "utterance": "Hola mundo.", "end_of_turn": True,
        "words": [{"text": "hola", "start": 0, "end": 200, "confidence": 0.9}],
    }))
    assert es["channel"]["detected_language"] == "es"
    assert es["channel"]["alternatives"][0]["transcript"] == "Hola mundo."
    assert es["channel"]["alternatives"][0]["words"][0]["language"] == "es"


def test_transcribe_any_dispatch_local_fallback():
    # groq without key raises before any network; local with empty pcm never loads the model.
    os.environ.pop("GROQ_API_KEY", None)
    try:
        server.transcribe_any(b"\x00\x00" * 8000, "en", "groq")
        raise AssertionError("expected RuntimeError")
    except RuntimeError:
        pass
    assert server.transcribe_any(b"", "en", "local")["text"] == ""


def test_resolve_provider_key_precedence():
    # Settings-pasted (?key=, v4.232.1) beats env; blank falls through to env.
    os.environ["GROQ_API_KEY"] = "env-key"
    try:
        assert server.resolve_provider_key("settings-key", "GROQ_API_KEY") == "settings-key"
        assert server.resolve_provider_key("  settings-key  ", "GROQ_API_KEY") == "settings-key"
        assert server.resolve_provider_key("", "GROQ_API_KEY") == "env-key"
        assert server.resolve_provider_key(None, "GROQ_API_KEY") == "env-key"
    finally:
        os.environ.pop("GROQ_API_KEY", None)
    assert server.resolve_provider_key(None, "GROQ_API_KEY") is None


def test_max_buffer_for():
    # Groq cap must stay well under the app's ~12s stall watchdog (v4.232.3).
    assert server.max_buffer_for("groq") == 2.0
    assert server.max_buffer_for("local") == server.MAX_BUFFER_SEC
    assert server.max_buffer_for("assemblyai") == server.MAX_BUFFER_SEC


def test_groq_headers():
    # urllib's default UA gets HTTP 403 error 1010 from Groq's Cloudflare.
    h = server.groq_headers("gsk_x", "multipart/form-data; boundary=b")
    assert h["Authorization"] == "Bearer gsk_x"
    assert "Python-urllib" not in h["User-Agent"]
    assert h["User-Agent"].startswith("catintassist-gateway/")


def test_executor_for():
    assert server.executor_for("groq") is server.GROQ_EXECUTOR
    assert server.executor_for("local") is server.EXECUTOR
    assert server.executor_for("assemblyai") is server.EXECUTOR


def test_language_mismatch():
    # Forced socket + other detected language = translated mirror → drop.
    assert server.is_language_mismatch("en", "es") is True
    assert server.is_language_mismatch("es", "en") is True
    assert server.is_language_mismatch("en", "en") is False
    assert server.is_language_mismatch("en", None) is False
    assert server.is_language_mismatch(None, "es") is False  # multi/auto: keep


def test_pcm_rms_and_gate():
    assert server.pcm_rms(b"") == 0.0
    assert server.pcm_rms(b"\x00\x00" * 16000) == 0.0
    loud = (b"\xff\x3f" * 16000)  # constant ~16383 amplitude
    assert server.pcm_rms(loud) > server.GROQ_MIN_RMS
    quiet = (b"\x20\x00" * 16000)  # constant 32 amplitude — room noise floor
    assert server.pcm_rms(quiet) < server.GROQ_MIN_RMS


def test_pcm_loudest_window_rms():
    # v4.233.0: 1s soft burst (amp 700) in 4s room noise (amp 32): whole-chunk
    # average < gate (would be dropped), loudest window > gate (kept).
    quiet = b"\x20\x00" * (16000 * 4)
    burst = b"\xbc\x02" * 16000  # amp 700
    pcm = quiet[:32000] + burst + quiet[32000:]
    assert server.pcm_rms(pcm) < server.GROQ_MIN_RMS
    assert server.pcm_loudest_window_rms(pcm) > server.GROQ_MIN_RMS
    assert server.pcm_loudest_window_rms(b"") == 0.0
    assert server.pcm_loudest_window_rms(quiet) < server.GROQ_MIN_RMS


def test_send_error_code_shape():
    sent = []

    class WS:
        async def send(self, payload):
            sent.append(json.loads(payload))

    asyncio.run(server.send_error(WS(), "Groq HTTP 429", "groq_rate_limit"))
    assert sent == [{"type": "Error", "error": {"message": "Groq HTTP 429", "code": "groq_rate_limit"}}]
    asyncio.run(server.send_error(WS(), "plain"))
    assert sent[-1] == {"type": "Error", "error": {"message": "plain"}}


def test_is_soft_speech_drop():
    # v4.233.2: pure silence (< SILENCE_RMS) clears silently; soft speech
    # (SILENCE_RMS..GROQ_MIN_RMS) is logged; at/above the gate it posts.
    assert server.is_soft_speech_drop(0) is False
    assert server.is_soft_speech_drop(server.SILENCE_RMS - 1) is False
    assert server.is_soft_speech_drop(server.SILENCE_RMS) is True
    assert server.is_soft_speech_drop(server.GROQ_MIN_RMS - 1) is True
    assert server.is_soft_speech_drop(server.GROQ_MIN_RMS) is False


def test_filter_no_speech():
    # v4.235.3: segments flagged no-speech are removed; text rebuilt; no-op cases.
    segs = [
        {"text": " Thank you.", "no_speech_prob": 0.9},
        {"text": " Patient has pain.", "no_speech_prob": 0.1},
        {"text": " Hello.", "no_speech_prob": 0.59},
    ]
    out = server.filter_no_speech({"text": "Thank you. Patient has pain. Hello.", "segments": segs})
    assert out["segments"] == segs[1:]
    assert out["text"] == "Patient has pain. Hello."
    # nothing filtered -> unchanged; missing segments -> unchanged
    same = {"text": "hi", "segments": [{"text": "hi", "no_speech_prob": 0.1}]}
    assert server.filter_no_speech(same) is same
    nofield = {"text": "hi"}
    assert server.filter_no_speech(nofield) is nofield
    # absent no_speech_prob treated as keep
    partial = {"text": "a b", "segments": [{"text": "a"}, {"text": "b", "no_speech_prob": 0.95}]}
    out2 = server.filter_no_speech(partial)
    assert out2["text"] == "a"
    print("ok test_filter_no_speech")


def test_groq_token_bucket():
    # v4.233.1: burst 2 free, then 1 per interval; sustained <=17.6/min (< 20 RPM cap).
    assert server.GROQ_MIN_INTERVAL_SEC >= 3.0
    wait, tok, at = server.groq_token_step(1000.0, 2.0, 0.0)
    assert wait == 0.0 and tok == 1.0 and at == 1000.0
    wait, tok, at = server.groq_token_step(1000.5, tok, at)
    assert wait == 0.0 and tok < 0.2  # second burst post spends the refill too
    wait, tok2, _ = server.groq_token_step(1001.0, tok, at)
    assert wait > 0.0 and tok2 > tok  # empty bucket: must wait, refill still credited
    # half an interval of refill = half a token of wait remaining
    wait, _, _ = server.groq_token_step(1001.0 + server.GROQ_MIN_INTERVAL_SEC / 2, 0.0, 1001.0)
    assert abs(wait - server.GROQ_MIN_INTERVAL_SEC / 2) < 1e-9


def test_post_with_dns_retry():
    import urllib.error as ue

    calls = {"n": 0}

    def flaky():
        calls["n"] += 1
        if calls["n"] == 1:
            raise ue.URLError("getaddrinfo failed")
        return "ok"

    assert server.post_with_dns_retry(flaky, sleep=lambda s: None) == "ok"
    assert calls["n"] == 2

    def always_dns_fail():
        calls["n"] += 1
        raise ue.URLError("getaddrinfo failed")

    calls["n"] = 0
    try:
        server.post_with_dns_retry(always_dns_fail, sleep=lambda s: None)
        raise AssertionError("expected URLError")
    except ue.URLError:
        assert calls["n"] == 2  # initial + 1 retry, then propagate

    def http_fail():
        calls["n"] += 1
        raise ue.HTTPError("https://api.groq.com", 401, "unauthorized", {}, None)

    calls["n"] = 0
    try:
        server.post_with_dns_retry(http_fail, sleep=lambda s: None)
        raise AssertionError("expected HTTPError")
    except ue.HTTPError:
        assert calls["n"] == 1  # real HTTP answers are never retried


def test_aai_turn_identity():
    turn = {"type": "Turn", "turn_order": 7, "transcript": "hello world", "end_of_turn": True}
    ok, order, formatted = server.aai_turn_should_forward(turn, None, False)
    assert (ok, order, formatted) == (True, 7, False)
    # late interim / unformatted re-send after the formatted final are dropped
    assert server.aai_turn_should_forward(
        {"type": "Turn", "turn_order": 7, "transcript": "hello world again", "end_of_turn": False},
        7, True)[0] is False
    assert server.aai_turn_should_forward(
        {"type": "Turn", "turn_order": 7, "transcript": "hello world", "end_of_turn": True},
        7, True)[0] is False
    # formatted final after the unformatted one is forwarded as a rewrite
    assert server.aai_turn_should_forward(
        {**turn, "turn_is_formatted": True}, 7, False)[0] is True
    # next turn is always forwarded
    assert server.aai_turn_should_forward({**turn, "turn_order": 8}, 7, True)[0] is True

    result = json.loads(server.aai_turn_to_result({**turn, "turn_is_formatted": True}))
    assert result["provider_turn_order"] == 7
    assert result["provider_turn_formatted"] is True
    assert server.aai_text_covered("hello world", "hello world", False, same_turn=True) is True
    assert server.aai_text_covered("hello world again", "hello world", False, same_turn=True) is False
    assert server.aai_text_covered("hello world", "hello world", True, same_turn=True) is False
    # v4.246.0: a NEW turn opening with words from the previous final is not a resend.
    assert server.aai_text_covered("no", "no, no, solo fijese", False, same_turn=False) is False
    assert server.aai_text_covered("hello world", "hello world", False) is False


def test_aai_connect_retries_transient_failure():
    # v4.244.0: brief DNS blips ("getaddrinfo failed") get 3 tries, not 1.
    calls = []
    orig = server._aai_open

    async def flaky(url, key):
        calls.append(key)
        if len(calls) < 3:
            raise OSError("[Errno 11001] getaddrinfo failed")
        return "upstream-ok"

    server._aai_open = flaky
    try:
        got = asyncio.run(server.aai_connect("multi", key="k1", attempts=3, delay=0))
        assert got == "upstream-ok" and len(calls) == 3
        calls.clear()

        async def always_fail(url, key):
            calls.append(key)
            raise OSError("[Errno 11001] getaddrinfo failed")

        server._aai_open = always_fail
        try:
            asyncio.run(server.aai_connect("multi", key="k1", attempts=2, delay=0))
            assert False, "expected failure"
        except OSError as err:
            assert "getaddrinfo" in str(err)
        assert len(calls) == 2
    finally:
        server._aai_open = orig


def test_provider_close_reason_and_flush_close():
    reason = server.provider_close_reason("assemblyai", "[Errno 11001] getaddrinfo failed " * 10)
    assert reason.startswith("assemblyai unreachable: provider_unreachable")
    assert len(reason.encode("utf-8")) <= 123

    closed = {}

    class WS:
        async def close(self, code=1000, reason=""):
            closed["code"] = code
            closed["reason"] = reason

    async def run():
        await server.send_error(WS(), "AssemblyAI unreachable (upstream): dns", "provider_unreachable")
        await server.flush_and_close(WS(), reason, grace=0)

    asyncio.run(run())
    assert closed["code"] == server.PROVIDER_CLOSE_CODE == 1011
    assert closed["reason"] == reason


def test_default_provider_is_assemblyai():
    assert server.DEFAULT_PROVIDER == "assemblyai"


def test_aai_error_text():
    assert server.aai_error_text({"type": "Error", "error": "Unauthorized"}) == "Unauthorized"
    assert server.aai_error_text({"type": "Error", "error": {"message": "Quota exceeded"}}) == "Quota exceeded"
    assert server.aai_error_text({"error": "bad token"}) == "bad token"
    assert server.aai_error_text({"type": "Turn", "transcript": "hello"}) is None
    assert server.aai_error_text(None) is None


def test_gateway_health():
    h = server.gateway_health("/health")
    assert h and h["ok"] is True and h["service"] == "catint-stt-gateway", h
    assert h["provider"] == server.DEFAULT_PROVIDER
    assert server.gateway_health("/health?x=1")["ok"] is True
    assert server.gateway_health("/v1/listen?language=multi") is None
    assert server.gateway_health("") is None


def test_health_http_response():
    class Req:
        path = "/health"

    class ListenReq:
        path = "/v1/listen?language=multi&provider=assemblyai"

    async def run():
        r = await server.process_http_request(None, Req())
        assert r.status_code == 200, r
        body = json.loads(r.body.decode("utf-8"))
        assert body["ok"] is True
        assert r.headers.get("Access-Control-Allow-Origin") == "*"
        assert await server.process_http_request(None, ListenReq()) is None

    asyncio.run(run())


if __name__ == "__main__":
    test_default_provider_is_assemblyai()
    test_aai_error_text()
    test_gateway_health()
    test_health_http_response()
    test_filter_no_speech()
    test_parse_query()
    test_pcm_to_wav()
    test_build_groq_multipart()
    test_parse_groq_response()
    test_groq_missing_key_raises()
    test_aai_url()
    test_aai_turn_to_result()
    test_transcribe_any_dispatch_local_fallback()
    test_resolve_provider_key_precedence()
    test_max_buffer_for()
    test_groq_headers()
    test_executor_for()
    test_language_mismatch()
    test_pcm_rms_and_gate()
    test_pcm_loudest_window_rms()
    test_is_soft_speech_drop()
    test_send_error_code_shape()
    test_groq_token_bucket()
    test_post_with_dns_retry()
    test_aai_turn_identity()
    test_aai_connect_retries_transient_failure()
    test_provider_close_reason_and_flush_close()
    print("PASS test_gateway (27 tests)")
