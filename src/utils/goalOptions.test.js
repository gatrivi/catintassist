import { buildGoalOptions, goalLoadVerdict } from './goalOptions';

const NOW = new Date('2026-12-21T14:28:00'); // Mon; 10.5 workdays left at 6.5/Wk

describe('goalOptions (v4.247.0)', () => {
  it('builds at-a-glance per-workday loads from today', () => {
    const { rows, remainingWorkdays, current } = buildGoalOptions({
      goalMinutes: 13200,
      monthMinutes: 2017,
      dailyMinutes: 25,
      workDays: 28,
      now: NOW,
    });
    expect(remainingWorkdays).toBe(10.5);
    expect(current).toBe(13200);
    const byTarget = Object.fromEntries(rows.map((r) => [r.targetMinutes, r]));
    expect(byTarget[5500].perWorkday).toBe(332);
    expect(byTarget[5500].todayLeft).toBe(307);
    expect(byTarget[5500].recommended).toBe(true);
    expect(byTarget[9231].perWorkday).toBe(687);
    expect(byTarget[11000].perWorkday).toBe(856);
    expect(byTarget[13200].perWorkday).toBe(1065);
    expect(byTarget[13200].todayLeft).toBe(1040);
    expect(byTarget[13200].isCurrent).toBe(true);
    expect(byTarget[16500].perWorkday).toBe(1379);
  });

  it('includes a custom current goal that is not a shipped tier', () => {
    const { rows } = buildGoalOptions({
      goalMinutes: 8000, monthMinutes: 1000, dailyMinutes: 0, workDays: 28, now: NOW,
    });
    const custom = rows.find((r) => r.key === 'current');
    expect(custom).toBeTruthy();
    expect(custom.targetMinutes).toBe(8000);
    expect(custom.isCurrent).toBe(true);
  });

  it('marks the matching shipped tier as current without duplicating it', () => {
    const { rows } = buildGoalOptions({
      goalMinutes: 5500, monthMinutes: 0, dailyMinutes: 0, workDays: 28, now: NOW,
    });
    expect(rows.filter((r) => r.targetMinutes === 5500)).toHaveLength(1);
    expect(rows.find((r) => r.targetMinutes === 5500).isCurrent).toBe(true);
  });

  it('classifies load verdicts by real shift fit', () => {
    expect(goalLoadVerdict(0).tone).toBe('good');
    expect(goalLoadVerdict(332).label).toMatch(/fits 9h/);
    expect(goalLoadVerdict(687).tone).toBe('warn');
    expect(goalLoadVerdict(856).tone).toBe('bad');
    expect(goalLoadVerdict(1500).label).toMatch(/>24h/);
  });
});
