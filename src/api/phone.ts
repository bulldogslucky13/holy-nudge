// POST /api/phone { entryId }: the phone number of ONE of the viewer's own students, for a coming-up row the
// leader opened in the app (docs/DECISIONS.md, 24 and 28). Returns { phone } and nothing else about the person.
import { isReconnectNeeded } from '../chms/tokens';
import { filterExcludedQueues } from '../core/behind';
import { isLive, leaderAccess } from '../core/config';
import { errorClassName } from '../core/errors';
import type { HolyNudgeConfig } from '../core/types';
import type { LeaderRow } from '../db';
import type { Snapshot } from '../job/load';

export interface ResolvePhoneInput {
  config: HolyNudgeConfig;
  leader: LeaderRow;
  /** The request body's `entryId`, unchecked. */
  entryId: unknown;
  /** Reads the data source. Called only once every check that needs no data has passed. */
  loadSnapshot: () => Promise<Snapshot>;
  /** One lookup (GET /individuals/{id}) for exactly the one id given. Called only after every check passed. */
  loadPhone: (individualId: string) => Promise<string | null>;
}

/**
 * `not_found` covers every refusal alike (unknown entry, someone else's student, Done, a row that may not see
 * data, sample data, a malformed id), so the answer never says whether an entry exists or whose it is.
 */
export type ResolvePhoneResult =
  | { ok: true; phone: string | null }
  | { ok: false; error: 'not_found' }
  | { ok: false; error: 'chms_unavailable'; errorName: string; reconnectNeeded: boolean };

const ENTRY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NOT_FOUND = { ok: false, error: 'not_found' } as const;

/**
 * The checks, in order: the id is well formed; this row may see data (leaderAccess); real data is on (sample
 * rows carry their phones inline); the row is matched to a Lead person; then, with the snapshot loaded, the
 * entry exists in a non-excluded queue, is assigned to that Lead person, and is not Done. Only then is the one
 * phone looked up. Nothing is logged here and nothing is stored.
 */
export async function resolvePhone({ config, leader, entryId, loadSnapshot, loadPhone }: ResolvePhoneInput): Promise<ResolvePhoneResult> {
  if (typeof entryId !== 'string' || !ENTRY_ID.test(entryId)) return NOT_FOUND;
  if (!leaderAccess(config, leader).seesData) return NOT_FOUND;
  if (!isLive(config)) return NOT_FOUND;
  const own = leader.chmsIndividualId;
  if (!own) return NOT_FOUND;

  let snapshot: Snapshot;
  try {
    snapshot = await loadSnapshot();
  } catch (err) {
    return { ok: false, error: 'chms_unavailable', errorName: errorClassName(err), reconnectNeeded: isReconnectNeeded(err) };
  }
  const active = new Set(filterExcludedQueues(snapshot.queues, config).map((q) => q.id));
  const e = snapshot.entries.find((x) => x.id === entryId);
  if (!e || !active.has(e.queueId) || e.assignee?.id !== own || e.status === 'DONE') return NOT_FOUND;

  let phone: string | null;
  try {
    phone = await loadPhone(e.individual.id);
  } catch {
    phone = null; // a failed lookup is just "no phone", as on the page
  }
  return { ok: true, phone: phone || null };
}
