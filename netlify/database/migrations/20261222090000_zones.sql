-- Custom zones: an outline (park, embankment, hand-drawn area) instead of a circle, and 1-2 km circles.
ALTER TABLE rooms ADD COLUMN zone text;
ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_radius_check;
ALTER TABLE rooms ADD CONSTRAINT rooms_radius_check CHECK(radius BETWEEN 20 AND 2000);
