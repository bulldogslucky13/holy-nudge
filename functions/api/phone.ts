// POST /api/phone { entryId }: one of the viewer's own students' phone number, for a coming-up row opened in
// the app. Returns { phone } (a string or null) and nothing else. See src/api/phone.ts for the checks.
import { apiError, authenticate, json, rateLimit, readJson } from '../../src/api/http';
import { resolvePhone } from '../../src/api/phone';
import { pagesRefreshHooks, RECONNECT_NEEDED } from '../../src/api/reconnect';
import { createDataSource } from '../../src/chms/index';
import { loadConfig } from '../../src/core/config';
import type { DataSource } from '../../src/core/types';
import { createD1Store } from '../../src/db';
import type { Env } from '../../src/env';
import { loadSnapshot } from '../../src/job/load';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  // Called on the context, never detached. Tests call without one: the alert then simply runs unawaited.
  const waitUntil = context.waitUntil ? (p: Promise<unknown>) => context.waitUntil(p) : undefined;
  const store = createD1Store(env.DB);
  const leader = await authenticate(request, store);
  if (!leader) return apiError('invalid_token', 401);

  const now = new Date();
  // Before any ChMS read: every request here reads Lead, so one leaked link must not drive unlimited reads.
  const limited = await rateLimit(store, leader.id, 'phone', now);
  if (limited) return limited;

  const raw = await readJson(request);
  const body = typeof raw === 'object' && raw !== null ? (raw as { entryId?: unknown }) : {};
  const config = loadConfig();
  let ds: DataSource | undefined;
  const r = await resolvePhone({
    config,
    leader,
    entryId: body.entryId,
    // Built inside the closures so a refused request never even builds a data source.
    loadSnapshot: () => loadSnapshot((ds ??= createDataSource(config, env, now, pagesRefreshHooks(env, store, waitUntil, now))), config),
    loadPhone: async (id) => (await ds?.phonesFor?.([id]))?.get(id) ?? null,
  });
  if (r.ok) return json({ phone: r.phone });
  if (r.error === 'chms_unavailable') {
    console.error(`api/phone: data source failed (${r.errorName})`);
    return apiError(r.reconnectNeeded ? RECONNECT_NEEDED : 'chms_unavailable', 503);
  }
  return apiError('not_found', 404);
};
