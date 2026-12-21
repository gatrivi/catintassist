import {
  computeCatchUp, formatCatchUpLine, formatCatchUpVerdict, fmtHm,
  monthBasis, expectedByTodayFor, goalSetDayOfMonth, realWorkdaysLeft,
} from './catchUpPlan';

// Fixed "now" so the math is deterministic in tests
const NOON = new Date('2026-09-10T12:00:00'); // day 10 of 30, 6h to 18:00, 11h to 23:00

describe('catchUpPlan', () => {
  it('computes month-pace deficit (positive = behind)', () => {
    // goal 3000m / 30d = 100m/day → expected by day 10 = 1000
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 628, dailyMinutes: 60, now: NOON });
    expect(p.expectedByToday).toBe(1000);
    expect(p.deficitMins).toBe(372);
    expect(p.remainingDays).toBe(21);
  });

  it('spreads catch-up over remaining days incl. today, then flattens after', () => {
    // remaining = 3000-628 = 2372 over 21 days → 113 today, then 2259/20 ≈ 113
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 628, dailyMinutes: 60, now: NOON });
    expect(p.requiredToday).toBe(113);
    expect(p.needToday).toBe(53);
    expect(p.thenPerDay).toBe(113);
    expect(p.daysAfter).toBe(20);
  });

  it('verdict: fits by 18:00 when need fits before 18h', () => {
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 628, dailyMinutes: 60, now: NOON });
    expect(p.verdict).toBe('fits-by-18');
    expect(formatCatchUpVerdict(p)).toBe('✅ fits by 18:00');
  });

  it('verdict: needs OT when past 18:00 cutoff but before 23:00', () => {
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 628, dailyMinutes: 60, now: new Date('2026-09-10T18:30:00') });
    expect(p.verdict).toBe('needs-ot');
  });

  it('verdict: impossible when need exceeds even 23:00', () => {
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 0, dailyMinutes: 0, now: new Date('2026-09-10T22:30:00') });
    // need ≈ 150m but only 30m to 23:00
    expect(p.verdict).toBe('impossible');
    expect(formatCatchUpVerdict(p)).toBe("🔴 won't fit today");
  });

  it('verdict: on-track when month pace met or ahead', () => {
    const done = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 1100, dailyMinutes: 100, now: NOON });
    expect(done.deficitMins).toBe(-100);
    expect(done.needToday).toBe(0);
    expect(done.verdict).toBe('on-track');
    expect(formatCatchUpLine(done)).toBe('📈 AHEAD 1h40m');
  });

  it('formats a behind line with deficit, today target and per-day split', () => {
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 628, dailyMinutes: 60, now: NOON });
    const line = formatCatchUpLine(p);
    expect(line).toContain('📉 BEHIND 6h12m');
    expect(line).toContain('today → 0h53m');
    expect(line).toContain('then 1h53m/day × 20d');
    expect(line).toContain('off ≈ 12:53');
  });

  it('near-pace (±30m) reads as ON PACE, no noise', () => {
    const near = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 990, dailyMinutes: 60, now: NOON });
    expect(near.deficitMins).toBe(10);
    expect(formatCatchUpLine(near)).toBe('✅ ON PACE');
  });

  it('first of month: only day-1 quota expected (100m), 30d left', () => {
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 0, dailyMinutes: 0, now: new Date('2026-09-01T09:00:00') });
    expect(p.deficitMins).toBe(100); // month-pace convention: day N expects N × daily quota
    expect(p.remainingDays).toBe(30);
  });

  it('last day of month: daysAfter = 0, thenPerDay = leftover only', () => {
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 2900, dailyMinutes: 0, now: new Date('2026-09-30T10:00:00') });
    expect(p.remainingDays).toBe(1);
    expect(p.daysAfter).toBe(0);
    expect(p.requiredToday).toBe(100);
    expect(p.thenPerDay).toBe(0);
  });

  it('fmtHm renders hours+padded minutes', () => {
    expect(fmtHm(372)).toBe('6h12m');
    expect(fmtHm(60)).toBe('1h00m');
  });

  // v4.101.0: workday basis — catch-up spreads over remaining WORKDAYS
  it('workDays basis: spread over remaining workdays, not calendar days', () => {
    // v4.191.0 real calendar: Sep 10–30 2026 at 6.5/Wk = 18 Mon–Sat + 3 half Sundays = 19.5
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 628, dailyMinutes: 60, workDays: 28, now: NOON });
    expect(p.remainingWorkdays).toBe(19.5);
    expect(p.requiredToday).toBe(Math.round(2372 / 19.5)); // 122 not 113
    expect(p.daysAfter).toBe(18.5);
  });

  it('workDays basis: no workDays → legacy calendar behavior unchanged', () => {
    const p = computeCatchUp({ goalMinutes: 3000, monthlyMinutes: 628, dailyMinutes: 60, workDays: 0, now: NOON });
    expect(p.remainingWorkdays).toBe(p.remainingDays);
    expect(p.requiredToday).toBe(113);
  });

  it('workDays basis: user scenario — small real deficit, not a 77h scare', () => {
    // 9231m goal ($1200 @ $0.13), day 11 of Sep, 1192m banked, 6.5/Wk (28d)
    const p = computeCatchUp({ goalMinutes: 9231, monthlyMinutes: 1192, dailyMinutes: 0, workDays: 28, now: new Date('2026-09-11T12:00:00') });
    // deficit vs even spread ≈ 9231*11/30 − 1192 ≈ 2193m; remaining 8039m over
    // v4.191.0 real calendar: 18.5 workdays left → 435m/workday (honest, not a scare).
    expect(p.deficitMins).toBeGreaterThan(0);
    expect(p.requiredToday).toBe(435);
    expect(p.remainingWorkdays).toBe(18.5);
  });

  // ── ANCHORED-GOAL: a goal banked MID-MONTH counts from the day it is banked ──
  // Sep 2026 = 30 days. 40h/wk @ 5d/wk = 480m/workday; 22d/mo basis.
  const PER_WORKDAY = 480;         // 40h/wk ÷ 5
  const MID = new Date('2026-09-20T12:00:00');
  const MID_ISO = '2026-09-20';

  describe('goal anchor (mid-month banking)', () => {
    it('monthBasis matches the legacy spread (22d basis, day 20 of 30)', () => {
      const b = monthBasis({ workDays: 22, now: MID });
      expect(b).toEqual({ daysInMonth: 30, currentDay: 20, remainingDays: 11, remainingWorkdays: 8 });
    });

    it('anchor detection: missing / malformed / other-month dates are ignored', () => {
      expect(goalSetDayOfMonth(null, MID)).toBeNull();
      expect(goalSetDayOfMonth('nope', MID)).toBeNull();
      expect(goalSetDayOfMonth('2026-08-20', MID)).toBeNull(); // stale month → legacy
      expect(goalSetDayOfMonth(MID_ISO, MID)).toBe(20);
    });

    it('legacy path is untouched: no anchor → goal × day / daysInMonth', () => {
      expect(expectedByTodayFor({ goalMinutes: 10560, now: MID })).toBe(7040);
      expect(expectedByTodayFor({ goalMinutes: 10560, goalBaseMinutes: 0, goalSetAt: null, now: MID })).toBe(7040);
    });

    it('deficit grows one WORKDAY of the commitment at a time after banking', () => {
      // 9840 banked on Sun 20th from a 6000m base: 3840m over the 8 workdays to month end
      const at = (day) => computeCatchUp({
        goalMinutes: 9840, monthlyMinutes: 6000, dailyMinutes: 0, workDays: 22,
        goalSetAt: MID_ISO, goalBaseMinutes: 6000,
        now: new Date(`2026-09-${String(day).padStart(2, '0')}T12:00:00`),
      });
      expect(at(20).deficitMins).toBe(0);      // the day you bank: exactly on pace
      expect(at(24).deficitMins).toBe(1920);   // 4 workdays later, nothing worked since
      expect(at(30).deficitMins).toBe(3840);   // last day: the whole remainder is due
    });

    it('Sep 20, 22d basis, 0 banked → on pace, 480m today (not 22h / impossible)', () => {
      // target derived forward by the dial: 0 worked + 480 × 8 workdays left
      const p = computeCatchUp({
        goalMinutes: 3840, monthlyMinutes: 0, dailyMinutes: 0, workDays: 22,
        goalSetAt: MID_ISO, goalBaseMinutes: 0, now: MID,
      });
      expect(p.expectedByToday).toBe(0);
      expect(p.deficitMins).toBe(0);
      expect(p.requiredToday).toBe(480);
      expect(p.needToday).toBe(480);
      expect(p.remainingWorkdays).toBe(8);
      expect(p.verdict).toBe('needs-ot'); // 8h committed at noon → OT, never "impossible"
    });

    it('Sep 20, 22d basis, 6000 banked from a 6000 base → ~0 deficit', () => {
      const p = computeCatchUp({
        goalMinutes: 9840, monthlyMinutes: 6000, dailyMinutes: 0, workDays: 22,
        goalSetAt: MID_ISO, goalBaseMinutes: 6000, now: MID,
      });
      expect(p.expectedByToday).toBe(6000);
      expect(p.deficitMins).toBe(0);
      expect(p.requiredToday).toBe(480);
      expect(formatCatchUpLine(p)).toBe('✅ ON PACE');
    });

    it('same 6000 banked WITHOUT an anchor uses the workday pace (not calendar days)', () => {
      const p = computeCatchUp({ goalMinutes: 10560, monthlyMinutes: 6000, dailyMinutes: 0, workDays: 22, now: MID });
      expect(p.deficitMins).toBe(720);
      expect(p.scheduledDeficitMins).toBe(720);
      expect(p.requiredToday).toBe(570);
    });

    it('Sep 1, 22d basis, 0 banked → full-month quota 10560m @ 480m/day', () => {
      const p = computeCatchUp({
        goalMinutes: 10560, monthlyMinutes: 0, dailyMinutes: 0, workDays: 22,
        goalSetAt: '2026-09-01', goalBaseMinutes: 0,
        now: new Date('2026-09-01T09:00:00'),
      });
      expect(p.remainingWorkdays).toBe(22);
      expect(p.requiredToday).toBe(480);
      expect(p.expectedByToday).toBe(0);
      expect(p.deficitMins).toBe(0);
    });

    it('Sep 28 (Mon: 3 real workdays left): 320m today, not 88h', () => {
      const p = computeCatchUp({
        goalMinutes: 960, monthlyMinutes: 0, dailyMinutes: 0, workDays: 22,
        goalSetAt: '2026-09-28', goalBaseMinutes: 0,
        now: new Date('2026-09-28T12:00:00'),
      });
      expect(p.remainingWorkdays).toBe(3);
      expect(p.requiredToday).toBe(320);
      expect(p.deficitMins).toBe(0);
      const legacy = computeCatchUp({ goalMinutes: 10560, monthlyMinutes: 0, dailyMinutes: 0, workDays: 22, now: new Date('2026-09-28T12:00:00') });
      expect(legacy.deficitMins).toBe(9600); // still huge (21 of 22 workdays elapsed)
      expect(legacy.verdict).toBe('impossible');
    });

    it('Sep 30 (last day): the whole remainder is due, exactly at month end', () => {
      const p = computeCatchUp({
        goalMinutes: 9840, monthlyMinutes: 6000, dailyMinutes: 0, workDays: 22,
        goalSetAt: MID_ISO, goalBaseMinutes: 6000,
        now: new Date('2026-09-30T12:00:00'),
      });
      expect(p.remainingWorkdays).toBe(1);
      expect(p.deficitMins).toBe(3840);
      expect(p.requiredToday).toBe(3840);
    });

    it('a stale anchor from a previous month falls back to legacy pace', () => {
      const anchored = computeCatchUp({
        goalMinutes: 10560, monthlyMinutes: 1000, dailyMinutes: 0, workDays: 22,
        goalSetAt: '2026-08-20', goalBaseMinutes: 0, now: MID,
      });
      const legacy = computeCatchUp({ goalMinutes: 10560, monthlyMinutes: 1000, dailyMinutes: 0, workDays: 22, now: MID });
      expect(anchored.expectedByToday).toBe(legacy.expectedByToday);
    });

    it('a goal banked ahead of the base keeps a monotonic expected line', () => {
      // base clamped to the target: custom goal below what is already worked
      const p = computeCatchUp({
        goalMinutes: 5000, monthlyMinutes: 6000, dailyMinutes: 0, workDays: 22,
        goalSetAt: MID_ISO, goalBaseMinutes: 6000, now: MID,
      });
      expect(p.expectedByToday).toBe(5000); // clamped, never below the target
      expect(p.deficitMins).toBe(-1000);
      expect(p.requiredToday).toBe(0);      // nothing left to do
    });

    it('v4.213.0: goalBaseMinutes higher than monthlyMinutes is clamped to monthlyMinutes', () => {
      // User scenario: monthlyMinutes = 100, goal = 5500, but goalBaseMinutes was saved as 5500
      const p = computeCatchUp({
        goalMinutes: 5500,
        monthlyMinutes: 100,
        dailyMinutes: 100,
        workDays: 28,
        goalSetAt: '2026-11-16',
        goalBaseMinutes: 5500, // corrupt/stale stored base
        now: new Date('2026-11-16T14:55:00'),
      });
      // Base clamped to monthlyMinutes (100) -> expectedByToday is 100 on bank day, deficit is 0
      expect(p.expectedByToday).toBe(100);
      expect(p.deficitMins).toBe(0);
    });
  });

  describe('v4.223.0 isUnreachable & impossible offEta sanity', () => {
    it('flags isUnreachable when daily need exceeds 24 hours (1440m)', () => {
      // 13,200m (220h) goal with 2692m banked on Nov 24 (6.5 workdays left)
      // 10,508m remaining / 6.5d = 1617m/day (26h 57m)
      const p = computeCatchUp({
        goalMinutes: 13200,
        monthlyMinutes: 2692,
        dailyMinutes: 41,
        workDays: 28, // 6.5/wk
        now: new Date('2026-11-24T12:00:00'),
      });
      expect(p.requiredToday).toBeGreaterThan(1440);
      expect(p.isUnreachable).toBe(true);
      expect(p.offEta).toBeNull(); // never prints a next-day 14:42 clock-off
    });

    it('keeps isUnreachable false when daily need is under 1440m', () => {
      const p = computeCatchUp({
        goalMinutes: 5500,
        monthlyMinutes: 2692,
        dailyMinutes: 41,
        workDays: 28,
        now: new Date('2026-11-24T12:00:00'),
      });
      expect(p.requiredToday).toBeLessThan(1440);
      expect(p.isUnreachable).toBe(false);
    });
  });
});

