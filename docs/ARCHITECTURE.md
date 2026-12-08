# Holy Nudge architecture

Source of truth for product requirements: `ORCHESTRATOR_PROMPT.md`. This file fixes the technical shape so workers build compatible pieces. Product decisions and their reasons are in `docs/DECISIONS.md`; check it before changing behaviour.

## Hosting (decided)

Cloudflare free plan. DNS stays at GoDaddy (CNAME `holynudge` -> Pages project).

- **Cloudflare Pages** project `holy-nudge`: static PWA from `public/`, API via Pages Functions in `functions/`.
- **Cron Worker** `holy-nudge-cron` in `cron-worker/`: `scheduled` handler runs the daily job. Pages has no cron, hence the separate Worker.
- **D1** database `holy-nudge` bound as `DB` to both. Schema in `migrations/`.
- Secrets (`CHMS_CLIENT_SECRET`, `VAPID_PRIVATE_KEY`, `TOKEN_ENC_KEY` etc.) via `wrangler secret` / Pages secrets. Never in git. `.dev.vars` is gitignored (mode 600).

## Stack

TypeScript, single npm package, Node 24, `vitest` for tests, `wrangler` for dev/deploy. No frontend framework: plain HTML/CSS/JS in `public/`. Keep dependencies minimal; everything in `src/` must run on the Workers runtime (WebCrypto, fetch; no Node built-ins).

## Layout

```
src/core/      pure logic, no I/O: types.ts, behind.ts, config.ts, time.ts, match.ts (Lead name matching), breaks.ts (quiet days)
src/chms/      DataSource interface + implementations
                 datasource.ts   interface (the ONLY seam to ChMS)
                 fixture.ts      sample-data implementation
                 pushpay.ts      live v2 API implementation (later)
                 tokens.ts       refresh-token rotation with D1 lock (later)
src/push/      VAPID web push (aes128gcm) on WebCrypto, subscription store
src/job/       daily job: load -> compute behind -> send pushes -> alert on failure
src/db/        D1 queries
functions/     Pages Functions (thin; call into src/)
public/        PWA: index.html, app.js, styles.css (brand tokens), sw.js, manifest.webmanifest, icons,
               og.png (link preview), sprig.svg, bell.svg + bell-off.svg (Team-tab notification icons, CSS masks), refresh.svg + check.svg (the header Refresh button's arrow and tick, CSS masks), fonts/ (Montserrat + OFL), brand/ (Wildwood College logo)
scripts/       one-off CLIs; gen-brand-assets.mjs regenerates the icon / preview PNGs (README "Brand")
cron-worker/   wrangler.toml + index.ts (thin; calls src/job)
migrations/    D1 SQL
fixtures/      fake sample data (JSON)
test/          vitest
config/        holy-nudge.config.json (process id, excluded queues, admin mapping, timezone, morning hour)
```

## Core types (`src/core/types.ts`)

```ts
type Status = 'NOT_STARTED' | 'IN_PROCESS' | 'WAITING' | 'DONE';
interface Person { id: string; name: string; phone?: string; email?: string }
interface Queue { id: string; name: string; processId: string; managers: Person[] }
interface QueueEntry {            // one person in one queue
  id: string; queueId: string;
  status: Status;
  due: string | null;             // as ChMS returns it (date or datetime)
  created: string;                // when they entered the queue
  completed: string | null;
  assignee: Person | null;
  individual: Person;
}
interface DataSource {
  listQueues(processId: string): Promise<Queue[]>;
  listEntries(queueId: string): Promise<QueueEntry[]>;
  phonesFor?(individualIds: readonly string[]): Promise<Map<string, string>>;
}
```

The snapshot (`loadSnapshot`, used by the daily job and every page view) holds open entries only: the live source asks for Not Started, In Process and Waiting in one process-wide read and never reads DONE, which no rule uses. Live, that is the `/queues` list plus one or two pages of entries.

Lead sends no phone numbers with queue rows. `phonesFor` looks them up one person at a time (`GET /individuals/{id}`, at most 25 per call) and is used only by `GET /api/me` for the viewer's own list ("Mine": behind students first, then coming-up students due within 3 days, one cap of 25 per page view) and by `POST /api/phone` for one of the viewer's own students at a time; never by the daily job, never for whole-queue views, whose cards then have no Text/Call buttons (decision 24). Only the picked number leaves the data source. The sample-data source has no `phonesFor`: its rows already carry invented numbers.

