import React, { useMemo, useState } from 'react';
import { fmtHm } from '../utils/catchUpPlan';
import { buildGoalOptions } from '../utils/goalOptions';
import './GoalOptionsCard.css';

/**
 * v4.247.0 — "BACK ON TRACK" options.
 *
 * Shows every shipped monthly target side by side, each with the per-workday
 * load and what is left TODAY, assuming the goal counts from today. Tap a row
 * once to arm it, once more to bank it (anchored from today).
 */
export const GoalOptionsCard = ({
  monthMinutes = 0,
  todayMinutes = 0,
  goalMinutes = 0,
  workDays = 0,
  currentGap = 0,
  unlogged = 0,
  isActive = false,
  ratePerMinute = 0.13,
  onBank = null,
  onReconcile = null,
  onOpenCustom = null,
}) => {
  const [pending, setPending] = useState(null);
  const [resumArmed, setResumArmed] = useState(false);

  const { rows, remainingWorkdays } = useMemo(() => buildGoalOptions({
    goalMinutes,
    monthMinutes,
    dailyMinutes: todayMinutes,
    workDays,
    ratePerMinute,
  }), [goalMinutes, monthMinutes, todayMinutes, workDays, ratePerMinute]);

  if (isActive) return null; // mid-call: never steal transcript space
  const pendingRow = rows.find((row) => row.key === pending) || null;
  const pct = goalMinutes > 0 ? Math.min(100, Math.round((monthMinutes / goalMinutes) * 100)) : 0;
  const gapText = Math.abs(currentGap) <= 30
    ? '✅ on pace'
    : currentGap > 0
      ? `📉 −${fmtHm(currentGap)} vs pace`
      : `📈 +${fmtHm(-currentGap)} vs pace`;

  const bank = (row) => {
    if (!row || !onBank) return;
    onBank(row);
    setPending(null);
  };

  return (
    <section className="goal-options" aria-label="Goal options to get back on track">
      <div className="goal-options__head">
        <span className="goal-options__title">🎯 BACK ON TRACK</span>
        <span className="goal-options__sub">
          {remainingWorkdays} workdays left · current {fmtHm(goalMinutes)} · {pct}% · {gapText}
        </span>
      </div>

      {unlogged >= 30 && (
        <div className="goal-options__warn" role="status">
          <span>⚠ {fmtHm(unlogged)} not in the day log</span>
          <button
            type="button"
            className="goal-options__mini"
            onClick={() => {
              if (!resumArmed) { setResumArmed(true); return; }
              setResumArmed(false);
              onReconcile?.();
            }}
          >
            {resumArmed ? 'Confirm re-sum' : 'Re-sum'}
          </button>
        </div>
      )}

      <div className="goal-options__rows">
        {rows.map((row) => (
          <button
            key={row.key}
            type="button"
            className={`goal-options__row${row.isCurrent ? ' is-current' : ''}${pending === row.key ? ' is-pending' : ''}`}
            onClick={() => (pending === row.key ? bank(row) : setPending(row.key))}
            aria-pressed={pending === row.key}
            aria-label={`${row.label}: ${fmtHm(row.perWorkday)} per workday, ${fmtHm(row.todayLeft)} left today, ${row.verdict.label}`}
          >
            <span className="goal-options__goal">
              <b>{row.label}</b>
              <small>
                ${row.monthlyUsd}/mo
                {row.isCurrent ? ' · now' : ''}
                {row.recommended && !row.isCurrent ? ' · recommended' : ''}
              </small>
            </span>
            <span className="goal-options__need">
              <b>{fmtHm(row.perWorkday)}</b>
              <small>per workday · ${row.perDayUsd}/day</small>
            </span>
            <span className="goal-options__left">
              {row.todayLeft > 0 ? `${fmtHm(row.todayLeft)} left today` : 'today done'}
            </span>
            <span className={`goal-options__verdict is-${row.verdict.tone}`}>{row.verdict.label}</span>
          </button>
        ))}
      </div>

      <div className="goal-options__foot">
        {pendingRow ? (
          <button type="button" className="goal-options__bank" onClick={() => bank(pendingRow)}>
            Bank {pendingRow.targetMinutes.toLocaleString('en-US')}m from today? Confirm
          </button>
        ) : (
          <span>Tap a row, tap again to bank it from today.</span>
        )}
        {onOpenCustom && (
          <button type="button" className="goal-options__mini" onClick={onOpenCustom}>
            Custom…
          </button>
        )}
      </div>
    </section>
  );
};

export default GoalOptionsCard;
