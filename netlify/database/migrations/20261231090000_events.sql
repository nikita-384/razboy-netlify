-- Open games: people sign up on the site, the Telegram bot confirms and reminds.
CREATE TABLE IF NOT EXISTS events (
  id text PRIMARY KEY,
  title text NOT NULL,
  place text NOT NULL,
  address text NOT NULL DEFAULT '',
  starts bigint NOT NULL,
  duration integer NOT NULL,
  capacity integer NOT NULL CHECK(capacity BETWEEN 2 AND 20),
  note text NOT NULL DEFAULT '',
  room_link text,
  canceled integer NOT NULL DEFAULT 0,
  announced integer NOT NULL DEFAULT 0,
  created bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS events_starts ON events(starts);
-- Order of sign-up decides who plays: the first `capacity` people, the rest wait in line.
CREATE TABLE IF NOT EXISTS signups (
  event text NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tg bigint NOT NULL,
  name text NOT NULL,
  at bigint NOT NULL,
  reminded_day integer NOT NULL DEFAULT 0,
  reminded_hour integer NOT NULL DEFAULT 0,
  link_sent integer NOT NULL DEFAULT 0,
  cancel_sent integer NOT NULL DEFAULT 0,
  PRIMARY KEY(event, tg)
);
