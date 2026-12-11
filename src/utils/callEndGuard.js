/** Conservative ghost-call protection. Silence can be a hold, so never end it early. */
export const GHOST_CALL_SILENCE_SECONDS = 7 * 60;

 // v4.130.1: a dead Deepgram path also produces "silence" — an STT outage,
 // update reload, or manual disconnect/reconnect is NOT a call end. Only
 // auto-end when the audio path is provably alive (DG connected) yet silent.
export const shouldAutoEndGhostCall = ({ silenceSecs, promptCount, isHold, dgConnected = true }) =>
  !isHold && dgConnected && promptCount >= 3 && silenceSecs > GHOST_CALL_SILENCE_SECONDS;

/** Progress-bar early warning for "call ended but transcription still on". */
export const CALL_END_WARNING_SECONDS = 120; // first warning level in SilenceGuardian
export const callEndWarning = ({
  silenceSecs = 0,
  isActive = true,
  isHold = false,
  isOnAvail = false,
  dgConnected = true,
} = {}) => {
  if (!isActive || isHold || isOnAvail || silenceSecs < CALL_END_WARNING_SECONDS) return null;
  const level = silenceSecs >= 360 ? 3 : silenceSecs >= 240 ? 2 : 1;
  return {
    level,
    silenceSecs: Math.floor(silenceSecs),
    autoEndInSecs: dgConnected ? Math.max(0, Math.ceil(GHOST_CALL_SILENCE_SECONDS - silenceSecs)) : null,
  };
};
