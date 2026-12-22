# Push log — Vercel FREE tier budget

> **Rule (AGENTS.md → PUSH BUDGET):** every push to `master` = a Vercel deploy on the free tier.
> **MAX 4 pushes per rolling 60 minutes** — over that, ask the user first.
> Use `node scripts/safe-push.js "label"` — it enforces the budget and appends the row below.
> Timestamps are UTC.

| pushed_at (UTC) | commit | message |
| --- | --- | --- |
| 2026-09-08T18:16:26Z | d8e3e37 | v4.89.1: hold auto-resume - click outside overlay or any speech lifts hold |
| 2026-09-08T18:25:59Z | 0587e63 | v4.89.2: HUD inspector ON by default - hover anything, click to copy |
| 2026-09-08T18:56:39Z | c28d87d | v4.90.0+4.91.0: auto break + smart USD tooltips on daily-targets chip |
| 2026-09-08T19:42:51Z | f6a3206 | v4.92.0: always-on ear - warm sockets + local VAD after STOP, speech auto-starts the call |
| 2026-09-08T19:46:13.080Z | e8938e1 | push budget: max 4/hour + log + guard script |
| 2026-09-09T17:19:43.581Z | 62d049d | v4.94.1 cpu freeze fix |
| 2026-09-09T17:23:58.114Z | 04b9065 | docs: handoff 13 cpu freeze |
| 2026-09-09T17:53:21.103Z | c3056a1 | v4.95.0 soundboard live-readiness |
| 2026-09-09T17:54:01.042Z | 72b953c | docs: v4.95.0 changelog line |
| 2026-09-09T19:42:21.285Z | 705ce4c | v4.95.1 teleprompter + raw-mic recording |
| 2026-09-09T19:46:54.575Z | 5048724 | v4.95.2 calmer studio UI |
| 2026-09-09T21:19:43.231Z | f6de1aa | v4.95.3 inspector off by default |
| 2026-09-09T21:21:05.975Z | b3b2d59 | chore untrack scratch |
| 2026-09-09T22:08:23.976Z | 2bad8e3 | v4.95.4 live counters perf - money+time roll at 1Hz, no odometer |
| 2026-09-09T23:54:48.979Z | fd69848 | v4.95.3 explain+fix soundboard UX |
| 2026-09-10T15:02:41.220Z | a85ac42 | v4.96.0 catch-up clarity: chip deficit number + expanded catch-up plan strip + dial-goal targets |
| 2026-09-10T16:05:48.812Z | e258a6f | v4.96.1 habit toasts never stick — 15s cap, click-dismiss, call-start clear |
| 2026-09-10T16:34:24.587Z | dc2ad20 | v4.96.2 chip narrow-window fit: no more counter overlap on STT/EN-ES buttons |
| 2026-09-10T17:28:51.544Z | 5f8546e | v4.96.3 in-call header card — numbers grid replaces empty game face |
| 2026-09-10T17:41:13.091Z | 6cedbec | docs: field incident cable-silent checklist + push-log rows v4.96.1-v4.96.3 |
| 2026-09-10T17:49:47.802Z | 5401767 | v4.96.4 preflight failure shows script inline |
| 2026-09-10T18:28:14.648Z | 133f636 | v4.96.5 heatmap hand-edit syncs scoreboard + deficit |
| 2026-09-10T20:24:29.025Z | 95d2e6a | v4.97.0: mic verify panel - dropdowns, live probe, loopback, edge-default mismatch guard |
| 2026-09-10T22:06:25.160Z | 56c6a66 | v4.98.0 call autopilot — phrase auto start/end, 10s cancellable, editable phrases, log-only tone listener |
| 2026-09-10T23:39:58.156Z | f7f3455 | v4.99.0 durable time ledger — midnight rollover, 60s banking, firebase timetrack mirror; multi-user access TODO |
| 2026-09-11T12:05:41.659Z | 61a8632 | v4.99.1 hotfix — MicVerifyPanel null-verdict crash on first render |
| 2026-09-11T12:33:04.939Z | 7f613f5 | v4.99.2 honest scoreboard — single-day live counters, no re-attach double-bank, no-STT calls bank wall-clock, month incl live call, one-line header strip |
| 2026-09-11T14:11:44.801Z | ea8abd2 | v4.99.3 soundboard dedup - one Opener-Client, carry-over |
| 2026-09-11T14:51:44.132Z | 9dbb6ad | v4.100.0 goal wheel rehab - HUD chip opens inline dial, 6.5/Wk, catch-up preview, 2-click month fix, cat logo back to transcription |
| 2026-09-11T15:00:00.613Z | a05368a | v4.100.1 default goal 9231m (1200 USD at 0.13/min), wheel defaults to 6.5/Wk |
| 2026-09-11T15:57:38.570Z | a073744 | v4.100.2 honest DG chip + auto-Zap |
| 2026-09-11T16:02:42.989Z | 96dec62 | v4.101.0 goal truth hotfix - workday catch-up, drift-proof month total, rhythm panel |
| 2026-09-11T16:11:07.387Z | 2f3707f | v4.101.0 fresh TEXT + always-available ZAP |
| 2026-09-11T16:20:33.399Z | 1191f5e | v4.101.1 banked-month truth hotfix - max(accumulator, log), upward-only resync |
| 2026-09-11T16:30:32.526Z | 7b2c3dc | v4.102.0 HUD inspector click-to-copy + stable tooltip |
| 2026-09-11T20:28:42.107Z | f5320b6 | v4.101.2 off-call inflation hotfix - midnight live-counter seal + wallclock clamp |
| 2026-09-11T20:32:25.733Z | c156673 | v4.103.1 HUD crop hotfix - in-call goal meter no longer half-clipped on <=900px windows; incl. soundboard slot greetings + open_lep dedup |
| 2026-09-12T00:13:19.198Z | fd343c4 | v4.105.0 recordings disk backup - Download/Upload recordings buttons in Studio; filename IS the storage key (greeting_en_morning.webm), same files restore on localhost or live; ships v4.104.0 direct-sink caller route + v4.103.2 retry classifier |
| 2026-09-12T14:57:41.222Z | 320ca86 | v4.105.1 voicemeeter naming + CALL OK slot-family - In 1 recognized as VAIO, STT accepts Out B1/B2, CALL OK survives slot rollover, persistent LOCAL ONLY |
| 2026-09-12T16:33:38.591Z | 8529bab | v4.106.0 quiet sink test - capped Studio patient-path test, visible sink errors |
| 2026-09-12T17:02:30.540Z | e2afb2c | v4.107.0 twin-endpoint disambiguation - ghost Voicemeeter Input id tails |
| 2026-09-12T17:10:08.512Z | 9cf66b9 | v4.108.0 quieter vault lock, hidden local servers rule |
| 2026-09-12T21:33:21.657Z | 07adf32 | v4.108.2 soundboard selected-output binding, terminal cancellation, corrected VoiceMeeter inspection |
| 2026-09-12T21:59:09.536Z | 699c97c | v4.108.3 correct VoiceMeeter Input vs In 1 and explicit Caller tests |
| 2026-09-12T23:26:33.710Z | ebddcbd | v4.109.0 soundboard loudness verdict - pill + tile dots |
| 2026-09-12T23:41:15.102Z | a71c01a | v4.110.0 soundboard choppiness verdict + distinct indicators |
| 2026-09-12T23:47:44.393Z | 4e1a5dd | v4.111.0 greetings in notes rail during calls + always-on thumb titles |
| 2026-09-13T20:43:34.824Z | 8b7e3a6 | v4.112.0 one-tab local translator watch, retire 5-min popup task |
| 2026-09-16T13:22:12.188Z | 0da01f3 | feat(goals): goal tracking view v4.113.0 |
| 2026-09-16T17:56:38.306Z | 2ae5263 | v4.114.0 clerk slot times survive (1 1 30 = 1:00 + 1:30) + schedule highlight |
| 2026-09-16T18:37:43.364Z | aae5b5c | v4.115.0 sensitive data round 2 - DOB/dose/money/email/word-times survive |
| 2026-09-16T18:55:16.494Z | a3a07d1 | v4.116.0 doubt shows both - ambiguous dates copy both, odd lengths verbatim, numbers never destroyed |
| 2026-09-16T19:16:41.354Z | 6f59f40 | v4.117.0 request memory - asked phone/SSN formats later bubbles |
| 2026-09-16T19:49:23.810Z | 2fc95dc | v4.118.0-greeting-editor-view |
| 2026-09-16T20:08:54.713Z | bb55e3e | v4.119.0 addresses survive - split-ZIP join, directional slot, whole-span chips |
| 2026-09-16T20:33:01.979Z | af517e4 | v4.120.0 dictation words, magnitudes, NPI verbatim, vitals chips |
| 2026-09-16T20:56:37.566Z | 3a2e4b2 | v4.121.0 rooms, ranges, honest yellow - no more positional guessing |
| 2026-09-17T18:01:25.581Z | 000641e | v4.129.1 connect = BREAK exact box (shared 26x26 ID rule) |
| 2026-09-17T18:55:58.187Z | 3f92091 | v4.130.0 header buttons share chrome base - Connect/Hold same 26px box as STOP/ZAP |
| 2026-09-17T19:19:57.558Z | 0177ded | v4.130.1 last-call seal - STOP seals readable transcript, DG-down never auto-ends, flush-on-hide |
| 2026-09-17T19:25:56.999Z | ef95e6e | v4.130.2 re-attach banner names route - VB-Cable/mic/tab per configured source |
| 2026-09-18T15:51:56.118Z | 2806bcd | v4.131.0 soundboard - Studio one-line soundcheck, on-call slot cue + Hear/Stop, gallery cleanup |
| 2026-09-18T17:07:10.696Z | aae8003 | v4.131.1 greeting slot - US Central work clock + manual AM/PM/Eve picker on the on-call strip |
| 2026-09-19T17:16:11.884Z | fcb0aaa | v4.133.0 ER incident: never delete a tirade |
| 2026-09-19T18:13:41.718Z | fcb0aaa | v4.133.1 hotfix: corrupt captions value can no longer brick the greeting editor (fail-soft load) |
| 2026-09-19T18:14:13.799Z | 0fd4b6a | v4.133.1 greeting editor fail-soft - corrupt captions value can't brick clip loading |
| 2026-09-20T15:02:20.414Z | fa019d2 | v4.134.0 bubble overlap fix (height-lock guards, no min-height transition) + docs/ui/ui-libraries.md |
| 2026-09-20T15:26:45.140Z | 341d896 | v4.135.0 retroactive debug ring (catLog) |
| 2026-09-20T15:40:13.240Z | caa1301 | v4.137.0 lane-flip digit guard (zip vanish fix) |
| 2026-09-20T15:47:51.703Z | 7b22ccc | v4.138.0 honest DG status + background-tab idle ear + Zap/Connect fixes |
| 2026-09-20T17:00:17.049Z | 7b22ccc | v4.139.0 off-call UI cleanup + browser/Pake goal-minutes cloud sync (workdays key, focus re-pull, redirect sign-in fallback) |
| 2026-09-20T17:00:40.107Z | 57f510f | v4.139.0 off-call UI cleanup + browser/Pake cloud sync |
| 2026-09-20T21:39:07.126Z | 8fed156 | v4.140.0 live text supersede model (dimmed old wording + framed replacement) |
| 2026-09-21T19:46:09.345Z | 0fab943 | v4.143.0 hotfix: Deepgram key paste button |
| 2026-09-21T19:55:01.473Z | 0ce4419 | v4.143.1: mic path no longer muffled by browser call-quality DSP |
| 2026-09-23T16:09:02.422Z | cf5b9ac | v4.143.1 test-suite green: release-notes entry + raw-mic test sync + bubble overflow-wrap |
| 2026-09-23T17:27:44.052Z | 1314a32 | v4.144.0: bubble overlap root cause fix (flex-shrink:0) |
| 2026-09-24T15:27:42.584Z | 55a4fad | v4.145.0 sticky bottom - newest transcript line always visible |

