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
  return { unbanked, daily, monthlyBanked, monthly: monthlyBanked + unbanked };
};
