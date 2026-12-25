-- One row per player, scenario and difficulty: their best run, with the shots that made it
-- so a doubtful score can be checked. A scenario's new rules version starts new boards.
CREATE TABLE IF NOT EXISTS scores (
  discord_id TEXT NOT NULL,
  drill TEXT NOT NULL,
  level TEXT NOT NULL,
  rules INTEGER NOT NULL,
  name TEXT NOT NULL,        -- Discord name, shown while no BF6 profile is linked
  linked INTEGER NOT NULL,   -- 1 once the player had a BF6 profile on the site
  score INTEGER NOT NULL,
  shots INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  ticket TEXT NOT NULL UNIQUE,
  replay TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (discord_id, drill, level, rules)
);

-- Every ranked run a signed-in player posted, for later statistics; never shown on the
-- boards. With `seed` and `rules`, the shots rebuild where each one landed.
CREATE TABLE IF NOT EXISTS runs (
  ticket TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL,
  drill TEXT NOT NULL,
  level TEXT NOT NULL,
  rules INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  score INTEGER NOT NULL,
  shots INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  dpi REAL,                  -- the player's settings, where the page sent sensible ones
  sens REAL,
  fov REAL,
  fired BLOB NOT NULL,       -- packed by shots.js
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_by_player ON runs (discord_id, at);
