export const SOUND_READY = 'ready';
export const SOUND_UNTESTED = 'untested';
export const SOUND_NO_FILE = 'no-file';
export const SOUND_NO_OUTPUT = 'no-output';
export const SOUND_FAILED = 'failed';

export const readinessForSlot = ({ has = false, outputReady = true, result = null } = {}) => {
  if (!has) return { state: SOUND_NO_FILE, label: 'No file', fix: 'record', reason: 'No recording for this slot.' };
  if (!outputReady) return { state: SOUND_NO_OUTPUT, label: 'No output', fix: 'output', reason: 'Pick caller output.' };
  if (result?.status === 'failed') return { state: SOUND_FAILED, label: 'Needs fix', fix: result.fix || 'retry', reason: result.reason || 'Last attempt failed.' };
  if (result?.status === 'sent') return { state: SOUND_READY, label: 'Ready', fix: null, reason: 'Played successfully.' };
  return { state: SOUND_UNTESTED, label: 'Untested', fix: null, reason: 'Recorded; not played yet.' };
};

export const soundboardProblemCount = (items = []) =>
  items.filter((x) => [SOUND_NO_FILE, SOUND_NO_OUTPUT, SOUND_FAILED].includes(x?.readiness?.state || x?.state)).length;
