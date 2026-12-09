// Breaks and the hand pause (docs/DECISIONS.md, 30): the pure day rules, and the morning job on quiet days.
// Days are America/Chicago local days. All people are invented.
import { describe, expect, it } from 'vitest';
import { ReauthorizationRequired } from '../src/chms/tokens';
import {
  firstDayBack,
  isCalendarDay,
  noBreaksPlannedReminderDue,
  nudgeSchedule,
  quietReason,
  type NudgeBreak,
  type NudgeSettings,
} from '../src/core/breaks';
import type { DataSource, QueueEntry } from '../src/core/types';
import { localHour, runDailyJob } from '../src/job/daily';
import { alertPayload } from '../src/push/payload';
import { FakeSender, FakeStore } from './fakes';
import { config, entry, person, queue } from './helpers';

const cfg = config({ dataSource: 'pushpay', audience: 'everyone' });

const xmas: NudgeBreak = { id: 1, name: 'Christmas break', firstDay: '2026-12-14', lastDay: '2027-01-17' };
const summer: NudgeBreak = { id: 2, name: 'Summer', firstDay: '2027-05-10', lastDay: '2027-08-15' };
const settings = (over: Partial<NudgeSettings> = {}): NudgeSettings => ({ paused: false, breaks: [xmas], ...over });

/** 08:00 America/Chicago on a local day: 14:00 UTC in winter (CST), 13:00 UTC in summer (CDT). */
const morning = (day: string) => {
  const summer = new Date(`${day}T13:00:00Z`);
  return localHour(summer, 'America/Chicago') === 8 ? summer : new Date(`${day}T14:00:00Z`);
};

describe('break days (pure)', () => {
  it('accepts only real calendar days written YYYY-MM-DD', () => {
    for (const ok of ['2026-12-14', '2028-02-29', '2027-01-01']) expect(isCalendarDay(ok)).toBe(true);
    for (const bad of ['2026-02-29', '2026-13-01', '2026-12-32', '2026-1-05', '2026-12-14T00:00', '', null, 20261214, '1999-12-31']) {
      expect(isCalendarDay(bad)).toBe(false);
    }
  });

  it('both ends are quiet; the day before and the day after are not', () => {
    const s = settings();
    expect(quietReason(s, '2026-12-13')).toBeNull();
    expect(quietReason(s, '2026-12-14')).toBe('break');
    expect(quietReason(s, '2027-01-01')).toBe('break');
    expect(quietReason(s, '2027-01-17')).toBe('break');
    expect(quietReason(s, '2027-01-18')).toBeNull();
  });

  it('the hand pause wins over a break and has no date', () => {
    expect(quietReason(settings({ paused: true }), '2026-12-01')).toBe('paused');
    expect(quietReason(settings({ paused: true }), '2026-12-20')).toBe('paused');
    expect(nudgeSchedule(settings({ paused: true }), '2026-12-01')).toEqual({ lastNudgeDay: null, nextNudgeDay: null });
  });

  it('first day back carries through back-to-back breaks', () => {
    const extra: NudgeBreak = { id: 3, name: 'Retreat', firstDay: '2027-01-18', lastDay: '2027-01-20' };
    expect(firstDayBack([xmas], '2026-12-20')).toBe('2027-01-18');
    expect(firstDayBack([xmas, extra], '2026-12-20')).toBe('2027-01-21');
    expect(firstDayBack([xmas], '2026-12-10')).toBe('2026-12-10');
  });

  it('the schedule: last nudge and next nudge around the next or current break', () => {
    expect(nudgeSchedule(settings(), '2026-12-08')).toEqual({ lastNudgeDay: '2026-12-13', nextNudgeDay: '2027-01-18' });
    expect(nudgeSchedule(settings(), '2026-12-13')).toEqual({ lastNudgeDay: '2026-12-13', nextNudgeDay: '2027-01-18' });
    expect(nudgeSchedule(settings(), '2026-12-14')).toEqual({ lastNudgeDay: null, nextNudgeDay: '2027-01-18' });
    expect(nudgeSchedule(settings({ breaks: [xmas, summer] }), '2027-01-18')).toEqual({ lastNudgeDay: '2027-05-09', nextNudgeDay: '2027-08-16' });
    expect(nudgeSchedule(settings(), '2027-01-18')).toEqual({ lastNudgeDay: null, nextNudgeDay: null });
    expect(nudgeSchedule(settings({ breaks: [] }), '2026-12-08')).toEqual({ lastNudgeDay: null, nextNudgeDay: null });
  });

  it('the "no more breaks planned" reminder is due only the first morning after a break, with none planned later', () => {
    expect(noBreaksPlannedReminderDue(settings(), '2027-01-18')).toBe(true);
    expect(noBreaksPlannedReminderDue(settings(), '2027-01-17')).toBe(false); // still on the break
    expect(noBreaksPlannedReminderDue(settings(), '2027-01-19')).toBe(false); // a day late: missed, not repeated
    expect(noBreaksPlannedReminderDue(settings({ breaks: [xmas, summer] }), '2027-01-18')).toBe(false);
    expect(noBreaksPlannedReminderDue(settings({ paused: true }), '2027-01-18')).toBe(false); // nudges are not back on
    const extra: NudgeBreak = { id: 3, name: 'Retreat', firstDay: '2027-01-18', lastDay: '2027-01-20' };
    expect(noBreaksPlannedReminderDue(settings({ breaks: [xmas, extra] }), '2027-01-18')).toBe(false); // straight into another
    expect(noBreaksPlannedReminderDue(settings({ breaks: [xmas, extra] }), '2027-01-21')).toBe(true);
  });
});

