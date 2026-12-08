-- 0007: staff can switch every nudge off by hand, and plan breaks: named date ranges with no morning nudges
-- (docs/DECISIONS.md, 30). Read by the morning job (src/job/daily.ts) and by GET /api/me; written only by the
-- staff endpoints (functions/api/nudges-pause.ts, break-add.ts, break-edit.ts, break-delete.ts).
--
-- nudge_settings  exactly one row (id = 1), inserted here.
--   paused        1 = no nudge pushes go out to anyone until staff turn them back on; 0 = normal.
--   updated_at    when `paused` last changed (ISO, UTC). NULL until it is first changed.
--
-- nudge_breaks    one row per planned break. Both days are local calendar days (YYYY-MM-DD) in the configured
--                 time zone (config timeZone), and both are INCLUSIVE quiet days: first_day is the first morning
--                 with no nudge, last_day the last; nudges return the morning after last_day.
--   name          what staff call it ("Christmas break"); 1 to 40 characters, checked by the server.
--   created_at    when the row was added (ISO, UTC).
-- Overlaps, the 366-day limit and the 20-break limit are checked by the server (src/api/settings.ts); the insert
-- and update also refuse an overlap themselves, so two quick taps cannot both get one in. Breaks are not repeated
-- automatically: the church's dates move each year.
--
-- Nothing here is about a student, and nothing is written to Lead. Additive only: two new tables, nothing
-- existing changes. With the settings row at paused = 0 and no breaks, the job behaves exactly as before.

CREATE TABLE nudge_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  paused     INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  updated_at TEXT
);
INSERT INTO nudge_settings (id, paused) VALUES (1, 0);

CREATE TABLE nudge_breaks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  first_day  TEXT NOT NULL CHECK (first_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  last_day   TEXT NOT NULL CHECK (last_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND last_day >= first_day),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_nudge_breaks_first_day ON nudge_breaks(first_day);
