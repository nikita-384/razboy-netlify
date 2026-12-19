ALTER TABLE members ADD COLUMN pid text;
ALTER TABLE members ADD COLUMN caught integer NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN capture_by text;
ALTER TABLE members ADD COLUMN capture_at double precision NOT NULL DEFAULT 0;
ALTER TABLE rooms ADD COLUMN winner text;
