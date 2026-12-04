# Spark-X2.6-4B Local Translation Eval (2026-12-02)

TL;DR: `XHToken/Spark-X2.6-4B-GGUF` (`Q8_0`) runs cleanly as a drop-in on the local RX 6600 (`llama-vulkan-b10964`, `~36–39 tok/s`, `0.8–2.1 s`/segment with thinking off) and crushes local Argos, **but is NOT better out-of-the-box than current cloud MT (`api/translate.js`) for strict segment-by-segment medical interpreting** unless given 1–2 prior segments of context and stricter prompting.

## Setup & Latency (RX 6600 8 GB, `llama-vulkan-b10964`)
- **Model:** `Z:\catts\local-coding\data\models\spark26\Spark-X2.6-4B-Q8_0.gguf` (`4,375,021,824` B, SHA256 verified), `-ngl 99 -c 16384 -fa on --jinja`, cold load `65–68 s` from HDD, `~4.3 GB` RSS.
- **Everyday EN→ES (1 sentence):**
  - `enable_thinking: false`: **1.58 s** (`33` tok @ `36.77 tok/s`) — clean translation, no preamble.
  - Default thinking ON: **8.19 s** (`263` tok @ `35.63 tok/s`) — clean stop (`Spark-X2.5-4B` hit `max_tokens=1024` empty `content`).
  - Note: `enable_thinking: false` drops prompt tokens from `116` to `65` via `chat_template_kwargs`.

## Live Medical Interpreting A/B (3 patient ES→EN segments, 1 segment at a time)
Raw data: `Z:\catts\local-coding\data\spark26_med_eval_2026-12-02.json` · Full brief: `Z:\catts\BRIEFS\55_SPARK_X26_4B_EVAL_2026-12-02.md`

| Seg | Spanish input | Local Argos (`es→en`) | Spark-X2.6-4B `Q8_0` (`enable_thinking: false`) |
|---|---|---|---|
| 1 | `No, voy a esperar, porque el doctor me dio pastillas para que yo saque el agua de mi cuerpo, y y, pues, ahorita, más o menos, ya estoy un poquito tranquila, Ya espero, primeramente, en dios` | `26.83 s` — degenerate loop (`mainstremainst...`) | `2.09 s` (`38.61 tok/s`): *"No, I'm going to wait, because the doctor gave me pills to get the water out of my body, and, well, right now, more or less, I'm a little calm already. I'm waiting, first of all, in God's name."* |
| 2 | `que se me haga eso para el lunes, para el 7, ya después de ahí ya voy a empezar a hacer el, depende cómo esté mi ¿cómo?` | `6.25 s` — degenerate loop (`mainstremainst...Tajik...`) | `1.53 s` (`38.88 tok/s`, `58` cached): *"What will be done to me for Monday, for the 7th, after that I'll start doing the [thing], it depends how my [condition] is, how?"* |
| 3 | `Mi brazo, y ya que me hagan el diálisis.` | `5.02 s` — degenerate loop (`mainstremainst...Tajik...`) | `0.80 s` (`39.54 tok/s`, `58` cached): *"My arm, and since I'm going to get dialysis."* |

*(Existing app Seg 2 baseline for comparison: `"I'll have that done for Monday, by the 7th. I'll start doing the, uh, Depends how my how?"`)*

## Takeaways for CatIntAssist
1. **Local Argos (`es→en`) is broken** on multi-clause colloquial speech (loops indefinitely).
2. **Three LLM failure modes observed when translating 1 segment blind:**
   - **Cross-segment split:** Without Seg 1 in context, Seg 2 (`"que se me haga eso..."`) turned into a question (*"What will be done to me..."*) instead of continuing *"I hope... that gets done for Monday"*.
   - **Bracketed guessing:** Added `[thing]` and `[condition]` on trailed-off patient clauses.
   - **Colloquial drift:** Translated `"ya que me hagan el diálisis"` as causal *"since"* instead of temporal *"once they do my dialysis"*.
3. **Next experiment if revisiting local LLM translation:** Keep `enable_thinking: false`, pass the **previous 1–2 translated segments as read-only context**, forbid bracketed `[...]` insertions, and verify VRAM contention (4.3 GB RSS leaves ~3.7 GB on RX 6600; incompatible with running 27B models concurrently).
