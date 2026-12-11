import { GHOST_CALL_SILENCE_SECONDS, shouldAutoEndGhostCall, callEndWarning, CALL_END_WARNING_SECONDS } from './callEndGuard';

test('ends only a confirmed seven-minute ghost call', () => {
  expect(shouldAutoEndGhostCall({ silenceSecs: GHOST_CALL_SILENCE_SECONDS + 1, promptCount: 3, isHold: false })).toBe(true);
  expect(shouldAutoEndGhostCall({ silenceSecs: GHOST_CALL_SILENCE_SECONDS + 1, promptCount: 3, isHold: true })).toBe(false);
  expect(shouldAutoEndGhostCall({ silenceSecs: GHOST_CALL_SILENCE_SECONDS + 1, promptCount: 2, isHold: false })).toBe(false);
});

test('never ends when the STT path is down (outage/reconnect is not a call end)', () => {
  const silent = { silenceSecs: GHOST_CALL_SILENCE_SECONDS + 600, promptCount: 3, isHold: false };
  expect(shouldAutoEndGhostCall({ ...silent, dgConnected: false })).toBe(false);
  expect(shouldAutoEndGhostCall({ ...silent, dgConnected: true })).toBe(true);
});

test('progress-bar warning appears at first silence tier with auto-end countdown', () => {
  expect(callEndWarning({ silenceSecs: CALL_END_WARNING_SECONDS - 1 })).toBeNull();
  expect(callEndWarning({ silenceSecs: CALL_END_WARNING_SECONDS, silenceSecsActual: 1 })).toMatchObject({ level: 1 });
  expect(callEndWarning({ silenceSecs: 240 })).toMatchObject({ level: 2 });
  expect(callEndWarning({ silenceSecs: 360 })).toMatchObject({ level: 3, autoEndInSecs: GHOST_CALL_SILENCE_SECONDS - 360 });
  expect(callEndWarning({ silenceSecs: 120, isHold: true })).toBeNull();
  expect(callEndWarning({ silenceSecs: 120, isOnAvail: true })).toBeNull();
  expect(callEndWarning({ silenceSecs: 120, isActive: false })).toBeNull();
  expect(callEndWarning({ silenceSecs: 120, dgConnected: false })).toMatchObject({ level: 1, autoEndInSecs: null });
});
