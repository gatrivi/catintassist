# Local model eval — 2026-12-10

Question: can a small local model replace/supplement Groq for live transcription, and local Spark for translation?

Machine: Ryzen 5 PRO 4650G (6c/12t laptop APU) + AMD RX 6600. No Ollama/LM Studio installed.

## Inventory (already on disk, nothing downloaded)

- faster-whisper `small` + `large-v3-turbo` (HF cache) — venv in `scripts/local-whisper`
- `Spark-X2.6-4B-Q8_0.gguf` (`Z:\catts\local-coding\data\models\spark26\`) + llama.cpp Vulkan/HIP/CPU runtimes (`Z:\models\runtime\`)
- Rhea-4B GGUF (HF cache), `C:\models\bonsai2-small` (3.8 GB), `bonsai2-27b-heretic` (5.9 GB)
- edge-tts (venv) — used to generate the test corpus

## Phase 1 — STT (faster-whisper, CPU int8, beam 1)

Corpus: 6 edge-tts clips (3 EN Aria, 3 ES Elena-AR), 3.2–4.8 s each, medical/appointment sentences with numbers.

| model | load | wall/clip | RTF | similarity vs ref |
|---|---|---|---|---|
| small | 4.2 s | 9.8–11.5 s | **2.0–3.1×** | 0.87–1.00 |
| large-v3-turbo | 171.6 s | 30–60 s | **7–17×** | 0.87–1.00 |

**Verdict: neither is viable live on this CPU.** `small` at RTF ~2.5 means a 10 s turn-final lands ~25 s late; interims (re-transcribe growing buffer every 2 s) fall behind unboundedly. `large-v3-turbo` is ~12× realtime and took 171 s to load — unusable. Quality on clean TTS is equivalent (both miss "three thirty"→"3.30" the same way); speed is the disqualifier, not WER.

Implication for shipped Local Shadow (v4.234.0+): the companion socket works mechanically, but on this CPU its text lags Groq by tens of seconds on long turns. It remains useful as a slow cross-check/audit trail, not as a live equal. `--model small` is mandatory for the companion; never turbo.

**Only viable local-STT path left: whisper.cpp Vulkan on the RX 6600** (binary + ggml model not present — would need a download). Not tested; needs an explicit go.

## Phase 2 — Translation (Spark-X2.6-4B via llama-server Vulkan)

- Path pre-built: `scripts/local-translate-gateway.js` tries Spark first (`SPARK_TRANSLATE_URL`), cloud fallback after.
- llama-server (Vulkan b10964) load from Z: took **~61–68 s** (slow storage). First launch died silently right after printing "listening"; second launch stayed up.
- End-to-end test through gateway (59210): EN→ES medical sentence translated correctly in **2.1 s on first hit** (includes slot warmup; warm latency unverified — the <800 ms gate was not confirmed).
- Reach caveat: the app's gateway engine fetches relative `/api/translate`. That hits local Spark only under the dev server (`setupProxy.js` → 59210). The deployed Vercel app always uses the cloud function. Local Spark therefore requires serving the app locally — not a drop-in for prod.

**Verdict: working but slow-starting and dev-only.** Fine as a local-dev accelerator; not a prod translation engine without serving changes.

## Bottom line

1. Groq (cloud) remains the only viable live STT today. Local Shadow companion = audit/cross-check with heavy lag — keep `--model small`, expect lag.
2. Local MT via Spark works end-to-end locally; ~2 s/sentence class, dev-server only.
3. Next candidate if local STT is still wanted: whisper.cpp Vulkan benchmark (download ~0.5 GB, RX 6600). Say the word.

## Phase 1b — whisper.cpp Vulkan probe (same day, blocked)

- No prebuilt Windows binaries exist upstream: GitHub releases v1.9.6 (latest), v1.7.4, v1.7.2, v1.6.2 all ship **0 assets**. No whisper binary in `Z:\models\runtime` either (llama/sd runtimes only).
- Building from source needs cmake + Vulkan SDK: neither installed (git + MinGW gcc/clang are). Installing the toolchain via winget (~1 GB, system-level) for an eval was judged disproportionate — **not done without an explicit go**.
- If approved: `winget install CMake` + Vulkan SDK → clone whisper.cpp → `cmake -B build -DGGML_VULKAN=ON` → build `whisper-cli` → bench `ggml-small.bin` on the Phase-1 clips vs the CPU RTF table above. Gate unchanged: RTF < 0.5 on the RX 6600 would make local STT viable.
