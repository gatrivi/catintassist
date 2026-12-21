import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { IdleMonthCalendar } from './IdleMonthCalendar';
import * as Session from '../contexts/SessionContext';

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  localStorage.clear();
});

describe('IdleMonthCalendar', () => {
  test('renders month title, days of week, and compact legend', () => {
    jest.spyOn(Session, 'useSession').mockReturnValue({
      stats: { goalMinutes: 5500, monthlyMinutes: 1000, dailyMinutes: 150 },
      dailyLog: {},
      goalWorkDays: 28,
    });

    render(<IdleMonthCalendar />);
    expect(screen.getByText(/Mon/)).toBeInTheDocument();
    expect(screen.getByText(/Fri/)).toBeInTheDocument();
    expect(screen.getByText(/Done/)).toBeInTheDocument();
    expect(screen.getByText(/Partial/)).toBeInTheDocument();
    expect(screen.getByText(/Rest/)).toBeInTheDocument();
  });

  test('renders proportional 50m segment fills on today cell', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-03T12:00:00'));

    jest.spyOn(Session, 'useSession').mockReturnValue({
      stats: { goalMinutes: 5500, monthlyMinutes: 125, dailyMinutes: 125 },
      dailyLog: {},
      goalWorkDays: 28,
    });

    const { container } = render(<IdleMonthCalendar />);
    const todayCell = container.querySelector('.idle-calendar__cell--today');
    expect(todayCell).toBeInTheDocument();

    const fills = Array.from(todayCell.querySelectorAll('.idle-day-meter__fill')).map((el) => el.style.width);
    expect(fills[0]).toBe('100%');
    expect(fills[1]).toBe('100%');
    expect(fills[2]).toBe('50%');
    expect(fills.slice(3).every((w) => w === '0%')).toBe(true);
  });

  test('collapses to a continuous bar when daily target exceeds 10 blocks', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-25T12:00:00'));

    jest.spyOn(Session, 'useSession').mockReturnValue({
      stats: { goalMinutes: 16500, monthlyMinutes: 2000, dailyMinutes: 150 },
      dailyLog: {},
      goalWorkDays: 28,
    });

    const { container } = render(<IdleMonthCalendar />);
    const todayCell = container.querySelector('.idle-calendar__cell--today');
    expect(todayCell.querySelector('.idle-day-meter--continuous')).toBeInTheDocument();
    expect(todayCell.querySelector('.idle-day-meter__bar')).toBeInTheDocument();
    expect(todayCell.querySelectorAll('.idle-day-meter__seg')).toHaveLength(0);
  });

  test('clicking a past day opens inline editor and commits edit', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-05T12:00:00'));
    const editPastDay = jest.fn();

    jest.spyOn(Session, 'useSession').mockReturnValue({
      stats: { goalMinutes: 5500, monthlyMinutes: 300, dailyMinutes: 0 },
      dailyLog: {},
      goalWorkDays: 28,
      editPastDay,
    });

    const { container } = render(<IdleMonthCalendar />);
    const dayCells = container.querySelectorAll('.idle-calendar__cell:not(.idle-calendar__cell--empty)');
    // Click day 2 (past day)
    fireEvent.click(dayCells[1]);
    const input = container.querySelector('.idle-calendar__edit-input');
    expect(input).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '240' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(editPastDay).toHaveBeenCalledWith(new Date(2026, 11, 2).toDateString(), 240);
  });

  test('v4.247.0: 6.5/Wk Sunday is a half workday, not Rest', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-21T14:28:00')); // Mon; Dec 27 = future Sunday
    jest.spyOn(Session, 'useSession').mockReturnValue({
      stats: { goalMinutes: 13200, monthlyMinutes: 2017, dailyMinutes: 25 },
      dailyLog: {},
      goalWorkDays: 28,
    });
    const { container } = render(<IdleMonthCalendar />);
    const cells = [...container.querySelectorAll('.idle-calendar__cell')];
    const sunday = cells.find((c) => c.querySelector('.idle-calendar__day-num')?.textContent === '27');
    expect(sunday.className).not.toMatch(/idle-calendar__cell--rest/);
    expect(sunday.textContent).toMatch(/228m/); // half of the 456m even pace
  });

  test('v4.247.0: every cell is graded on the same even month pace', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-21T14:28:00'));
    jest.spyOn(Session, 'useSession').mockReturnValue({
      stats: { goalMinutes: 13200, monthlyMinutes: 2017, dailyMinutes: 25 },
      dailyLog: {},
      goalWorkDays: 28,
    });
    const { container } = render(<IdleMonthCalendar />);
    const today = container.querySelector('.idle-calendar__cell--today');
    expect(today.textContent).toMatch(/25m · 5%/); // 25 / 456m, not 25 / 1,065m
  });

  test('v4.239.0: Saturday is Rest with 5-day dial, not with 7-day dial', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-14T12:00:00')); // Mon; Dec 12 = Sat past
    const renderAt = (goalWorkDays) => {
      const spy = jest.spyOn(Session, 'useSession').mockReturnValue({
        stats: { goalMinutes: 13200, monthlyMinutes: 500, dailyMinutes: 60 },
        dailyLog: {},
        goalWorkDays,
      });
      const view = render(<IdleMonthCalendar />);
      const cells = [...view.container.querySelectorAll('.idle-calendar__cell')];
      const cell = cells.find((c) => c.querySelector('.idle-calendar__day-num')?.textContent === '12');
      view.unmount();
      spy.mockClear();
      return cell;
    };
    expect(renderAt(22).className).toMatch(/idle-calendar__cell--rest/);
    expect(renderAt(30).className).not.toMatch(/idle-calendar__cell--rest/);
  });
});
