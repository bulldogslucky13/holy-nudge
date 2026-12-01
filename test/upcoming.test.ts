// "Coming up this week" on Mine (docs/DECISIONS.md, 28): the rule, the /api/me `upcoming` list and its phone
// lookups, and proof that coming-up students never change a push or a count.
import { describe, expect, it } from 'vitest';
import { buildMe, resolveMe } from '../src/api/me';
import { MAX_PHONE_LOOKUPS } from '../src/chms/pushpay';
import { daysUntilDueIfUpcoming, isBehind, isUpcoming, upcomingFor } from '../src/core/behind';
import type { DataSource, QueueEntry, Status } from '../src/core/types';
import type { LeaderRow } from '../src/db';
import { runDailyJob } from '../src/job/daily';
import { FakeSender, FakeStore } from './fakes';
import { TZ, config as baseConfig, entry, person, queue } from './helpers';

const cfg = (over: Parameters<typeof baseConfig>[0] = {}) => baseConfig({ dataSource: 'pushpay', audience: 'everyone', ...over });
// Tue 2026-06-16 12:00 Chicago.
const NOON = new Date('2026-06-16T17:00:00Z');
const days = (status: Status, due: string | null, now = NOON) => daysUntilDueIfUpcoming(entry({ status, due }), now, cfg());

describe('the coming-up rule', () => {
  it('yesterday is behind, not upcoming; today is upcoming with 0 days', () => {
    expect(isBehind(entry({ status: 'IN_PROCESS', due: '2026-06-15' }), NOON, TZ)).toBe(true);
    expect(days('IN_PROCESS', '2026-06-15')).toBeNull();
    expect(days('IN_PROCESS', '2026-06-16')).toBe(0);
    expect(days('WAITING', '2026-06-16')).toBe(0);
  });
  it('7 days away is upcoming; 8 days away is neither', () => {
    expect(days('IN_PROCESS', '2026-06-23')).toBe(7);
    expect(days('WAITING', '2026-06-24')).toBeNull();
    expect(isBehind(entry({ status: 'WAITING', due: '2026-06-24' }), NOON, TZ)).toBe(false);
  });
  it('follows followUpDays', () => {
    expect(daysUntilDueIfUpcoming(entry({ due: '2026-06-19' }), NOON, cfg({ followUpDays: 3 }))).toBe(3);
    expect(daysUntilDueIfUpcoming(entry({ due: '2026-06-20' }), NOON, cfg({ followUpDays: 3 }))).toBeNull();
  });
  it('Not Started with a future due date stays behind, never upcoming', () => {
    expect(isBehind(entry({ status: 'NOT_STARTED', due: '2026-06-18' }), NOON, TZ)).toBe(true);
    expect(days('NOT_STARTED', '2026-06-18')).toBeNull();
    expect(days('NOT_STARTED', '2026-06-16')).toBeNull();
  });
  it('Done never; no due date never', () => {
    for (const due of ['2026-06-16', '2026-06-18', null]) expect(days('DONE', due)).toBeNull();
    for (const s of ['IN_PROCESS', 'WAITING'] as Status[]) expect(days(s, null)).toBeNull();
  });
  it('uses the Chicago calendar date, at the midnight boundary', () => {
    // 2026-06-17T04:30Z is still Jun 16 in Chicago.
    expect(days('IN_PROCESS', '2026-06-16', new Date('2026-06-17T04:30:00Z'))).toBe(0);
    expect(days('IN_PROCESS', '2026-06-16', new Date('2026-06-17T05:00:00Z'))).toBeNull(); // now overdue
    expect(isUpcoming(entry({ due: '2026-06-17T02:00:00Z' }), NOON, cfg())).toBe(true); // Jun 16 21:00 CDT
  });
  it('upcomingFor: own entries only, excluded queues dropped, soonest first then by name', () => {
    const lee = person('L1', 'Lee');
    const es = [
      entry({ id: 'a', due: '2026-06-20', assignee: lee, individual: person('S1', 'Bo Example') }),
      entry({ id: 'b', due: '2026-06-17', assignee: lee, individual: person('S2', 'Zed Example') }),
      entry({ id: 'c', due: '2026-06-17', assignee: lee, individual: person('S3', 'Ada Example') }),
      entry({ id: 'd', due: '2026-06-17', assignee: person('L2', 'Liv'), individual: person('S4', 'Other Example') }),
      entry({ id: 'x', queueId: 'qx', due: '2026-06-17', assignee: lee }),
    ];
    const qs = [queue(), queue({ id: 'qx', name: 'Not Interested' })];
    const out = upcomingFor(qs, es, cfg({ excludedQueues: ['Not Interested'] }), NOON, 'L1');
    expect(out.map((u) => [u.entry.id, u.daysUntilDue])).toEqual([['c', 1], ['b', 1], ['a', 4]]);
  });
});

