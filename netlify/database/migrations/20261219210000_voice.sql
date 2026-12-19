-- Team walkie-talkie: short voice clips, kept about a minute, only for the sender's team.
CREATE TABLE voice (
  id text PRIMARY KEY,
  room text NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  team text NOT NULL, sender text NOT NULL,
  at double precision NOT NULL, ms integer NOT NULL,
  mime text NOT NULL, audio text NOT NULL
);
CREATE INDEX voice_room_team_at ON voice(room,team,at);