The live implementation maps Pushpay responses into these types; nothing outside `src/chms/` knows the API's shapes. A later Workflows implementation is another `DataSource`.

## Rules (`src/core/behind.ts`)

- `isBehind(entry, now, tz)`: `status === NOT_STARTED`, OR (`status !== DONE` AND due date has passed).
- "Due date has passed" = the due calendar date is strictly before today's calendar date in the configured time zone (`America/Chicago`). Due today is not behind. A due value with a time component is converted to a Central calendar date first.
- `WAITING` with a future (or today's) due date is not behind. `DONE` is never behind. Null due + not `NOT_STARTED` is not behind.
- `daysUntilDueIfUpcoming(entry, now, config)` / `isUpcoming`: "coming up" = not `DONE`, not behind (so never `NOT_STARTED`), has a due date, and that date is today or within the next `followUpDays` (7) calendar days in the zone; returns 0 for today. `upcomingFor` lists one assignee's, soonest first, then by name. Shown quietly on Mine only; never counted, never a push, never in an admin view (decision 28).
- `isUnassigned(entry)`: `assignee === null` and status not `DONE`, however recently they arrived. This is the Unassigned list and count (it used to hide students younger than 24 hours; it no longer does, so a first-morning push never points at an empty tab). When it is worth a push is a separate rule: see "When the push fires" below.
- Excluded queues (config, by queue id and/or exact name) are dropped before any rule runs.
- Output of the job computation: per leader (assignee id) list of behind entries; per coordinator (leader row id): unassigned entries plus behind entries grouped by leader, for the queues they coordinate. Coordinators come from the `queue_coordinators` table, passed to `computeNudges` as data; staff (`is_admin`) get the same view over every non-excluded queue (`allQueuesView`). **Whole-queue access:** only staff and rows marked in `queue_coordinators` see or are summarised whole queues. Lead queue managers grant nothing (in the real data every team member manages their own queue); with no coordinator rows, only staff have whole-queue views. Scope attaches to the app leader row, not to a Lead id, so a coordinator added by name has it before they are matched. A key equal to a queue id matches that queue only; otherwise it matches by exact name; unknown keys and excluded queues grant nothing. Staff who are also coordinators keep staff access (whole process, one push); the mark is still stored and shown.

### When the push fires

The lists and counts above are what is waiting; these rules only decide whether a person gets their push this morning (`ownTriggered`, `summaryTriggered`). Pure: `now` and `lastRunAt` (start of the last successful daily run, `job_runs.started_at` with `ok = 1`, via `Store.lastSuccessfulRunStart`) are passed in.

- `isNewSinceLastRun(entry, {now, lastRunAt}, tz)`: `created` (via `createdToInstant`) is after `lastRunAt`; with no previous successful run, within the 24 hours before `now`. A date-only `created` is the end of that Central day, so a student is new on at most two consecutive mornings (the day itself if already queued at that run, and the next) and never missed. Start-of-day would miss anyone added after that morning's run.
- `isOverdue(entry, now, config)`: not `DONE`, and the due date is before today (as `isBehind`), or with no due date, `NOT_STARTED` and `created` more than `followUpDays` (7) of elapsed time ago. In Process / Waiting with no due date: never.
- `isPastFirstText(entry, now, config)`: `created` more than `firstTextHours` (72) of elapsed time ago.
- Own push: any of the leader's behind entries is (`NOT_STARTED` and new) or overdue.
- Summary push: any unassigned entry in scope is new or past the first-text window, or any assigned entry in scope is overdue. A new assignment to someone else never triggers it. Decided (Cameron, 2026-11-20), not an omission: an assigned `NOT_STARTED` entry is its assignee's to act on, so they alone get the day-one push and the `followUpDays` grace; the summary escalates to coordinators and staff only once it is overdue. The entry still shows in their Behind list throughout. Do not add a day-one summary trigger for assigned entries.

The job sends the person's one push when either fired, built from the full counts as before. Nothing about students is stored: the window is one timestamp per run, and only the daily job writes `job_runs` (GET `/api/me` and every other path read nothing from it and never write it).

## Config (`config/holy-nudge.config.json`)

`processId` ("37"), `excludedQueues` (names: the "DONE- do not move here unless you have left a note" queue; welcome-email queues need no exclusion since all Done), `timeZone`, `morningHour` (8), `followUpDays` (7), `firstTextHours` (72), `dataSource` ("fixture" | "pushpay"), `audience` ("staff" | "everyone", default "staff"; who real data is released to, decision 25), `chmsBaseUrl` for deep links (`https://wildwood.ccbchurch.com`).

## D1 tables

- `leaders(id, chms_individual_id UNIQUE, name, token UNIQUE NULL, token_hash UNIQUE NULL, is_admin, is_owner, created_at, last_seen_at, revoked_at)` (migration 0003):
  - The personal link is `/l/<token>`, token = 32 random bytes, base64url. Only `token_hash` = SHA-256(token), lowercase hex, is stored; lookups are by hash. No row ever holds a usable link the server could show again.
  - `token` is the LEGACY plaintext column from before 0003. New code never writes it. A legacy link still works: the lookup falls back to it, writes the hash and clears the plaintext on first use; `scripts/hash-tokens.mjs` converts the rest. Remove the fallback and drop the column once that script reports 0 left in production.
  - Rows created automatically (daily job, staff page views) have no link (`token_hash` NULL) until staff mint one. Only when live: on sample data (`dataSource` `fixture`) neither syncs leaders, so sample people never become rows (decision 22).
  - `revoked_at`: link turned off by staff (hash and plaintext cleared, push subscriptions deleted). `last_seen_at`: last authenticated `GET /api/me`, written at most hourly.
  - `is_admin` = staff (whole-process view, link management). `is_owner` = gets failure alerts; only an owner can rotate or turn off an owner's link.
  - `match_by_hand` (migration 0004): staff set or cleared this row's ChMS id from the Team tab; automatic matching never changes it.
  - Lead matching (`src/core/match.ts`, run by `syncLeaders` in `src/job/load.ts` after every upsert of Lead people): a row with no ChMS id and `match_by_hand = 0` takes Lead person P's id when its normalised name (NFC, trimmed, whitespace collapsed, case-insensitive) equals P's, it is the only row without a ChMS id with that name, P is the only Lead identity with that name (people seen now plus every row's ChMS id under its row name), P is in today's data, and P's current row does not hold P (no working link, not staff/owner, no devices). That spare row is deleted and the id moves in one D1 batch whose statements re-check every condition, so it is atomic and idempotent and never merges two rows that have links.
- `queue_coordinators(leader_id -> leaders(id) ON DELETE CASCADE, queue_key, created_at, PRIMARY KEY (leader_id, queue_key))` (migration 0005): who coordinates which queue (`queue_key` = queue id or exact name). Written by `scripts/add-leader.mjs --coordinator-of`; there is no UI to change it. When a merge deletes a spare leader row (automatic or by hand), its keys are copied to the surviving row and any left on the deleted row removed, in the same batch and under the same conditions as the delete, so they never vanish or land on another person and nothing depends on the cascade (D1 does enforce foreign keys; verified locally with `PRAGMA foreign_keys` = 1). A table rebuild of `leaders` (as 0003 did) would cascade-delete these: copy them aside first.
- `push_subscriptions(id, leader_id, endpoint UNIQUE, p256dh, auth, created_at, last_ok_at)`. An endpoint already stored for another leader moves only if the same `p256dh`/`auth` come with it (one browser switching links); otherwise `409 subscription_conflict`.
- `rate_limits(leader_id, bucket, window_start, count)`: fixed-window counters (`me` 30/5 min, `phone` 20/5 min, `test-push` 5/10 min, `links` 30/10 min, `settings` 30/10 min). Leader id, window and count only.
- `nudge_settings(id = 1, paused, updated_at)` and `nudge_breaks(id, name, first_day, last_day, created_at)` (migration 0007, decision 30): one settings row (staff switched every nudge off by hand, and when that last changed) and the planned breaks. `first_day` and `last_day` are `YYYY-MM-DD` local days in `timeZone`, both quiet (inclusive). Written only by the staff routes below; read by the daily job and `GET /api/me`. Ended breaks stay in the table (the morning after a break needs the one that just ended) but are not listed or counted toward the limit of 20. No student data.
- `oauth_tokens(id=1, refresh_token, access_token, access_expires_at, scope, updated_at, lock_owner, lock_expires_at, needs_reauth_at)`: both token columns are AES-256-GCM ciphertext (`v1.<iv>.<ciphertext>`, fresh 96-bit IV per write, column name bound as additional data) under the secret `TOKEN_ENC_KEY`, shared by Pages and the cron worker. No plaintext fallback: a missing or malformed key is `not_configured`; a value that will not decrypt means re-approval.
- `oauth_refresh_log(id, started_at, finished_at, source, outcome, http_status, persist)` (migration 0006): one row per Pushpay refresh attempt, written by `refreshUnderLock`: `started` before the request goes out, then the outcome (`ok`, `invalid_grant`, an `OAuthTokenError` code such as `timeout`, or `error`), the HTTP status of a failure, and `persist` (`saved` / `superseded` / `failed`, or `flagged` after invalid_grant). `source` is `pages` or `cron`. Outcome only, never tokens or client ids; newest 100 rows kept; a failed write is swallowed (decision 29).
- `job_runs(id, started_at, finished_at, ok, summary)`: counts only, no student data. A failed run's summary is `{ stage, reason, error }` (error = class name). A successful run's summary has `quiet`: `null`, or `"break"` / `"paused"` on a quiet morning. `lastSuccessfulRunStart` and `lastRunRetryFrom` skip quiet runs (`json_extract(summary, '$.quiet')` not null): they told nobody anything, so the "new" window stays where the last run that could nudge left it.

Student data is never stored in D1; views fetch it live through the DataSource (short in-memory/Cache TTL is fine).

## Privacy rules for all code

- Push payloads: counts only. No student names, phones, or emails.
- Logs: counts, queue ids, stage, reason and error class names only. Never error messages from upstream (they can echo ChMS values), never names, contact details, tokens or secrets. The cron worker catches every failure and logs one fixed line; `/api/*` and `/oauth/*` have an error-boundary middleware that logs the route and error class only.
- `GET /api/me` sends student name and phone only (no email). Live, a phone is present only on the viewer's own students (decision 24). `POST /api/phone` answers `{ phone }` only, and only for the caller's own not-Done student; every other request gets the same 404 and no `/individuals` call.
- Fixtures: invented names, `555-01xx` phone numbers, `example.com` emails.

## Routes (Pages Functions)

- `GET /api/me` -> leader info + their behind list and coming-up list (+ admin view data if admin). Rate limited.
- `POST /api/phone` (token-authenticated) -> one own coming-up student's phone, on demand. Rate limited (`phone` bucket).
- `POST /api/subscribe`, `POST /api/unsubscribe` (token-authenticated)
- `GET /api/vapid-public-key`
- `POST /api/test-push` (token-authenticated; sends a sample push to self). Rate limited.
- `POST /api/leader-link`, `POST /api/leader-revoke`, `POST /api/leader-add`, `POST /api/leader-match` (staff only: `is_admin = 1`)
- `POST /api/nudges-pause`, `POST /api/break-add`, `POST /api/break-edit`, `POST /api/break-delete` (staff only: `is_admin = 1`; rate limited, `settings` bucket)
- `GET /oauth/start` (setup key), `GET /oauth/callback` (exact URI `https://holynudge.cameronbristol.xyz/oauth/callback`)

Security headers: `public/_headers` covers static files; Pages does not apply it to Functions responses, so `/l/<token>`, `/manifest.webmanifest`, `/api/*` and `/oauth/*` set the same headers in code (`src/api/headers.ts`). CSP: `default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` (no `'unsafe-inline'`: the app uses classes, not style attributes; the OAuth pages allow their one inline `<style>` by hash), plus HSTS, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`.

## Daily job

On sample data the job does not sync leaders (no rows created, no matching, `leadersMatched` 0). Everything else below applies as written to a live run; the not-live differences are noted where they matter.

Cron fires at 13:00 and 14:00 UTC; job proceeds only when the Central local hour equals `morningHour` (handles DST). At most one push per person per morning, and only when their own students or their summary has something new or overdue ("When the push fires" above): their own behind count (leader nudge), their admin summary, or, when they have both, one combined push titled like the leader nudge with the body "12 waiting across your queues, 3 unassigned" (coordinators) or "... across all queues ..." (staff), the unassigned part only when non-zero; it has `kind: "leader"` and their own `count`, so it lands on their own list. The run summary records `quiet` (see "Quiet mornings" below) and counts `leadersNudged` (told about their own students, alone or combined), `adminsNudged` (told a summary, alone or combined), `combinedNudged`, `leadersMatched` (rows matched to Lead this run), and for the timing rules `newAssigned`, `newUnassigned`, `overdueAssigned`, `unassignedPastFirstText` (students, across all queues), `ownTriggered`, `summaryTriggered`, `skippedNothingNewOrOverdue` (people with something waiting but nothing new or overdue) `firstRunFallback` (no previous successful run), `undelivered` (people whose due push reached none of their devices) and `retryFrom` (leader row id to window start for those people; the next run looks back that far for them alone, for at most `followUpDays`). Who may be nudged at all is `leaderAccess(config, row).getsPush` (`src/core/config.ts`, decisions 22 and 25), applied to own-students pushes and both kinds of summary: while `dataSource` is `fixture` only owner rows (`is_owner = 1`) are nudged, and other staff, and any row that maps to a sample leader or is marked as a coordinator, get nothing; once live with `audience` `staff`, only `is_admin` rows are nudged (a coordinator who is not staff gets nothing); with `audience` `everyone`, everyone is. Leader sync and matching follow `isLive` (real data on), not the audience. Once a row may be nudged, a row with no `chms_individual_id` never gets a leader nudge (nudges are matched by ChMS id) but a coordinator row gets its queues' summary whether matched or not. On a data-source error: record failed run and push an alert to admins flagged as owner.

**Quiet mornings (decision 30).** After reading Lead and syncing leaders, the job reads `nudge_settings` and `nudge_breaks` and takes today's local date in `timeZone`. If the hand pause is on, or today is inside a break (first and last day both count), it works everything out as usual but sends no nudge push to anyone; the summary has `quiet` (`"break"` or `"paused"`) and `quietHeld` (people whose push would have gone out). Failures and a lost connection are alerted to the owner exactly as on any other morning, because they happen before or regardless of this step. On the first morning after a break (yesterday was some break's last day, today is not quiet) with no break starting after today, the owner's devices get one `alertOwners` push, reason `no_breaks_planned` ("Nudges are back on today" / "No more breaks are planned. Add the next one in Settings when you know it."), counted as `breakReminderSent`; a failure to send it never fails the run. It is worked out from the dates, with nothing stored, so a morning the job does not run misses it.

## Addendum: API contract and ownership (build phase 2)

### Personal link and iOS storage

iOS gives a Home Screen web app its own storage, separate from Safari, so a token saved in Safari's `localStorage` is lost on install. Therefore:

- The personal link is `https://holynudge.cameronbristol.xyz/l/<token>`.
- `functions/l/[token].ts` serves `public/index.html` with the manifest link rewritten (HTMLRewriter) to `/manifest.webmanifest?t=<token>`.
- `functions/manifest.webmanifest.ts` returns the manifest with `start_url` and `scope`-compatible `id` set to `/l/<token>` when `t` is present, so the installed app opens straight into the leader's view.
- The client reads the token from the path (`/l/<token>`), falls back to `localStorage`, and sends it as `Authorization: Bearer <token>` on every API call. It stores a token (in `localStorage`, and in the service worker's IndexedDB via `postMessage`) only after the server has accepted it. Notification clicks open `/l/<token>` from IndexedDB; payloads never contain it.
- On any 401 the client clears the token from `localStorage` and asks the service worker to delete its copy. Exception: if the path token is refused but this device holds a different, previously accepted token (staff rotated their own link inside an installed app, which keeps opening its original `start_url`), it switches to that one first.
- `/` without a token shows a friendly "open your personal link" page.

### JSON contract

All API errors: `{ "error": "<code>" }` with 4xx/5xx. Invalid, missing or turned-off token: 401 `invalid_token`. Over the rate limit: 429 `rate_limited` with `Retry-After`. Not staff: 403 `forbidden`. Pushpay connection lost (`ReauthorizationRequired` for any reason, or `TokenPersistError`): 503 `reconnect_needed`, which the app shows as "We're reconnecting" (decision 29); any other data-source failure: 503 `chms_unavailable`. Unhandled: 500 `server_error`.

`GET /api/me` ->
```json
{
  "leader": { "name": "Sam Fakename", "isAdmin": false, "notificationsOn": true },
  "live": true,
  "behind": [ {
    "entryId": "e1", "queueId": "q3", "queueName": "Outreach Team",
    "queueUrl": "https://.../", "entryUrl": "https://.../step_manage_ind.php?individual_step_id=...", "status": "NOT_STARTED",
    "due": "2026-11-10", "daysOverdue": 7,
    "individual": { "name": "Pat Example", "phone": "405-555-0101" }
  } ],
  "upcoming": [ {
    "entryId": "e40", "queueId": "q3", "queueName": "Outreach Team",
    "queueUrl": "https://.../", "entryUrl": "https://.../step_manage_ind.php?individual_step_id=...", "status": "IN_PROCESS",
    "due": "2026-11-18", "daysUntilDue": 1,
    "individual": { "name": "Wren Imaginary", "phone": null }
  } ],
  "admin": {
    "unassigned": [ { "...item fields": "", "hoursWaiting": 60 } ],
    "byLeader": [ { "leader": { "name": "Sam Fakename" }, "notificationsOn": false, "items": [ ] } ],
    "queues": [ { "id": "q3", "name": "Outreach Team", "url": "https://.../step_individuals.php?...&step_id=q3&srch%5Bstatus_id%5D=&srch%5Bassigned%5D=all" } ],
    "leadersWithoutNotifications": [ { "name": "Sam Fakename" } ],
    "leaders": [ {
      "id": 12, "name": "Sam Fakename", "hasLink": true, "lastSeenAt": "2026-11-17T14:03:11.000Z",
      "notificationsOn": false, "isStaff": false, "canManage": true, "isYou": false, "matched": true,
      "coordinates": [ "Service Team" ]
    } ],
    "leadPeople": [ { "id": "L103", "name": "Cordelia Fitch" } ]
  },
  "nudges": {
    "quiet": true, "reason": "break", "backOn": "2027-01-18",
    "settings": {
      "paused": false,
      "breaks": [
        { "id": 3, "name": "Christmas break", "firstDay": "2026-12-14", "lastDay": "2027-01-17", "when": "now" },
        { "id": 4, "name": "Summer break", "firstDay": "2027-05-10", "lastDay": "2027-08-15", "when": null }
      ],
      "lastNudgeDay": null, "nextNudgeDay": "2027-01-18", "today": "2026-12-24"
    }
  },
  "generatedAt": "2026-11-17T14:00:00Z"
}
```
`nudges` (decision 30) is sent to everyone signed in, pre-launch callers included (it says nothing about students). `quiet`: no morning nudge goes out today (local day in `timeZone`). `reason`: `"break"`, `"paused"` (switched off by hand; it wins over a break) or `null`. `backOn`: on a break, the first day nudges go out again (`YYYY-MM-DD`, carried through back-to-back breaks); `null` when paused or not quiet. `settings` is for staff only (`is_admin`, the owner included), never for coordinators who are not staff: `paused`; `breaks` that have not ended (last day today or later), by first day, each with `when` = `"now"` (today is in it), `"next"` (the next to start, only when none is on now) or `null`; `lastNudgeDay` (the last morning before the next planned break; `null` when paused, during a break, or none planned), `nextNudgeDay` (the first morning after the current or next break; `null` when paused or none planned) and `today` (the server's local date, so the app words days the same way). The staff routes answer with this same block (with `settings`), so the app redraws without reading Lead again.
`live` is `true` when real church data is connected (`config.dataSource !== 'fixture'`) and the caller may see it, `false` otherwise (sample data, or real data not yet released to this caller). **Pre-launch rule:** whether a caller may see data is `leaderAccess(config, row).seesData`: on sample data staff only, on real data staff only while `audience` is `staff`, everyone when it is `everyone`. A caller who may not (so, `live` is `false` for them, or they are not staff in the staff stage) always gets `behind: []` and no `admin` key, whatever their row maps to in the sample data, and the server does not load the sample snapshot for them at all (response keys are exactly `leader`, `live`, `behind`, `upcoming`, `nudges`, `generatedAt`, with `upcoming: []`; their `nudges` never has `settings`). Staff are unchanged (sample data and the admin view) and the client shows them a one-line "sample data" note. The client uses `live === false` with `leader.isAdmin === false` to show the setup-only flow: onboarding, then a "you're all set" screen with a test-notification button (or a "finish setting up" screen while notifications are not on). When `live` is `true` everything is as described below.

`admin` is present only for staff and coordinators (whose keys name at least one current queue). `admin.leaders` is present only for staff (`is_admin = 1`, which includes the owner): every leader row, sorted by name, never with a link or token. `isStaff` is that row's `is_admin` (the Team tab shows a Staff chip). `admin.leadersWithoutNotifications` (leaders in the admin's queues with no device) is what coordinators' Team tab lists, since they get no `leaders`; staff derive their Team summary from `leaders` instead (the Team tab itself shows no count) (people with a working link and no notifications). Coordinators get no `leaders` key and no link features. `coordinates` (staff only, in `leaders`) are the names of the current queues that row coordinates (keys matching nothing are left out); the Team tab shows them as "Coordinates ...". `canManage` is false on an owner's row unless the viewer is an owner. `matched` says whether the row is tied to a ChMS person. No bare id is sent; as a narrow, deliberate exception (docs/DECISIONS.md, 26) matched rows on real data also carry `leadUrl`, that person's Lead profile URL (it contains their Lead id), staff only. Students' ids are never sent. `admin.leadPeople` (staff only, with `leaders`) lists the ChMS people seen in the current data who are not held by a row in use (link, staff/owner, devices): id and name only, sorted by name, the choices for `leader-match`. It is an empty array on sample data (no invented people are offered). `byLeader` entries with `leader: null` are waiting-but-unassigned. `byLeader` is the Follow-ups tab's data (everyone Not Started or overdue, docs/DECISIONS.md, 27); the app groups its items by `queueId`, in the order of `queues`. `queues` is the non-excluded queues in the viewer's scope in Lead's order (staff: every one; a coordinator: only theirs), each with a `url` to the whole queue in ChMS (every status and assignee); queues with nobody waiting are included, so the app can name them. It carries no people. `upcoming` is the viewer's own coming-up students (see Rules; decision 28), soonest first then by name: the item fields without `daysOverdue`, plus `daysUntilDue` (0 = today). Own students only, for staff and coordinators too; empty when `behind` would be forced empty. Phones: looked up with the page for rows due within 3 days (after the behind students, inside the same cap of 25); rows due in 4 to 7 days come with `phone: null`. `daysOverdue` is null when not overdue (for example Not Started with a future due date). `due` is normalised to a `YYYY-MM-DD` Central date or null.

- `GET /api/vapid-public-key` -> `{ "key": "<base64url>" }`
- `POST /api/subscribe` body `{ "subscription": <PushSubscription.toJSON()> }` -> `{ "ok": true }`
- `POST /api/unsubscribe` body `{ "endpoint": "..." }` -> `{ "ok": true }`
- `POST /api/test-push` -> `{ "ok": true, "sent": 1 }`
- `POST /api/phone` body `{ "entryId": "e43" }` -> `{ "phone": "405-555-0143" }` or `{ "phone": null }`. For a coming-up row the leader opens in the app. Checks, in order: link (401), rate limit (`phone` bucket, 20 per 5 minutes; 429), a well-formed `entryId`, `leaderAccess(...).seesData`, real data on (`isLive`), the row matched to a Lead person; then the snapshot is read and the entry must be in a non-excluded queue, assigned to the caller's own Lead id and not Done. Only then is one `GET /individuals/{id}` made. Every refusal is 404 `not_found` (unknown entry, someone else's student, staff or coordinators asking about a student who is not theirs, pre-launch rows, sample data), with no `/individuals` call. 503 `reconnect_needed` if the Pushpay connection is lost, 503 `chms_unavailable` if the data source fails otherwise (logged by error class only). Nothing is stored.
- `POST /api/leader-link` body `{ "leaderId": 12 }` (staff) -> `{ "url": "https://holynudge.cameronbristol.xyz/l/<token>", "self": false }`. Generates a fresh token, stores its hash, clears `revoked_at`; the previous link stops working. The URL exists only in this response. `self: true` means the caller rotated their own link (the client switches to it). Errors: 403 `forbidden` (not staff), 403 `owner_protected` (owner's row, caller not owner), 404 `not_found`.
- `POST /api/leader-add` body `{ "name": "Pat Volunteer", "role": "leader" }` (staff; `role` is `"leader"`, the default when omitted, or `"staff"`) -> `{ "url": "https://holynudge.cameronbristol.xyz/l/<token>", "leader": { "id": 14, "name": "Pat Volunteer", "role": "leader" } }`. Adds a person who is not in ChMS: a row with no ChMS id and a first link (only its SHA-256 stored; the URL exists only in this response). `"staff"` sets `is_admin = 1` (staff have the same powers as any staff member, including this route; the owner row stays protected). It can never create an owner: `isAdmin`, `isOwner`, `chmsId` or any other body field is ignored. Name: trimmed, inner whitespace collapsed, 2 to 60 characters, no control characters. Errors: 403 `forbidden` (not staff, including coordinators), 400 `invalid_role` (anything but `"leader"`/`"staff"`), 400 `name_required` / `name_too_short` / `name_too_long` / `invalid_name`, 409 `name_taken` (another leader already has that name, case-insensitive: use `leader-link` on their row instead), 429 `rate_limited` (shares the `links` bucket). Before real data connects such a person sees only setup and the "you're all set" screen; once live they need a ChMS id mapped to see students.
- `POST /api/leader-revoke` body `{ "leaderId": 12 }` (staff) -> `{ "ok": true }`. Sets `revoked_at`, clears the hash, deletes the leader's push subscriptions. Same errors, plus 400 `cannot_revoke_self`.
- `POST /api/leader-match` body `{ "leaderId": 14, "chmsId": "L103" }` or `{ "leaderId": 14, "chmsId": null }` (staff) -> `{ "ok": true, "matched": true | false }`. Ties the row to that ChMS person (their spare, linkless row is deleted) or clears the tie; link, devices, role and last-seen are kept, and `match_by_hand` is set so automatic matching leaves the row alone. Matching to the id the row already has is a no-op. Errors: 403 `forbidden`, 403 `owner_protected`, 404 `not_found` (also for a body that is not an object), 400 `no_link` (the row has no working link), 400 `invalid_person` (`chmsId` missing, not a string, empty, padded or over 64 characters; only an explicit `null` clears), 404 `unknown_person` (no row has that ChMS id), 409 `person_taken` (that person is held by another row in use: a working link, staff/owner, or devices), 429 `rate_limited` (the `links` bucket).

- `POST /api/nudges-pause` body `{ "paused": true }` (staff) -> `{ "ok": true, "nudges": <the staff nudges block above> }`. `true` switches every morning nudge off, `false` back on. Errors: 401 `invalid_token`, 403 `forbidden` (not staff, coordinators included), 429 `rate_limited`, 400 `invalid_value` (`paused` missing or not a boolean).
- `POST /api/break-add` body `{ "name": "Christmas break", "firstDay": "2026-12-14", "lastDay": "2027-01-17" }` (staff) -> `{ "ok": true, "nudges": ... }`. Both days are quiet (inclusive), local days in `timeZone`. Name trimmed, inner whitespace collapsed, 1 to 40 characters, no control characters. Errors (besides 401, 403 and 429 as above): 400 `name_required`, `name_too_long`, `invalid_name`, `invalid_date` (missing, not `YYYY-MM-DD`, or not a real date), `dates_reversed` (first after last), `break_too_long` (more than 366 days), `break_over` (the last day is before today); 409 `break_overlaps` (shares a day with any break on record) and `too_many_breaks` (20 that have not ended). The insert itself re-checks the overlap and the limit.
- `POST /api/break-edit` body `{ "id": 3, "name": ..., "firstDay": ..., "lastDay": ... }` (staff) -> as `break-add`, same checks (overlap against the other breaks), plus 404 `not_found` (no break with that id, or `id` not a positive whole number).
- `POST /api/break-delete` body `{ "id": 3 }` (staff) -> `{ "ok": true, "nudges": ... }`, or 404 `not_found`.

Push payload (JSON, counts only): `{ "title": "3 students are waiting on you", "body": "Tap to see who could use a hello", "kind": "leader" | "admin" | "test" | "alert", "count": 3 }`. The combined morning push uses `kind: "leader"` and `count` = their own students. `kind` only sets the notification tag (same kind replaces the previous one); a tap opens the personal link, which starts on the "Mine" list, or focuses and refreshes an open window. The title carries the message (the phone already shows the app name); neither field repeats "Holy Nudge".

### `leaders` table additions

`is_owner` flag (gets failure alerts; Cameron). Once live, the daily job (and a staff page view) upserts a leader row for every assignee and queue manager it sees, with no link (on sample data it does not: `leadersMatched` is 0 and the table is left as it was); staff mint links on demand from the Team tab (or `scripts/add-leader.mjs`).

### File ownership in phase 2

- Backend worker: `src/push/`, `src/job/`, `src/db/`, `src/env.ts`, `src/chms/index.ts` (data-source factory), `functions/` except `functions/oauth/`, `cron-worker/`, `migrations/0001_*.sql`, wrangler config, `scripts/`.
- Frontend worker: `public/` only.
- OAuth worker: `src/chms/pushpay.ts`, `src/chms/tokens.ts`, `src/chms/oauth.ts`, `functions/oauth/`, `migrations/0002_oauth.sql`, their tests.
