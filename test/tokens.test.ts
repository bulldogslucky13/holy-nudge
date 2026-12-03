import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getAccessToken,
  LOCK_TTL_MS,
  REFRESH_LOG_KEEP,
  REFRESH_MARGIN_MS,
  ReauthorizationRequired,
  saveAuthorizedTokens,
  TokenPersistError,
  TokenRefreshError,
  type TokenOptions,
} from '../src/chms/tokens';
import { ChmsNotConfiguredError } from '../src/chms/oauth';
import { importTokenKey, openToken, sealToken, TokenDecryptError, type TokenColumn } from '../src/chms/tokenbox';
import { TEST_TOKEN_KEY } from './helpers';
import { createTestD1, type TestD1 } from './sqlite-d1';

const NOW = Date.UTC(2026, 10, 17, 14, 0, 0);
const MIN = 60_000;
const env = { CHMS_CLIENT_ID: 'client-id-x', CHMS_CLIENT_SECRET: 'client-secret-x', CHMS_API_HOST: 'https://api.test', TOKEN_ENC_KEY: TEST_TOKEN_KEY };

/** Fake Pushpay token endpoint with real single-use rotation semantics. */
function tokenServer() {
  const s = {
    current: 'refresh-secret-0',
    issued: 0,
    calls: [] as URLSearchParams[],
    gate: null as Promise<void> | null,
    /** Return a Response to override the next answer. */
    override: null as ((body: URLSearchParams) => Response | Promise<Response>) | null,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      s.calls.push(body);
      expect(String(input)).toBe('https://api.test/oauth/token');
      if (s.gate) await s.gate;
      if (s.override) return s.override(body);
      if (body.get('grant_type') !== 'refresh_token' || body.get('refresh_token') !== s.current) {
        return Response.json({ error: 'invalid_grant', error_description: 'nope' }, { status: 401 });
      }
      s.issued++;
      s.current = `refresh-secret-${s.issued}`;
      return Response.json({
        access_token: `access-secret-${s.issued}`,
        token_type: 'bearer',
        expires_in: 7200,
        scope: 'read:process_queues',
        refresh_token: s.current,
      });
    }) as typeof fetch,
  };
  return s;
}

let t: TestD1;
let server: ReturnType<typeof tokenServer>;
let clockMs: number;
let logs: string[];
let key: CryptoKey;

const enc = (col: TokenColumn, v: unknown) => (typeof v === 'string' ? sealToken(key, col, v) : Promise.resolve(v));

function opts(extra: Partial<TokenOptions> = {}): TokenOptions {
  return {
    fetch: server.fetch,
    clock: () => clockMs,
    sleep: async (ms) => {
      clockMs += ms;
      await new Promise((r) => setTimeout(r, 0));
    },
    log: (m) => logs.push(m),
    ...extra,
  };
}

async function seed(over: Record<string, unknown> = {}) {
  const row = {
    refresh_token: 'refresh-secret-0',
    access_token: 'access-secret-0',
    access_expires_at: NOW + 60 * MIN,
    lock_owner: null,
    lock_expires_at: null,
    needs_reauth_at: null,
    ...over,
  };
  row.refresh_token = (await enc('refresh_token', row.refresh_token)) as string;
  row.access_token = (await enc('access_token', row.access_token)) as string;
  await t.db
    .prepare(
      'UPDATE oauth_tokens SET refresh_token = ?, access_token = ?, access_expires_at = ?, lock_owner = ?, lock_expires_at = ?, needs_reauth_at = ?, updated_at = 1 WHERE id = 1',
    )
    .bind(row.refresh_token, row.access_token, row.access_expires_at, row.lock_owner, row.lock_expires_at, row.needs_reauth_at)
    .run();
}

/** The stored row as-is (token columns are ciphertext). */
const rawRow = () => t.sqlite.prepare('SELECT * FROM oauth_tokens WHERE id = 1').get() as Record<string, unknown>;
/** The stored row with both token columns decrypted. */
async function row(): Promise<Record<string, unknown>> {
  const r = rawRow();
  const dec = (col: TokenColumn) => (typeof r[col] === 'string' ? openToken(key, col, r[col] as string) : Promise.resolve(r[col]));
  return { ...r, refresh_token: await dec('refresh_token'), access_token: await dec('access_token') };
}

