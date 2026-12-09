// POST /api/phone: one own coming-up student's phone, on demand (docs/DECISIONS.md, 24 and 28). Every refusal
// looks the same and makes no /individuals call; the answer carries the phone and nothing else.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestPost as phone } from '../functions/api/phone';
import { RATE_LIMITS } from '../src/api/http';
import { resolvePhone } from '../src/api/phone';
import type { DataSource, QueueEntry } from '../src/core/types';
import type { LeaderRow } from '../src/db';
import { hashToken } from '../src/db';
import type { Snapshot } from '../src/job/load';
import { config as baseConfig, entry, person, queue } from './helpers';
import { createTestD1, type TestD1 } from './sqlite-d1';

const lee = person('L101', 'Lee');
const liv = person('L102', 'Liv');
const QUEUES = [queue({ id: 'q1', name: 'Outreach' }), queue({ id: 'qx', name: 'Not Interested' })];
const ENTRIES: QueueEntry[] = [
  entry({ id: 'E1', queueId: 'q1', status: 'IN_PROCESS', due: '2027-01-01', assignee: lee, individual: { id: 'S1', name: 'Pat Example' } }),
  entry({ id: 'E2', queueId: 'q1', status: 'IN_PROCESS', due: '2027-01-01', assignee: liv, individual: { id: 'S2', name: 'Rowan Example' } }),
  entry({ id: 'E3', queueId: 'q1', status: 'DONE', due: '2027-01-01', assignee: lee, individual: { id: 'S3', name: 'Done Example' } }),
  entry({ id: 'E4', queueId: 'q1', status: 'WAITING', due: '2027-01-01', assignee: null, individual: { id: 'S4', name: 'Nobody Example' } }),
  entry({ id: 'E5', queueId: 'qx', status: 'IN_PROCESS', due: '2027-01-01', assignee: lee, individual: { id: 'S5', name: 'Excluded Example' } }),
];

/* ---------------------------------------------------------------- resolvePhone */

const live = baseConfig({ dataSource: 'pushpay', audience: 'everyone', excludedQueues: ['Not Interested'] });
const row = (over: Partial<LeaderRow> = {}): LeaderRow => ({
  id: 1, chmsIndividualId: 'L101', name: 'Lee', hasLink: true, isAdmin: false, isOwner: false, lastSeenAt: null, revokedAt: null, subscriptionCount: 0, matchByHand: false, coordinatorOf: [], ...over,
});

function harness(over: { config?: typeof live; leader?: LeaderRow; entryId?: unknown; snapshot?: Snapshot; phoneFails?: boolean } = {}) {
  const calls = { snapshot: 0, phone: [] as string[] };
  const run = () =>
    resolvePhone({
      config: over.config ?? live,
      leader: over.leader ?? row(),
      entryId: 'entryId' in over ? over.entryId : 'E1',
      loadSnapshot: async () => { calls.snapshot++; return over.snapshot ?? { queues: QUEUES.filter((q) => q.id !== 'qx'), entries: ENTRIES, excludedQueueIds: ['qx'] }; },
      loadPhone: async (id) => { calls.phone.push(id); if (over.phoneFails) throw new Error('boom'); return '555-0101'; },
    });
  return { run, calls };
}

