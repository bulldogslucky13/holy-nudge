-- 0006: a record of every Pushpay refresh-token attempt, so a lost connection can be explained afterwards
-- (docs/DECISIONS.md, 29). Written by refreshUnderLock in src/chms/tokens.ts; nothing reads it but people.
--
-- A row is inserted with outcome 'started' just BEFORE the refresh request is sent, then updated once the reply
-- has been handled. A row still at 'started' therefore means "request sent, reply never processed" (network
-- drop, timeout outside our control, isolate killed): the one case where Pushpay may have rotated the token
-- without us ever seeing the new one.
--
-- Outcome only: never token values, client ids, codes, error messages or anything about a person.
--   source      'pages' (a page view in the app) or 'cron' (the morning job); 'unknown' if not given.
--   outcome     'started', 'ok', 'invalid_grant', or the OAuthTokenError code ('timeout', 'network_error',
--               'http_error', 'malformed_response', another Pushpay error code), or 'error' (anything else).
--   http_status the token endpoint's HTTP status on a failure; NULL when there was none (timeout, network
--               error) and on 'ok' (a success is always a 2xx).
--   persist     after 'ok': 'saved', 'superseded' (a re-approval replaced the token meanwhile) or 'failed'
--               (TokenPersistError). After 'invalid_grant': 'flagged' (needs_reauth_at was set by this attempt),
--               'superseded' (the stored token changed meanwhile) or 'failed' (the flag could not be written).
--               NULL otherwise.
-- Times are epoch milliseconds, like oauth_tokens (datetime(started_at / 1000, 'unixepoch') to read them).
-- Only the newest 100 rows are kept (pruned by the writer). Additive only: one new table, empty.

CREATE TABLE oauth_refresh_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  source      TEXT NOT NULL,
  outcome     TEXT NOT NULL,
  http_status INTEGER,
  persist     TEXT
);
