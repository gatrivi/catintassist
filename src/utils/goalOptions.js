/**
 * v4.247.0: "Back on Track" options — one row per monthly target.
 *
 * Each row assumes the goal counts FROM TODAY (re-anchored), so the number that
 * matters is simply `remaining ÷ remaining workdays`. That is the at-a-glance
 * answer to "how much do I have to work to get back on track?"
 *
 * Pure functions: no React, no storage. Unit-tested.
 */
import { monthBasis } from './catchUpPlan';

export const GOAL_OPTION_TIERS = [
  { key: 'floor', targetMinutes: 5500, label: '5,500m FLOOR', badge: 'FLOOR', recommended: true },
  { key: 'usd1200', targetMinutes: 9231, label: '9,231m ($1,200)', badge: '$1,200' },
  { key: 'growth', targetMinutes: 11000, label: '11,000m GROWTH', badge: 'GROWTH' },
  { key: 'legend', targetMinutes: 16500, label: '16,500m LEGEND', badge: 'LEGEND' },
];

/** Color + plain label for a per-workday load. */
export const goalLoadVerdict = (perWorkday = 0) => {
  const mins = Math.max(0, Math.round(Number(perWorkday) || 0));
  if (mins <= 0) return { tone: 'good', label: 'done ✓' };
  if (mins > 1440) return { tone: 'bad', label: '🔴 >24h/day' };
  if (mins > 720) return { tone: 'bad', label: '🔴 >12h/day' };
  if (mins > 540) return { tone: 'warn', label: '⚠️ overtime' };
  return { tone: 'good', label: '✅ fits 9h' };
};

/**
 * @returns {{rows: Array, remainingWorkdays: number, current: number}}
 * Each row: key, label, badge, recommended, isCurrent, targetMinutes,
 * remaining, perWorkday, todayLeft, monthlyUsd, perDayUsd, verdict.
 */
export const buildGoalOptions = ({
  goalMinutes = 0,
  monthMinutes = 0,
  dailyMinutes = 0,
  workDays = 0,
  ratePerMinute = 0.13,
  now = new Date(),
} = {}) => {
  const current = Math.max(0, Math.round(Number(goalMinutes) || 0));
  const banked = Math.max(0, Math.round(Number(monthMinutes) || 0));
  const today = Math.max(0, Math.round(Number(dailyMinutes) || 0));
  const rate = Number(ratePerMinute) > 0 ? Number(ratePerMinute) : 0.13;
  const remainingWorkdays = Math.max(0, monthBasis({ workDays, now }).remainingWorkdays || 0);

  let rows = GOAL_OPTION_TIERS.map((tier) => ({
    ...tier,
    isCurrent: current > 0 && Math.round(tier.targetMinutes) === current,
  }));

  // A custom/legacy current goal that is not one of the shipped tiers still
  // gets a row, so the user can see (and re-anchor) the number in force.
  if (current > 0 && !rows.some((row) => row.isCurrent)) {
    rows.push({
      key: 'current',
      targetMinutes: current,
      label: `${current.toLocaleString('en-US')}m CURRENT`,
      badge: 'CURRENT',
      isCurrent: true,
    });
  }

  rows = rows
    .map((row) => {
      const remaining = Math.max(0, row.targetMinutes - banked);
      const perWorkday = remainingWorkdays > 0 ? Math.round(remaining / remainingWorkdays) : 0;
      return {
        ...row,
        remaining,
        perWorkday,
        todayLeft: Math.max(0, perWorkday - today),
        monthlyUsd: Math.round(row.targetMinutes * rate),
        perDayUsd: Math.round(perWorkday * rate),
        verdict: goalLoadVerdict(perWorkday),
      };
    })
    .sort((a, b) => a.targetMinutes - b.targetMinutes);

  return { rows, remainingWorkdays, current };
};
