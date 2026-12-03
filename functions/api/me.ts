import { authenticate, apiError, json, rateLimit } from '../../src/api/http';
import { resolveMe } from '../../src/api/me';
import { pagesRefreshHooks, RECONNECT_NEEDED } from '../../src/api/reconnect';
import { createDataSource } from '../../src/chms/index';
import { loadConfig } from '../../src/core/config';
import { HOUR_MS } from '../../src/core/time';
import type { DataSource } from '../../src/core/types';
import { createD1Store } from '../../src/db';
import type { Env } from '../../src/env';
import { loadSnapshot } from '../../src/job/load';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  // Called on the context, never detached. Tests call without one: the alert then simply runs unawaited.
  const waitUntil = context.waitUntil ? (p: Promise<unknown>) => context.waitUntil(p) : undefined;
  const store = createD1Store(env.DB);
  const leader = await authenticate(request, store);
  if (!leader) return apiError('invalid_token', 401);

  const now = new Date();
  // Before any ChMS read: one leaked link must not drive unlimited reads.
  const limited = await rateLimit(store, leader.id, 'me', now);
  if (limited) return limited;
  if (!leader.lastSeenAt || Date.parse(leader.lastSeenAt) < now.getTime() - HOUR_MS) {
    await store.touchLastSeen(leader.id, now, HOUR_MS);
  }

  const config = loadConfig();
  let ds: DataSource | undefined;
  const result = await resolveMe({
    store,
    config,
    leader,
    now,
    // The data source is built inside the closures so a pre-launch caller never even builds one.
    loadSnapshot: () => loadSnapshot((ds ??= createDataSource(config, env, now, pagesRefreshHooks(env, store, waitUntil, now))), config),
    // Own students only (docs/DECISIONS.md, 24). The fixture source has no phonesFor: its rows carry phones.
    loadPhones: async (ids) => (await ds?.phonesFor?.(ids)) ?? new Map(),
  });
  if (!result.ok) {
    console.error(`api/me: data source failed (${result.errorName})`);
    // A lost Pushpay connection is said plainly (docs/DECISIONS.md, 29): the app shows "We're reconnecting".
    return apiError(result.reconnectNeeded ? RECONNECT_NEEDED : 'chms_unavailable', 503);
  }
  return json(result.me);
};