describe('resolvePhone', () => {
  it('happy path: one lookup, for that student only', async () => {
    const { run, calls } = harness();
    expect(await run()).toEqual({ ok: true, phone: '555-0101' });
    expect(calls.phone).toEqual(['S1']);
  });

  it('a failed lookup answers phone null', async () => {
    const { run } = harness({ phoneFails: true });
    expect(await run()).toEqual({ ok: true, phone: null });
  });

  it.each([
    ['someone else\'s student', { entryId: 'E2' }],
    ['a Done student', { entryId: 'E3' }],
    ['an unassigned student', { entryId: 'E4' }],
    ['an unknown entry', { entryId: 'E999' }],
    ['a student in an excluded queue', { entryId: 'E5', snapshot: { queues: QUEUES, entries: ENTRIES } }],
    ['staff asking about a student who is not theirs', { entryId: 'E2', leader: row({ isAdmin: true }) }],
    ['a coordinator asking about a student in their queue who is not theirs', { entryId: 'E2', leader: row({ coordinatorOf: ['Outreach'] }) }],
  ])('refuses %s after reading the queues, with no lookup', async (_label, over) => {
    const { run, calls } = harness(over as never);
    expect(await run()).toEqual({ ok: false, error: 'not_found' });
    expect(calls.phone).toEqual([]);
  });

  it.each([
    ['a malformed id', { entryId: '../individuals/1' }],
    ['a missing id', { entryId: undefined }],
    ['a number id', { entryId: 1 }],
    ['a pre-launch row (real data released to staff only)', { config: { ...live, audience: 'staff' as const } }],
    ['sample data, even for staff', { config: { ...live, dataSource: 'fixture' as const }, leader: row({ isAdmin: true, isOwner: true }) }],
    ['a row not matched to Lead', { leader: row({ chmsIndividualId: null, isAdmin: true }) }],
  ])('refuses %s without reading anything', async (_label, over) => {
    const { run, calls } = harness(over as never);
    expect(await run()).toEqual({ ok: false, error: 'not_found' });
    expect(calls).toEqual({ snapshot: 0, phone: [] });
  });

  it('a data-source failure is reported by class name only', async () => {
    const r = await resolvePhone({ config: live, leader: row(), entryId: 'E1', loadSnapshot: async () => { throw new TypeError('secret detail'); }, loadPhone: async () => 'x' });
    expect(r).toEqual({ ok: false, error: 'chms_unavailable', errorName: 'TypeError', reconnectNeeded: false });
  });
});

/* ---------------------------------------------------------------- through the Pages Function */

const mode = vi.hoisted(() => ({ live: true, audience: 'everyone' as 'everyone' | 'staff', lookups: [] as string[], fail: false }));
vi.mock('../src/core/config', async (orig) => {
  const real = await orig<typeof import('../src/core/config')>();
  return {
    ...real,
    loadConfig: () => ({ ...real.loadConfig(), excludedQueues: [], dataSource: mode.live ? ('pushpay' as const) : ('fixture' as const), audience: mode.audience }),
  };
});
vi.mock('../src/chms/index', async (orig) => {
  const real = await orig<typeof import('../src/chms/index')>();
  return {
    ...real,
    createDataSource: (): DataSource => ({
      listQueues: async () => [queue({ id: 'q1', name: 'Outreach' })],
      listEntries: async () => {
        if (mode.fail) throw new RangeError('upstream said something private');
        return ENTRIES.filter((e) => e.queueId === 'q1');
      },
      phonesFor: async (ids) => {
        mode.lookups.push(...ids);
        return new Map(ids.map((id) => [id, '555-0199']));
      },
    }),
  };
});

const HOST = 'https://holynudge.example.com';
const MIGRATIONS = ['migrations/0001_init.sql', 'migrations/0002_oauth.sql', 'migrations/0003_link_tokens.sql', 'migrations/0004_lead_match.sql', 'migrations/0005_queue_coordinators.sql', 'migrations/0007_nudge_breaks.sql'];
const tok = {
  lee: 'lee-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  staff: 'staff-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  coord: 'coord-token-cccccccccccccccccccccccccccccc',
};
let t: TestD1;
let errors: string[];

