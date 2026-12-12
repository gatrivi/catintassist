const PER_WEEK = { 17: 4, 22: 5, 26: 6, 28: 6.5, 30: 7 };

export const perWeekFromWorkDays = (workDays) => PER_WEEK[Number(workDays)] ?? null;

export const optionalWorkdayKind = (dow, perWk) => {
  if (!perWk || perWk >= 7) return null;
  if (dow === 0) return perWk === 6.5 ? 'half' : 'full';
  if (dow === 6) return perWk < 6 ? 'full' : null;
  return null;
};

export const isOptionalWorkday = (dow, perWk) => !!optionalWorkdayKind(dow, perWk);