describe('v4.236.1 scheduled pace + scoreboard invariants', () => {
  it('uses scheduled rest days for pace; pace/catch-up/remaining/progress agree', () => {
    const p = computeCatchUp({
      goalMinutes: 13200,
      monthlyMinutes: 997,
      dailyMinutes: 62,
      workDays: 28,
      now: new Date(2026, 11, 11, 14, 56),
    });
    expect(p.scheduledExpectedByToday).toBeGreaterThan(4684); // calendar pace would understate scheduled pace
    expect(p.scheduledDeficitMins + 997).toBe(p.scheduledExpectedByToday); // behind + done = pace by today
    expect(Math.round((13200 - 997) / p.remainingWorkdays)).toBe(p.requiredToday);
    expect(p.remainingWorkdays).toBeGreaterThan(0);
    expect(p.requiredToday).toBeGreaterThan(0);
    expect(p.requiredToday).toBeLessThan(1440);
    expect(p.requiredToday).not.toBe(600); // only a real equal number passes
  });

  it('v4.247.0: one deficit — header chip and race board can no longer disagree', () => {
    const p = computeCatchUp({
      goalMinutes: 13200,
      monthlyMinutes: 2017,
      dailyMinutes: 25,
      workDays: 28,
      now: new Date(2026, 11, 21, 14, 28),
    });
    expect(p.expectedByToday).toBe(8876); // 13,200 × 19.5 / 29 workdays
    expect(p.deficitMins).toBe(6859);
    expect(p.scheduledExpectedByToday).toBe(p.expectedByToday);
    expect(p.scheduledDeficitMins).toBe(p.deficitMins);
  });
});

describe('v4.191.0 realWorkdaysLeft (real calendar)', () => {
  const OCT21 = new Date('2026-10-21T10:00:00'); // Wed; Sat 24, Sun 25, Sat 31 left
  it('Oct 21–31 2026: 5→8, 6→10, 6.5→10.5, 7→11', () => {
    expect([5, 6, 6.5, 7].map((p) => realWorkdaysLeft(p, OCT21))).toEqual([8, 10, 10.5, 11]);
  });
  it('monthBasis uses it for the dial bases', () => {
    expect(monthBasis({ workDays: 26, now: OCT21 }).remainingWorkdays).toBe(10);
  });
});