| 2026-09-24T15:48:39.711Z | 20a10e3 | v4.146.1: disconnect autodetect wired + phone protector digit veto |
| 2026-09-24T18:51:34.108Z | 975d41a | v4.148.0: STT evidence inspector + hold counter + CONNECT self-heal (~12s auto-reconnect, no more manual Zap) + Multilingual false-red fix |
| 2026-09-24T19:01:53.143Z | 381bf59 | v4.148.1: auto-Zap 65s -> 35s — mid-call Deepgram stall self-heals in ~35s |
| 2026-09-25T14:35:33.293Z | 44fd98a | v4.149.0: speech-evidence auto-recovery (~15s while speaking; dead air never zaps; silent audio route detected) |
| 2026-09-25T15:46:03.080Z | f3d318b | v4.150.0: hover message timestamps (debug log correlation) + hold detector English-only (full EN sentence gate) |
| 2026-09-25T17:53:50.148Z | 0b02f2d | v4.151.0 dedup: restated Deepgram segments supersede in place - no duplicate transcript bubbles |
| 2026-09-25T18:42:03.552Z | 04cfe09 | v4.151.2 dedup: restated/reworded spans supersede in place, nothing else dropped - no duplicate transcript messages |
| 2026-09-25T20:11:56.621Z | 61624b5 | v4.152.0 cross-message repeat dim |
| 2026-09-25T21:15:45.348Z | d36fc97 | v4.152.1: CONNECT route fix - one resolver decides mic/cable/tab, mic wins (v4.84 regression) |
| 2026-09-26T00:56:14.878Z | 433e217 | v4.153.0: CONNECT really starts Deepgram (sttLive truth, parallel EN+ES sockets, no silent calls) |
| 2026-09-26T02:41:56.484Z | 0333fad | v4.154.0: STT eval harness (WER/terms/digits/negations, damage=0.00, npm run eval:stt) |
| 2026-09-26T04:35:15.972Z | e74f0b2 | v4.155.1: domain lexicon term repair (ships OFF) + false CAT VANISH alarm fix |
| 2026-09-26T04:47:43.816Z | ff33947 | v4.156.0: negation guard (read-only, ships OFF) - flags dropped denies in the bubble rail |
| 2026-09-26T13:52:09.414Z | f2b3a14 | v4.157.0: provider biasing built and gated OFF (nova-3-medical EN + keyterm list) - A/B run owed |
| 2026-09-26T14:01:14.095Z | 0ba30e3 | v4.158.0: your own corrections teach Deepgram (Stage 4 loop closed, switch OFF) |
| 2026-09-26T14:06:53.314Z | fabe671 | v4.159.0: eval corpus now covers decimals, derived doses and 10-digit phone numbers (damage still 0.00) |
| 2026-09-26T15:19:17.739Z | 026a4d5 | v4.160.0 call-log paste: preview + undo |
| 2026-09-26T15:22:52.362Z | 8cc4726 | v4.160.0: seal the last words of a turn - they were never sealed (found with a real call) |
| 2026-09-26T15:52:55.028Z | 0457dec | v4.161.0 settings: search + groups + pins + Goals deep link |
| 2026-09-26T15:57:08.983Z | 9b30496 | v4.161.0: audio eval harness - the first metric that touches a microphone (your 10 minutes) |
| 2026-09-26T16:35:29.095Z | d080ffc | v4.162.0 goal configurator money safety (user approved over-budget push) |
| 2026-09-26T17:53:41.126Z | 7508961 | v4.165.0 header eval phase 1: 5 real bugs (Greeting Editor scoreboard, dup chip id, pill copy, CSS var height, my notice overlap) + eval doc |
| 2026-09-26T20:47:42.987Z | 61de5f1 | v4.166.0 slim the audio strip: TAB/VB + output label + EN/ES moved to Settings |
| 2026-09-26T21:29:02.848Z | c6dbe36 | fix: translation 4-6s behind - timeouts are now remembered and the ladder fails fast |
| 2026-09-26T21:40:57.981Z | 5188029 | v4.167.0: translation latency is yours to pick - FAST by default (0.7s) |
| 2026-09-27T16:54:24.264Z | ec9bb07 | v4.167.0 Settings->Studio door for Soundboard + Greeting Editor; audio strip down to the Deepgram proof |
| 2026-09-27T18:37:04.907Z | 6d0b674 | v4.168.0 condensed toolbar back off-call: Min/Std/Full, Notes, Tools, Help, Edit, Call detection, Focus + copyable pills |
| 2026-09-27T20:47:26.876Z | 5984914 | v4.169.0 make the failure visible: per-socket health + translation-surplus warning (CSA call incident) |
| 2026-09-29T03:11:39.003Z | 6aabc36 | v4.170.0 connect self-heal: CloseStream+1000, ear kill, recorder rebuild, attempt-scoped fail |
| 2026-09-29T21:25:49.737Z | b7ed892 | v4.171.0 the on-call gallery is yours: pick up to 8 of 24 greetings |
| 2026-09-30T00:38:38.191Z | b44fc01 | v4.172.0 shift ear: one warm socket all shift, off-call death re-arms |
| 2026-09-30T15:47:47.946Z | 30172c7 | v4.173.0 money fold hotfix - prices stop dying |
| 2026-09-30T18:30:18.400Z | 785f674 | v4.174.0 digit destroyers + harness blind spots |
| 2026-10-15T15:54:00.253Z | e1fa98f | v4.175.0 translations stop going blank |
| 2026-10-15T16:54:20.175Z | 5b7cc96 | v4.176.0 header toggles grid + IO strip |
| 2026-10-15T17:55:48.733Z | d7be256 | v4.177.0 one socket no repeated text |
| 2026-10-15T21:52:29.263Z | 1cea6f1 | v4.178.0 translation latency |
| 2026-10-16T17:44:39.875Z | 70e9d71 | v4.179.0 stt stall banner + console timestamps |
| 2026-10-16T17:51:25.500Z | 8991794 | v4.179.1 stall banner during hold |
| 2026-10-16T18:28:47.681Z | 0a5b581 | v4.180.0 no repeated sentences |
| 2026-10-16T19:12:13.401Z | 07a56af | v4.181.0 digit rule refined |
| 2026-10-16T19:26:26.569Z | d7361c3 | v4.182.0 ES numbers no longer vanish |
| 2026-10-16T21:05:34.201Z | 0943633 | v4.183.0 typed reveal + reading freeze |
| 2026-10-17T14:28:51.070Z | 0c996bc | v4.183.1 reading freeze reliable |
| 2026-10-19T15:29:09.211Z | 2fe1968 | v4.184.0 url cable switch |
| 2026-10-19T16:17:06.112Z | 850708e | v4.185.0 no mic forward |
| 2026-10-19T19:56:43.080Z | 6b9191f | v4.186.0 draft rewrite in place |
| 2026-10-20T17:04:12.839Z | 5eaa5c1 | v4.187.0 stutter never truncates |
| 2026-10-20T19:50:02.977Z | 00d70dc | v4.188.0 reading bubble stays |
| 2026-10-20T20:53:07.402Z | feeb325 | v4.189.0 opener readiness |
| 2026-10-20T23:09:27.960Z | 9a96a3d | v4.190.0 greeting press feedback |
| 2026-10-21T18:10:14.121Z | 81899d4 | v4.191.0 goal wheel per day |
| 2026-10-22T16:38:53.129Z | b55b88f | v4.192.0 goal wheel month-end |
| 2026-10-22T16:56:07.605Z | 8714006 | v4.193.0 hold overlay removed |
| 2026-10-22T17:59:24.662Z | a02ff24 | v4.194.0 disconnect end + quiet console |
| 2026-10-28T17:17:35.371Z | 5a93bb1 | v4.195.0 CONNECT like ZAP |
| 2026-10-28T17:22:36.835Z | 2085fd3 | v4.195.1 STT UI honest |
| 2026-10-28T19:38:10.001Z | 8eb4007 | v4.196.0 engine phase 1 |
| 2026-10-28T19:51:37.775Z | 6b5ab3e | v4.197.0 ssn cue + utterance end |
| 2026-10-28T21:11:31.592Z | a5ac6eb | v4.198.0 lane hysteresis |
| 2026-10-29T17:45:07.444Z | 2625180 | v4.199.0 transcription 4 faults |
| 2026-10-29T19:47:18.526Z | a3e49fd | v4.200.0 console logs de-noised |
| 2026-10-29T19:47:48.884Z | 2d65f82 | docs(push-log): sync v4.200.0 entry |
| 2026-10-29T23:57:13.462Z | e150323 | v4.200.0 engine v2 phase A |
| 2026-10-30T00:12:54.189Z | 6bf22a1 | v4.201.0 stall banner copy & engine v2 shadow mode |
| 2026-11-03T14:36:38.946Z | d1d348d | v4.202.0 spoken emails |
| 2026-11-03T14:36:54.665Z | 3a23ba3 | v4.202.0 spoken emails |
| 2026-11-04T20:13:55.229Z | 5e96520 | v4.203.0 connect fresh sockets |
| 2026-11-05T19:58:56.329Z | ed34ade | v4.204.0 connect watchdog rearm |
| 2026-11-05T20:27:22.327Z | 0b4be81 | v4.205.0 adaptive call VAD |
| 2026-11-05T20:55:07.160Z | b27eb47 | v4.206.0 reopen waits close |
| 2026-11-05T23:11:01.834Z | 6233fff | v4.207.0 connect run cause |
| 2026-11-06T15:05:16.492Z | 5d69a05 | v4.208.0 coin burst every call end |
| 2026-11-11T16:25:07.919Z | b9c9617 | v4.209.0 session notes per call |
| 2026-11-11T18:36:03.543Z | 0ef875d | v4.210.0 race board |
| 2026-11-11T19:50:02.915Z | 75bf984 | v4.210.1 smart tooltips |
| 2026-11-11T20:36:02.142Z | 47e7614 | v4.210.2 race board visible off-call |
| 2026-11-12T22:27:21.219Z | 106e8a7 | v4.211.0: SIP intrinsic entity formatting, zero exclusionary locks, digit sentence guard |
| 2026-11-13T21:13:42.604Z | f297d5a | v4.212.0: Idle Race Dashboard — hours as main, true pace gap, daily demand & month progress |
| 2026-11-20T16:57:53.684Z | 61d0cc2 | v4.218.0: silent coffee break & mathematically unique metric-tuned chimes |
| 2026-11-20T17:36:18.281Z | ba45d4c | v4.219.0: small window 900px fix - zero-width Avail toggle integration |
| 2026-11-20T23:13:16.218Z | 815252d | v4.221.0: off-call detailed day progress bar on connect button (#header-connect-btn) |
| 2026-11-23T00:04:26.491Z | 5ef93fc | v4.222.0: live in-call Avail button (#header-avail-btn), silence chime muting & auto-exit on speech |
| 2026-11-25T17:52:41.919Z | f77c61c | v4.223.0 remove untested greeting gate and suppress playback call start |
| 2026-11-25T19:00:55.811Z | 1798f0d | v4.224.0: fix Connect getting stuck in DG disconnected |
| 2026-11-25T19:28:41.024Z | 142400e | v4.225.0 smart tooltips, unreachable goal guardrails, and watch-local timeout |
| 2026-11-25T21:21:04.213Z | ef65f34 | v4.226.0 call-log paste and month-to-date pace gap |
| 2026-12-01T16:29:52.917Z | abd3bab | v4.227.0: protect LEP names and live interims from vanishing |
| 2026-12-01T18:09:50.906Z | 92b90a6 | v4.228.0: 1-tap collapsed quick greetings, Alt+1..8 hotkeys, and decluttered strip |
| 2026-12-04T20:14:17.646Z | 7ffe857 | v4.229.0: Soundboard header button + modal CTA, 50m calendar meters, dev Spark gateway |
| 2026-12-08T16:41:05.454Z | 31b6743 | v4.230.0 dead-simple Deepgram key |
| 2026-12-08T17:03:42.198Z | 193281e | v4.230.1 deepgram key probe on auth fail |
| 2026-12-08T17:09:59.300Z | b799f2a | v4.230.2 key probe uses listen endpoint (CORS fix) |
| 2026-12-08T17:45:14.652Z | dfc8992 | v4.231.0 local Whisper STT + provider switch |
| 2026-12-08T18:51:53.427Z | 308c31d | v4.232.0 Groq + AssemblyAI STT |
| 2026-12-08T19:08:42.655Z | e456926 | v4.232.1 Groq key in Settings |
| 2026-12-08T19:20:44.368Z | 8609ce3 | v4.232.2 Groq key always visible |
| 2026-12-08T19:28:31.452Z | 8747e25 | v4.232.3 Groq first-text fix |
| 2026-12-08T21:26:45.411Z | d388c92 | fix(gateway): Groq UA 403 + drop-on-error |
| 2026-12-08T21:29:50.660Z | ac3a5a2 | v4.232.4 colors by column + parallel Groq |
| 2026-12-08T23:14:18.327Z | b06a2a4 | fix(gateway): mismatch drop + energy gate |
| 2026-12-09T14:54:05.293Z | e5463fb | fix(gateway): Groq pacing under RPM |
| 2026-12-09T15:35:34.726Z | 0197ede | fix(gateway): DNS retry for Groq posts |
| 2026-12-09T20:03:38.619Z | 2884996 | v4.233.0 groq tuning |
| 2026-12-09T21:10:30.838Z | 9ce413e | v4.233.1 groq dead-air tuning |
| 2026-12-09T21:20:33.267Z | beff32d | v4.233.2 gateway honesty + log hygiene |
| 2026-12-10T13:41:14.640Z | d161a57 | v4.234.0 local shadow compare |
| 2026-12-10T14:26:36.840Z | 4c5675e | v4.234.1 local shadow visible strip |
| 2026-12-10T15:30:52.035Z | e91be19 | v4.235.0 dual merged stream |
| 2026-12-10T15:59:46.656Z | 913b1d1 | docs local model eval |
| 2026-12-10T16:10:15.464Z | 121027c | docs whisper.cpp probe blocked |
| 2026-12-10T18:27:44.170Z | 938603a | v4.235.1 settings backdrop selection safe |
| 2026-12-10T18:37:48.029Z | 4711ba4 | v4.235.2 notes autofocus expand |
| 2026-12-11T18:50:10.454Z | 419c97c | v4.235.5 call-end + groq fallback |
| 2026-12-11T20:05:41.570Z | 2c5f4a1 | v4.236.0 transcription + scoreboard fixes |
| 2026-12-11T20:24:51.468Z | 8ca9517 | v4.236.1 scheduled pace consistency |
| 2026-12-11T21:13:21.558Z | 2bbf21d | v4.237.0 dashboard clarity |
| 2026-12-12T22:44:38.535Z | 8e5c906 | v4.239.0 progress + v4.238.0 soundboard |
| 2026-12-14T00:00:11.678Z | 03c7b07 | v4.240.1 columns + translator |
| 2026-12-15T16:38:30.554Z | 0e7a4f1 | v4.242.0 soundboard monitor |
| 2026-12-20T17:28:36.004Z | fa8e549 | v4.244.0 assemblyai hotfixes |
| 2026-12-20T18:25:53.882Z | f2cace7 | v4.244.1 assemblyai default + gateway stop fix |
| 2026-12-21T14:08:52.680Z | 9cfa840 | v4.245.0 gateway watchdog + preflight |
| 2026-12-21T15:20:27.415Z | ff545c7 | v4.246.0 assemblyai language stickiness + relay errors |
| 2026-12-21T18:47:19.933Z | 1df4255 | v4.247.0 scoreboard one truth + back on track options |
