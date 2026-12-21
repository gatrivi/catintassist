import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useSession } from '../contexts/SessionContext';
import { computeCatchUp, PER_WEEK_BY_WORKDAYS } from '../utils/catchUpPlan';
import { optionalWorkdayKind } from '../utils/workdaySchedule';
import { fmtHoursClean } from '../utils/raceBoard';
import './IdleMonthCalendar.css';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const BLOCK_MINUTES = 50; // Each meter segment represents 50 min (~1h of work)
const MAX_SEGMENTED_BLOCKS = 10; // Above 10 blocks, collapse to a smooth continuous bar

// v4.247.0: only a FULL rest day is "rest". A 6.5/Wk Sunday is a half workday
// (0.5 weight in every total), so it shows its half target instead of ☕.
const isRestDow = (perWk, dow) => optionalWorkdayKind(dow, perWk) === 'full';

const monthTotalWorkdays = (year, month, goalWorkDays, daysInMo) => {
  const perWk = PER_WEEK_BY_WORKDAYS[goalWorkDays];
  if (perWk) {
    let total = 0;
    for (let d = 1; d <= daysInMo; d += 1) {
      const dow = new Date(year, month, d).getDay();
      if (perWk >= 7) total += 1;
      else if (dow === 0) total += perWk === 6.5 ? 0.5 : 0;
      else if (dow === 6) total += perWk >= 6 ? 1 : 0;
      else total += perWk === 4 ? 0.8 : 1;
    }
    return Math.max(1, total);
  }
  return goalWorkDays > 0 ? goalWorkDays : daysInMo;
};

