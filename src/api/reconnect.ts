// The Pushpay connection is lost (docs/DECISIONS.md, 29): what the Pages functions tell the leader, and how the
// owner hears about it straight away rather than at the next morning run.
import type { RefreshHooks } from '../chms/pushpay';
import { errorClassName } from '../core/errors';
import type { Store } from '../db';
import { DEFAULT_APP_BASE_URL, type Env } from '../env';
import { alertOwners } from '../push/deliver';
import { senderFromEnv } from '../push/sender';

/** The API error code (HTTP 503) the app turns into its "We're reconnecting" screen. */
export const RECONNECT_NEEDED = 'reconnect_needed';

/**
 * Token hooks for a Pages request. When this request's refresh is the one that finds the connection lost
 * (invalid_grant, flag newly set), one push goes to the owner's devices, in the background: it never delays or
 * breaks the response, and any failure is swallowed with a fixed log line. Later requests only see the flag and
 * send nothing, so the owner hears once per loss (the morning job's own alert still follows).
 */
export function pagesRefreshHooks(
  env: Pick<Env, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'>,
  store: Pick<Store, 'listLeaders' | 'listSubscriptions' | 'deleteSubscription' | 'markSubscriptionOk'>,
  waitUntil: ((p: Promise<unknown>) => void) | undefined,
  now: Date,
): RefreshHooks {
  return {
    source: 'pages',
    onReauthFlagged: () => {
      const alert = (async () => {
        const sender = senderFromEnv(env, DEFAULT_APP_BASE_URL);
        await alertOwners(store, sender, 'reauth', now);
      })().catch((e: unknown) => console.error(`reconnect: owner alert failed (${errorClassName(e)})`));
      waitUntil?.(alert);
    },
  };
}
