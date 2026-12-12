import { isOptionalWorkday, optionalWorkdayKind, perWeekFromWorkDays } from './workdaySchedule';

test('workday dial maps to optional weekend days', () => {
  expect(perWeekFromWorkDays(28)).toBe(6.5);
  expect(optionalWorkdayKind(0, 5)).toBe('full');
  expect(optionalWorkdayKind(6, 5)).toBe('full');
  expect(optionalWorkdayKind(0, 6)).toBe('full');
  expect(optionalWorkdayKind(6, 6)).toBe(null);
  expect(optionalWorkdayKind(0, 6.5)).toBe('half');
  expect(isOptionalWorkday(6, 7)).toBe(false);
  expect(isOptionalWorkday(0, 0)).toBe(false);
});
