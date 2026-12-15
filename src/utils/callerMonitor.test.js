import { DEFAULT_MONITOR_PROFILE, readCallerMonitor, readCallerMonitorProfile, writeCallerMonitor } from './callerMonitor';

describe('callerMonitor pref (v4.242.0)', () => {
  beforeEach(() => { try { localStorage.clear(); } catch (_) {} });

  test('defaults quiet ON at 20%, no dedicated output', () => {
    expect(readCallerMonitor()).toBe(true);
    expect(readCallerMonitorProfile()).toEqual(DEFAULT_MONITOR_PROFILE);
  });

  test('round-trips enabled, volume and output; legacy 1/0 still read', () => {
    writeCallerMonitor(false);
    expect(readCallerMonitor()).toBe(false);
    const p = writeCallerMonitor(true, { volume: 0.4, sinkId: 'headphones' });
    expect(p).toMatchObject({ enabled: true, volume: 0.4, sinkId: 'headphones' });
    expect(readCallerMonitorProfile()).toEqual(p);
    localStorage.setItem('CATINT_CALLER_MONITOR', '1');
    expect(readCallerMonitorProfile()).toMatchObject({ enabled: true, volume: 0.2 });
    localStorage.setItem('CATINT_CALLER_MONITOR', '0');
    expect(readCallerMonitor()).toBe(false);
  });
});
