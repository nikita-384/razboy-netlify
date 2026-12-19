CREATE TABLE rooms (
  code text PRIMARY KEY, title varchar(60) NOT NULL,
  lat double precision NOT NULL, lng double precision NOT NULL,
  radius integer NOT NULL CHECK(radius IN (100,150,200,300,500)),
  duration integer NOT NULL CHECK(duration IN (15,30,45,60)),
  expires double precision NOT NULL, phase text NOT NULL DEFAULT 'lobby',
  started double precision, owner text NOT NULL
);
CREATE INDEX rooms_expiry ON rooms(expires);
CREATE TABLE members (
  room text REFERENCES rooms(code) ON DELETE CASCADE,
  token text NOT NULL, joined double precision NOT NULL,
  ready integer NOT NULL DEFAULT 0, team text NOT NULL DEFAULT '',
  verified_until double precision NOT NULL DEFAULT 0,
  pos_east double precision, pos_north double precision,
  pos_at double precision NOT NULL DEFAULT 0,
  position_status text NOT NULL DEFAULT 'waiting', live_key text,
  PRIMARY KEY(room,token)
);
CREATE INDEX members_joined ON members(room,joined,token);
