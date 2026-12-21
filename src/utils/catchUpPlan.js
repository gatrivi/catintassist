/**
 * v4.96.0: Single source of truth for "am I behind, and what do I do today?"
 *
 * Behind = behind MONTH pace: expected-by-today = goalMinutes / daysInMonth × day
 * (same math DashboardHeader used for its old DEFICIT line) — UNLESS the goal
 * carries an anchor (see goalSetAt/goalBaseMinutes below), in which case the
 * pace clock starts the day the goal was banked.
 * Catch-up is spread evenly over the remaining days (today included).
 */

export const fmtHm = (m) => `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, '0')}m`;

/**
 * The month's calendar/workday basis. ONE place for this rounding, so the
 * derived bank target (goalAnchor.js) and `requiredToday` can never disagree.
 * workDays = 0 → legacy calendar-day basis.
 */
/**
 * v4.191.0: monthly workday basis → days per week (the dial's 5 options).
 * 6.5/Wk = Mon–Sat + half a Sunday.
 */
export const PER_WEEK_BY_WORKDAYS = { 17: 4, 22: 5, 26: 6, 28: 6.5, 30: 7 };

/** How much of a weekday (0=Sun … 6=Sat) one pattern works. */
const dayWeight = (perWk, dow) => {
  if (perWk >= 7) return 1;
  if (dow === 0) return perWk === 6.5 ? 0.5 : 0; // Sunday
  if (dow === 6) return perWk >= 6 ? 1 : 0; // Saturday
  return perWk === 4 ? 0.8 : 1; // Mon–Fri (4/Wk = any 4 of the 5)
};

/**
 * v4.191.0: REAL workdays left, today included, from the calendar — not a
 * month average. Oct 21–31 2026 at 6/Wk = 10 days (the average said 9).
 */
export const realWorkdaysLeft = (perWk, now = new Date()) => {
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  let total = 0;
  for (let d = now.getDate(); d <= daysInMonth; d += 1) {
    total += dayWeight(perWk, new Date(now.getFullYear(), now.getMonth(), d).getDay());
  }
  return Math.round(total * 10) / 10;
};

export const monthBasis = ({ workDays = 0, now = new Date() } = {}) => {
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const currentDay = now.getDate();
  const remainingDays = Math.max(1, daysInMonth - currentDay + 1);
  const perWk = PER_WEEK_BY_WORKDAYS[workDays];
  let remainingWorkdays = remainingDays; // 0 = legacy calendar-day basis
  if (perWk) remainingWorkdays = Math.max(1, realWorkdaysLeft(perWk, now));
  else if (workDays > 0) remainingWorkdays = Math.max(1, Math.round((remainingDays * workDays) / daysInMonth));
  return { daysInMonth, currentDay, remainingDays, remainingWorkdays };
};

/** Day-of-month of an anchor date ('YYYY-MM-DD' or Date), or null when it is
 *  missing / unparseable / from another month (a stale anchor is ignored). */
export const goalSetDayOfMonth = (goalSetAt, now = new Date()) => {
  if (!goalSetAt) return null;
  let d = goalSetAt instanceof Date ? goalSetAt : new Date(`${goalSetAt}T00:00:00`);
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  if (d.getFullYear() !== now.getFullYear() || d.getMonth() !== now.getMonth()) return null;
  return d.getDate();
};

/**
 * ANCHORED-GOAL: expected-by-today, anchored when the goal has a set date.
 *
 * Legacy (no anchor): goal expected since day 1 → goal × day / daysInMonth.
 * Anchored: the goal only started counting when it was banked, from a base of
 * minutes already worked →
 *   expected = base + (goal − base) × (days since set / days set→month end)
 * so on the day you bank it the deficit is 0, and it grows one day's worth per
 * day after that (landing exactly on goalMinutes on the last day of the month).
 */
