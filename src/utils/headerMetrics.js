/** Compact header strip metrics — shared between collapsed + expanded off-call chrome. */

export const buildHeaderStripMetrics = ({
  stats,
  totalDailyMins,
  dailyGoal,
  monthlyProgressRatio,
  monthlyPendingRatio,
  isMonthlyGoalMet,
  isInDeficit,
  currentIdx,
  milestoneLabels,
  liveDailyArs,
  liveMonthlyMins = stats.monthlyMinutes,
}) => {
  const monthPct = ((liveMonthlyMins / (stats.goalMinutes || 1)) * 100).toFixed(1);
  const stepFill = (liveMonthlyMins % 1375) / 1375;
  const stepColor = liveMonthlyMins >= 11000 ? '#fcd34d' : (liveMonthlyMins >= 5500 ? '#a855f7' : '#ef4444');
  const dailyFill = Math.min(1, totalDailyMins / 480);
  const dailyColor = stats.dailyMinutes >= 480 ? '#fcd34d' : (stats.dailyMinutes >= 350 ? '#c084fc' : '#f87171');
  const monthlyColor = isMonthlyGoalMet ? '#10b981' : (isInDeficit ? '#f59e0b' : '#a855f7');

  return {
    totalDailyMins,
    dailyGoal,
    monthPct,
    liveDailyArs,
    monthlyFill: monthlyProgressRatio,
    monthlyPending: monthlyPendingRatio,
    monthlyColor,
    monthlyTooltip: `Banked + live call: ${Math.round(liveMonthlyMins)}m / ${Math.round(stats.goalMinutes)}m (${monthPct}%)`,
    stepFill,
    stepColor,
    stepTooltip: `Step ${currentIdx + 1}/12 · ${Math.round(liveMonthlyMins % 1375)}m / 1375m (includes live call) · ${milestoneLabels[currentIdx]}`,
    dailyFill,
    dailyColor,
    dailyTooltip: `Today: ${Math.round(totalDailyMins)}m banked · min ${Math.round(dailyGoal)}m · 480m focus`,
  };
};