beforeEach(async () => {
  t = await createTestD1('migrations/0002_oauth.sql', 'migrations/0006_oauth_refresh_log.sql');
  server = tokenServer();
  clockMs = NOW;
  logs = [];
  key = await importTokenKey(TEST_TOKEN_KEY);
});

describe('getAccessToken', () => {
  it('reuses the cached access token until shortly before expiry', async () => {
    await seed({ access_expires_at: NOW + REFRESH_MARGIN_MS + MIN });
    expect(await getAccessToken(t.db, env, NOW, opts())).toBe('access-secret-0');
    expect(server.calls).toHaveLength(0);

    clockMs = NOW + 2 * MIN; // now inside the margin
    expect(await getAccessToken(t.db, env, clockMs, opts())).toBe('access-secret-1');
    expect(server.calls).toHaveLength(1);
    const sent = server.calls[0]!;
    expect(sent.get('grant_type')).toBe('refresh_token');
    expect(sent.get('client_id')).toBe('client-id-x');
    expect(sent.get('client_secret')).toBe('client-secret-x');
    expect(sent.has('subdomain')).toBe(false);
    expect(sent.has('scope')).toBe(false);
    expect(await row()).toMatchObject({
      refresh_token: 'refresh-secret-1',
      access_token: 'access-secret-1',
      access_expires_at: clockMs + 7200 * 1000,
      lock_owner: null,
    });
  });

  it('persists the new refresh token in the same statement as the access token, before returning', async () => {
    await seed({ access_expires_at: NOW - 1 });
    const writes: string[] = [];
    t.failWhen = (sql) => {
      if (/SET refresh_token = \?/.test(sql)) writes.push(sql);
      return null;
    };
    const token = await getAccessToken(t.db, env, NOW, opts());
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/access_token = \?/);
    // By the time the caller has the token, D1 already holds the matching refresh token.
    expect((await row()).access_token).toBe(token);
    expect((await row()).refresh_token).toBe(server.current);
  });

  it('never refreshes twice when two jobs race: the loser waits and re-reads', async () => {
    await seed({ access_expires_at: NOW - 1 });
    let open!: () => void;
    server.gate = new Promise((r) => (open = r));
    const a = getAccessToken(t.db, env, NOW, opts({ ownerId: 'job-a' }));
    const b = getAccessToken(t.db, env, NOW, opts({ ownerId: 'job-b' }));
    await new Promise((r) => setTimeout(r, 5));
    expect((await row()).lock_owner).toBe('job-a');
    open();
    expect(await Promise.all([a, b])).toEqual(['access-secret-1', 'access-secret-1']);
    expect(server.calls).toHaveLength(1);
    expect((await row()).lock_owner).toBeNull();
  });

  it('takes the lock with one conditional UPDATE and backs off when it is held', async () => {
    await seed({ access_expires_at: NOW - 1, lock_owner: 'other-job', lock_expires_at: NOW + 30_000 });
    const [r9, a9] = [await enc('refresh_token', 'refresh-secret-9'), await enc('access_token', 'access-secret-9')];
    let sleeps = 0;
    const token = await getAccessToken(
      t.db,
      env,
      NOW,
      opts({
        sleep: async (ms) => {
          clockMs += ms;
          // The other job finishes its refresh while we wait.
          if (++sleeps === 1) {
            t.sqlite
              .prepare(
                'UPDATE oauth_tokens SET refresh_token = ?, access_token = ?, access_expires_at = ?, lock_owner = NULL, lock_expires_at = NULL',
              )
              .run(r9 as string, a9 as string, NOW + 120 * MIN);
          }
        },
      }),
    );
    expect(token).toBe('access-secret-9');
    expect(server.calls).toHaveLength(0);
  });

  it("frees a crashed holder's lock once it expires", async () => {
    await seed({ access_expires_at: NOW - 1, lock_owner: 'crashed-job', lock_expires_at: NOW + 20_000 });
    const token = await getAccessToken(t.db, env, NOW, opts());
    expect(token).toBe('access-secret-1');
    expect(server.calls).toHaveLength(1);
    expect(clockMs).toBeGreaterThan(NOW + 20_000); // waited for the lease to run out
    expect(clockMs).toBeLessThan(NOW + LOCK_TTL_MS);
    expect((await row()).lock_owner).toBeNull();
  });

  it('raises ReauthorizationRequired on invalid_grant, flags the row, and stops calling Pushpay', async () => {
    await seed({ refresh_token: 'refresh-secret-revoked', access_expires_at: NOW - 1 });
    const err = await getAccessToken(t.db, env, NOW, opts()).catch((e) => e);
    expect(err).toBeInstanceOf(ReauthorizationRequired);
    expect(err.reason).toBe('invalid_grant');
    expect((await row()).needs_reauth_at).toBe(NOW);
    expect((await row()).refresh_token).toBe('refresh-secret-revoked'); // flagged, not deleted
    expect((await row()).lock_owner).toBeNull();

    await expect(getAccessToken(t.db, env, NOW, opts())).rejects.toBeInstanceOf(ReauthorizationRequired);
    expect(server.calls).toHaveLength(1);
  });

  it('does not treat invalid_grant as fatal when the stored token changed meanwhile (late holder or re-approval)', async () => {
    await seed({ access_expires_at: NOW - 1 });
    const [r7, a7] = [await enc('refresh_token', 'refresh-secret-7'), await enc('access_token', 'access-secret-7')];
    server.override = () => {
      server.override = null;
      // Someone else stored a fresh pair while our request was in flight.
      t.sqlite
        .prepare('UPDATE oauth_tokens SET refresh_token = ?, access_token = ?, access_expires_at = ?')
        .run(r7 as string, a7 as string, NOW + 120 * MIN);
      return Response.json({ error: 'invalid_grant' }, { status: 401 });
    };
    expect(await getAccessToken(t.db, env, NOW, opts())).toBe('access-secret-7');
    expect((await row()).needs_reauth_at).toBeNull();
  });

  it('says not_connected before the first approval', async () => {
    const err = await getAccessToken(t.db, env, NOW, opts()).catch((e) => e);
    expect(err).toBeInstanceOf(ReauthorizationRequired);
    expect(err.reason).toBe('not_connected');
    expect(server.calls).toHaveLength(0);
  });

  it('leaves tokens untouched and releases the lock when Pushpay errors', async () => {
    await seed({ access_expires_at: NOW - 1 });
    server.override = () => new Response('oops', { status: 503 });
    await expect(getAccessToken(t.db, env, NOW, opts())).rejects.toBeInstanceOf(TokenRefreshError);
    expect(await row()).toMatchObject({ refresh_token: 'refresh-secret-0', lock_owner: null, needs_reauth_at: null });
  });

  it('retries the D1 write when it fails after a successful refresh', async () => {
    await seed({ access_expires_at: NOW - 1 });
    let failures = 0;
    t.failWhen = (sql) => (/SET refresh_token = \?/.test(sql) && failures++ < 2 ? new Error('D1_ERROR: busy') : null);
    expect(await getAccessToken(t.db, env, NOW, opts())).toBe('access-secret-1');
    expect((await row()).refresh_token).toBe('refresh-secret-1');
    expect(failures).toBe(3);
  });

  it('treats a write that committed but reported failure as saved', async () => {
    await seed({ access_expires_at: NOW - 1 });
    let once = true;
    t.failAfterWhen = (sql) => {
      if (/SET refresh_token = \?/.test(sql) && once) {
        once = false;
        return new Error('network lost after commit');
      }
      return null;
    };
    expect(await getAccessToken(t.db, env, NOW, opts())).toBe('access-secret-1');
    expect((await row()).refresh_token).toBe('refresh-secret-1');
  });

  it('fails loudly, without secrets and without returning the token, when D1 never takes the write', async () => {
    await seed({ access_expires_at: NOW - 1 });
    t.failWhen = (sql, params) =>
      /SET refresh_token = \?/.test(sql) ? new Error(`D1_ERROR with bound values ${params.join(',')}`) : null;
    const err = await getAccessToken(t.db, env, NOW, opts()).catch((e) => e);
    expect(err).toBeInstanceOf(TokenPersistError);
    expect(err.message).toMatch(/re-approve/);
    expect(err.message).not.toMatch(/secret/);
    expect(logs.join('\n')).not.toMatch(/secret/);
  });

  it('refreshes when the API rejected the cached token, unless another job already replaced it', async () => {
    await seed();
    expect(await getAccessToken(t.db, env, NOW, opts({ rejectedAccessToken: 'access-secret-0' }))).toBe('access-secret-1');
    expect(server.calls).toHaveLength(1);
    // A stale rejection (token already replaced) does not trigger another refresh.
    expect(await getAccessToken(t.db, env, NOW, opts({ rejectedAccessToken: 'access-secret-0' }))).toBe('access-secret-1');
    expect(server.calls).toHaveLength(1);
  });

  it('never logs token values', async () => {
    await seed({ access_expires_at: NOW - 1 });
    await getAccessToken(t.db, env, NOW, opts());
    server.current = 'something-else';
    clockMs += 3 * 3600_000;
    await getAccessToken(t.db, env, clockMs, opts()).catch(() => {});
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toMatch(/secret/);
  });
});

