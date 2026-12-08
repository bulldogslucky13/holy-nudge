# Decisions

Things that were decided on purpose. If the app does something that looks like a gap or an oversight, check here first: it may be deliberate.

**Before changing anything listed here, ask Cameron.** A change to one of these is a product decision, not a bug fix. When a new decision is made, add an entry (newest at the bottom of its section) in the same pull request as the code.

Each entry says what was decided, why, and where it is enforced. No real people's names, ids or contact details belong in this file: the repo is public.

## Ground rules

### 1. Read-only against Lead
- **Decision:** The app never writes to Pushpay ChMS (Lead). It reads queues and people, nothing else.
- **Why:** Lead is the church's record. A side project must not be able to damage it, and read-only is what the Master Admin is asked to approve.
- **Where:** `src/chms/` makes only GET requests apart from the OAuth token exchange and refresh. Original brief.

### 2. Free to run
- **Decision:** No paid services. Cloudflare free plan, web push (VAPID).
- **Why:** There is no budget, and nothing here needs one.
- **Where:** README "Hosting". Original brief.

### 3. Push messages carry counts only
- **Decision:** A notification says how many students are waiting, never who. Names and phone numbers appear only inside the app, behind the leader's personal link.
- **Why:** These are real students. A lock screen is not private.
- **Where:** `src/push/`, `test/push.test.ts`, `test/job.test.ts`. Original brief.

### 4. Student data is never stored
- **Decision:** Student names, phones and queue details are read live from Lead for each page view and discarded. They are not in the database, the logs, or the phone's storage. Student email is dropped before it reaches the app.
- **Why:** What is not kept cannot leak. It also keeps the promise made in the data-handling summary given to the church.
- **Where:** README "Data handling", `docs/ARCHITECTURE.md` "Privacy rules for all code". This is why "new" is worked out from run times, not from a record of students (see 12).

### 5. No real personal data or secrets in the repo
- **Decision:** Fixtures, tests, docs, logs and commits use invented names, `555-01xx` numbers and `example.com` addresses. Secrets live in Cloudflare's secret store. The leader roster and who coordinates which queue live outside the repo.
- **Why:** The repo is public.
- **Where:** `docs/ARCHITECTURE.md` "Privacy rules for all code"; `scripts/add-leader.mjs` refuses real Lead ids while the data source is the sample data.

### 6. A personal link is the only way in
- **Decision:** Each leader gets a personal link issued by staff. Only a hash of it is stored. Staff can turn one off or replace it in one tap. There are no passwords or accounts.
- **Why:** Servant leaders are volunteers; a login is one more thing to lose. The link is a key, and the risk is accepted and stated in the data-handling summary.
- **Where:** `src/api/`, `test/links.test.ts`, README "Adding leaders and sending links".

### 7. An encouraging nudge, not a nag
- **Decision:** Wording and frequency should encourage. When in doubt, send less.
- **Why:** Leaders are volunteers. A tool that nags gets its notifications turned off. Most timing decisions below follow from this.
- **Where:** Original brief.

### 8. iPhone setup is walked through in the app
- **Decision:** Onboarding shows the Add to Home Screen steps before asking for notifications.
- **Why:** Web push on iOS works only from a Home Screen app opened from Safari (iOS 16.4+). Without the walk-through most iPhone users would never get a nudge.
- **Where:** `public/app.js` onboarding. Original brief.

## Who sees what

### 9. A whole-queue view is for staff and marked coordinators only
- **Decision:** Seeing everyone in a queue (Unassigned, Follow-ups, Team, and the morning summary) is for staff (every queue) and people marked as that queue's coordinator (that queue). Everyone else sees only students assigned to them.
- **Why:** Least access. A servant leader needs their own students, not the whole list.
- **Where:** `src/core/behind.ts` "whole-queue scope", `src/api/me.ts`, `test/me.test.ts`. Decided 2026-11-19.

### 10. Being a queue manager in Lead grants nothing
- **Decision:** Lead's "queue manager" field is not used to decide access.
- **Why:** In Lead every team member is a manager of their own queue, so the field cannot tell a coordinator from a member. An earlier version used it as a fallback; that was removed on purpose.
- **Where:** `src/core/behind.ts`, `test/behind.test.ts`. Decided 2026-11-19.

