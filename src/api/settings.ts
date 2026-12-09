// Staff settings for when nudges go out (docs/DECISIONS.md, 30): switch every nudge off by hand, and plan breaks
// (named date ranges with no morning nudges). Staff only (is_admin, which includes the owner); coordinators who are
// not staff get the same refusal as the link routes. Nothing here is about a student, and nothing is written to Lead.
import {
  breakLength,
  breakOn,
  byFirstDay,
  firstDayBack,
  isCalendarDay,
  nudgeSchedule,
  quietReason,
  rangesOverlap,
  type NudgeBreak,
  type NudgeSettings,
  type QuietReason,
} from '../core/breaks';
import { zonedDate } from '../core/time';
import type { LeaderRow, NewBreak, Store } from '../db';
import { BAD_NAME_CHARS } from './leaders';

/** A break's name: trimmed, inner whitespace collapsed, 1 to this many characters. */
export const BREAK_NAME_MAX = 40;
/** A break may be at most this many quiet mornings long (a year, leap day included). */
export const BREAK_MAX_DAYS = 366;
/** At most this many breaks that have not ended yet. Ended ones stay on record and do not count. */
export const MAX_OPEN_BREAKS = 20;

/**
 * What everyone signed in is told about nudges right now (GET /api/me `nudges`), plus, for staff only, `settings`.
 * `quiet`: no nudge goes out this morning (today, local). `reason`: why. `backOn`: on a break, the first morning
 * nudges go out again (YYYY-MM-DD); null when paused by hand (no date) or not quiet.
 */
export interface NudgesJson {
  quiet: boolean;
  reason: QuietReason | null;
  backOn: string | null;
  settings?: NudgeSettingsJson;
}

export interface BreakJson {
  id: number;
  name: string;
  firstDay: string;
  lastDay: string;
  /** "now": today is inside it. "next": the next one to start, when none is on now. null otherwise. */
  when: 'now' | 'next' | null;
}

/** Staff only (is_admin, which includes the owner). */
export interface NudgeSettingsJson {
  paused: boolean;
  /** Breaks that have not ended (last day today or later), by first day. Ended ones are left out. */
  breaks: BreakJson[];
  /** The last morning nudges go out before the next planned break; null when paused, on a break now, or none planned. */
  lastNudgeDay: string | null;
  /** The first morning nudges go out after the current or next break; null when paused or none planned. */
  nextNudgeDay: string | null;
  /** Today's local date in the configured zone, so the app words days the way the server counts them. */
  today: string;
}

export function nudgesJson(settings: NudgeSettings, today: string, staff: boolean): NudgesJson {
  const reason = quietReason(settings, today);
  const out: NudgesJson = {
    quiet: reason !== null,
    reason,
    backOn: reason === 'break' ? firstDayBack(settings.breaks, today) : null,
  };
  if (!staff) return out;
  const open = settings.breaks.filter((b) => b.lastDay >= today).sort(byFirstDay);
  const now = breakOn(open, today);
  const next = now ? undefined : open.find((b) => b.firstDay > today);
  out.settings = {
    paused: settings.paused,
    breaks: open.map((b) => ({ id: b.id, name: b.name, firstDay: b.firstDay, lastDay: b.lastDay, when: b === now ? 'now' : b === next ? 'next' : null })),
    ...nudgeSchedule(settings, today),
    today,
  };
  return out;
}

export type SettingsError =
  | 'forbidden'
  | 'invalid_value'
  | 'not_found'
  | 'name_required'
  | 'name_too_long'
  | 'invalid_name'
  | 'invalid_date'
  | 'dates_reversed'
  | 'break_too_long'
  | 'break_over'
  | 'too_many_breaks'
  | 'break_overlaps';

export const SETTINGS_ERROR_STATUS: Record<SettingsError, number> = {
  forbidden: 403,
  invalid_value: 400,
  not_found: 404,
  name_required: 400,
  name_too_long: 400,
  invalid_name: 400,
  invalid_date: 400,
  dates_reversed: 400,
  break_too_long: 400,
  break_over: 400,
  too_many_breaks: 409,
  break_overlaps: 409,
};


/**
 * Check a break as sent by the app. Name: trimmed, inner whitespace collapsed, NFC, 1 to 40 characters. Days: real
 * calendar dates, first no later than last, at most 366 quiet mornings, and not already over (last day before today).
 */