export const expectedByTodayFor = ({
  goalMinutes = 5500,
  goalBaseMinutes = 0,
  goalSetAt = null,
  now = new Date(),
  daysInMonth,
  currentDay,
  monthlyMinutes = null,
  workDays = 0,
} = {}) => {
  const dInMo = daysInMonth ?? new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const day = currentDay ?? now.getDate();
  const setDay = goalSetDayOfMonth(goalSetAt, now);
  const perWk = PER_WEEK_BY_WORKDAYS[workDays];

  // v4.247.0: ONE pace basis. When a workday schedule is known, the expected
  // line follows real workdays (rest days do not make you "behind").
  if (!setDay) {
    if (perWk) return scheduledExpectedByTodayFor({ goalMinutes, workDays, now });
    return Math.round((goalMinutes / dInMo) * day); // legacy calendar basis
  }

  // v4.213.0: base minutes can never exceed actual banked minutes this month, nor the goal itself.
  const maxBase = monthlyMinutes !== null && monthlyMinutes !== undefined
    ? Math.min(Math.max(0, Number(monthlyMinutes) || 0), goalMinutes)
    : goalMinutes;
  const base = Math.max(0, Math.min(Number(goalBaseMinutes) || 0, maxBase));

  if (perWk) {
    const year = now.getFullYear();
    const month = now.getMonth();
    const dayAfterSet = new Date(year, month, setDay + 1);
    // Set on the last day → no later workdays; the remainder lands on that day.
    const totalAfterSet = dayAfterSet.getMonth() === month
      ? Math.max(0, realWorkdaysLeft(perWk, dayAfterSet))
      : 0;
    if (totalAfterSet <= 0) return Math.round(base);
    const tomorrow = new Date(year, month, day + 1);
    const remainingAfterToday = tomorrow.getMonth() === month
      ? realWorkdaysLeft(perWk, tomorrow)
      : 0;
    const elapsed = Math.max(0, totalAfterSet - remainingAfterToday);
    return Math.round(base + (goalMinutes - base) * (Math.min(totalAfterSet, elapsed) / totalAfterSet));
  }

  const span = Math.max(1, dInMo - setDay); // set day → month end (0 when set on the last day)
  const elapsed = Math.max(0, Math.min(day - setDay, span));
  return Math.round(base + (goalMinutes - base) * (elapsed / span));
};

/** Scheduled-rest-day pace for consumers that use monthBasis.remainingWorkdays.
 * Only applies to legacy full-month pace (no mid-month `goalSetAt`); anchored
 * goals keep `expectedByToday`, and `workDays=0` keeps calendar pace. */
export const scheduledExpectedByTodayFor = ({ goalMinutes = 5500, workDays = 0, now = new Date() } = {}) => {
  const perWk = PER_WEEK_BY_WORKDAYS[workDays];
  if (!perWk) return null;
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  const monthStart = new Date(year, month, 1);
  const tomorrow = new Date(year, month, day + 1);
  const totalWorkdaysMonth = Math.max(1, realWorkdaysLeft(perWk, monthStart));
  const remainingToday = realWorkdaysLeft(perWk, new Date(year, month, day));
  // Last day: tomorrow is next month → no current-month workdays after today.
  const remainingAfterToday = tomorrow.getMonth() === month
    ? realWorkdaysLeft(perWk, tomorrow)
    : 0;
  const todayWeight = Math.max(0, remainingToday - remainingAfterToday);
  const elapsedWorkdays = Math.max(0, totalWorkdaysMonth - remainingToday + todayWeight);
  return Math.round(goalMinutes * Math.min(totalWorkdaysMonth, elapsedWorkdays) / totalWorkdaysMonth);
};

