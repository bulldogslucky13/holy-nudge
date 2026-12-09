// Staff settings for nudges (docs/DECISIONS.md, 30): the endpoints end to end through the Pages Functions with a
// real (node:sqlite) D1, the D1 store itself, and the `nudges` block of GET /api/me for each kind of person.
// All people are invented.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestPost as breakAdd } from '../functions/api/break-add';
import { onRequestPost as breakDelete } from '../functions/api/break-delete';
import { onRequestPost as breakEdit } from '../functions/api/break-edit';
import { onRequestPost as nudgesPause } from '../functions/api/nudges-pause';
import { RATE_LIMITS } from '../src/api/http';
import { buildMe, resolveMe } from '../src/api/me';
import { cleanBreak, MAX_OPEN_BREAKS } from '../src/api/settings';
import type { QueueEntry } from '../src/core/types';
import { createD1Store, hashToken, type LeaderRow } from '../src/db';
import { FakeStore } from './fakes';
import { config, entry, person, queue } from './helpers';
import { createTestD1, type TestD1 } from './sqlite-d1';

const MIGRATIONS = [
  'migrations/0001_init.sql', 'migrations/0002_oauth.sql', 'migrations/0003_link_tokens.sql',
  'migrations/0004_lead_match.sql', 'migrations/0005_queue_coordinators.sql', 'migrations/0007_nudge_breaks.sql',
];
const HOST = 'https://holynudge.example.com';
// Tuesday 2026-12-08, noon in Chicago.
const NOW = new Date('2026-12-08T18:00:00Z');

let t: TestD1;
const tok = {
  owner: 'owner-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  staff: 'staff-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  leader: 'leader-token-cccccccccccccccccccccccccccc',
  coord: 'coord-token-dddddddddddddddddddddddddddd',
};

