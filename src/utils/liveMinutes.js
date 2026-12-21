export const bankedMonthlyMinutes = ({ stats = {}, dailyLog = {} } = {}) => {
  const now = new Date();
  const today = now.toDateString();
  const monthKey = `${now.getFullYear()}-${now.getMonth()}`;
  let past = 0;
  Object.entries(dailyLog || {}).forEach(([key, mins]) => {
    if (key === today) return;
    const d = new Date(key);
    if (Number.isNaN(d.getTime()) || `${d.getFullYear()}-${d.getMonth()}` !== monthKey) return;
    past += Number(mins) || 0;
  });
  return Math.max(Number(stats.monthlyMinutes) || 0, Math.round(past + (Number(stats.dailyMinutes) || 0)));
};

export const liveMinutes = ({ stats = {}, dailyLog = {}, sessionSeconds = 0, isActive = false } = {}) => {
  const unbanked = isActive ? Math.max(0, Number(sessionSeconds) || 0) / 60 : 0;
  const daily = (Number(stats.dailyMinutes) || 0) + unbanked;
  const monthlyBanked = bankedMonthlyMinutes({ stats, dailyLog });
  // v4.247.0: minutes the accumulator has that the day log does not. Usually a
  // call that crossed midnight before the rollover could log it. Surfaced (and
  // 1-tap re-summable) instead of silently inflating the month bar.
  const now = new Date();
  const today = now.toDateString();
  const monthKey = `${now.getFullYear()}-${now.getMonth()}`;
  const logSum = Math.round(
    Object.entries(dailyLog || {}).reduce((sum, [key, mins]) => {
      if (key === today) return sum; // today is stats.dailyMinutes below
      const d = new Date(key);
      if (Number.isNaN(d.getTime()) || `${d.getFullYear()}-${d.getMonth()}` !== monthKey) return sum;
      return sum + (Number(mins) || 0);
    }, 0) + (Number(stats.dailyMinutes) || 0),
  );
  const unlogged = Math.max(0, Math.round((Number(stats.monthlyMinutes) || 0) - logSum));
  return { unbanked, daily, monthlyBanked, monthly: monthlyBanked + unbanked, unlogged };
};