// v4.101.0: optional `workDays` (days you actually work per month, e.g. 28 for
// 6.5/Wk). When set, catch-up spreads over REMAINING WORKDAYS, not calendar
// days — so "need today" matches what a 6.5-day week really demands.
// v4.247.0: expectedByToday follows the same workday calendar, so the deficit,
// the pace ghost and DAILY NEED can never disagree.
export const computeCatchUp = ({
  goalMinutes = 5500,
  monthlyMinutes = 0, // includes today's dailyMinutes
  dailyMinutes = 0,
  workDays = 0, // 0 = legacy calendar-day basis
  now = new Date(),
  // ANCHORED-GOAL: goal anchor — optional, absent = legacy full-month pace.
  goalSetAt = null, // 'YYYY-MM-DD' the goal was banked
  goalBaseMinutes = 0, // minutes already worked when it was banked
}) => {
  const { daysInMonth, currentDay, remainingDays, remainingWorkdays } = monthBasis({ workDays, now });

  const expectedByToday = expectedByTodayFor({
    goalMinutes, goalBaseMinutes, goalSetAt, now, daysInMonth, currentDay, monthlyMinutes, workDays,
  });
  const deficitMins = Math.round(expectedByToday - monthlyMinutes); // + = behind

  const remainingGoal = Math.max(0, goalMinutes - monthlyMinutes);
  const requiredToday = Math.round(remainingGoal / remainingWorkdays);
  const needToday = Math.max(0, requiredToday - dailyMinutes);

  // v4.223.0: Unreachable check — if daily need exceeds 24 hours (1440m)
  // or remaining goal exceeds total hours left across all remaining workdays.
  const isUnreachable = remainingWorkdays > 0 && (requiredToday > 1440 || remainingGoal > remainingWorkdays * 1440);

  // Per-workday load for the days AFTER today, assuming today hits requiredToday
  const daysAfter = remainingWorkdays - 1;
  const thenPerDay = daysAfter >= 1
    ? Math.round(Math.max(0, remainingGoal - requiredToday) / daysAfter)
    : Math.max(0, remainingGoal - requiredToday);

  // Verdict: can needToday still fit today at all?
  const minsUntil = (h) => {
    const t = new Date(now); t.setHours(h, 0, 0, 0);
    return Math.round((t - now) / 60000);
  };
  let verdict = 'on-track';
  if (needToday > 0) {
    if (needToday <= minsUntil(18)) verdict = 'fits-by-18';
    else if (needToday <= minsUntil(23)) verdict = 'needs-ot';
    else verdict = 'impossible';
  }

  // Estimated clock-off if you start needToday right now (null if impossible or unreachable)
  const offEta = (needToday > 0 && needToday <= 1440 && verdict !== 'impossible' && !isUnreachable)
    ? new Date(now.getTime() + needToday * 60000)
    : null;

  // v4.247.0: kept for compatibility — `expectedByToday` is now the ONE pace
  // value (workday-based whenever `workDays` is known). Every surface reads the
  // same deficit instead of one calendar line and one workday line.
  const scheduledExpectedByToday = expectedByToday;
  const scheduledDeficitMins = deficitMins;

  return {
    expectedByToday,
    deficitMins,
    scheduledExpectedByToday,
    scheduledDeficitMins,
    remainingDays,
    remainingWorkdays, // v4.101.0
    requiredToday,
    needToday,
    thenPerDay,
    daysAfter,
    isUnreachable,
    verdict,
    offEta, // Date | null
  };
};

const VERDICT_LABEL = {
  'on-track': '✅ on pace',
  'fits-by-18': '✅ fits by 18:00',
  'needs-ot': '⚠️ needs OT to 23:00',
  impossible: "🔴 won't fit today",
  unreachable: '🚨 goal unreachable (>24h/day)',
};

/** One-liner for the expanded dashboard strip. */
export const formatCatchUpLine = (plan) => {
  if (!plan) return '';
  if (plan.deficitMins > 30) {
    return `📉 BEHIND ${fmtHm(plan.deficitMins)} · today → ${fmtHm(plan.needToday)}` +
      (plan.offEta ? ` (off ≈ ${String(plan.offEta.getHours()).padStart(2, '0')}:${String(plan.offEta.getMinutes()).padStart(2, '0')})` : '') +
      (plan.daysAfter >= 1 ? ` · then ${fmtHm(plan.thenPerDay)}/day × ${plan.daysAfter}d` : '');
  }
  if (plan.deficitMins < -30) return `📈 AHEAD ${fmtHm(-plan.deficitMins)}`;
  return '✅ ON PACE';
};

export const formatCatchUpVerdict = (plan) => (!plan ? '' : VERDICT_LABEL[plan.verdict] || '');