export function cleanBreak(raw: unknown, today: string): { value: NewBreak } | { error: SettingsError } {
  const body = typeof raw === 'object' && raw !== null ? (raw as { name?: unknown; firstDay?: unknown; lastDay?: unknown }) : {};
  if (typeof body.name !== 'string') return { error: 'name_required' };
  if (BAD_NAME_CHARS.test(body.name)) return { error: 'invalid_name' };
  const name = body.name.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name === '') return { error: 'name_required' };
  if (Array.from(name).length > BREAK_NAME_MAX) return { error: 'name_too_long' };
  if (!isCalendarDay(body.firstDay) || !isCalendarDay(body.lastDay)) return { error: 'invalid_date' };
  const { firstDay, lastDay } = body;
  if (firstDay > lastDay) return { error: 'dates_reversed' };
  if (breakLength(firstDay, lastDay) > BREAK_MAX_DAYS) return { error: 'break_too_long' };
  if (lastDay < today) return { error: 'break_over' };
  return { value: { name, firstDay, lastDay } };
}

/** Positive whole number, else null. */
function breakId(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

type SettingsStore = Pick<Store, 'nudgeSettings' | 'setPaused' | 'addBreak' | 'updateBreak' | 'deleteBreak'>;
type Actor = Pick<LeaderRow, 'isAdmin'>;
type Done = { ok: true; nudges: NudgesJson } | { error: SettingsError };

/** The fresh staff view after a change, so the app can redraw without reading Lead again. */
async function done(store: SettingsStore, today: string): Promise<Done> {
  return { ok: true, nudges: nudgesJson(await store.nudgeSettings(), today, true) };
}

export function localToday(now: Date, timeZone: string): string {
  return zonedDate(now, timeZone);
}

/** POST /api/nudges-pause { paused: boolean }: switch every nudge off (true) or back on (false). */
export async function setPaused(store: SettingsStore, actor: Actor, raw: unknown, now: Date, timeZone: string): Promise<Done> {
  if (!actor.isAdmin) return { error: 'forbidden' };
  const paused = typeof raw === 'object' && raw !== null ? (raw as { paused?: unknown }).paused : undefined;
  if (typeof paused !== 'boolean') return { error: 'invalid_value' };
  await store.setPaused(paused, now);
  return done(store, localToday(now, timeZone));
}

/** The break on record this one would share a day with (another one, when editing `exceptId`). */
function overlapping(breaks: readonly NudgeBreak[], b: NewBreak, exceptId: number | null): NudgeBreak | undefined {
  return breaks.find((o) => o.id !== exceptId && rangesOverlap(o, b));
}

/** POST /api/break-add { name, firstDay, lastDay }. */
export async function addBreak(store: SettingsStore, actor: Actor, raw: unknown, now: Date, timeZone: string): Promise<Done> {
  if (!actor.isAdmin) return { error: 'forbidden' };
  const today = localToday(now, timeZone);
  const c = cleanBreak(raw, today);
  if ('error' in c) return c;
  const { breaks } = await store.nudgeSettings();
  if (overlapping(breaks, c.value, null)) return { error: 'break_overlaps' };
  if (breaks.filter((b) => b.lastDay >= today).length >= MAX_OPEN_BREAKS) return { error: 'too_many_breaks' };
  // The insert re-checks both, so a break added meanwhile (another tap, another staff member) still cannot overlap.
  if ((await store.addBreak(c.value, today, MAX_OPEN_BREAKS)) === null) {
    const after = (await store.nudgeSettings()).breaks;
    return { error: overlapping(after, c.value, null) ? 'break_overlaps' : 'too_many_breaks' };
  }
  return done(store, today);
}

/** POST /api/break-edit { id, name, firstDay, lastDay }. */
export async function editBreak(store: SettingsStore, actor: Actor, raw: unknown, now: Date, timeZone: string): Promise<Done> {
  if (!actor.isAdmin) return { error: 'forbidden' };
  const id = breakId(typeof raw === 'object' && raw !== null ? (raw as { id?: unknown }).id : undefined);
  if (id === null) return { error: 'not_found' };
  const today = localToday(now, timeZone);
  const c = cleanBreak(raw, today);
  if ('error' in c) return c;
  const { breaks } = await store.nudgeSettings();
  if (!breaks.some((b) => b.id === id)) return { error: 'not_found' };
  if (overlapping(breaks, c.value, id)) return { error: 'break_overlaps' };
  if (!(await store.updateBreak(id, c.value))) {
    const after = (await store.nudgeSettings()).breaks;
    return { error: after.some((b) => b.id === id) ? 'break_overlaps' : 'not_found' };
  }
  return done(store, today);
}

/** POST /api/break-delete { id }. */
export async function deleteBreak(store: SettingsStore, actor: Actor, raw: unknown, now: Date, timeZone: string): Promise<Done> {
  if (!actor.isAdmin) return { error: 'forbidden' };
  const id = breakId(typeof raw === 'object' && raw !== null ? (raw as { id?: unknown }).id : undefined);
  if (id === null || !(await store.deleteBreak(id))) return { error: 'not_found' };
  return done(store, localToday(now, timeZone));
}