describe('the morning job on quiet days', () => {
  const lee = person('L1', 'Lee Inventa');
  const queues = [queue({ id: 'q1', name: 'Outreach' })];
  // Overdue on any of these mornings, so a push fires every day nudges are on: Lee, the coordinator and staff.
  const overdue = entry({ id: 'e1', queueId: 'q1', status: 'IN_PROCESS', due: '2026-12-01', assignee: lee, created: '2026-11-20T15:00:00Z' });

  function world(list: QueueEntry[] = [overdue], over: Partial<DataSource> = {}) {
    const store = new FakeStore();
    const ids = {
      lee: store.addLeader({ chmsIndividualId: 'L1', name: 'Lee Inventa' }, 1),
      coord: store.addLeader({ name: 'Cora Madeup', coordinatorOf: ['Outreach'] }, 1),
      staff: store.addLeader({ name: 'Sol Staffly', isAdmin: true }, 1),
      owner: store.addLeader({ name: 'Owen Ownerby', isAdmin: true, isOwner: true }, 1),
    };
    const sender = new FakeSender();
    const ds = (): DataSource => ({ listQueues: async () => queues, listEntries: async (id) => list.filter((e) => e.queueId === id), ...over });
    const run = (now: Date, force = false) => runDailyJob({ config: cfg, store, sender, dataSource: ds, now, force });
    const pushed = () => {
      const who = new Set(sender.sent.map((x) => Number(x.endpoint.split('/')[3])));
      return (Object.keys(ids) as (keyof typeof ids)[]).filter((k) => who.has(ids[k]));
    };
    return { store, sender, ids, run, pushed };
  }

  it('sends nudges the day before a break and the day after, and nothing on its first and last day', async () => {
    for (const [day, expected] of [
      ['2026-12-13', ['lee', 'coord', 'staff', 'owner']],
      ['2026-12-14', []],
      ['2027-01-17', []],
      ['2027-01-18', ['lee', 'coord', 'staff', 'owner']],
    ] as const) {
      const w = world();
      w.store.plan('Christmas break', '2026-12-14', '2027-01-17');
      w.store.plan('Summer', '2027-05-10', '2027-08-15'); // a later break, so no reminder on the 18th
      const out = await w.run(morning(day));
      expect(out.ran).toBe(true);
      expect([day, w.pushed()]).toEqual([day, [...expected]]);
    }
  });

  it('a break day: Lead is still read, leaders still synced, the run recorded as quiet with counts only', async () => {
    const w = world();
    w.store.plan('Christmas break', '2026-12-14', '2027-01-17');
    let reads = 0;
    const out = await runDailyJob({
      config: cfg,
      store: w.store,
      sender: w.sender,
      dataSource: () => ({ listQueues: async () => { reads++; return queues; }, listEntries: async () => [overdue] }),
      now: morning('2026-12-20'),
    });
    expect(reads).toBe(1);
    expect(w.sender.sent).toEqual([]);
    expect(out.ran && out.summary).toMatchObject({ quiet: 'break', quietHeld: 4, pushesSent: 0, leadersNudged: 0, adminsNudged: 0, ownTriggered: 1, summaryTriggered: 3 });
    expect(w.store.runs[0]).toMatchObject({ ok: true });
    expect(JSON.stringify(w.store.runs[0]!.summary)).not.toMatch(/Lee|Cora|Sol|Owen|Christmas/);
  });

  it('paused by hand: nobody is nudged on any day, break or not, until switched back on', async () => {
    const w = world();
    w.store.paused = true;
    const out = await w.run(morning('2026-12-08'));
    expect(w.sender.sent).toEqual([]);
    expect(out.ran && out.summary).toMatchObject({ quiet: 'paused', quietHeld: 4 });
    w.store.paused = false;
    await w.run(morning('2026-12-09'));
    expect(w.pushed()).toEqual(['lee', 'coord', 'staff', 'owner']);
  });

  it('a lost connection during a break still alerts the owner at once, exactly as on any other day', async () => {
    const w = world([overdue], { listQueues: async () => { throw new ReauthorizationRequired('invalid_grant'); } });
    w.store.plan('Christmas break', '2026-12-14', '2027-01-17');
    await expect(w.run(morning('2026-12-24'))).rejects.toThrow();
    expect(w.store.runs[0]).toMatchObject({ ok: false, summary: { stage: 'datasource', reason: 'reauth' } });
    expect(w.sender.sent).toEqual([{ endpoint: `https://push.example/${w.ids.owner}/0`, payload: alertPayload('reauth') }]);
  });

  it('the cron hours in America/Chicago: 14:00 UTC is 08:00 in winter, 13:00 UTC is 08:00 in summer', async () => {
    const w = world();
    w.store.plan('Christmas break', '2026-12-14', '2027-01-17');
    w.store.plan('Summer', '2027-05-10', '2027-08-15');
    // Winter: 13:00 UTC is 07:00 (no run), 14:00 UTC is the run, and the break's first day is quiet.
    expect(await w.run(new Date('2026-12-14T13:00:00Z'))).toMatchObject({ ran: false, reason: 'outside_morning_hour' });
    expect(await w.run(new Date('2026-12-14T14:00:00Z'))).toMatchObject({ ran: true, summary: { quiet: 'break' } });
    // Summer: 13:00 UTC is 08:00 (the run), 14:00 UTC is 09:00 (no run).
    expect(await w.run(new Date('2027-05-09T13:00:00Z'))).toMatchObject({ ran: true, summary: { quiet: null } });
    expect(await w.run(new Date('2027-05-10T13:00:00Z'))).toMatchObject({ ran: true, summary: { quiet: 'break' } });
    expect(await w.run(new Date('2027-05-10T14:00:00Z'))).toMatchObject({ ran: false, reason: 'outside_morning_hour' });
    expect(await w.run(new Date('2027-08-15T13:00:00Z'))).toMatchObject({ ran: true, summary: { quiet: 'break' } });
    expect(await w.run(new Date('2027-08-16T13:00:00Z'))).toMatchObject({ ran: true, summary: { quiet: null } });
  });

  it('the day is the local day, not the UTC one: a forced run late on the evening before a break is not quiet', async () => {
    const w = world();
    w.store.plan('Christmas break', '2026-12-14', '2027-01-17');
    // 2026-12-14T03:30Z is 21:30 on Sunday Dec 13 in Chicago.
    expect(await w.run(new Date('2026-12-14T03:30:00Z'), true)).toMatchObject({ ran: true, summary: { quiet: null } });
    // 2027-01-18T05:30Z is 23:30 on Sunday Jan 17: still the break.
    expect(await w.run(new Date('2027-01-18T05:30:00Z'), true)).toMatchObject({ ran: true, summary: { quiet: 'break' } });
  });

  it('quiet runs do not move the "new" window: a student who arrived during the break is new the first morning back', async () => {
    const arrived = entry({ id: 'n1', queueId: 'q1', status: 'NOT_STARTED', assignee: lee, created: '2027-01-16T18:00:00Z' });
    const w = world([arrived]);
    w.store.plan('Christmas break', '2026-12-14', '2027-01-17');
    w.store.plan('Summer', '2027-05-10', '2027-08-15');
    w.store.addRun(morning('2026-12-13'), true); // the last morning nudges went out
    await w.run(morning('2027-01-16'));
    await w.run(morning('2027-01-17'));
    expect(w.sender.sent).toEqual([]);
    expect((await w.store.lastSuccessfulRunStart())?.toISOString()).toBe(morning('2026-12-13').toISOString());
    const out = await w.run(morning('2027-01-18'));
    // New since Dec 13 (not since the quiet run on Jan 17), so Lee gets the day-one nudge (decisions 15 and 19).
    expect(out.ran && out.summary).toMatchObject({ quiet: null, newAssigned: 1, ownTriggered: 1, leadersNudged: 1 });
    expect(w.pushed()).toEqual(['lee']);
    expect((await w.store.lastSuccessfulRunStart())?.toISOString()).toBe(morning('2027-01-18').toISOString());
  });

  describe('"no more breaks planned" reminder', () => {
    const reminder = alertPayload('no_breaks_planned');

    it('fires once, to the owner only, the first morning after the last planned break, alongside the usual nudges', async () => {
      const w = world();
      w.store.plan('Christmas break', '2026-12-14', '2027-01-17');
      await w.run(morning('2027-01-17'));
      expect(w.sender.sent).toEqual([]);
      const out = await w.run(morning('2027-01-18'));
      const toOwner = w.sender.sent.filter((s) => s.endpoint.startsWith(`https://push.example/${w.ids.owner}/`)).map((s) => s.payload);
      expect(toOwner.map((p) => p.kind)).toEqual(['admin', 'alert']); // the morning summary, then the reminder
      expect(toOwner[1]).toEqual(reminder);
      expect(w.sender.sent.filter((s) => s.payload.kind === 'alert').map((s) => s.endpoint)).toEqual([`https://push.example/${w.ids.owner}/0`]);
      expect(out.ran && out.summary).toMatchObject({ breakReminderSent: 1, leadersNudged: 1 });
      w.sender.sent = [];
      const next = await w.run(morning('2027-01-19'));
      expect(w.sender.sent.filter((s) => s.payload.kind === 'alert')).toEqual([]);
      expect(next.ran && next.summary).toMatchObject({ breakReminderSent: 0 });
    });

    it('stays silent when a later break is already planned', async () => {
      const w = world();
      w.store.plan('Christmas break', '2026-12-14', '2027-01-17');
      w.store.plan('Summer', '2027-05-10', '2027-08-15');
      await w.run(morning('2027-01-18'));
      expect(w.sender.sent.filter((s) => s.payload.kind === 'alert')).toEqual([]);
      expect(w.pushed()).toEqual(['lee', 'coord', 'staff', 'owner']);
    });

    it('says nothing about anyone: fixed wording, no names, no counts', () => {
      expect(reminder).toEqual({ title: 'Nudges are back on today', body: 'No more breaks are planned. Add the next one in Settings when you know it.', kind: 'alert', count: 0 });
      expect(JSON.stringify(reminder)).not.toMatch(/Holy Nudge|!/);
    });
  });
});