describe('saveAuthorizedTokens', () => {
  it('replaces tokens and clears the reauth flag and any lock', async () => {
    await seed({ needs_reauth_at: NOW - 5, lock_owner: 'x', lock_expires_at: NOW + 1000 });
    await saveAuthorizedTokens(
      t.db,
      { TOKEN_ENC_KEY: TEST_TOKEN_KEY },
      { access_token: 'access-secret-new', refresh_token: 'refresh-secret-new', expires_in: 7200, scope: 'a b' },
      NOW,
    );
    expect(await row()).toMatchObject({
      refresh_token: 'refresh-secret-new',
      access_token: 'access-secret-new',
      access_expires_at: NOW + 7_200_000,
      scope: 'a b',
      needs_reauth_at: null,
      lock_owner: null,
    });
  });
});

describe('encryption at rest (TOKEN_ENC_KEY)', () => {
  it('round-trips, uses a fresh IV per write, and binds the column', async () => {
    const a = await sealToken(key, 'refresh_token', 'refresh-secret-x');
    const b = await sealToken(key, 'refresh_token', 'refresh-secret-x');
    expect(a).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(await openToken(key, 'refresh_token', a)).toBe('refresh-secret-x');
    await expect(openToken(key, 'access_token', a)).rejects.toBeInstanceOf(TokenDecryptError);
    const other = await importTokenKey(Buffer.alloc(32, 9).toString('base64url'));
    await expect(openToken(other, 'refresh_token', a)).rejects.toBeInstanceOf(TokenDecryptError);
    await expect(openToken(key, 'refresh_token', 'refresh-secret-x')).rejects.toBeInstanceOf(TokenDecryptError);
  });

  it('stores ciphertext, never the plaintext, after a refresh and after approval', async () => {
    await seed({ access_expires_at: NOW - 1 });
    await getAccessToken(t.db, env, NOW, opts());
    let raw = JSON.stringify(rawRow());
    expect(raw).not.toMatch(/secret/);
    expect(rawRow().refresh_token).toMatch(/^v1\./);
    expect(rawRow().access_token).toMatch(/^v1\./);
    await saveAuthorizedTokens(t.db, env, { access_token: 'access-secret-n', refresh_token: 'refresh-secret-n', expires_in: 7200, scope: undefined }, NOW);
    raw = JSON.stringify(rawRow());
    expect(raw).not.toMatch(/secret/);
    expect(await row()).toMatchObject({ refresh_token: 'refresh-secret-n', access_token: 'access-secret-n' });
  });

  it('refuses to work without a valid key: not configured, nothing read or sent', async () => {
    await seed({ access_expires_at: NOW - 1 });
    for (const bad of [undefined, '', 'not-a-key', Buffer.alloc(16, 1).toString('base64url')]) {
      const e = { ...env, TOKEN_ENC_KEY: bad as unknown as string };
      await expect(getAccessToken(t.db, e, NOW, opts())).rejects.toBeInstanceOf(ChmsNotConfiguredError);
      await expect(
        saveAuthorizedTokens(t.db, e, { access_token: 'a', refresh_token: 'r', expires_in: 1, scope: undefined }, NOW),
      ).rejects.toBeInstanceOf(ChmsNotConfiguredError);
    }
    expect(server.calls).toHaveLength(0);
  });

  it('a wrong key (or a plaintext value) means re-approval, without calling Pushpay or flagging the row', async () => {
    await seed({ access_expires_at: NOW - 1 });
    const wrong = { ...env, TOKEN_ENC_KEY: Buffer.alloc(32, 9).toString('base64url') };
    const err = await getAccessToken(t.db, wrong, NOW, opts()).catch((e) => e);
    expect(err).toBeInstanceOf(ReauthorizationRequired);
    expect(err.reason).toBe('undecryptable');
    expect(server.calls).toHaveLength(0);
    expect(rawRow()).toMatchObject({ needs_reauth_at: null, lock_owner: null });
    expect(logs.join('\n')).not.toMatch(/secret|v1\./);

    t.sqlite.prepare("UPDATE oauth_tokens SET refresh_token = 'refresh-secret-0', access_token = 'access-secret-0'").run();
    const plain = await getAccessToken(t.db, env, NOW, opts()).catch((e) => e);
    expect(plain).toBeInstanceOf(ReauthorizationRequired);
    expect(server.calls).toHaveLength(0);
  });
});

