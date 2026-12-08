// A lost Pushpay connection (docs/DECISIONS.md, 29), end to end through the Pages Functions with the real
// Pushpay data source and token code over a node:sqlite D1: the app is told `reconnect_needed` (503), and the
// owner, and only the owner, gets one push at the moment the connection is found lost.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestGet as me } from '../functions/api/me';
import { onRequestPost as phone } from '../functions/api/phone';
import { importTokenKey, sealToken } from '../src/chms/tokenbox';
import { hashToken } from '../src/db';
import { TEST_TOKEN_KEY } from './helpers';
import { createTestD1, type TestD1 } from './sqlite-d1';

vi.mock('../src/core/config', async (orig) => {
  const real = await orig<typeof import('../src/core/config')>();
  return { ...real, loadConfig: () => ({ ...real.loadConfig(), dataSource: 'pushpay' as const, audience: 'everyone' as const }) };
});
const pushes = vi.hoisted(() => ({ sent: [] as { endpoint: string; title: string; body: string; kind: string }[] }));
vi.mock('../src/push/sender', async (orig) => {
  const real = await orig<typeof import('../src/push/sender')>();
  return {
    ...real,
    senderFromEnv: () => ({
      send: async (sub: { endpoint: string }, p: { title: string; body: string; kind: string }) => {
        pushes.sent.push({ endpoint: sub.endpoint, title: p.title, body: p.body, kind: p.kind });
        return { ok: true, gone: false, status: 201 };
      },
    }),
  };
});

const HOST = 'https://holynudge.example.com';
const MIGRATIONS = [
  'migrations/0001_init.sql', 'migrations/0002_oauth.sql', 'migrations/0003_link_tokens.sql',
  'migrations/0004_lead_match.sql', 'migrations/0005_queue_coordinators.sql', 'migrations/0006_oauth_refresh_log.sql', 'migrations/0007_nudge_breaks.sql',
];
const ENV = { CHMS_CLIENT_ID: 'client-id-x', CHMS_CLIENT_SECRET: 'client-secret-x', CHMS_API_HOST: 'https://api.test', TOKEN_ENC_KEY: TEST_TOKEN_KEY };
const tok = {
  owner: 'owner-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  staff: 'staff-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  lee: 'lee-token-cccccccccccccccccccccccccccccccc',
};

let t: TestD1;
let errors: string[];
let background: Promise<unknown>[];
/** What the fake token endpoint answers. */
let tokenAnswer: () => Response;

async function call(path: '/api/me' | '/api/phone', token: string): Promise<Response> {
  const isMe = path === '/api/me';
  const request = new Request(`${HOST}${path}`, {
    method: isMe ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(isMe ? {} : { 'Content-Type': 'application/json' }) },
    body: isMe ? undefined : JSON.stringify({ entryId: 'E1' }),
  });
  const ctx = { request, env: { DB: t.db, ...ENV }, waitUntil: (p: Promise<unknown>) => void background.push(p) };
  const res = await (isMe ? me : phone)(ctx as never);
  await Promise.all(background);
  return res;
}

async function seedTokens(over: { refresh?: string | null; needsReauthAt?: number | null } = {}) {
  const key = await importTokenKey(TEST_TOKEN_KEY);
  const refresh = over.refresh === undefined ? 'refresh-secret-0' : over.refresh;
  t.sqlite
    .prepare('UPDATE oauth_tokens SET refresh_token = ?, access_token = ?, access_expires_at = 0, needs_reauth_at = ? WHERE id = 1')
    .run(refresh === null ? null : await sealToken(key, 'refresh_token', refresh), await sealToken(key, 'access_token', 'access-secret-0'), over.needsReauthAt ?? null);
}

