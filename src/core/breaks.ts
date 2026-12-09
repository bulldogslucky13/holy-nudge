// Breaks and the hand pause: when the morning job sends no nudges at all (docs/DECISIONS.md, 30).
// Pure: no I/O, no Date.now(). Days are local calendar days ("YYYY-MM-DD") in the configured time zone, and a
// break's first and last day are both quiet (inclusive): nudges return the morning after its last day.
import { addDays, calendarDaysBetween } from './time';

export interface NudgeBreak {
  id: number;
  name: string;
  /** First morning with no nudge (YYYY-MM-DD, local). */
  firstDay: string;
  /** Last morning with no nudge (YYYY-MM-DD, local). */
  lastDay: string;
}

export interface NudgeSettings {
  /** Staff switched every nudge off by hand. */
  paused: boolean;
  /** Every break on record, in any order (past ones included: the morning after a break needs it). */
  breaks: NudgeBreak[];
}

export const NO_SETTINGS: NudgeSettings = { paused: false, breaks: [] };

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date written as YYYY-MM-DD (so not 2026-02-30, not 2026-1-5). */
export function isCalendarDay(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = DAY.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2999) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** How many quiet mornings a break has (both ends count). */
export function breakLength(firstDay: string, lastDay: string): number {
  return calendarDaysBetween(firstDay, lastDay) + 1;
}

/** Two day ranges share at least one day. */
export function rangesOverlap(a: { firstDay: string; lastDay: string }, b: { firstDay: string; lastDay: string }): boolean {
  return a.firstDay <= b.lastDay && b.firstDay <= a.lastDay;
}

/** The break that covers this day, if any (the earliest-starting one, should two ever overlap). */
export function breakOn(breaks: readonly NudgeBreak[], day: string): NudgeBreak | undefined {
  return [...breaks].sort(byFirstDay).find((b) => b.firstDay <= day && day <= b.lastDay);
}

export function byFirstDay(a: NudgeBreak, b: NudgeBreak): number {
  return a.firstDay.localeCompare(b.firstDay) || a.lastDay.localeCompare(b.lastDay) || a.id - b.id;
}

/**
 * The first day after the quiet stretch that covers `day`: the day after its break's last day, carried on
 * through any break that starts right then (back-to-back breaks are one stretch). `day` itself if no break covers it.
 */
export function firstDayBack(breaks: readonly NudgeBreak[], day: string): string {
  let d = day;
  for (let guard = 0; guard <= breaks.length; guard++) {
    const b = breakOn(breaks, d);
    if (!b) return d;
    d = addDays(b.lastDay, 1);
  }
  return d;
}

export type QuietReason = 'paused' | 'break';

/** Why this local day gets no nudges, or null when nudges go out as usual. The hand pause wins over a break. */
export function quietReason(settings: NudgeSettings, day: string): QuietReason | null {
  if (settings.paused) return 'paused';
  return breakOn(settings.breaks, day) ? 'break' : null;
}

/**
 * The owner's one reminder (decision 30): this morning is the first after a break (yesterday was some break's last
 * day), nudges go out today (not paused, no break today), and no break is planned to start after today.
 * Derived from the dates alone, so a morning the job does not run simply misses it.
 */
export function noBreaksPlannedReminderDue(settings: NudgeSettings, today: string): boolean {
  if (quietReason(settings, today) !== null) return false;
  const yesterday = addDays(today, -1);
  if (!settings.breaks.some((b) => b.lastDay === yesterday)) return false;
  return !settings.breaks.some((b) => b.firstDay > today);
}

/**
 * The plain summary the Settings view shows:
 * - paused: nudges are off until staff turn them back on (no days).
 * - on a break today: `nextNudgeDay` is the first day back; `lastNudgeDay` is null (it is behind us).
 * - a break planned later: the last nudge day before it and the first day back after it.
 * - nothing planned: both null.
 */
export function nudgeSchedule(settings: NudgeSettings, today: string): { lastNudgeDay: string | null; nextNudgeDay: string | null } {
  if (settings.paused) return { lastNudgeDay: null, nextNudgeDay: null };
  if (breakOn(settings.breaks, today)) return { lastNudgeDay: null, nextNudgeDay: firstDayBack(settings.breaks, today) };
  const next = settings.breaks.filter((b) => b.firstDay > today).sort(byFirstDay)[0];
  if (!next) return { lastNudgeDay: null, nextNudgeDay: null };
  return { lastNudgeDay: addDays(next.firstDay, -1), nextNudgeDay: firstDayBack(settings.breaks, next.firstDay) };
}