export const IdleMonthCalendar = ({ raceModel = null }) => {
  const { stats = {}, dailyLog = {}, goalWorkDays = 0, commitDayToLog, editPastDay } = useSession() || {};

  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const today = now.getDate();
  const daysInMo = new Date(year, month + 1, 0).getDate();
  const monthName = now.toLocaleString('en-US', { month: 'long' });

  const todayMins = raceModel ? raceModel.today : (Number(stats?.dailyMinutes) || 0);
  const goalMins = raceModel ? raceModel.goal : (Number(stats?.goalMinutes) || 5500);

  const monthMins = useMemo(() => {
    if (raceModel) return raceModel.done;
    let logSum = todayMins;
    Object.entries(dailyLog || {}).forEach(([ds, mins]) => {
      const d = new Date(ds);
      if (ds === now.toDateString() || Number.isNaN(d.getTime())) return;
      if (d.getFullYear() === year && d.getMonth() === month) logSum += Number(mins) || 0;
    });
    return Math.max(Number(stats?.monthlyMinutes) || 0, Math.round(logSum));
  }, [raceModel, stats?.monthlyMinutes, dailyLog, todayMins, year, month]); // eslint-disable-line react-hooks/exhaustive-deps

  // Plan & required pace calculation (aligned with IdleRaceBoard)
  const plan = useMemo(() => {
    if (raceModel) {
      return {
        remainingWorkdays: raceModel.daysLeft,
        requiredToday: raceModel.needPerDay,
        needToday: raceModel.needToday,
      };
    }
    try {
      return computeCatchUp({
        goalMinutes: goalMins,
        monthlyMinutes: monthMins,
        dailyMinutes: Math.round(todayMins),
        workDays: goalWorkDays || 0,
        goalSetAt: stats?.goalSetAt || null,
        goalBaseMinutes: stats?.goalBaseMinutes || 0,
      });
    } catch {
      return { remainingWorkdays: 10, requiredToday: 300, needToday: 300 };
    }
  }, [raceModel, goalMins, monthMins, todayMins, goalWorkDays, stats?.goalSetAt, stats?.goalBaseMinutes]);

  const perWk = PER_WEEK_BY_WORKDAYS[goalWorkDays];

  // Baseline daily target for grading past days fairly (doesn't inflate if later days slip)
  const totalWorkdaysInMo = useMemo(
    () => monthTotalWorkdays(year, month, goalWorkDays, daysInMo),
    [year, month, goalWorkDays, daysInMo]
  );
  const baselineDayTarget = Math.max(1, Math.ceil(goalMins / totalWorkdaysInMo));

  // v4.247.0: ONE grading basis for every cell (past, today, future): the even
  // month pace (`goal ÷ total workdays`). Catch-up load lives in the options
  // table / heroes — the calendar no longer grades yesterday at 456m and today
  // at 1,065m.
  const todayTarget = baselineDayTarget;
  const futureDayTarget = baselineDayTarget;
  const catchUpNeed = Math.max(1, Math.round(plan.requiredToday || todayTarget));
  const todayIsHalfSunday = perWk === 6.5 && new Date(year, month, today).getDay() === 0;
  const todayGoal = Math.max(1, todayIsHalfSunday ? Math.round(todayTarget * 0.5) : todayTarget);

  // Calendar day offset (Mon-first)
  const firstDow = new Date(year, month, 1).getDay(); // 0=Sun
  const offset = (firstDow + 6) % 7;

  // Inline editing state for past days
  const [editDay, setEditDay] = useState(null);
  const [editVal, setEditVal] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    if (editDay && inputRef.current) inputRef.current.focus();
  }, [editDay]);

  const getDayMins = (d) => {
    const key = new Date(year, month, d).toDateString();
    if (d === today) return todayMins;
    return Number(dailyLog?.[key]) || 0;
  };

  const commitEdit = () => {
    if (editDay === null) return;
    const mins = parseFloat(editVal);
    if (!isNaN(mins) && mins >= 0) {
      const key = new Date(year, month, editDay).toDateString();
      const todayStr = new Date().toDateString();
      if (key === todayStr) {
        commitDayToLog?.(key, mins);
      } else {
        editPastDay?.(key, mins);
      }
    }
    setEditDay(null);
    setEditVal('');
  };

  const todayPct = todayGoal > 0 ? Math.min(100, Math.round((todayMins / todayGoal) * 100)) : 0;
  const todayLeft = Math.max(0, todayGoal - Math.round(todayMins));

  return (
    <div className="idle-calendar" aria-label={`Month work calendar for ${monthName} ${year}`}>
      {/* Compact Header */}
      <div className="idle-calendar__header">
        <div className="idle-calendar__title">
          <span>📅 {monthName} {year}</span>
          <span
            className="idle-calendar__target-pill"
            title={`Even month pace: ${todayGoal}m/workday (goal ÷ workdays). Catch-up from today: ${catchUpNeed}m/workday.`}
          >
            🎯 {fmtHoursClean(todayGoal)}/d even pace{todayGoal !== catchUpNeed ? ` · catch-up ${fmtHoursClean(catchUpNeed)}/d` : ''}
          </span>
        </div>
        <span className="idle-calendar__header-note">Click past day to edit</span>
      </div>

      {/* Days of week */}
      <div className="idle-calendar__dows">
        {DOW.map((d) => (
          <div key={d}>{d}</div>
        ))}
      </div>

      {/* Calendar Grid */}
      <div className="idle-calendar__grid">
        {Array.from({ length: offset }).map((_, i) => (
          <div key={`empty-${i}`} className="idle-calendar__cell idle-calendar__cell--empty" aria-hidden="true" />
        ))}

        {Array.from({ length: daysInMo }).map((_, idx) => {
          const d = idx + 1;
          const isToday = d === today;
          const isFuture = d > today;
          const dateObj = new Date(year, month, d);
          const dayOfWeek = dateObj.getDay();
          const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
          const scheduledRest = isRestDow(perWk, dayOfWeek);
          const isHalfSunday = perWk === 6.5 && dayOfWeek === 0;

          const mins = isFuture ? 0 : getDayMins(d);
          const rawTarget = isToday ? todayTarget : (isFuture ? futureDayTarget : baselineDayTarget);
          const dayTargetMins = Math.max(1, isHalfSunday ? Math.round(rawTarget * 0.5) : rawTarget);
          const dayTargetBlocks = Math.max(1, Math.ceil(dayTargetMins / BLOCK_MINUTES));
          const pct = dayTargetMins > 0 ? Math.min(100, Math.round((mins / dayTargetMins) * 100)) : 0;

          const showRest = (!isFuture && scheduledRest && mins === 0)
            || (isFuture && scheduledRest);

          let tone = 'missed';
          if (showRest) tone = 'rest';
          else if (isFuture) tone = 'future';
          else if (isToday) tone = mins >= dayTargetMins ? 'done' : 'today';
          else if (mins >= dayTargetMins) tone = 'done';
          else if (mins > 0) tone = 'partial';

          if (editDay === d) {
            return (
              <div key={d} className="idle-calendar__cell idle-calendar__cell--editing">
                <span className="idle-calendar__day-num">{d}</span>
                <input
                  ref={inputRef}
                  type="number"
                  min="0"
                  max="720"
                  value={editVal}
                  onChange={(e) => setEditVal(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitEdit();
                    if (e.key === 'Escape') { e.stopPropagation(); setEditDay(null); setEditVal(''); }
                  }}
                  onBlur={commitEdit}
                  className="idle-calendar__edit-input"
                />
              </div>
            );
          }

          const minsLabel = showRest
            ? 'rest'
            : isFuture
              ? `${dayTargetMins}m`
              : isToday
                ? `${Math.round(mins)}m · ${pct}%`
                : mins > 0
                  ? `${Math.round(mins)}m${mins >= dayTargetMins ? ' ✓' : ''}`
                  : '0m';

          const titleText = showRest
            ? `Day ${d} — Rest day`
            : isFuture
              ? `Day ${d} — Target: ${dayTargetMins}m (${dayTargetBlocks}×50m)`
              : isToday
                ? `Today: ${Math.round(mins)}m / ${dayTargetMins}m (${pct}%) · Click to edit`
                : `Day ${d}: ${Math.round(mins)}m / ${dayTargetMins}m baseline (${pct}%) · Click to edit`;

          return (
            <div
              key={d}
              className={`idle-calendar__cell idle-calendar__cell--${tone}${isToday ? ' idle-calendar__cell--today' : ''}${isFuture ? ' idle-calendar__cell--future' : ''}${isWeekend ? ' idle-calendar__cell--weekend' : ''}`}
              onClick={() => {
                if (isFuture) return;
                setEditDay(d);
                setEditVal(String(mins || ''));
              }}
              title={titleText}
            >
              <div className="idle-calendar__day-top">
                <span className="idle-calendar__day-num">{isToday ? `★ ${d}` : d}</span>
                <span className="idle-calendar__day-mins">{minsLabel}</span>
              </div>

              <div className="idle-calendar__emojis">
                {showRest ? (
                  <span className="idle-day-rest" title="Rest day">☕</span>
                ) : dayTargetBlocks <= MAX_SEGMENTED_BLOCKS ? (
                  <div
                    className={`idle-day-meter idle-day-meter--${tone}`}
                    role="progressbar"
                    aria-label={`Day ${d} progress`}
                    aria-valuenow={Math.round(mins)}
                    aria-valuemin={0}
                    aria-valuemax={dayTargetMins}
                  >
                    {Array.from({ length: dayTargetBlocks }).map((_, bIdx) => {
                      const segPct = Math.max(
                        0,
                        Math.min(100, ((mins - bIdx * BLOCK_MINUTES) / BLOCK_MINUTES) * 100)
                      );
                      return (
                        <span key={bIdx} className="idle-day-meter__seg">
                          <span
                            className="idle-day-meter__fill"
                            style={{ width: `${Math.round(segPct)}%` }}
                          />
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <div
                    className={`idle-day-meter idle-day-meter--${tone} idle-day-meter--continuous`}
                    role="progressbar"
                    aria-label={`Day ${d} progress`}
                    aria-valuenow={Math.round(mins)}
                    aria-valuemin={0}
                    aria-valuemax={dayTargetMins}
                  >
                    <span className="idle-day-meter__bar">
                      <span
                        className="idle-day-meter__fill"
                        style={{ width: `${pct}%` }}
                      />
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Compact Legend & Today Progress */}
      <div className="idle-calendar__legend">
        <div className="idle-calendar__legend-items">
          <span className="idle-calendar__legend-item">
            <span className="idle-legend-swatch idle-legend-swatch--done" /> Done
          </span>
          <span className="idle-calendar__legend-item">
            <span className="idle-legend-swatch idle-legend-swatch--partial" /> Partial
          </span>
          <span className="idle-calendar__legend-item">
            <span className="idle-legend-swatch idle-legend-swatch--today" /> Today
          </span>
          <span className="idle-calendar__legend-item">
            <span className="idle-day-rest">☕</span> Rest
          </span>
        </div>

        <div className="idle-calendar__today-summary">
          Today: {fmtHoursClean(todayMins)} / {fmtHoursClean(todayGoal)} ({todayPct}%)
          {todayLeft > 0 ? ` · ${fmtHoursClean(todayLeft)} left` : ' · done ✓'}
        </div>
      </div>
    </div>
  );
};

export default IdleMonthCalendar;
