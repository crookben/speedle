CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row per journey per day. source = 'admin' (hand-picked) or 'auto' (generated on first request).
CREATE TABLE puzzles (
  date   TEXT NOT NULL,
  idx    INTEGER NOT NULL,
  start  TEXT NOT NULL,
  end    TEXT NOT NULL,
  par    INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'auto',
  PRIMARY KEY (date, idx)
);

-- One row per player per day: their combined score.
CREATE TABLE results (
  date       TEXT NOT NULL,
  player     TEXT NOT NULL,
  score      INTEGER NOT NULL,
  steps      INTEGER NOT NULL,
  par        INTEGER NOT NULL,
  ms         INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (date, player)
);
CREATE INDEX results_date_score ON results (date, score);

-- One row per player per journey, for per-journey comparisons.
CREATE TABLE journeys (
  date   TEXT NOT NULL,
  idx    INTEGER NOT NULL,
  player TEXT NOT NULL,
  path   TEXT NOT NULL,
  steps  INTEGER NOT NULL,
  ms     INTEGER NOT NULL,
  score  INTEGER NOT NULL,
  PRIMARY KEY (date, idx, player)
);
CREATE INDEX journeys_date_idx_ms ON journeys (date, idx, ms);
