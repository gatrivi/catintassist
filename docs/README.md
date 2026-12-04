# CatIntAssist Docs (v4.84.29)

This is the single source of truth for *documentation + onboarding*.

## What's new
- **2026-12-02** — **Spark-X2.6-4B local EN↔ES & medical interpreting eval**: 1-segment latency (`0.8–2.1 s`), Argos failure mode, and 3 blind-segment LLM caveats — [`development/spark-x26-4b-translation-eval-2026-12-02.md`](development/spark-x26-4b-translation-eval-2026-12-02.md)
- **2026-11-12** — **SIP (Standard Industry Practices)**: intrinsic structure over global locks; zero exclusionary lockouts for compound requests (v4.211.0)
- **2026-10-28** — **CONNECT button & STT reliability assessment (v4.194.0)**: in-depth diagnosis of ~40% live reliability, 8 root-cause vectors, false-positive UI signals, and remediation blueprint — [development/connect-button-assessment.md](development/connect-button-assessment.md)
- **2026-09-09** — **Agent token budget playbook**: cheapest-tool-first, batch sessions, single judge pass — [`development/agent-token-budget.md`](development/agent-token-budget.md)
- **2026-09-08** — **PUSH BUDGET (Vercel free)**: max 4 pushes/hour, every push logged — [`push-log.md`](push-log.md) · guard script `scripts/safe-push.js`
- **2026-09-07** — Full read-only app audit (translation latency root causes, soundboard garble candidates, secrets-in-bundle, test failures) — [`DIAGNOSIS-2026-09-07.md`](DIAGNOSIS-2026-09-07.md)
- **v4.84.29** — Button colors + SB chrome (live/test/danger/chrome) — [`development/button-sizing.md`](development/button-sizing.md)
- **v4.84.24** — Sticky bottom transcript follow (default ON) — [`CHANGELOG.md`](CHANGELOG.md)
- **v4.84.23** — Connect button: mode SVG + robot when Deepgram ready — [`CHANGELOG.md`](CHANGELOG.md)
- **v4.84.22** — STT toggle 🔖 tab · 🎧 VB · 🎤 mic — [`CHANGELOG.md`](CHANGELOG.md)
- **v4.84.21** — Off-call tips respect tab / VB / mic mode — [`CHANGELOG.md`](CHANGELOG.md)
- **v4.84.20** — Bilingual release-notes modal (ES default) + VB-Cable route UX — [`onboarding/release-notes.md`](onboarding/release-notes.md)
- **v4.84.19** — VB-Cable I/O strip (Tab / VB toggle, → Tab fallback) — [`development/audio-routing-no-spof.md`](development/audio-routing-no-spof.md)
- **v4.84.8** — Name chips ES cues + accent stem — [`development/sensitive-data-approach.md`](development/sensitive-data-approach.md) §Phase A+
- **v4.84.3–4.84.7** — Sensitive data A–E shipped — same doc (chips · dates · sentinels · spelling · dose/money)
- **v4.84.2** — Vanish/derender console flags — [`development/vanish-trace.md`](development/vanish-trace.md)
- **v4.84.1** — No Vanishing Text / StableTextMorph invariant — [`transcription-pane/README.md`](transcription-pane/README.md) §12
- **v4.83.0** — [`development/phase0-smoke-dashboard.md`](development/phase0-smoke-dashboard.md) — Phase 0 real-stack smoke checklist
- **v4.82.0** — [`development/translation-reliability-harness.md`](development/translation-reliability-harness.md) — translation applicator + fixtures
- **v4.81.0** — [`development/transcription-test-harness.md`](development/transcription-test-harness.md) — fixture replay without tab capture
- **Operator work log:** [`WORK_LOG.md`](WORK_LOG.md)
- **Latest overnight report:** [`OVERNIGHT_REPORT.md`](OVERNIGHT_REPORT.md)
- **v4.78.0** — Settings → Data (corrections backup) + [`exports/audio-greeting-editor/`](../exports/audio-greeting-editor/README.md)
- **v4.75.5+** — [`development/element-hint.md`](development/element-hint.md) — rich tooltips with copy selector
- **Recent releases** — [`CHANGELOG.md`](CHANGELOG.md)

## Agent handoff (outside models start here)
- [`docs/handoff/README.md`](handoff/README.md): task specs, file boundaries, phased roadmap
- [`docs/handoff/00_global_rules.md`](handoff/00_global_rules.md): hard constraints (80/20, stability, tests)
- [`docs/ui/ui-libraries.md`](ui/ui-libraries.md): UI library references (shadcn, Transitions.dev…) + eval, bubble-overlap fix notes (v4.134.0)

## Start Here
- [Second microphone cable](development/second-mic-cable.md): installation prerequisite, separate routing, and pending app support (2026-09-05).
- [`docs/ROADMAP.md`](ROADMAP.md): product phases 0–3, do-not-yet list, future inbox
- [`docs/onboarding/quickstart.md`](onboarding/quickstart.md): install, run locally, and dev/sanity checks
- [`docs/onboarding/release-notes.md`](onboarding/release-notes.md): **novedades / what's new** — bilingual modal + VB-Cable guide (v4.84.20)
- [`docs/onboarding/mic-mode-phone-assistant.md`](onboarding/mic-mode-phone-assistant.md): **phone assistant** — mic STT + local soundboard/TTS (v4.80.15)
- [`docs/onboarding/advice.md`](onboarding/advice.md): the daily “what to click” advice checklist
- [`docs/architecture/flow.md`](architecture/flow.md): end-to-end data flow + key state owners

## Main Feature Specs
- [`docs/transcription-pane/README.md`](transcription-pane/README.md): transcription/translation rules + common debug symptoms
- [`docs/transcription-pane/corrections.md`](transcription-pane/corrections.md): **teach STT + glossary** (v4.76.0)
- [`docs/scoreboard/README.md`](scoreboard/README.md): scoreboard layout, metrics, and rules
- [`docs/soundboard/README.md`](soundboard/README.md): greetings, audio safety, and health gates
- [`docs/soundscape/README.md`](soundscape/README.md): progressive audio feedback rules
- [`docs/tts/README.md`](tts/README.md): local TTS contract + where it plugs in
- [`development/translation-incident-2026-09-03.md`](development/translation-incident-2026-09-03.md): local CATTS translator outage assessment and safe recovery checks

## Maintenance / Agent Rules
- [`development/agent-token-budget.md`](development/agent-token-budget.md): token budget rules — batch sessions, cheapest tool first
- [`development/critical-feature-failure-contract.md`](development/critical-feature-failure-contract.md): call-critical failure and recovery invariant
- [`docs/cursor-agent/README.md`](cursor-agent/README.md): Cursor agent “touch only these files” guidance
- [`docs/api/README.md`](api/README.md): Deepgram / Web Audio / MediaStream / CRA crib sheets (anti-hallucination)
- [`docs/CHANGELOG.md`](CHANGELOG.md): recent version notes
- [`docs/development/production-readiness.md`](development/production-readiness.md): sellable-app audit checklist
- [`docs/compliance/operational-notes.md`](compliance/operational-notes.md): PHI + operator checklist (not legal advice)

## Archive (legacy / historical)
- [`docs/archive/README.md`](archive/README.md): intentionally old docs and where they live

## Reusable exports (spin-off code)
- [`exports/README.md`](../exports/README.md): copy-paste packs for other apps
- [`exports/audio-greeting-editor/README.md`](../exports/audio-greeting-editor/README.md): waveform editor + silence trim + re-record
