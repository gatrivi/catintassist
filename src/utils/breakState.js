// Auto-break rules (v4.90.0) — pure helpers, unit-tested.
// Rule: break counts EVERY second with no transcription detected, unless
// hold (provider keywords: "one moment", "please hold", …) is active.

/** No transcription for ≥3s and not on hold → break time. */
export const BREAK_SILENCE_GRACE_SECS = 3;

/** Break-cycle rule (v4.248.0): 5–10 min break for every 50 min worked. */
export const WORK_BLOCK_MINS = 50;
export const BREAK_MIN_MINS = 5;
export const BREAK_MAX_MINS = 10;
export const BREAK_DUE_MINS = WORK_BLOCK_MINS;
export const BREAK_OVERDUE_MINS = WORK_BLOCK_MINS + BREAK_MAX_MINS; // 60m

/** A break stint this long counts as a real break (resets the "working
 *  without break" nudge). Short mid-call dead-air gaps do not. */
export const LONG_BREAK_STINT_SECS = BREAK_MIN_MINS * 60;

/** After STOP BREAK, suppress auto-break this long (desk work grace). */
export const MANUAL_BREAK_SUPPRESS_MS = 10 * 60 * 1000;

export const shouldAutoBreak = ({ isHold, silenceSecs }) =>
  !isHold && silenceSecs >= BREAK_SILENCE_GRACE_SECS;

/** Long-enough break stint → restart the "minutes working without break" clock. */
export const shouldResetWorkTimer = (stintSecs) => stintSecs >= LONG_BREAK_STINT_SECS;

/**
 * Pure HUD cycle: where are you in the 50m work / 5–10m break loop?
 * tone: ok (green) · warn (amber) · bad (red)
 * phase: work · due (≥50m) · overdue (≥60m) · break
 */
export const breakCycle = ({
  minutesSinceLastBreak = 0,
  isBreakActive = false,
  breakSeconds = 0,
} = {}) => {
  const worked = Math.max(0, Number(minutesSinceLastBreak) || 0);
  if (isBreakActive) {
    const secs = Math.max(0, Math.floor(Number(breakSeconds) || 0));
    const mins = Math.floor(secs / 60);
    const clock = `${mins}:${String(secs % 60).padStart(2, '0')}`;
    const tone = secs > BREAK_MAX_MINS * 60 ? 'bad' : secs >= BREAK_MIN_MINS * 60 ? 'ok' : 'warn';
    const label = tone === 'bad'
      ? `☕ ${clock} · back to work`
      : tone === 'ok'
        ? `☕ ${clock} · 5–10 good`
        : `☕ ${clock} · rest to 5m`;
    return {
      phase: 'break',
      tone,
      label,
      clock,
      breakMins: mins,
      workedMins: Math.floor(worked),
      detail: `On break ${clock} — 5–10 min for every ${WORK_BLOCK_MINS} min worked`,
    };
  }
  const mins = Math.floor(worked);
  const tone = worked >= BREAK_OVERDUE_MINS ? 'bad' : worked >= BREAK_DUE_MINS ? 'warn' : 'ok';
  const phase = tone === 'bad' ? 'overdue' : tone === 'warn' ? 'due' : 'work';
  const label = phase === 'overdue'
    ? `⚡${mins}m ☕NOW`
    : phase === 'due'
      ? `⚡${mins}m ☕5–10m`
      : `⚡${mins}/${WORK_BLOCK_MINS}m`;
  return {
    phase,
    tone,
    label,
    workedMins: mins,
    workRemainingMins: Math.max(0, Math.ceil(WORK_BLOCK_MINS - worked)),
    detail: phase === 'overdue'
      ? `${mins} min worked since last break — overdue (5–10 min break)`
      : phase === 'due'
        ? `${mins} min worked — take a 5–10 min break`
        : `${mins}/${WORK_BLOCK_MINS} min worked toward next 5–10 min break`,
  };
};