/* ---------------------------------------------------------------- /api/me */

const NOW = new Date('2026-01-15T14:00:00Z'); // Thu Jan 15, 08:00 Chicago
const row = (over: Partial<LeaderRow>): LeaderRow => ({
  id: 1, chmsIndividualId: null, name: 'X', hasLink: true, isAdmin: false, isOwner: false, lastSeenAt: null, revokedAt: null, subscriptionCount: 0, matchByHand: false, coordinatorOf: [], ...over,
});
const lee = person('L1', 'Lee');
const liv = person('L2', 'Liv');
const s = (id: string, name: string) => ({ id, name });
const snapshot = {
  queues: [queue({ id: 'q1', name: 'Outreach' })],
  entries: [
    // Lee: behind
    entry({ id: 'b1', status: 'IN_PROCESS', due: '2026-01-10', assignee: lee, individual: s('S1', 'Pat Example') }),
    entry({ id: 'b2', status: 'NOT_STARTED', due: '2026-01-20', assignee: lee, individual: s('S2', 'Rowan Example') }),
    // Lee: coming up (0, 1, 3, 5, 7 days) and one too far away
    entry({ id: 'u7', status: 'WAITING', due: '2026-01-22', assignee: lee, individual: s('S7', 'Gale Example') }),
    entry({ id: 'u0', status: 'IN_PROCESS', due: '2026-01-15', assignee: lee, individual: s('S10', 'Ida Example') }),
    entry({ id: 'u3', status: 'IN_PROCESS', due: '2026-01-18', assignee: lee, individual: s('S13', 'Kai Example') }),
    entry({ id: 'u1', status: 'WAITING', due: '2026-01-16', assignee: lee, individual: s('S11', 'Jo Example') }),
    entry({ id: 'u5', status: 'IN_PROCESS', due: '2026-01-20', assignee: lee, individual: s('S15', 'Lux Example') }),
    entry({ id: 'u8', status: 'IN_PROCESS', due: '2026-01-23', assignee: lee, individual: s('S18', 'Far Example') }),
    entry({ id: 'd0', status: 'DONE', due: '2026-01-15', assignee: lee, individual: s('S19', 'Done Example') }),
    // Someone else's coming-up student
    entry({ id: 'v1', status: 'IN_PROCESS', due: '2026-01-16', assignee: liv, individual: s('S21', 'Nell Example') }),
  ] as QueueEntry[],
};

