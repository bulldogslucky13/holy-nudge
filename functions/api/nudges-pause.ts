// POST /api/nudges-pause { paused } (staff only): switch every morning nudge off (true) or back on (false). Returns { ok: true, nudges } with
// the fresh staff view (docs/ARCHITECTURE.md "JSON contract"; docs/DECISIONS.md, 30).
import { apiError, authenticate, json, rateLimit, readJson } from '../../src/api/http';
import { setPaused, SETTINGS_ERROR_STATUS } from '../../src/api/settings';
import { loadConfig } from '../../src/core/config';
import { createD1Store } from '../../src/db';
import type { Env } from '../../src/env';

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const store = createD1Store(env.DB);
  const leader = await authenticate(request, store);
  if (!leader) return apiError('invalid_token', 401);
  if (!leader.isAdmin) return apiError('forbidden', 403);
  const now = new Date();
  const limited = await rateLimit(store, leader.id, 'settings', now);
  if (limited) return limited;
  const r = await setPaused(store, leader, await readJson(request), now, loadConfig().timeZone);
  if ('error' in r) return apiError(r.error, SETTINGS_ERROR_STATUS[r.error]);
  return json(r);
};
