ALTER TABLE rooms ADD COLUMN test_mode integer NOT NULL DEFAULT 0;
ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_duration_check;
ALTER TABLE rooms ADD CONSTRAINT rooms_duration_check CHECK(duration IN (5,15,30,45,60) AND (duration<>5 OR test_mode=1));