async function post(token: string | null, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const request = new Request(`${HOST}/api/phone`, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return phone({ request, env: { DB: t.db } } as never);
}

beforeEach(async () => {
  Object.assign(mode, { live: true, audience: 'everyone', lookups: [], fail: false });
  t = await createTestD1(...MIGRATIONS);
  const ins = t.sqlite.prepare('INSERT INTO leaders (id, chms_individual_id, name, token_hash, token, is_admin, is_owner) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ins.run(1, 'L101', 'Lee Leader', await hashToken(tok.lee), null, 0, 0);
  ins.run(2, 'L900', 'Staff Person', await hashToken(tok.staff), null, 1, 0);
  ins.run(3, 'L901', 'Coord Person', await hashToken(tok.coord), null, 0, 0);
  t.sqlite.prepare("INSERT INTO queue_coordinators (leader_id, queue_key) VALUES (3, 'Outreach')").run();
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((m: string) => { errors.push(String(m)); });
  vi.spyOn(console, 'warn').mockImplementation((m: string) => { errors.push(String(m)); });
  vi.spyOn(console, 'log').mockImplementation((m: string) => { errors.push(String(m)); });
});
afterEach(() => vi.restoreAllMocks());

describe('POST /api/phone', () => {
  it('answers { phone } and nothing else for the viewer\'s own student', async () => {
    const res = await post(tok.lee, { entryId: 'E1' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ phone: '555-0199' });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mode.lookups).toEqual(['S1']);
    expect(errors).toEqual([]);
  });

  it('every refusal is the same 404 and makes no /individuals call', async () => {
    const cases: [string, unknown][] = [
      [tok.lee, { entryId: 'E2' }], // someone else's student
      [tok.lee, { entryId: 'E3' }], // Done
      [tok.lee, { entryId: 'E999' }], // unknown
      [tok.lee, { entryId: 42 }],
      [tok.lee, {}],
      [tok.staff, { entryId: 'E1' }], // staff, not their student
      [tok.coord, { entryId: 'E1' }], // coordinator of the queue, not their student
    ];
    for (const [token, body] of cases) {
      const res = await post(token, body);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
    }
    const bad = await post(tok.lee);
    expect(bad.status).toBe(404);
    expect(mode.lookups).toEqual([]);
  });

  it('a pre-launch row and sample data are refused the same way, with no lookup', async () => {
    mode.audience = 'staff';
    expect((await post(tok.lee, { entryId: 'E1' })).status).toBe(404);
    mode.audience = 'everyone';
    mode.live = false;
    expect((await post(tok.lee, { entryId: 'E1' })).status).toBe(404);
    expect((await post(tok.staff, { entryId: 'E1' })).status).toBe(404);
    expect(mode.lookups).toEqual([]);
  });

  it('needs a valid link', async () => {
    expect((await post(null, { entryId: 'E1' })).status).toBe(401);
    expect((await post('nope-nope-nope-nope-nope-nope-nope', { entryId: 'E1' })).status).toBe(401);
    expect(mode.lookups).toEqual([]);
  });

  it('a data-source failure is a 503 logged by class name only', async () => {
    mode.fail = true;
    const res = await post(tok.lee, { entryId: 'E1' });
    expect(res.status).toBe(503);
    expect(errors).toEqual(['api/phone: data source failed (RangeError)']);
    expect(mode.lookups).toEqual([]);
  });

  it(`rate limited: ${RATE_LIMITS.phone.max} per ${RATE_LIMITS.phone.windowMs / 60000} minutes, counted before any read`, async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-01T14:00:10Z'), toFake: ['Date'] });
    try {
      for (let i = 0; i < RATE_LIMITS.phone.max; i++) expect((await post(tok.lee, { entryId: 'E1' })).status).toBe(200);
      const res = await post(tok.lee, { entryId: 'E1' });
      expect(res.status).toBe(429);
      expect(res.headers.get('Retry-After')).toBeTruthy();
      expect(mode.lookups).toHaveLength(RATE_LIMITS.phone.max);
      expect(t.sqlite.prepare('SELECT bucket, count FROM rate_limits WHERE leader_id = 1').all()).toEqual([{ bucket: 'phone', count: RATE_LIMITS.phone.max + 1 }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