beforeEach(async () => {
  t = await createTestD1(...MIGRATIONS);
  const ins = t.sqlite.prepare('INSERT INTO leaders (id, chms_individual_id, name, token_hash, token, is_admin, is_owner) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ins.run(1, 'L100', 'Owner Person', await hashToken(tok.owner), null, 1, 1);
  ins.run(2, 'L200', 'Staff Person', await hashToken(tok.staff), null, 1, 0);
  ins.run(3, 'L101', 'Lee Leader', await hashToken(tok.lee), null, 0, 0);
  const sub = t.sqlite.prepare('INSERT INTO push_subscriptions (leader_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)');
  sub.run(1, 'https://push.example/owner-phone', 'k', 'a');
  sub.run(1, 'https://push.example/owner-laptop', 'k', 'a');
  sub.run(2, 'https://push.example/staff', 'k', 'a');
  sub.run(3, 'https://push.example/lee', 'k', 'a');
  await seedTokens();
  pushes.sent = [];
  errors = [];
  background = [];
  tokenAnswer = () => Response.json({ error: 'invalid_grant' }, { status: 401 });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input) === 'https://api.test/oauth/token') return tokenAnswer();
    return new Response('unexpected', { status: 500 });
  });
  vi.spyOn(console, 'error').mockImplementation((m: string) => void errors.push(String(m)));
  vi.spyOn(console, 'warn').mockImplementation((m: string) => void errors.push(String(m)));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('reconnect_needed', () => {
  it.each(['/api/me', '/api/phone'] as const)('%s answers 503 reconnect_needed when Pushpay rejects the refresh', async (path) => {
    const res = await call(path, tok.lee);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'reconnect_needed' });
  });

  it.each(['/api/me', '/api/phone'] as const)('%s answers reconnect_needed for every later request too (flag already set)', async (path) => {
    await seedTokens({ needsReauthAt: 1 });
    const res = await call(path, tok.lee);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'reconnect_needed' });
  });

  it('never connected is reconnect_needed too', async () => {
    await seedTokens({ refresh: null });
    const res = await call('/api/me', tok.lee);
    expect(await res.json()).toEqual({ error: 'reconnect_needed' });
  });

  // One endpoint only: the save is retried with real back-off sleeps (about 2 s).
  it('a rotated token that could not be saved (TokenPersistError) is reconnect_needed', async () => {
    tokenAnswer = () => Response.json({ access_token: 'access-secret-1', refresh_token: 'refresh-secret-1', expires_in: 7200 });
    t.failWhen = (sql) => (sql.includes('UPDATE oauth_tokens SET refresh_token') ? new Error('D1 down') : null);
    const res = await call('/api/me', tok.lee);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'reconnect_needed' });
    expect(pushes.sent).toEqual([]); // no flag was set: the push comes with the next refresh's invalid_grant
  });

  it.each(['/api/me', '/api/phone'] as const)('%s: a passing token endpoint failure stays chms_unavailable', async (path) => {
    tokenAnswer = () => new Response('busy', { status: 503 });
    const res = await call(path, tok.lee);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'chms_unavailable' });
    expect(pushes.sent).toEqual([]);
  });
});

describe('owner alert on the transition', () => {
  it('pushes the owner\'s devices once, and nobody else, when a request finds the connection lost', async () => {
    expect((await call('/api/me', tok.lee)).status).toBe(503);
    const alert = { title: 'Pushpay connection lost', body: 'A Master Admin needs to approve it again', kind: 'alert' };
    expect(pushes.sent).toEqual([
      { endpoint: 'https://push.example/owner-phone', ...alert },
      { endpoint: 'https://push.example/owner-laptop', ...alert },
    ]);
    // Later failing requests, from anyone and on either endpoint, send nothing more.
    expect((await call('/api/me', tok.staff)).status).toBe(503);
    expect((await call('/api/phone', tok.lee)).status).toBe(503);
    expect((await call('/api/me', tok.owner)).status).toBe(503);
    expect(pushes.sent).toHaveLength(2);
    // Recorded as one invalid_grant attempt from a page view.
    expect(t.sqlite.prepare('SELECT source, outcome, http_status, persist FROM oauth_refresh_log').all()).toEqual([
      { source: 'pages', outcome: 'invalid_grant', http_status: 401, persist: 'flagged' },
    ]);
  });

  it('the push carries no name or personal data', async () => {
    await call('/api/me', tok.lee);
    expect(JSON.stringify(pushes.sent)).not.toMatch(/Owner|Staff|Lee|L1\d\d|L200/);
  });

  it('a failing push never changes the response', async () => {
    const sender = await import('../src/push/sender');
    vi.spyOn(sender, 'senderFromEnv').mockImplementation(() => {
      throw new Error('VAPID keys not set');
    });
    const res = await call('/api/me', tok.lee);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'reconnect_needed' });
    expect(errors).toContain('reconnect: owner alert failed (Error)');
  });
});
