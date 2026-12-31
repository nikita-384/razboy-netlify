-- Server settings set from the site by the organiser (the Telegram bot token).
CREATE TABLE IF NOT EXISTS settings (
  name text PRIMARY KEY,
  value text NOT NULL,
  updated bigint NOT NULL
);
