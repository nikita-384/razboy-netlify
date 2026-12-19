ALTER TABLE members ADD COLUMN catch_secret text;
ALTER TABLE members ADD COLUMN catch_fails integer NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN catch_lock double precision NOT NULL DEFAULT 0;
