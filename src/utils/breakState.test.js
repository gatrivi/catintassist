import {
  shouldAutoBreak,
  shouldResetWorkTimer,
  breakCycle,
  BREAK_SILENCE_GRACE_SECS,
  LONG_BREAK_STINT_SECS,
  WORK_BLOCK_MINS,
  BREAK_MIN_MINS,
  BREAK_MAX_MINS,
} from './breakState';

describe('breakState auto-break rules', () => {
  it('counts break after 3s of no transcription, unless on hold', () => {
    expect(shouldAutoBreak({ isHold: false, silenceSecs: 3 })).toBe(true);
    expect(shouldAutoBreak({ isHold: false, silenceSecs: BREAK_SILENCE_GRACE_SECS - 0.1 })).toBe(false);
    expect(shouldAutoBreak({ isHold: false, silenceSecs: 600 })).toBe(true);
    // hold (provider keywords) pauses break counting
    expect(shouldAutoBreak({ isHold: true, silenceSecs: 600 })).toBe(false);
  });

  it('only 5m+ stints reset the working-without-break clock', () => {
    expect(LONG_BREAK_STINT_SECS).toBe(BREAK_MIN_MINS * 60);
    expect(shouldResetWorkTimer(3)).toBe(false);
    expect(shouldResetWorkTimer(LONG_BREAK_STINT_SECS - 1)).toBe(false);
    expect(shouldResetWorkTimer(LONG_BREAK_STINT_SECS)).toBe(true);
    expect(shouldResetWorkTimer(1200)).toBe(true);
  });
});

describe('breakCycle (50m work / 5–10m break)', () => {
  it('works green up to 50m', () => {
    expect(WORK_BLOCK_MINS).toBe(50);
    expect(breakCycle({ minutesSinceLastBreak: 0 })).toMatchObject({ phase: 'work', tone: 'ok', label: '⚡0/50m' });
    expect(breakCycle({ minutesSinceLastBreak: 49.9 })).toMatchObject({ phase: 'work', tone: 'ok', label: '⚡49/50m' });
  });

  it('nudges amber from 50m to 60m', () => {
    expect(breakCycle({ minutesSinceLastBreak: 50 })).toMatchObject({ phase: 'due', tone: 'warn' });
    expect(breakCycle({ minutesSinceLastBreak: 59 })).toMatchObject({ phase: 'due', tone: 'warn', label: '⚡59m ☕5–10m' });
  });

  it('marks red at 60m+ without a break', () => {
    expect(breakCycle({ minutesSinceLastBreak: 60 })).toMatchObject({ phase: 'overdue', tone: 'bad', label: '⚡60m ☕NOW' });
    expect(breakCycle({ minutesSinceLastBreak: 95 })).toMatchObject({ phase: 'overdue', tone: 'bad' });
  });

  it('break: amber under 5m, green 5–10m, red over 10m', () => {
    expect(BREAK_MAX_MINS).toBe(10);
    expect(breakCycle({ minutesSinceLastBreak: 50, isBreakActive: true, breakSeconds: 0 })).toMatchObject({ phase: 'break', tone: 'warn', clock: '0:00' });
    expect(breakCycle({ minutesSinceLastBreak: 50, isBreakActive: true, breakSeconds: 299 })).toMatchObject({ phase: 'break', tone: 'warn', clock: '4:59' });
    expect(breakCycle({ minutesSinceLastBreak: 50, isBreakActive: true, breakSeconds: 300 })).toMatchObject({ phase: 'break', tone: 'ok', clock: '5:00' });
    expect(breakCycle({ minutesSinceLastBreak: 50, isBreakActive: true, breakSeconds: 600 })).toMatchObject({ phase: 'break', tone: 'ok', clock: '10:00' });
    expect(breakCycle({ minutesSinceLastBreak: 50, isBreakActive: true, breakSeconds: 601 })).toMatchObject({ phase: 'break', tone: 'bad', clock: '10:01' });
  });
});
