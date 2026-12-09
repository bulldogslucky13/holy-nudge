// D1 queries. The rest of the app talks to the Store interface so tests can use a fake.
import type { NudgeBreak, NudgeSettings } from '../core/breaks';
import type { Merge } from '../core/match';
import { base64urlEncode } from '../push/base64url';

export interface LeaderRow {
  id: number;
  chmsIndividualId: string | null;
  name: string;
  /** True if the leader has a working personal link (never the link itself: only its hash is stored). */
  hasLink: boolean;
  isAdmin: boolean;
  isOwner: boolean;
  /** Last authenticated GET /api/me (ISO), written at most hourly. */
  lastSeenAt: string | null;
  /** When staff turned the link off (ISO), or null. */
  revokedAt: string | null;
  /** Number of push subscriptions (devices with notifications on). */
  subscriptionCount: number;
  /** Staff set or cleared this row's Lead match by hand (migration 0004): automatic matching leaves it alone. */
  matchByHand: boolean;
  /**
   * Queue keys (queue ids or exact names) this row coordinates (table queue_coordinators, migration 0005),
   * sorted. The only source of whole-queue scope besides staff; empty for almost everyone.
   */
  coordinatorOf: string[];
}

export interface SubscriptionRow {
  id: number;
  leaderId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface NewSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface JobRunSummary {
  [key: string]: number | string | boolean | null | Record<string, string>;
}

export interface Store {
  /**
   * Insert a leader (with NO link: staff mint one on demand) for each ChMS person not yet known;
   * refresh names of known ones, except admins/owners, who keep the name given to scripts/add-leader.
   */
  upsertLeaders(people: { id: string; name: string }[]): Promise<void>;
  listLeaders(): Promise<LeaderRow[]>;
  /**
   * Automatic Lead matches, in one atomic batch: each `keepId` (a row with no ChMS id, not decided by hand)
   * takes `chmsId`, and `dropId` (that person's spare row: no link, not staff or owner, no devices) is deleted.
   * Each merge re-checks those conditions in SQL and is skipped if anything changed. Returns how many applied.
   * The deleted row's coordinator rows (queue_coordinators) move to `keepId` in the same batch.
   */
  applyMatches(merges: Merge[]): Promise<number>;
  /**
   * Staff decide a row's match by hand (sets match_by_hand). `chmsId` null clears it (the link stays).
   * Otherwise the row takes `chmsId`, and `dropId` (the person's spare row, same conditions as above) is
   * deleted, its coordinator rows moving to `leaderId` in the same batch. False when another row still holds
   * `chmsId` or the row is gone. Clearing or changing a match never touches the row's own coordinator rows.
   */
  setMatch(leaderId: number, chmsId: string | null, dropId: number | null): Promise<boolean>;
  leaderById(id: number): Promise<LeaderRow | null>;
  /** The leader whose link token this is (looked up by SHA-256), unless the link was turned off. */
  leaderByToken(token: string): Promise<LeaderRow | null>;
  /** Store the hash of a freshly minted token: replaces any previous link and clears revoked_at. */
  setLinkTokenHash(leaderId: number, tokenHash: string): Promise<boolean>;
  /**
   * Insert a leader (no ChMS id, never an owner) with an already-hashed link, as staff (`isAdmin`) or not,
   * unless another leader has the same name (case-insensitive). Returns the new id, or null when the name is taken.
   */
  createLeader(name: string, tokenHash: string, isAdmin?: boolean): Promise<number | null>;
  /** Turn the link off and delete the leader's push subscriptions. */
  revokeLink(leaderId: number, at: Date): Promise<boolean>;
  /** Record a visit, writing only if the stored value is older than minIntervalMs. */
  touchLastSeen(leaderId: number, at: Date, minIntervalMs: number): Promise<void>;
  /** Count one request in the fixed window starting at windowStart; returns the count so far. */
  hitRateLimit(leaderId: number, bucket: string, windowStart: number): Promise<number>;
  listSubscriptions(leaderId: number): Promise<SubscriptionRow[]>;
  /**
   * Insert or refresh a subscription. An endpoint already stored for ANOTHER leader moves only when
   * the same subscription keys are presented (same browser switching links); otherwise returns false.
   */
  saveSubscription(leaderId: number, sub: NewSubscription): Promise<boolean>;
  /** Delete by endpoint; when leaderId is given, only if it belongs to that leader. */
  deleteSubscription(endpoint: string, leaderId?: number): Promise<void>;
  markSubscriptionOk(endpoint: string, at: Date): Promise<void>;
  startJobRun(startedAt: Date): Promise<number>;
  finishJobRun(id: number, ok: boolean, summary: JobRunSummary, finishedAt: Date): Promise<void>;
  /**
   * `started_at` of the latest daily job run that finished successfully, or null if none has. The nudge
   * rules count a student as new when they entered a queue after this instant. Only the daily job writes
   * job_runs, so nothing else (GET /api/me, staff pages, test pushes) can move it. A run still in progress
   * or one that failed is ok = 0 and never counts. Nor does a quiet run (a break or the hand pause, summary
   * `quiet` set): it told nobody anything, so the window stays where the last run that could nudge left it.
   */
  lastSuccessfulRunStart(): Promise<Date | null>;
  /**
   * `retryFrom` of the latest successful, not quiet, daily run's summary: leader row id -> ISO instant. A person is
   * listed when their push was due that morning but reached none of their devices; the instant is the
   * start of the window they were being told about, so the next run can look that far back for them.
   * Leader row ids and timestamps of our own runs only: nothing about any student.
   */
  lastRunRetryFrom(): Promise<Record<string, string>>;
  /**
   * The hand pause and every break on record (migration 0007), breaks ordered by first day. Read by the morning job
   * and GET /api/me. Nothing about any student.
   */
  nudgeSettings(): Promise<NudgeSettings>;
  /** Switch every nudge off (true) or back on (false). `updated_at` moves only when the value changes. */
  setPaused(paused: boolean, at: Date): Promise<void>;
  /**
   * Add a break (days already validated), unless it overlaps one on record or `maxOpen` breaks that have not ended
   * by `today` already exist. Both checks run inside the one INSERT, so two quick taps cannot both get in.
   * Returns the new id, or null when refused.
   */
  addBreak(b: NewBreak, today: string, maxOpen: number): Promise<number | null>;
  /** Change a break, unless the new days overlap another break. False when refused or the break is gone. */
  updateBreak(id: number, b: NewBreak): Promise<boolean>;
  /** Delete a break. False when there was none with this id. */
  deleteBreak(id: number): Promise<boolean>;
}

export type { NudgeBreak, NudgeSettings };

export interface NewBreak {
  name: string;
  firstDay: string;
  lastDay: string;
}

/** 32 random bytes, base64url (43 chars). The personal-link secret; only its hash is stored. */
export function generateToken(): string {
  return base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
}

/** SHA-256 of the token, lowercase hex. Same as scripts/lib/d1.mjs hashToken. */
export async function hashToken(token: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  let hex = '';
  for (const b of d) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/** Read `retryFrom` out of a stored run summary; anything malformed is ignored (an empty map). */
export function parseRetryFrom(summary: string | null): Record<string, string> {
  if (!summary) return {};
  let v: unknown;
  try {
    v = (JSON.parse(summary) as { retryFrom?: unknown } | null)?.retryFrom;
  } catch {
    return {};
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, t] of Object.entries(v)) if (typeof t === 'string' && !Number.isNaN(Date.parse(t))) out[k] = t;
  return out;
}

interface LeaderDbRow {
  id: number;
  chms_individual_id: string | null;
  name: string;
  has_link: number;
  is_admin: number;
  is_owner: number;
  last_seen_at: string | null;
  revoked_at: string | null;
  subscription_count: number;
  match_by_hand: number;
  coordinator_of: string;
}

// Never selects token or token_hash: callers only learn whether a link exists.
const LEADER_SELECT = `
  SELECT l.id, l.chms_individual_id, l.name, l.is_admin, l.is_owner, l.last_seen_at, l.revoked_at, l.match_by_hand,
         (l.revoked_at IS NULL AND (l.token_hash IS NOT NULL OR l.token IS NOT NULL)) AS has_link,
         (SELECT COUNT(*) FROM push_subscriptions s WHERE s.leader_id = l.id) AS subscription_count,
         (SELECT json_group_array(c.queue_key) FROM queue_coordinators c WHERE c.leader_id = l.id) AS coordinator_of
  FROM leaders l`;

function toLeader(r: LeaderDbRow): LeaderRow {
  return {
    id: r.id,
    chmsIndividualId: r.chms_individual_id,
    name: r.name,
    hasLink: r.has_link === 1,
    isAdmin: r.is_admin === 1,
    isOwner: r.is_owner === 1,
    lastSeenAt: r.last_seen_at,
    revokedAt: r.revoked_at,
    subscriptionCount: r.subscription_count,
    matchByHand: r.match_by_hand === 1,
    coordinatorOf: parseKeys(r.coordinator_of),
  };
}

function parseKeys(json: string | null): string[] {
  const v: unknown = JSON.parse(json ?? '[]');
  return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string').sort() : [];
}

// A merge deletes a spare leader row (?3) and hands its Lead person to the kept row (?1). Its coordinator rows
// go with it, in the same batch: COPY_COORDINATORS runs (under the same conditions as the delete, which it
// precedes) and DROP_ORPHAN_COORDINATORS then removes any left on a row that no longer exists. That second
// step does not rely on ON DELETE CASCADE (D1 does enforce foreign keys; this holds either way). A merge that
// is skipped copies nothing, so nothing ever lands on a row that is not the same person.
const DROP_ORPHAN_COORDINATORS = `DELETE FROM queue_coordinators WHERE leader_id = ?1 AND NOT EXISTS (SELECT 1 FROM leaders WHERE id = ?1)`;

// A row that may be deleted to hand its Lead person to another row: still holds ?chms, no working link,
// not staff or owner, no devices (the same test as holdsLeadPerson in src/core/match.ts).
const SPARE_ROW = `
  d.chms_individual_id = ?2
  AND NOT (d.revoked_at IS NULL AND (d.token_hash IS NOT NULL OR d.token IS NOT NULL))
  AND d.is_admin = 0 AND d.is_owner = 0
  AND NOT EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.leader_id = d.id)`;

// A run that may have nudged people: finished ok and not quiet. A quiet run (a break, or nudges paused by hand,
// decision 30) reads Lead and records itself with `quiet` set in its summary, but tells nobody anything, so like a
// failed run it does not move the "new" window or carry the retry list (decision 19): a student who arrived while
// nudges were quiet is still new on the first morning they go out again. Summaries are always our own JSON.
const NUDGING_RUN = `ok = 1 AND (CASE WHEN json_valid(summary) THEN json_extract(summary, '$.quiet') END) IS NULL`;

export function createD1Store(db: D1Database): Store {
  return {
    async upsertLeaders(people) {
      const unique = new Map(people.map((p) => [p.id, p.name]));
      if (unique.size === 0) return;
      const stmt = db.prepare(
        `INSERT INTO leaders (chms_individual_id, name) VALUES (?1, ?2)
         ON CONFLICT(chms_individual_id) DO UPDATE SET name = excluded.name
           WHERE leaders.name <> excluded.name AND leaders.is_admin = 0 AND leaders.is_owner = 0`,
      );
      await db.batch([...unique].map(([id, name]) => stmt.bind(id, name)));
    },

    async applyMatches(merges) {
      if (merges.length === 0) return 0;
      // ?1 keep id, ?2 ChMS id, ?3 spare row id. The keep row must still be unmatched and not decided by hand;
      // the delete runs only if the update will (and the update only once nobody else holds the id).
      const keepOk = `EXISTS (SELECT 1 FROM leaders k WHERE k.id = ?1 AND k.chms_individual_id IS NULL AND k.match_by_hand = 0)`;
      const del = db.prepare(`DELETE FROM leaders AS d WHERE d.id = ?3 AND ${SPARE_ROW} AND ${keepOk}`);
      const copy = db.prepare(
        `INSERT OR IGNORE INTO queue_coordinators (leader_id, queue_key)
         SELECT ?1, c.queue_key FROM queue_coordinators c JOIN leaders d ON d.id = c.leader_id
         WHERE d.id = ?3 AND ${SPARE_ROW} AND ${keepOk}`,
      );
      const orphans = db.prepare(DROP_ORPHAN_COORDINATORS);
      const upd = db.prepare(
        `UPDATE leaders SET chms_individual_id = ?2
         WHERE id = ?1 AND chms_individual_id IS NULL AND match_by_hand = 0
           AND NOT EXISTS (SELECT 1 FROM leaders o WHERE o.chms_individual_id = ?2)`,
      );
      const stmts: D1PreparedStatement[] = [];
      const updIndex: number[] = [];
      for (const m of merges) {
        if (m.dropId !== null) stmts.push(copy.bind(m.keepId, m.chmsId, m.dropId), del.bind(m.keepId, m.chmsId, m.dropId), orphans.bind(m.dropId));
        updIndex.push(stmts.length);
        stmts.push(upd.bind(m.keepId, m.chmsId));
      }
      const results = await db.batch(stmts);
      return updIndex.filter((i) => (results[i]?.meta.changes ?? 0) === 1).length;
    },

    async setMatch(leaderId, chmsId, dropId) {
      if (chmsId === null) {
        const r = await db
          .prepare(`UPDATE leaders SET chms_individual_id = NULL, match_by_hand = 1 WHERE id = ?1`)
          .bind(leaderId)
          .run();
        return r.meta.changes === 1;
      }
      const stmts: D1PreparedStatement[] = [];
      if (dropId !== null) {
        const dropOk = `d.id = ?3 AND d.id <> ?1 AND ${SPARE_ROW} AND EXISTS (SELECT 1 FROM leaders k WHERE k.id = ?1)`;
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO queue_coordinators (leader_id, queue_key)
               SELECT ?1, c.queue_key FROM queue_coordinators c JOIN leaders d ON d.id = c.leader_id WHERE ${dropOk}`,
            )
            .bind(leaderId, chmsId, dropId),
          db.prepare(`DELETE FROM leaders AS d WHERE ${dropOk}`).bind(leaderId, chmsId, dropId),
          db.prepare(DROP_ORPHAN_COORDINATORS).bind(dropId),
        );
      }
      stmts.push(
        db
          .prepare(
            `UPDATE leaders SET chms_individual_id = ?2, match_by_hand = 1
             WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM leaders o WHERE o.chms_individual_id = ?2 AND o.id <> ?1)`,
          )
          .bind(leaderId, chmsId),
      );
      const results = await db.batch(stmts);
      return (results[results.length - 1]?.meta.changes ?? 0) === 1;
    },

    async listLeaders() {
      const { results } = await db.prepare(`${LEADER_SELECT} ORDER BY l.name`).all<LeaderDbRow>();
      return results.map(toLeader);
    },

    async leaderById(id) {
      const r = await db.prepare(`${LEADER_SELECT} WHERE l.id = ?1`).bind(id).first<LeaderDbRow>();
      return r ? toLeader(r) : null;
    },

    async leaderByToken(token) {
      const hash = await hashToken(token);
      const r = await db
        .prepare(`${LEADER_SELECT} WHERE l.token_hash = ?1 AND l.revoked_at IS NULL`)
        .bind(hash)
        .first<LeaderDbRow>();
      if (r) return toLeader(r);

      // LEGACY (links issued before migration 0003): plaintext column. On a hit, store the hash and
      // clear the plaintext at once, so the link keeps working and the secret is no longer at rest.
      // Remove this fallback once scripts/hash-tokens.mjs --remote reports 0 plaintext rows (README).
      const legacy = await db
        .prepare(`${LEADER_SELECT} WHERE l.token = ?1 AND l.revoked_at IS NULL`)
        .bind(token)
        .first<LeaderDbRow>();
      if (!legacy) return null;
      await db
        .prepare(`UPDATE leaders SET token_hash = ?2, token = NULL WHERE id = ?1 AND token = ?3`)
        .bind(legacy.id, hash, token)
        .run();
      return toLeader(legacy);
    },

    async setLinkTokenHash(leaderId, tokenHash) {
      const r = await db
        .prepare(`UPDATE leaders SET token_hash = ?2, token = NULL, revoked_at = NULL WHERE id = ?1`)
        .bind(leaderId, tokenHash)
        .run();
      return r.meta.changes === 1;
    },

    async createLeader(name, tokenHash, isAdmin = false) {
      // One statement, so two quick taps cannot both pass the name check.
      const r = await db
        .prepare(
          `INSERT INTO leaders (name, token_hash, is_admin, is_owner)
           SELECT ?1, ?2, ?3, 0 WHERE NOT EXISTS (SELECT 1 FROM leaders WHERE lower(name) = lower(?1))
           RETURNING id`,
        )
        .bind(name, tokenHash, isAdmin ? 1 : 0)
        .first<{ id: number }>();
      return r?.id ?? null;
    },

    async revokeLink(leaderId, at) {
      const [upd] = await db.batch([
        db
          .prepare(`UPDATE leaders SET revoked_at = ?2, token_hash = NULL, token = NULL WHERE id = ?1`)
          .bind(leaderId, at.toISOString()),
        db.prepare(`DELETE FROM push_subscriptions WHERE leader_id = ?1`).bind(leaderId),
      ]);
      return (upd?.meta.changes ?? 0) === 1;
    },

    async touchLastSeen(leaderId, at, minIntervalMs) {
      await db
        .prepare(`UPDATE leaders SET last_seen_at = ?2 WHERE id = ?1 AND (last_seen_at IS NULL OR last_seen_at < ?3)`)
        .bind(leaderId, at.toISOString(), new Date(at.getTime() - minIntervalMs).toISOString())
        .run();
    },

    async hitRateLimit(leaderId, bucket, windowStart) {
      // In an upsert's SET, every expression sees the OLD row, so count resets exactly when the window moves.
      const r = await db
        .prepare(
          `INSERT INTO rate_limits (leader_id, bucket, window_start, count) VALUES (?1, ?2, ?3, 1)
           ON CONFLICT(leader_id, bucket) DO UPDATE SET
             count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
             window_start = excluded.window_start
           RETURNING count`,
        )
        .bind(leaderId, bucket, windowStart)
        .first<{ count: number }>();
      return r?.count ?? 1;
    },

    async listSubscriptions(leaderId) {
      const { results } = await db
        .prepare(`SELECT id, leader_id, endpoint, p256dh, auth FROM push_subscriptions WHERE leader_id = ?1`)
        .bind(leaderId)
        .all<{ id: number; leader_id: number; endpoint: string; p256dh: string; auth: string }>();
      return results.map((r) => ({ id: r.id, leaderId: r.leader_id, endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }));
    },

    async saveSubscription(leaderId, sub) {
      const r = await db
        .prepare(
          `INSERT INTO push_subscriptions (leader_id, endpoint, p256dh, auth) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(endpoint) DO UPDATE SET leader_id = excluded.leader_id, p256dh = excluded.p256dh, auth = excluded.auth
             WHERE push_subscriptions.leader_id = excluded.leader_id
                OR (push_subscriptions.p256dh = excluded.p256dh AND push_subscriptions.auth = excluded.auth)`,
        )
        .bind(leaderId, sub.endpoint, sub.p256dh, sub.auth)
        .run();
      return r.meta.changes === 1;
    },

    async deleteSubscription(endpoint, leaderId) {
      if (leaderId === undefined) {
        await db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?1`).bind(endpoint).run();
      } else {
        await db
          .prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?1 AND leader_id = ?2`)
          .bind(endpoint, leaderId)
          .run();
      }
    },

    async markSubscriptionOk(endpoint, at) {
      await db.prepare(`UPDATE push_subscriptions SET last_ok_at = ?2 WHERE endpoint = ?1`).bind(endpoint, at.toISOString()).run();
    },

    async startJobRun(startedAt) {
      const r = await db
        .prepare(`INSERT INTO job_runs (started_at, ok) VALUES (?1, 0) RETURNING id`)
        .bind(startedAt.toISOString())
        .first<{ id: number }>();
      if (!r) throw new Error('job_runs insert returned no id');
      return r.id;
    },

    async finishJobRun(id, ok, summary, finishedAt) {
      await db
        .prepare(`UPDATE job_runs SET finished_at = ?2, ok = ?3, summary = ?4 WHERE id = ?1`)
        .bind(id, finishedAt.toISOString(), ok ? 1 : 0, JSON.stringify(summary))
        .run();
    },

    async lastSuccessfulRunStart() {
      // started_at is always toISOString() (fixed width, UTC), so text order is time order.
      const r = await db
        .prepare(`SELECT started_at FROM job_runs WHERE ${NUDGING_RUN} ORDER BY started_at DESC, id DESC LIMIT 1`)
        .first<{ started_at: string }>();
      if (!r) return null;
      const t = new Date(r.started_at);
      return Number.isNaN(t.getTime()) ? null : t;
    },

    async lastRunRetryFrom() {
      const r = await db
        .prepare(`SELECT summary FROM job_runs WHERE ${NUDGING_RUN} ORDER BY started_at DESC, id DESC LIMIT 1`)
        .first<{ summary: string | null }>();
      return parseRetryFrom(r?.summary ?? null);
    },

    async nudgeSettings() {
      const row = await db.prepare(`SELECT paused FROM nudge_settings WHERE id = 1`).first<{ paused: number }>();
      const { results } = await db
        .prepare(`SELECT id, name, first_day, last_day FROM nudge_breaks ORDER BY first_day, last_day, id`)
        .all<{ id: number; name: string; first_day: string; last_day: string }>();
      const breaks = results.map((r) => ({
        id: r.id,
        name: r.name,
        firstDay: r.first_day,
        lastDay: r.last_day,
      }));
      return { paused: row?.paused === 1, breaks };
    },

    async setPaused(paused, at) {
      await db
        .prepare(
          `INSERT INTO nudge_settings (id, paused, updated_at) VALUES (1, ?1, ?2)
           ON CONFLICT(id) DO UPDATE SET paused = excluded.paused, updated_at = excluded.updated_at
             WHERE nudge_settings.paused <> excluded.paused`,
        )
        .bind(paused ? 1 : 0, at.toISOString())
        .run();
    },

    async addBreak(b, today, maxOpen) {
      // Overlap: another break shares a day. Open: a break that has not ended by today (counted toward the limit).
      const r = await db
        .prepare(
          `INSERT INTO nudge_breaks (name, first_day, last_day)
           SELECT ?1, ?2, ?3
           WHERE NOT EXISTS (SELECT 1 FROM nudge_breaks o WHERE o.first_day <= ?3 AND ?2 <= o.last_day)
             AND (SELECT COUNT(*) FROM nudge_breaks o WHERE o.last_day >= ?4) < ?5
           RETURNING id`,
        )
        .bind(b.name, b.firstDay, b.lastDay, today, maxOpen)
        .first<{ id: number }>();
      return r?.id ?? null;
    },

    async updateBreak(id, b) {
      const r = await db
        .prepare(
          `UPDATE nudge_breaks SET name = ?2, first_day = ?3, last_day = ?4
           WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM nudge_breaks o WHERE o.id <> ?1 AND o.first_day <= ?4 AND ?3 <= o.last_day)`,
        )
        .bind(id, b.name, b.firstDay, b.lastDay)
        .run();
      return r.meta.changes === 1;
    },

    async deleteBreak(id) {
      const r = await db.prepare(`DELETE FROM nudge_breaks WHERE id = ?1`).bind(id).run();
      return r.meta.changes === 1;
    },
  };
}