describe('/api/me upcoming', () => {
  it('lists own coming-up students, soonest first, with daysUntilDue and the same item fields (no daysOverdue)', () => {
    const leader = row({ chmsIndividualId: 'L1', name: 'Lee' });
    const me = buildMe({ config: cfg(), snapshot, leader, leaders: [leader], now: NOW });
    expect(me.behind.map((i) => i.entryId)).toEqual(['b1', 'b2']);
    expect(me.upcoming.map((u) => [u.entryId, u.daysUntilDue])).toEqual([['u0', 0], ['u1', 1], ['u3', 3], ['u5', 5], ['u7', 7]]);
    expect(Object.keys(me.upcoming[0]!).sort()).toEqual(['daysUntilDue', 'due', 'entryId', 'entryUrl', 'individual', 'queueId', 'queueName', 'queueUrl', 'status']);
    expect(me.upcoming[0]).toMatchObject({ queueName: 'Outreach', status: 'IN_PROCESS', due: '2026-01-15', individual: { name: 'Ida Example', phone: null } });
    expect(me.upcoming[0]!.entryUrl).toContain('u0');
  });

  it('same day: by name', () => {
    const leader = row({ chmsIndividualId: 'L1' });
    const two = { ...snapshot, entries: [entry({ id: 'z', due: '2026-01-16', assignee: lee, individual: s('S1', 'Zoe Example') }), entry({ id: 'a', due: '2026-01-16', assignee: lee, individual: s('S2', 'Abe Example') })] };
    expect(buildMe({ config: cfg(), snapshot: two, leader, leaders: [leader], now: NOW }).upcoming.map((u) => u.individual.name)).toEqual(['Abe Example', 'Zoe Example']);
  });

  it('staff and coordinators get only their OWN coming-up students, never anyone else\'s', () => {
    const staff = row({ id: 2, chmsIndividualId: 'L9', name: 'Staff', isAdmin: true });
    const meStaff = buildMe({ config: cfg(), snapshot, leader: staff, leaders: [staff], now: NOW });
    expect(meStaff.upcoming).toEqual([]);
    expect(JSON.stringify(meStaff.admin)).not.toContain('Nell Example'); // not behind, so not on any admin list either
    const coord = row({ id: 3, chmsIndividualId: 'L2', name: 'Liv', coordinatorOf: ['Outreach'] });
    const meCoord = buildMe({ config: cfg(), snapshot, leader: coord, leaders: [coord], now: NOW });
    expect(meCoord.upcoming.map((u) => u.entryId)).toEqual(['v1']);
    const unmatchedStaff = row({ id: 4, name: 'Staff Two', isAdmin: true });
    expect(buildMe({ config: cfg(), snapshot, leader: unmatchedStaff, leaders: [unmatchedStaff], now: NOW }).upcoming).toEqual([]);
  });

  it('a row that may not see data gets an empty list and no snapshot load', async () => {
    for (const [config, leader] of [
      [cfg({ audience: 'staff' }), row({ chmsIndividualId: 'L1' })],
      [baseConfig({ dataSource: 'fixture' }), row({ chmsIndividualId: 'L1' })],
    ] as const) {
      let loads = 0;
      let lookups = 0;
      const r = await resolveMe({
        store: new FakeStore(), config, leader, now: NOW,
        loadSnapshot: async () => { loads++; return snapshot; },
        loadPhones: async () => { lookups++; return new Map(); },
      });
      if (!r.ok) throw new Error('expected ok');
      expect(r.me.upcoming).toEqual([]);
      expect(r.me.behind).toEqual([]);
      expect(loads).toBe(0);
      expect(lookups).toBe(0);
    }
  });
});