### 11. Coordinators are marked in the database, by hand
- **Decision:** Coordinator marks live in the `queue_coordinators` table and are set only from the command line (`add-leader --coordinator-of`). They are not in Lead, not in the config file, and not in this repo. The mark belongs to the person's row in the app, so it works before that row is matched to Lead.
- **Why:** The list names real people, so it cannot be in a public repo, and Lead has no field that means it (see 10).
- **Where:** `migrations/0005_queue_coordinators.sql`, `scripts/add-leader.mjs`. Decided 2026-11-19.

### 12. Coordinating one queue does not open the queues it feeds
- **Decision:** The coordinators of the intake queue, who move students on to the team queues, do not see those team queues. Each team queue has its own coordinator.
- **Why:** The church's process hands responsibility on with the card. Once a student is moved, the next coordinator owns the follow-up.
- **Where:** Follows from 9 and 11: scope is exactly the queues a person is marked for. Decided 2026-11-19.

### 13. Staff who also coordinate keep staff access
- **Decision:** A person who is staff and a coordinator sees every queue. The coordinator mark is kept so the Team tab shows what they coordinate.
- **Where:** `src/api/me.ts`. Decided 2026-11-19.

### 14. The DONE queue is ignored; Not Interested is not
- **Decision:** Queues listed in `excludedQueues` are dropped before anything is counted or shown. Only the DONE queue is listed. Not Interested was listed until 2026-12-08 and is now an ordinary queue, with its own coordinator, like Interested and Maybe Interested?: a student left there with an open status shows up and nudges by the normal rules (15 to 19).
- **Why:** Not Interested, Interested and Maybe Interested? have been cleaned up in Lead and hold no open students, so anything open that lands in them is a real card for their coordinator to deal with. DONE still holds several hundred cards that were never marked Done in Lead; showing them would bury the real follow-ups and nudge leaders about students nobody should chase. DONE is ignored for now and is to be looked at again.
- **Where:** `config/holy-nudge.config.json`, `filterExcludedQueues` in `src/core/behind.ts`. Changed 2026-12-08.

## When nudges go out

### 15. Nudge on day one, then only when overdue
- **Decision:** A leader gets a push the first morning a student assigned to them arrives Not Started, then nothing during the follow-up week, then one every morning once the student is overdue, until Done. Overdue means past the Lead due date or, with no due date, still Not Started after `followUpDays` (7). In Process or Waiting with no due date never triggers a push.
- **Why:** The church's process gives a leader a week. A daily reminder inside that week is a nag (see 7).
- **Where:** `ownTriggered`, `isOverdue` in `src/core/behind.ts`; `test/behind.test.ts`, `test/job.test.ts`. Decided 2026-11-19.

### 16. Unassigned students: at once, then daily after 72 hours
- **Decision:** Coordinators and staff get a push the morning an unassigned student arrives, then every morning once the student has waited more than `firstTextHours` (72) with nobody assigned. The Unassigned list in the app shows every unassigned student however recently they arrived.
- **Why:** The church's process: coordinators send a first text and assign the card within 72 hours.
- **Where:** `summaryTriggered`, `isPastFirstText`, `isUnassigned` in `src/core/behind.ts`. Decided 2026-11-19.

### 17. Summaries skip other people's new assignments
- **Decision:** A coordinator or staff member gets a summary push about an **assigned** student only once that student is overdue. A newly assigned, Not Started student triggers a push for the assignee alone.
- **Why:** An assigned student has an owner, who gets the day-one nudge and the week to follow up. Coordinators and staff are escalated to only when that week has run out. Until then the student is on the Follow-ups list in the app whenever they look. This is not a gap; do not add a day-one summary trigger for assigned students.
- **Where:** `summaryTriggered` in `src/core/behind.ts`; `test/behind.test.ts` ("does not fire just because someone else got a new assignment"), `test/job.test.ts`. Decided 2026-11-20.

### 18. One push per person per morning
- **Decision:** At most one notification each morning, at 8am Central. Someone with their own students and a summary gets both in one message. When a push goes out it carries the full counts, the same numbers the app shows.
- **Why:** See 7.
- **Where:** `src/job/daily.ts`, `test/job.test.ts`.

