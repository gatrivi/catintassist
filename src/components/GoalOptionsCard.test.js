import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { GoalOptionsCard } from './GoalOptionsCard';

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-21T14:28:00'));
});
afterEach(() => {
  jest.useRealTimers();
});

const baseProps = {
  monthMinutes: 2017,
  todayMinutes: 25,
  goalMinutes: 13200,
  workDays: 28,
  currentGap: 6859,
  unlogged: 157,
  ratePerMinute: 0.13,
};

test('shows every option with per-workday load and current row', () => {
  render(<GoalOptionsCard {...baseProps} />);
  expect(screen.getByText(/BACK ON TRACK/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /5,500m FLOOR: 5h32m per workday/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /13,200m CURRENT: 17h45m per workday/ })).toHaveClass('is-current');
  expect(screen.getByText(/2h37m not in the day log/)).toBeInTheDocument();
});

test('tap once arms, tap again banks the option from today', () => {
  const onBank = jest.fn();
  render(<GoalOptionsCard {...baseProps} onBank={onBank} />);
  const row = screen.getByRole('button', { name: /5,500m FLOOR/ });
  fireEvent.click(row);
  expect(onBank).not.toHaveBeenCalled();
  expect(row).toHaveClass('is-pending');
  fireEvent.click(row);
  expect(onBank).toHaveBeenCalledWith(expect.objectContaining({
    targetMinutes: 5500,
    perWorkday: 332,
  }));
});

test('unlogged minutes need two taps to re-sum', () => {
  const onReconcile = jest.fn();
  render(<GoalOptionsCard {...baseProps} onReconcile={onReconcile} />);
  const btn = screen.getByRole('button', { name: 'Re-sum' });
  fireEvent.click(btn);
  expect(onReconcile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm re-sum' }));
  expect(onReconcile).toHaveBeenCalledTimes(1);
});

test('renders nothing mid-call', () => {
  const { container } = render(<GoalOptionsCard {...baseProps} isActive />);
  expect(container).toBeEmptyDOMElement();
});