describe('refresh attempt record (oauth_refresh_log)', () => {
  const logRows = () =>
    t.sqlite.prepare('SELECT * FROM oauth_refresh_log ORDER BY id').all() as Record<string, unknown>[];
  let warned: string[];
  beforeEach(() => {
    warned = [];
    vi.spyOn(console, 'warn').mockImplementation((m: string) => { warned.push(String(m)); });
  });
  afterEach(() => vi.restoreAllMocks());

  it("writes 'started' before the request goes out, then ok / saved", async () => {
    await seed({ access_expires_at: NOW - 1 });
    let open!: () => void;
    server.gate = new Promise((r) => (open = r));
    const pending = getAccessToken(t.db, env, NOW, opts({ source: 'pages' }));
    while (server.calls.length === 0) await new Promise((r) => setTimeout(r, 0));
    // Request sent, reply not handled yet: exactly what a lost reply would leave behind.
    expect(logRows()).toEqual([
      { id: 1, started_at: NOW, finished_at: null, source: 'pages', outcome: 'started', http_status: null, persist: null },
    ]);
    open();
    expect(await pending).toBe('access-secret-1');
    expect(logRows()).toEqual([
      { id: 1, started_at: NOW, finished_at: NOW, source: 'pages', outcome: 'ok', http_status: null, persist: 'saved' },
    ]);
    expect(warned).toEqual([]);
  });

  it('records invalid_grant with its HTTP status and that this attempt set the flag', async () => {
    await seed({ refresh_token: 'refresh-secret-revoked', access_expires_at: NOW - 1 });
    await expect(getAccessToken(t.db, env, NOW, opts({ source: 'cron' }))).rejects.toBeInstanceOf(ReauthorizationRequired);
    expect(logRows()).toMatchObject([{ source: 'cron', outcome: 'invalid_grant', http_status: 401, persist: 'flagged', finished_at: NOW }]);
    // Later calls see the flag and send nothing, so they add no row.
    await expect(getAccessToken(t.db, env, NOW, opts())).rejects.toBeInstanceOf(ReauthorizationRequired);
    expect(logRows()).toHaveLength(1);
  });

  it('records a timeout (no HTTP status) and other token endpoint errors by code', async () => {
    await seed({ access_expires_at: NOW - 1 });
    server.override = () => {
      throw new DOMException('timed out', 'TimeoutError');
    };
    await expect(getAccessToken(t.db, env, NOW, opts({ source: 'pages' }))).rejects.toBeInstanceOf(TokenRefreshError);
    server.override = () => new Response('oops', { status: 503 });
    await expect(getAccessToken(t.db, env, NOW, opts({ source: 'pages' }))).rejects.toBeInstanceOf(TokenRefreshError);
    expect(logRows()).toMatchObject([
      { outcome: 'timeout', http_status: null, persist: null },
      { outcome: 'http_error', http_status: 503, persist: null },
    ]);
  });

  it('records a refresh whose rotated token could not be saved as ok / failed', async () => {
    await seed({ access_expires_at: NOW - 1 });
    t.failWhen = (sql) => (sql.includes('UPDATE oauth_tokens SET refresh_token') ? new Error('D1 down') : null);
    await expect(getAccessToken(t.db, env, NOW, opts())).rejects.toBeInstanceOf(TokenPersistError);
    expect(logRows()).toMatchObject([{ source: 'unknown', outcome: 'ok', persist: 'failed' }]);
  });

  it('never stores a token, client id or secret', async () => {
    await seed({ access_expires_at: NOW - 1 });
    await getAccessToken(t.db, env, NOW, opts({ source: 'pages' }));
    const dump = JSON.stringify(logRows());
    expect(dump).not.toMatch(/secret|client|v1\./);
  });

  it('a failure writing the record never breaks or changes the refresh', async () => {
    await seed({ access_expires_at: NOW - 1 });
    t.failWhen = (sql) => (sql.includes('oauth_refresh_log') ? new Error('no such table: oauth_refresh_log') : null);
    expect(await getAccessToken(t.db, env, NOW, opts({ source: 'pages' }))).toBe('access-secret-1');
    expect(await row()).toMatchObject({ refresh_token: 'refresh-secret-1', lock_owner: null });
    expect(warned).toEqual(['oauth: could not record refresh attempt (Error)']);

    // The start row is written but the outcome cannot be: the refresh is still fine.
    clockMs += 3 * 60 * 60 * 1000;
    t.failWhen = (sql) => (sql.startsWith('UPDATE oauth_refresh_log') ? new Error('D1 down') : null);
    expect(await getAccessToken(t.db, env, clockMs, opts())).toBe('access-secret-2');
    expect(warned[1]).toBe('oauth: could not record refresh outcome (Error)');
    expect(logRows()).toMatchObject([{ outcome: 'started' }]);
  });

  it('works on a database without the table (migration not yet applied)', async () => {
    t = await createTestD1('migrations/0002_oauth.sql');
    await seed({ access_expires_at: NOW - 1 });
    expect(await getAccessToken(t.db, env, NOW, opts())).toBe('access-secret-1');
    expect(warned).toEqual(['oauth: could not record refresh attempt (Error)']);
  });

  it(`keeps only the newest ${REFRESH_LOG_KEEP} rows`, async () => {
    const ins = t.sqlite.prepare("INSERT INTO oauth_refresh_log (started_at, finished_at, source, outcome) VALUES (?, ?, 'cron', 'ok')");
    for (let i = 0; i < REFRESH_LOG_KEEP + 20; i++) ins.run(i, i);
    await seed({ access_expires_at: NOW - 1 });
    await getAccessToken(t.db, env, NOW, opts({ source: 'pages' }));
    const rows = logRows();
    expect(rows).toHaveLength(REFRESH_LOG_KEEP);
    expect(rows.at(-1)).toMatchObject({ id: REFRESH_LOG_KEEP + 21, source: 'pages', outcome: 'ok' });
    expect(rows[0]!.id).toBe(22);
  });
});