### 19. "New" is worked out without remembering students
- **Decision:** A student is new if they entered the queue after the last successful morning run started (the first run ever looks back 24 hours). A date-only entry time counts as the end of that day, so a student can be "new" two mornings running but is never missed. A failed run does not move the window. A push that reached none of a person's devices is retried the next morning for that person alone.
- **Why:** Keeps 4 (no student data stored). One possible repeat is preferred to a miss.
- **Accepted limit:** Lead does not say when a card was assigned. A student assigned to a leader days after entering the queue is not "new" for that leader: they appear on the list at once and the push follows when overdue.
- **Where:** `isNewSinceLastRun` in `src/core/behind.ts`, `retryFrom` in `src/job/daily.ts`. Decided 2026-11-19.

## Connection to Pushpay

### 20. Refresh tokens are rotated carefully
- **Decision:** Pushpay refresh tokens are single-use. The new one is saved before the new access token is used, and two jobs never refresh at once. Tokens are stored encrypted.
- **Why:** Losing a rotated token means the Master Admin has to approve the app again.
- **Where:** `src/chms/`, `test/tokens.test.ts`, `test/oauth.test.ts`. Original brief.

### 21. Form access is requested but nothing uses it
- **Decision:** The approval asks for all six scopes, including form (Connect Card) read access kept for a possible later feature. That feature is not built and must not be started without Cameron asking for it.
- **Open:** The church may ask for the form access to be dropped before the Master Admin approves. Until then, keep all six.
- **Where:** `src/chms/oauth.ts` scopes. Original brief.

### 22. Sample data until the church approves
- **Status:** The Master Admin approved on 2026-11-24 and real data was switched on that day, for staff first (see 25). The rule below still describes what happens if `dataSource` is ever set back to `fixture`.
- **Decision:** `dataSource` stays `fixture` (invented sample data) until the Master Admin has approved the app and Cameron says to switch. While it is `fixture`, only the owner gets push notifications (decided 2026-11-21: nobody else should be nudged about invented students); other staff can still open the app and see the sample data, and nobody else sees anything. Once real data is on, who sees it and is nudged is decided by `audience` (see 25). The invented sample people never become leader rows (no daily-job or page-view sync, no matching); leader rows exist only for people added by hand until real data is connected. Decided 2026-11-20.
- **Where:** `config/holy-nudge.config.json`, `src/job/daily.ts`, `src/api/me.ts`, `test/prelaunch.test.ts`.

### 24. Phone numbers only for a leader's own students
- **Decision:** Phone numbers are looked up only for the students on the viewer's own list ("Mine"), one person at a time, at most 25 per page view, when the page is opened. Staff and coordinators browsing a whole queue see no phone numbers there and use "Open in ChMS". The daily job never looks up phones. Only the number is read from Lead's person record; nothing else from it is kept, logged or sent. Decided 2026-11-24, for speed and least access; open to revisiting.
- **Why:** Lead does not include phone numbers with queue rows, so each number costs its own request, limited to one per second. Looking up every student in a queue would make whole-queue pages slow, and the person's own students are the ones they text.
- **Where:** `phonesFor` in `src/chms/pushpay.ts`, `addOwnPhones` in `src/api/me.ts`, `functions/api/me.ts`; `test/pushpay.test.ts` ("phones in /api/me and the daily job").

### 25. Real data goes to staff first, then to everyone
- **Status:** Staff stage ran from 2026-11-24 to 2026-12-01 (seven clean morning runs). Released to everyone on 2026-12-01 on Cameron's word. Setting `audience` back to `"staff"` is the way to pause it for non-staff without touching the connection.
- **Decision:** When real data is switched on, it is released in two stages, controlled by `audience` in the config. `"staff"` (the default): only staff (`is_admin` rows, the owner included) see students and get notifications. A coordinator who is not staff is not staff here: they see the same "you're all set" screen as before launch. `"everyone"`: everyone sees data and is nudged by the normal access rules (9 to 13) and timing rules (15 to 19). While `dataSource` is `fixture`, `audience` is ignored and 22 applies. Leader rows are still created and matched to Lead in both stages. Push subscriptions are never touched: someone who turned notifications on earlier simply starts receiving when the audience becomes `everyone`. Decided 2026-11-24.
- **Why:** Most open students are already overdue, so the first real morning would nudge nearly every leader at once. Staff check the numbers against Lead first, then the owner opens it up.
- **Where:** `leaderAccess` in `src/core/config.ts`, used by `src/api/me.ts` and `src/job/daily.ts`; `test/audience.test.ts`.

