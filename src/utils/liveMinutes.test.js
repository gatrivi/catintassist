import { bankedMonthlyMinutes, liveMinutes } from './liveMinutes';

test('live minutes include current call in daily and monthly, banked never shrinks', () => {
  const stats = { dailyMinutes: 59, monthlyMinutes: 997 };
  const dailyLog = { 'Wed Dec 10 2026': 120 };
  const out = liveMinutes({ stats, dailyLog, sessionSeconds: 3540, isActive: true });
  expect(out.unbanked).toBe(59);
  expect(out.daily).toBe(118);
  expect(out.monthlyBanked).toBe(bankedMonthlyMinutes({ stats, dailyLog }));
  expect(out.monthly).toBe(out.monthlyBanked + 59);
  expect(liveMinutes({ stats, dailyLog, sessionSeconds: 3540, isActive: false }).daily).toBe(59);
});