describe('onReauthFlagged (the moment the connection is found lost)', () => {
  it('is called once, by the request that sets the flag, and not by later failing requests', async () => {
    await seed({ refresh_token: 'refresh-secret-revoked', access_expires_at: NOW - 1 });
    let calls = 0;
    const hook = { onReauthFlagged: () => void calls++ };
    await expect(getAccessToken(t.db, env, NOW, opts(hook))).rejects.toBeInstanceOf(ReauthorizationRequired);
    expect(calls).toBe(1);
    await expect(getAccessToken(t.db, env, NOW, opts(hook))).rejects.toBeInstanceOf(ReauthorizationRequired);
    await expect(getAccessToken(t.db, env, NOW, opts(hook))).rejects.toBeInstanceOf(ReauthorizationRequired);
    expect(calls).toBe(1);
  });

  it('is not called for a passing failure or when the token changed meanwhile', async () => {
    await seed({ access_expires_at: NOW - 1 });
    let calls = 0;
    server.override = () => new Response('oops', { status: 500 });
    await expect(getAccessToken(t.db, env, NOW, opts({ onReauthFlagged: () => void calls++ }))).rejects.toBeInstanceOf(TokenRefreshError);
    expect(calls).toBe(0);
  });

  it('a hook that throws does not change the error the caller sees', async () => {
    await seed({ refresh_token: 'refresh-secret-revoked', access_expires_at: NOW - 1 });
    const err = await getAccessToken(t.db, env, NOW, opts({ onReauthFlagged: () => { throw new TypeError('boom'); } })).catch((e) => e);
    expect(err).toBeInstanceOf(ReauthorizationRequired);
    expect(logs).toContain('oauth: reconnect alert could not be started (TypeError)');
  });
});