### 26. Staff can open a leader's Lead profile
- **Decision:** On the Team tab, the match panel for a matched leader has an "Open in Lead" button that opens that person's Lead profile (`{chmsBaseUrl}/goto/individuals/{individualId}`, configurable as `individualUrlTemplate`). The staff payload (`admin.leaders`) carries that URL as `leadUrl`, on matched rows and real data only. The URL contains the leader's Lead id; no bare id field is sent and nothing else about the person. Students' ids are still never sent, and coordinators and leaders get no `admin.leaders`, so never see it. Clearing a match asks to confirm in an in-app dialog. Decided 2026-11-24.
- **Why:** Staff need to check who a row is matched to, and an automatic match that looks fine otherwise leaves the match panel as a dead end.
- **Where:** `leaderAdminJson` in `src/api/me.ts`, `individualUrl` in `src/core/config.ts`, `matchPanel` and `confirmDialog` in `public/app.js`; `test/me.test.ts`, `test/links.test.ts`, `test/config.test.ts`.

### 27. Follow-ups: everyone waiting, by queue and then by leader
- **Decision:** The whole-queue list is called **Follow-ups** (it used to be called Behind) and shows every student who is Not Started or overdue, on purpose, grouped by queue (in Lead's order) and then by leader. A Not Started student with a due date next week is on it: they have not heard from anyone yet, so they are waiting on a follow-up even though they are not late. Pushes are unchanged and still fire only on day one and once a student is overdue (15 to 17). The tab is not called "Waiting" because the app already shows Waiting as a Lead status.
- **Why:** Staff wanted to see which queues have a backlog and reach out to that queue's coordinator. "Behind" was the wrong word for a student who is not late.
- **Where:** `followUpsView` in `public/app.js`; `admin.queues` in `src/api/me.ts` (the non-excluded queues in the viewer's scope, in Lead's order); `test/me.test.ts`. Who is on the list and who sees it are unchanged (9 to 13). Decided 2026-11-24.

### 28. Mine shows students coming due this week, quietly
- **Decision:** Below a leader's own list (or below "You're all caught up"), Mine shows "Coming up this week": their own students who are In Process or Waiting, not Done, and due today or within the follow-up window (`followUpDays`, 7 days). They are not late, so they are a quiet list of rows, not overdue cards; they are never counted (not in the Mine count, the greeting line or a push) and never trigger a push. Rows due within 3 days start open; later ones start closed and remember a hand open or close for the session. Phones for these follow 24 (own students only): looked up with the page for the open rows, after the behind students and within the same cap of 25, and on demand (`POST /api/phone`, one student, own and not Done only) for a row the leader opens. A Not Started student with a future due date stays on the main list on purpose: nobody has contacted them yet. Staff and coordinators see only their own coming-up students here; whole-queue views are unchanged. Decided 2026-12-01.
- **Why:** A leader with students due today saw "You're all caught up" and nothing else. Seeing what is coming lets them reach out in good time, without turning a student who is not late into a nag (see 7).
- **Where:** `daysUntilDueIfUpcoming`, `upcomingFor` in `src/core/behind.ts`; `upcoming` and `addOwnPhones` in `src/api/me.ts`; `src/api/phone.ts`, `functions/api/phone.ts`; `comingUpSection` in `public/app.js`; `test/upcoming.test.ts`, `test/phone.test.ts`.

### 29. A lost connection is said plainly, the owner hears at once, and refreshes are recorded
- **Decision:** When the Pushpay connection is lost (Pushpay refused the refresh token, it was never connected, the stored token cannot be decrypted, or a rotated token could not be saved), `GET /api/me` and `POST /api/phone` answer 503 `reconnect_needed` and the app shows "We're reconnecting to the church system": the list will be back soon, nothing for the leader to do, nobody is forgotten. Any other failure keeps the old "couldn't load your list" screen. The page view whose refresh first finds the connection lost (invalid_grant, the flag newly set) sends one push to the owner's devices only, with the same fixed wording as the morning job's reconnect alert and no names; later failing requests send nothing more, and the morning job's own alert stays. A lost connection found by the morning job is alerted by that run, as before. Every refresh attempt is recorded in `oauth_refresh_log`: who refreshed (`pages` or `cron`), when, the outcome (`ok`, `invalid_grant`, the error code), the HTTP status and whether the new token was saved. Outcome only: never a token, client id, error message or anything about a person; newest 100 rows kept. Writing the record can never break a refresh. Decided 2026-12-03.
- **Why:** On 2026-12-03 Pushpay refused a refresh; leaders were told to check their connection, the owner heard only the next morning, and nothing showed what had happened. A row left at `started` shows the case that matters most: the request went out and the reply was never handled, so Pushpay may have rotated a token we never saw (decision 20).
- **Where:** `isReconnectNeeded`, `onReauthFlagged` and the refresh record in `src/chms/tokens.ts`; `migrations/0006_oauth_refresh_log.sql`; `src/api/reconnect.ts`, `functions/api/me.ts`, `functions/api/phone.ts`; `alertOwners` in `src/push/deliver.ts` (shared with `src/job/daily.ts`); `errorScreen` in `public/app.js` (`?mock=reconnect` on localhost); `test/reconnect.test.ts`, `test/tokens.test.ts`.

### 30. Staff can pause every nudge and plan breaks
- **Decision:** The ministry stops for Christmas and for summer. Staff (`is_admin`, the owner included) have a Settings tab with an **All nudges** switch (turning it off asks to confirm; turning it back on does not) and a list of named **breaks**, each a range of days with no morning nudges. A day is quiet when it falls inside a break or the switch is off. On a quiet morning no nudge push goes to anyone: leaders, coordinators and staff summaries alike. Everything else carries on: the app and every list work as usual, the morning job still reads Lead (so the token keeps rotating and a lost connection is still found), syncs leaders, and the owner's failure and reconnect alerts fire exactly as before (decision 29). The quiet run is recorded with its reason and counts only, and does not move the "new" window or the retry list (decision 19), so a student who arrives during a break is still new the first morning nudges go out again. Days are local days in the configured time zone, and both ends are quiet: the first day is the first morning with no nudge, the last day the last; nudges return the next morning. A break is 1 to 366 days, has a name of 1 to 40 characters, may not share a day with another, may not be entirely in the past, and at most 20 may be planned at once. Breaks are **not** repeated automatically each year, because the church's dates move; instead, the first morning after a break, if no later break is planned, the owner's devices get one reminder (fixed wording, no names: "Nudges are back on today. No more breaks are planned. Add the next one in Settings when you know it."). It is worked out from the dates alone, so a morning the job does not run simply misses it. Everyone signed in sees one calm line while nudges are quiet ("Nudges are on break until Mon, Jan 18. Your list is still here." or "Nudges are paused for now. Your list is still here."). Coordinators who are not staff cannot change any of this. Nothing about it is written to Lead, and nothing about a student is stored. Decided 2026-12-08.
- **Why:** Nudging volunteers about students while the whole ministry is resting is a nag (see 7), and switching off the job or the data by hand would also stop the token refresh and the failure alerts. Planning the dates ahead, in plain words, lets staff set it once and forget it.
- **Where:** `src/core/breaks.ts` (the day rules), `src/job/daily.ts` (quiet runs and the reminder), `src/db/index.ts` (`nudgeSettings`, the quiet-run filter on `lastSuccessfulRunStart`), `migrations/0007_nudge_breaks.sql`, `src/api/settings.ts` and `functions/api/nudges-pause.ts`, `break-add.ts`, `break-edit.ts`, `break-delete.ts`, `nudges` in `src/api/me.ts`, `settingsView` and `quietNote` in `public/app.js`; `test/breaks.test.ts`, `test/settings.test.ts`.

## Operations

### 23. No branch preview deployments
- **Decision:** Deploy only to production. Do not use Cloudflare Pages preview deployments.
- **Why:** A preview is bound to the production database (real leader rows, real Pushpay tokens) and runs whatever code the branch has.
- **Where:** README "Data handling".