type AnyFn = (ctx: never) => Response | Promise<Response>;
async function call(fn: AnyFn, token: string | null, body?: unknown, raw?: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const request = new Request(`${HOST}/api/x`, { method: 'POST', headers, body: raw ?? JSON.stringify(body ?? {}) });
  const res = await fn({ request, env: { DB: t.db } } as never);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const xmas = { name: 'Christmas break', firstDay: '2026-12-14', lastDay: '2027-01-17' };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestD1(...MIGRATIONS);
  const ins = t.sqlite.prepare('INSERT INTO leaders (id, name, token_hash, is_admin, is_owner) VALUES (?, ?, ?, ?, ?)');
  ins.run(1, 'Owen Ownerby', await hashToken(tok.owner), 1, 1);
  ins.run(2, 'Sol Staffly', await hashToken(tok.staff), 1, 0);
  ins.run(3, 'Lee Inventa', await hashToken(tok.leader), 0, 0);
  ins.run(4, 'Cora Madeup', await hashToken(tok.coord), 0, 0);
  t.sqlite.prepare("INSERT INTO queue_coordinators (leader_id, queue_key) VALUES (4, 'Outreach')").run();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('staff only', () => {
  const routes: [string, AnyFn, unknown][] = [
    ['nudges-pause', nudgesPause, { paused: true }],
    ['break-add', breakAdd, xmas],
    ['break-edit', breakEdit, { id: 1, ...xmas }],
    ['break-delete', breakDelete, { id: 1 }],
  ];
  for (const [name, fn, body] of routes) {
    it(`${name}: 401 without a working link, 403 forbidden for a leader and for a coordinator who is not staff`, async () => {
      expect(await call(fn, null, body)).toEqual({ status: 401, json: { error: 'invalid_token' } });
      expect(await call(fn, 'not-a-real-token-xxxxxxxxxxxxxxxxxx', body)).toEqual({ status: 401, json: { error: 'invalid_token' } });
      expect(await call(fn, tok.leader, body)).toEqual({ status: 403, json: { error: 'forbidden' } });
      expect(await call(fn, tok.coord, body)).toEqual({ status: 403, json: { error: 'forbidden' } });
      // Nothing changed.
      expect(t.sqlite.prepare('SELECT paused FROM nudge_settings').get()).toEqual({ paused: 0 });
      expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM nudge_breaks').get()).toEqual({ n: 0 });
    });
  }

  it('the owner and any other staff member may change them', async () => {
    expect((await call(nudgesPause, tok.staff, { paused: true })).status).toBe(200);
    expect((await call(nudgesPause, tok.owner, { paused: false })).status).toBe(200);
  });

  it('shares one rate limit bucket of its own', async () => {
    for (let i = 0; i < RATE_LIMITS.settings.max; i++) expect((await call(nudgesPause, tok.staff, { paused: i % 2 === 0 })).status).toBe(200);
    const over = await call(nudgesPause, tok.staff, { paused: false });
    expect(over).toEqual({ status: 429, json: { error: 'rate_limited' } });
    expect((await call(breakAdd, tok.staff, xmas)).status).toBe(429);
    expect((await call(nudgesPause, tok.owner, { paused: false })).status).toBe(200); // per person
  });
});

describe('POST /api/nudges-pause', () => {
  it('switches every nudge off and back on, and answers with the fresh staff view', async () => {
    const off = await call(nudgesPause, tok.staff, { paused: true });
    expect(off).toEqual({
      status: 200,
      json: { ok: true, nudges: { quiet: true, reason: 'paused', backOn: null, settings: { paused: true, breaks: [], lastNudgeDay: null, nextNudgeDay: null, today: '2026-12-08' } } },
    });
    expect(t.sqlite.prepare('SELECT paused, updated_at FROM nudge_settings').get()).toEqual({ paused: 1, updated_at: NOW.toISOString() });
    const on = await call(nudgesPause, tok.staff, { paused: false });
    expect(on.json).toMatchObject({ ok: true, nudges: { quiet: false, reason: null, settings: { paused: false } } });
  });

  it('accepts only a true or false', async () => {
    for (const body of [{}, { paused: 'true' }, { paused: 1 }, { paused: null }, []]) {
      expect(await call(nudgesPause, tok.staff, body)).toEqual({ status: 400, json: { error: 'invalid_value' } });
    }
    expect(await call(nudgesPause, tok.staff, undefined, 'not json')).toEqual({ status: 400, json: { error: 'invalid_value' } });
  });
});

describe('POST /api/break-add, break-edit, break-delete', () => {
  it('adds a break (name tidied) and reports the plain schedule', async () => {
    const r = await call(breakAdd, tok.staff, { ...xmas, name: '  Christmas   break ' });
    expect(r.status).toBe(200);
    expect(r.json.nudges).toEqual({
      quiet: false,
      reason: null,
      backOn: null,
      settings: {
        paused: false,
        breaks: [{ id: 1, name: 'Christmas break', firstDay: '2026-12-14', lastDay: '2027-01-17', when: 'next' }],
        lastNudgeDay: '2026-12-13',
        nextNudgeDay: '2027-01-18',
        today: '2026-12-08',
      },
    });
  });

  it('validates the name and the days on the server', async () => {
    const cases: [unknown, string][] = [
      [{ ...xmas, name: undefined }, 'name_required'],
      [{ ...xmas, name: '   ' }, 'name_required'],
      [{ ...xmas, name: 'x'.repeat(41) }, 'name_too_long'],
      [{ ...xmas, name: 'Tab\there' }, 'invalid_name'],
      [{ ...xmas, firstDay: '2026-02-30' }, 'invalid_date'],
      [{ ...xmas, lastDay: '12/14/2026' }, 'invalid_date'],
      [{ ...xmas, firstDay: undefined }, 'invalid_date'],
      [{ ...xmas, firstDay: '2027-01-18' }, 'dates_reversed'],
      [{ ...xmas, firstDay: '2026-12-14', lastDay: '2027-12-15' }, 'break_too_long'],
      [{ ...xmas, firstDay: '2026-11-01', lastDay: '2026-12-07' }, 'break_over'],
    ];
    for (const [body, error] of cases) expect([error, await call(breakAdd, tok.staff, body)]).toEqual([error, { status: 400, json: { error } }]);
    // The edges are fine: 40 characters, a single day, exactly 366 days, a break that started already.
    expect((await call(breakAdd, tok.staff, { name: 'y'.repeat(40), firstDay: '2027-02-01', lastDay: '2027-02-01' })).status).toBe(200);
    expect((await call(breakAdd, tok.staff, { name: 'Long', firstDay: '2027-03-01', lastDay: '2028-02-29' })).status).toBe(200);
    expect((await call(breakAdd, tok.staff, { name: 'Started', firstDay: '2026-12-01', lastDay: '2026-12-08' })).status).toBe(200);
    expect(cleanBreak({ ...xmas, name: 'Navidad 🎄' }, '2026-12-08')).toEqual({ value: { ...xmas, name: 'Navidad 🎄' } });
  });

  it('refuses a break that shares a day with another, on add and on edit', async () => {
    await call(breakAdd, tok.staff, xmas);
    for (const [firstDay, lastDay] of [['2026-12-10', '2026-12-14'], ['2027-01-17', '2027-01-20'], ['2026-12-20', '2026-12-21'], ['2026-12-01', '2027-02-01']]) {
      expect(await call(breakAdd, tok.staff, { name: 'Clash', firstDay, lastDay })).toEqual({ status: 409, json: { error: 'break_overlaps' } });
    }
    // Back to back is fine: the day after the last quiet day.
    const next = await call(breakAdd, tok.staff, { name: 'Retreat', firstDay: '2027-01-18', lastDay: '2027-01-20' });
    expect(next.status).toBe(200);
    expect((next.json.nudges as { settings: { nextNudgeDay: string } }).settings.nextNudgeDay).toBe('2027-01-21');
    expect(await call(breakEdit, tok.staff, { id: 2, name: 'Retreat', firstDay: '2027-01-17', lastDay: '2027-01-20' })).toEqual({ status: 409, json: { error: 'break_overlaps' } });
    // A break may be edited over its own days.
    const moved = await call(breakEdit, tok.staff, { id: 1, name: 'Christmas', firstDay: '2026-12-15', lastDay: '2027-01-16' });
    expect(moved.status).toBe(200);
    expect(t.sqlite.prepare('SELECT name, first_day, last_day FROM nudge_breaks WHERE id = 1').get()).toEqual({ name: 'Christmas', first_day: '2026-12-15', last_day: '2027-01-16' });
  });

  it(`at most ${MAX_OPEN_BREAKS} breaks that have not ended; ended ones do not count`, async () => {
    t.sqlite.prepare("INSERT INTO nudge_breaks (name, first_day, last_day) VALUES ('Old', '2025-12-15', '2026-01-18')").run();
    for (let i = 0; i < MAX_OPEN_BREAKS; i++) {
      const d = `${2027 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-10`;
      expect([d, (await call(breakAdd, tok.staff, { name: `Break ${i}`, firstDay: d, lastDay: d })).status]).toEqual([d, 200]);
    }
    expect(await call(breakAdd, tok.staff, { name: 'One more', firstDay: '2030-01-01', lastDay: '2030-01-02' })).toEqual({ status: 409, json: { error: 'too_many_breaks' } });
  });

  it('edits and deletes by id; an unknown id is 404', async () => {
    await call(breakAdd, tok.staff, xmas);
    expect(await call(breakEdit, tok.staff, { id: 99, ...xmas })).toEqual({ status: 404, json: { error: 'not_found' } });
    expect(await call(breakEdit, tok.staff, { id: '1', ...xmas })).toEqual({ status: 404, json: { error: 'not_found' } });
    expect(await call(breakDelete, tok.staff, { id: 99 })).toEqual({ status: 404, json: { error: 'not_found' } });
    expect(await call(breakDelete, tok.staff, {})).toEqual({ status: 404, json: { error: 'not_found' } });
    const del = await call(breakDelete, tok.staff, { id: 1 });
    expect(del.json).toMatchObject({ ok: true, nudges: { settings: { breaks: [], lastNudgeDay: null, nextNudgeDay: null } } });
    expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM nudge_breaks').get()).toEqual({ n: 0 });
  });
});

describe('D1 store: nudge settings', () => {
  it('starts not paused with no breaks; updated_at moves only when paused changes', async () => {
    const store = createD1Store(t.db);
    expect(await store.nudgeSettings()).toEqual({ paused: false, breaks: [] });
    expect(t.sqlite.prepare('SELECT * FROM nudge_settings').all()).toEqual([{ id: 1, paused: 0, updated_at: null }]);
    await store.setPaused(true, new Date('2026-12-08T18:00:00Z'));
    await store.setPaused(true, new Date('2026-12-09T18:00:00Z'));
    expect(t.sqlite.prepare('SELECT * FROM nudge_settings').all()).toEqual([{ id: 1, paused: 1, updated_at: '2026-12-08T18:00:00.000Z' }]);
    expect((await store.nudgeSettings()).paused).toBe(true);
    // Only one settings row can ever exist.
    expect(() => t.sqlite.exec('INSERT INTO nudge_settings (id, paused) VALUES (2, 0)')).toThrow(/CHECK/);
    expect(() => t.sqlite.exec('UPDATE nudge_settings SET paused = 2')).toThrow(/CHECK/);
  });

  it('adds, orders, updates and deletes breaks; the SQL itself refuses an overlap and the open limit', async () => {
    const store = createD1Store(t.db);
    const summer = await store.addBreak({ name: 'Summer', firstDay: '2027-05-10', lastDay: '2027-08-15' }, '2026-12-08', 20);
    const christmas = await store.addBreak(xmas, '2026-12-08', 20);
    expect(summer).toBe(1);
    expect(christmas).toBe(2);
    expect((await store.nudgeSettings()).breaks).toEqual([
      { id: 2, ...xmas },
      { id: 1, name: 'Summer', firstDay: '2027-05-10', lastDay: '2027-08-15' },
    ]);
    expect(await store.addBreak({ name: 'Clash', firstDay: '2027-01-17', lastDay: '2027-01-17' }, '2026-12-08', 20)).toBeNull();
    expect(await store.addBreak({ name: 'Full', firstDay: '2027-03-01', lastDay: '2027-03-01' }, '2026-12-08', 2)).toBeNull();
    expect(await store.addBreak({ name: 'Full', firstDay: '2027-03-01', lastDay: '2027-03-01' }, '2027-02-01', 2)).toBe(3); // Christmas has ended by then
    expect(await store.updateBreak(1, { name: 'Summer', firstDay: '2027-01-10', lastDay: '2027-08-15' })).toBe(false); // would overlap
    expect(await store.updateBreak(1, { name: 'Summer break', firstDay: '2027-05-11', lastDay: '2027-08-15' })).toBe(true);
    expect(await store.updateBreak(99, xmas)).toBe(false);
    expect(await store.deleteBreak(2)).toBe(true);
    expect(await store.deleteBreak(2)).toBe(false);
    expect((await store.nudgeSettings()).breaks.map((b) => b.name)).toEqual(['Full', 'Summer break']);
    expect(() => t.sqlite.exec("INSERT INTO nudge_breaks (name, first_day, last_day) VALUES ('Backwards', '2027-02-02', '2027-02-01')")).toThrow(/CHECK/);
    expect(() => t.sqlite.exec("INSERT INTO nudge_breaks (name, first_day, last_day) VALUES (' ', '2027-02-02', '2027-02-03')")).toThrow(/CHECK/);
  });

  it('a quiet run does not move the "new" window or carry its retry list; normal runs still do', async () => {
    const store = createD1Store(t.db);
    const a = await store.startJobRun(new Date('2026-12-13T14:00:00Z'));
    await store.finishJobRun(a, true, { quiet: null, retryFrom: { '3': '2026-12-12T14:00:00.000Z' } }, new Date('2026-12-13T14:00:05Z'));
    const b = await store.startJobRun(new Date('2026-12-14T14:00:00Z'));
    await store.finishJobRun(b, true, { quiet: 'break', retryFrom: {} }, new Date('2026-12-14T14:00:05Z'));
    const c = await store.startJobRun(new Date('2026-12-15T14:00:00Z'));
    await store.finishJobRun(c, true, { quiet: 'paused', retryFrom: {} }, new Date('2026-12-15T14:00:05Z'));
    expect((await store.lastSuccessfulRunStart())?.toISOString()).toBe('2026-12-13T14:00:00.000Z');
    expect(await store.lastRunRetryFrom()).toEqual({ '3': '2026-12-12T14:00:00.000Z' });
    // Older summaries without the key, and a summary that is not JSON, still count as runs that could nudge.
    t.sqlite.prepare("INSERT INTO job_runs (started_at, ok, summary) VALUES ('2026-12-16T14:00:00.000Z', 1, '{}'), ('2026-12-17T14:00:00.000Z', 1, 'junk')").run();
    expect((await store.lastSuccessfulRunStart())?.toISOString()).toBe('2026-12-17T14:00:00.000Z');
  });
});

describe('GET /api/me `nudges`', () => {
  const lee = person('L1', 'Lee Inventa');
  const queues = [queue({ id: 'q1', name: 'Outreach' })];
  const entries: QueueEntry[] = [entry({ id: 'e1', queueId: 'q1', status: 'NOT_STARTED', assignee: lee, created: '2026-12-01T15:00:00Z' })];
  const live = config({ dataSource: 'pushpay', audience: 'everyone' });
  const row = (over: Partial<LeaderRow>): LeaderRow => ({
    id: 1, chmsIndividualId: null, name: 'X', hasLink: true, isAdmin: false, isOwner: false, lastSeenAt: null, revokedAt: null,
    subscriptionCount: 1, matchByHand: false, coordinatorOf: [], ...over,
  });
  const onBreak = { paused: false, breaks: [{ id: 1, ...xmas }, { id: 2, name: 'Summer', firstDay: '2027-05-10', lastDay: '2027-08-15' }, { id: 3, name: 'Last year', firstDay: '2025-12-15', lastDay: '2026-01-18' }] };
  const build = (leader: LeaderRow, now: Date, nudgeSettings = onBreak) => buildMe({ config: live, snapshot: { queues, entries }, leader, leaders: [leader], now, nudgeSettings });
  const midBreak = new Date('2026-12-24T18:00:00Z');

  it('a servant leader is told nudges are on a break and when they are back; no settings', () => {
    const me = build(row({ chmsIndividualId: 'L1', name: 'Lee Inventa' }), midBreak);
    expect(me.nudges).toEqual({ quiet: true, reason: 'break', backOn: '2027-01-18' });
    expect(me.behind).toHaveLength(1); // the list is still there
  });

  it('a coordinator who is not staff gets the same, with their queue view, and never the settings', () => {
    const me = build(row({ name: 'Cora Madeup', coordinatorOf: ['Outreach'] }), midBreak);
    expect(me.admin).toBeDefined();
    expect(me.nudges).toEqual({ quiet: true, reason: 'break', backOn: '2027-01-18' });
  });

  it('staff (the owner included) get the settings: open breaks by first day, the current one marked now, ended ones left out', () => {
    for (const leader of [row({ name: 'Sol Staffly', isAdmin: true }), row({ name: 'Owen Ownerby', isAdmin: true, isOwner: true })]) {
      expect(build(leader, midBreak).nudges).toEqual({
        quiet: true,
        reason: 'break',
        backOn: '2027-01-18',
        settings: {
          paused: false,
          breaks: [
            { id: 1, ...xmas, when: 'now' },
            { id: 2, name: 'Summer', firstDay: '2027-05-10', lastDay: '2027-08-15', when: null },
          ],
          lastNudgeDay: null,
          nextNudgeDay: '2027-01-18',
          today: '2026-12-24',
        },
      });
    }
    // Before the break: the next one is marked, with the last nudge day before it.
    expect(build(row({ isAdmin: true }), NOW).nudges.settings).toMatchObject({
      breaks: [{ id: 1, when: 'next' }, { id: 2, when: null }],
      lastNudgeDay: '2026-12-13',
      nextNudgeDay: '2027-01-18',
    });
  });

  it('paused by hand: everyone hears "paused" (no date); staff see the switch off', () => {
    const paused = { ...onBreak, paused: true };
    expect(build(row({ chmsIndividualId: 'L1' }), NOW, paused).nudges).toEqual({ quiet: true, reason: 'paused', backOn: null });
    expect(build(row({ isAdmin: true }), NOW, paused).nudges).toMatchObject({ quiet: true, reason: 'paused', backOn: null, settings: { paused: true, lastNudgeDay: null, nextNudgeDay: null } });
  });

  it('resolveMe reads the settings from the store, for a pre-launch caller too (who sees no students)', async () => {
    const store = new FakeStore();
    store.plan('Christmas break', '2026-12-14', '2027-01-17');
    const id = store.addLeader({ name: 'Pia Prelaunch' });
    const leader = (await store.leaderById(id))!;
    const r = await resolveMe({ store, config: config({ dataSource: 'fixture' }), leader, now: midBreak, loadSnapshot: async () => { throw new Error('not read'); } });
    expect(r.ok && r.me).toMatchObject({ live: false, behind: [], nudges: { quiet: true, reason: 'break', backOn: '2027-01-18' } });
    expect(r.ok && 'settings' in r.me.nudges).toBe(false);
  });
});