describe('/api/me phone lookups with coming-up students', () => {
  const run = async (snap: typeof snapshot) => {
    const store = new FakeStore();
    store.addLeader({ chmsIndividualId: 'L1', name: 'Lee' });
    const leader = (await store.listLeaders())[0]!;
    const calls: string[][] = [];
    const r = await resolveMe({
      store, config: cfg(), leader, now: NOW, loadSnapshot: async () => snap,
      loadPhones: async (ids) => { calls.push(ids); return new Map(ids.map((id) => [id, `555-01${id.replace(/\D/g, '').padStart(2, '0').slice(-2)}`])); },
    });
    if (!r.ok) throw new Error('expected ok');
    return { me: r.me, calls };
  };

  it('behind first, then the open coming-up rows (due within 3 days) soonest first; none for 4 to 7 days', async () => {
    const { me, calls } = await run(snapshot);
    expect(calls).toEqual([['S1', 'S2', 'S10', 'S11', 'S13']]);
    expect(me.behind.every((i) => i.individual.phone)).toBe(true);
    expect(me.upcoming.map((u) => [u.daysUntilDue, u.individual.phone !== null])).toEqual([[0, true], [1, true], [3, true], [5, false], [7, false]]);
  });

  it('one cap of 25 per page view: behind students take priority', async () => {
    const many = Array.from({ length: MAX_PHONE_LOOKUPS - 1 }, (_, i) =>
      entry({ id: `x${i}`, status: 'NOT_STARTED', due: null, assignee: lee, individual: s(`B${i}`, `Behind ${i}`) }),
    );
    const { me, calls } = await run({ ...snapshot, entries: [...many, ...snapshot.entries] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(MAX_PHONE_LOOKUPS);
    // 24 + 2 behind = 26 behind students: the cap is spent on them, so no coming-up row gets a lookup.
    expect(calls[0]!.some((id) => ['S10', 'S11', 'S13', 'S15', 'S7'].includes(id))).toBe(false);
    expect(me.upcoming.every((u) => u.individual.phone === null)).toBe(true);
  });

  it('with only coming-up students, only the open rows are looked up', async () => {
    const onlyUp = { ...snapshot, entries: snapshot.entries.filter((e) => e.id.startsWith('u')) };
    const { calls } = await run(onlyUp);
    expect(calls).toEqual([['S10', 'S11', 'S13']]);
  });
});

/* ---------------------------------------------------------------- daily job unchanged */

describe('the daily job ignores coming-up students', () => {
  const queues = [queue({ id: 'q1', name: 'Outreach' })];
  const source = (entries: QueueEntry[]): DataSource => ({ listQueues: async () => queues, listEntries: async (id) => entries.filter((e) => e.queueId === id) });
  const old = '2026-01-01T00:00:00Z'; // long before the last run: not new

  it('a leader with only coming-up students gets no push', async () => {
    const store = new FakeStore();
    store.addLeader({ chmsIndividualId: 'L1', name: 'Lee' }, 1);
    store.addLeader({ name: 'Owner', isAdmin: true, isOwner: true }, 1);
    const sender = new FakeSender();
    const entries = ['2026-01-15', '2026-01-16', '2026-01-18', '2026-01-22'].map((due, i) =>
      entry({ id: `u${i}`, status: i % 2 ? 'WAITING' : 'IN_PROCESS', due, created: old, assignee: lee, individual: s(`S${i}`, `Student ${i}`) }),
    );
    const out = await runDailyJob({ config: cfg(), store, sender, dataSource: () => source(entries), now: NOW, force: true });
    expect(out.ran).toBe(true);
    expect(sender.sent).toEqual([]);
  });

  it('adding coming-up students changes no push and no count', async () => {
    const behindOnly = [entry({ id: 'b1', status: 'IN_PROCESS', due: '2026-01-10', created: old, assignee: lee, individual: s('S1', 'Pat Example') })];
    const withUp = [...behindOnly, ...['2026-01-15', '2026-01-17', '2026-01-20'].map((due, i) => entry({ id: `u${i}`, due, created: old, assignee: lee, individual: s(`S${i + 5}`, `Up ${i}`) }))];
    const sent = async (entries: QueueEntry[]) => {
      const store = new FakeStore();
      store.addLeader({ chmsIndividualId: 'L1', name: 'Lee' }, 1);
      store.addLeader({ name: 'Owner', isAdmin: true, isOwner: true }, 1);
      const sender = new FakeSender();
      await runDailyJob({ config: cfg(), store, sender, dataSource: () => source(entries), now: NOW, force: true });
      return sender.sent.map((x) => [x.endpoint, x.payload]);
    };
    const a = await sent(behindOnly);
    expect(a.length).toBeGreaterThan(0);
    expect(await sent(withUp)).toEqual(a);
  });
});
